import { Type, type Static } from "@sinclair/typebox";
import { TypeCompiler } from "@sinclair/typebox/compiler";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { generateOpaqueToken, hashToken } from "../../crypto/tokens.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { InputSessions } from "./input-sessions.js";
import type { CompanionCommandService } from "./companion-service.js";
import type { DeviceCommandStore } from "./device-commands.js";
import { JournalField, OutcomeFields, AttemptField } from "./companion.routes.js";
import { verifySignature, wsProofMessage } from "./machine-key.js";
import { randomBytes } from "node:crypto";

/**
 * D3: the desktop companion's WebSocket. It is a second transport for the same CompanionCommandService: it never
 * leases on its own. The server only says "commands available"; the PC pulls them with a poll message, when it is
 * ready (journal reconciled, control on, not mid-action), and every ack/start/result goes through the same
 * conditional, attempt-fenced transitions as HTTPS. Protocol: docs/JARVIS_DESKTOP_COMPANION.md, "D3 WebSocket".
 */
export const COMPANION_PROTOCOL = 1;
const TICKET_TTL_MS = 30_000;
const AUTH_DEADLINE_MS = 5_000;
const TICK_MS = 5_000;
const STALE_MS = 45_000;
const MAX_SOCKETS = 50;
const MAX_MESSAGES_PER_10S = 40;
export const MAX_MESSAGE_BYTES = 16 * 1024;

export const Close = {
  replaced: 4000,
  unauthenticated: 4001,
  stale: 4002,
  notAllowed: 4003, // revoked, expired, server or owner switch: the reason text carries the code
  badMessage: 4004,
  tooMany: 4008,
  full: 4029,
  unsupported: 4400 // the PC must fall back to polling, not reconnect
} as const;

const Req = Type.Integer({ minimum: 1, maximum: 2 ** 31 });
const Cmd = Type.String({ pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" }); // TypeCompiler has no "uuid" format
const strict = { additionalProperties: false };
const ClientMessage = Type.Union([
  Type.Object({ v: Type.Literal(1), type: Type.Literal("heartbeat") }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("poll"), req: Req }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("ack"), req: Req, commandId: Cmd, attempt: AttemptField }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("start"), req: Req, commandId: Cmd, attempt: AttemptField }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("progress"), req: Req, commandId: Cmd, attempt: AttemptField }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("result"), req: Req, commandId: Cmd, ...OutcomeFields }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("decline"), req: Req, commandId: Cmd, attempt: AttemptField, reason: Type.String({ minLength: 1, maxLength: 300 }) }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("reconcile"), req: Req, commandId: Cmd, attempt: AttemptField, journal: JournalField, ...OutcomeFields }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("emergency_stop"), req: Req }, strict),
  Type.Object({ v: Type.Literal(1), type: Type.Literal("bye") }, strict)
]);
type ClientMessage = Static<typeof ClientMessage>;
const AuthMessage = TypeCompiler.Compile(Type.Object({ v: Type.Integer(), type: Type.Literal("auth"), ticket: Type.String({ minLength: 20, maxLength: 100 }) }, strict));
const checkMessage = TypeCompiler.Compile(ClientMessage);
const ProofMessage = TypeCompiler.Compile(Type.Object({ v: Type.Literal(1), type: Type.Literal("proof"), signature: Type.String({ minLength: 80, maxLength: 100 }) }, strict));

interface Socket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", cb: (data: Buffer, isBinary: boolean) => void): void;
  on(event: "close", cb: () => void): void;
}

interface Conn {
  socket: Socket;
  deviceId: string;
  userId: string;
  lastHeard: number;
  rotateNoticeSent: boolean;
  timer: NodeJS.Timeout;
  tick: () => Promise<void>;
}

/** Live companion sockets, one per PC. Separate from the owner's RealtimeHub: only ids and states ever reach a PC. */
export class CompanionSocketHub {
  private readonly tickets = new Map<string, { deviceId: string; userId: string; expiresAt: number }>();
  readonly byDevice = new Map<string, Conn>();
  pendingSockets = 0;

  // shortcut: tickets and sockets live in this API process; with more than one API instance, move tickets to Postgres
  issueTicket(deviceId: string, userId: string, now = Date.now()): string {
    for (const [k, t] of this.tickets) if (t.expiresAt <= now || t.deviceId === deviceId) this.tickets.delete(k); // one live ticket per PC
    const ticket = generateOpaqueToken(32);
    this.tickets.set(hashToken(ticket), { deviceId, userId, expiresAt: now + TICKET_TTL_MS });
    return ticket;
  }

  /** Synchronous: get-and-delete in one step, so a ticket is consumed exactly once even with two sockets racing. */
  consumeTicket(ticket: string, now = Date.now()): { deviceId: string; userId: string } | null {
    const key = hashToken(ticket);
    const t = this.tickets.get(key);
    this.tickets.delete(key);
    return t && t.expiresAt > now ? { deviceId: t.deviceId, userId: t.userId } : null;
  }

  send(conn: Conn, message: Record<string, unknown>): void {
    if (conn.socket.readyState === 1) conn.socket.send(JSON.stringify({ v: COMPANION_PROTOCOL, ...message }));
  }

  close(deviceId: string, code: number, reason: string): void {
    const conn = this.byDevice.get(deviceId);
    if (!conn) return;
    this.send(conn, { type: "bye", code: reason });
    conn.socket.close(code, reason);
  }

  closeUser(userId: string, code: number, reason: string): void {
    for (const c of [...this.byDevice.values()]) if (c.userId === userId) this.close(c.deviceId, code, reason);
  }

  /** Server events in, ids and states out. */
  notifyUser(userId: string, message: Record<string, unknown>): void {
    for (const c of this.byDevice.values()) if (c.userId === userId) this.send(c, message);
  }

  /** Relay of a Job event (from the worker): a new PC step means "commands available"; Job states as ids only. */
  onJarvisEvent(userId: string, type: string, payload: Record<string, unknown>): void {
    if (type === "jarvis.step" && payload.status === "dispatched") this.notifyUser(userId, { type: "commands_available" });
    if (type === "jarvis.input_session" && payload.state === "ended" && typeof payload.sessionId === "string") {
      this.notifyUser(userId, { type: "input_session_end", sessionId: payload.sessionId, reason: payload.reason });
    }
    if (type === "jarvis.job" && typeof payload.jobId === "string" && typeof payload.state === "string") {
      this.notifyUser(userId, { type: "job", jobId: payload.jobId, state: payload.state });
    }
  }

  /** what the 5 s timer does, for every connection at once (tests call it instead of waiting) */
  async tickAll(): Promise<void> {
    await Promise.all([...this.byDevice.values()].map((c) => c.tick()));
  }

  connections(): number {
    return this.byDevice.size + this.pendingSockets;
  }
}

export function registerCompanionSocket(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    hub: CompanionSocketHub;
    service: CompanionCommandService;
    commands: DeviceCommandStore;
    gate: (deviceId: string) => Promise<void>;
    /** D6: a dropped link ends the PC's control session */
    sessions?: InputSessions;
  }
): void {
  const { hub } = deps;
  const requireCompanion = requireScopes(deps.config, deps.authRepo, ["companion:desktop"]);
  const enabled = async () => {
    if (!deps.config.JARVIS_COMPANION_ENABLED) throw new AppHttpError(503, "COMPANION_DISABLED", "The desktop companion is turned off on this server.");
  };

  // HTTPS, with the companion credential (and, from step 7, its signature): a 30 s single-use ticket
  app.post(
    "/api/v1/jarvis/companion/ws-ticket",
    { preHandler: [enabled, requireCompanion, async (r: FastifyRequest) => deps.gate(r.auth!.deviceId)], config: { rateLimit: { max: 12, timeWindow: "1 minute" } } },
    async (request) => ({ ticket: hub.issueTicket(request.auth!.deviceId, request.auth!.userId), expiresInSeconds: TICKET_TTL_MS / 1000, protocol: COMPANION_PROTOCOL })
  );

  // the ticket travels in the first message, never in the URL, so it is in no access log
  app.get("/api/v1/jarvis/companion/ws", { websocket: true }, (socket: Socket, req: FastifyRequest) => {
    if (hub.connections() >= MAX_SOCKETS) return socket.close(Close.full, "Too many companion connections.");
    hub.pendingSockets++;
    let pending = true;
    const unpend = () => {
      if (pending) hub.pendingSockets--;
      pending = false;
    };
    const queue: unknown[] = [];
    let waiter: ((m: unknown) => void) | null = null;
    let conn: Conn | null = null;
    let window = { start: Date.now(), count: 0 };
    const deadline = setTimeout(() => !conn && socket.close(Close.unauthenticated, "Authenticate within 5 s."), AUTH_DEADLINE_MS);

    const next = () => new Promise<unknown>((resolve) => (queue.length ? resolve(queue.shift()) : (waiter = resolve)));
    const reject = (code: number, reason: string) => socket.close(code, reason);

    socket.on("message", (data, isBinary) => {
      const now = Date.now();
      if (now - window.start > 10_000) window = { start: now, count: 0 };
      if (++window.count > MAX_MESSAGES_PER_10S) return reject(Close.tooMany, "Too many messages.");
      if (isBinary || data.length > MAX_MESSAGE_BYTES) return reject(Close.badMessage, "Unsupported message.");
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString("utf8"));
      } catch {
        return reject(Close.badMessage, "Malformed message.");
      }
      if (conn) conn.lastHeard = now;
      if (!conn) {
        if (waiter) {
          const w = waiter;
          waiter = null;
          w(parsed);
        } else queue.push(parsed);
        return;
      }
      void handle(conn, parsed);
    });
    socket.on("close", () => {
      clearTimeout(deadline);
      unpend();
      if (conn) {
        clearInterval(conn.timer);
        if (hub.byDevice.get(conn.deviceId) === conn) {
          hub.byDevice.delete(conn.deviceId);
          void deps.sessions?.endAll(conn.userId, "companion_disconnected", { deviceId: conn.deviceId }).catch(() => {});
        }
      }
      waiter?.(null);
    });

    void (async () => {
      const first = await next();
      if (first && typeof first === "object" && (first as { type?: unknown }).type === "auth" && (first as { v?: unknown }).v !== COMPANION_PROTOCOL) {
        return reject(Close.unsupported, `Protocol ${COMPANION_PROTOCOL} only.`);
      }
      if (!AuthMessage.Check(first)) return reject(Close.unauthenticated, "Expected an auth message.");
      const who = hub.consumeTicket(first.ticket); // before any await: a ticket can be presented once
      if (!who) return reject(Close.unauthenticated, "Invalid or expired ticket.");
      try {
        await deps.gate(who.deviceId);
      } catch (err) {
        return reject(Close.notAllowed, err instanceof AppHttpError ? err.code : "COMPANION_NOT_ALLOWED");
      }
      // the ticket proves the credential; the proof proves the machine key, over a nonce only this socket saw
      const nonce = randomBytes(32).toString("base64url");
      socket.send(JSON.stringify({ v: COMPANION_PROTOCOL, type: "challenge", nonce }));
      const proof = await next();
      if (!ProofMessage.Check(proof)) return reject(Close.unauthenticated, "SIGNATURE_REQUIRED");
      const keyed = await deps.authRepo.findDeviceById(who.deviceId);
      if (!keyed?.publicKey || !verifySignature(keyed.publicKey, wsProofMessage(who.deviceId, nonce), proof.signature)) {
        await deps.authRepo.appendSecurityEvent({ actorType: "device", actorId: who.deviceId, eventType: "companion_signature_rejected", ipAddress: req.ip, metadata: { code: "SIGNATURE_INVALID", transport: "ws" } });
        return reject(Close.unauthenticated, "SIGNATURE_INVALID");
      }
      if (socket.readyState !== 1) return;
      hub.close(who.deviceId, Close.replaced, "REPLACED"); // one connection per PC; the newest wins
      const c: Conn = {
        socket, deviceId: who.deviceId, userId: who.userId, lastHeard: Date.now(), rotateNoticeSent: false,
        timer: setInterval(() => void c.tick().catch(() => hub.close(c.deviceId, Close.notAllowed, "CHECK_FAILED")), TICK_MS),
        tick: () => tick(c)
      };
      conn = c;
      unpend();
      clearTimeout(deadline);
      hub.byDevice.set(c.deviceId, c);
      const device = await deps.authRepo.findDeviceById(c.deviceId);
      hub.send(c, { type: "ready", deviceId: c.deviceId, heartbeatSeconds: 15, rotateFrom: rotateFrom(device?.tokenExpiresAt ?? null) });
      if (await deps.commands.hasPending(c.deviceId)) hub.send(c, { type: "commands_available" });
      for (const m of queue.splice(0)) void handle(c, m);
    })();
  });

  const rotateFrom = (expires: Date | null) => (expires ? new Date(expires.getTime() - 7 * 86_400_000).toISOString() : null);

  /** Every 5 s: the PC may still act (revocation, expiry, switches), the line is alive, and new work is announced. */
  async function tick(c: Conn): Promise<void> {
    if (hub.byDevice.get(c.deviceId) !== c) return;
    try {
      await deps.gate(c.deviceId);
    } catch (err) {
      return hub.close(c.deviceId, Close.notAllowed, err instanceof AppHttpError ? err.code : "COMPANION_NOT_ALLOWED");
    }
    if (Date.now() - c.lastHeard > STALE_MS) return hub.close(c.deviceId, Close.stale, "STALE");
    await deps.authRepo.touchDeviceLastSeen(c.deviceId, new Date()); // the target-PC choice sorts on it
    const device = await deps.authRepo.findDeviceById(c.deviceId);
    const from = rotateFrom(device?.tokenExpiresAt ?? null);
    if (!c.rotateNoticeSent && from && Date.now() >= Date.parse(from)) {
      c.rotateNoticeSent = true;
      hub.send(c, { type: "credential", event: "rotate_due" });
    }
    if (await deps.commands.hasPending(c.deviceId)) hub.send(c, { type: "commands_available" });
  }

  async function handle(c: Conn, raw: unknown): Promise<void> {
    if (!checkMessage.Check(raw)) {
      const req = raw && typeof raw === "object" && Number.isInteger((raw as { req?: unknown }).req) ? (raw as { req: number }).req : undefined;
      if (req !== undefined) hub.send(c, { type: "reply", req, ok: false, error: { status: 400, code: "BAD_MESSAGE", message: "Unsupported or malformed message." } });
      return hub.close(c.deviceId, Close.badMessage, "BAD_MESSAGE");
    }
    const m = raw as ClientMessage;
    if (m.type === "heartbeat") return hub.send(c, { type: "heartbeat" });
    if (m.type === "bye") return hub.close(c.deviceId, 1000, "BYE");
    const svc = deps.service;
    try {
      let data: unknown;
      switch (m.type) {
        case "poll":
          await deps.gate(c.deviceId);
          data = { commands: await svc.poll(c.deviceId) };
          break;
        case "ack":
          await deps.gate(c.deviceId);
          data = await svc.ack(c.deviceId, m.commandId, m.attempt);
          break;
        case "start":
          data = await svc.start(c.deviceId, m.commandId, m.attempt); // the service runs the gate itself
          break;
        case "progress":
          data = await svc.progress(c.deviceId, m.commandId, m.attempt);
          break;
        case "result":
          data = await svc.result(c.deviceId, m.commandId, { ok: m.ok, ...(m.result !== undefined ? { result: m.result } : {}), ...(m.error !== undefined ? { error: m.error } : {}) });
          break;
        case "decline":
          data = await svc.decline(c.deviceId, m.commandId, m.attempt, m.reason);
          break;
        case "reconcile":
          data = await svc.reconcile(c.deviceId, m.commandId, { journal: m.journal, attempt: m.attempt, ok: m.ok, ...(m.result !== undefined ? { result: m.result } : {}), ...(m.error !== undefined ? { error: m.error } : {}) });
          break;
        case "emergency_stop":
          data = { cancelled: await svc.emergencyStop(c.userId) };
          break;
      }
      hub.send(c, { type: "reply", req: m.req, ok: true, data });
    } catch (err) {
      const e = err instanceof AppHttpError ? { status: err.statusCode, code: err.code, message: err.message } : { status: 500, code: "INTERNAL", message: "Server error." };
      hub.send(c, { type: "reply", req: m.req, ok: false, error: e });
      if (e.status === 401 || (e.status === 503 && e.code !== "INTERNAL")) hub.close(c.deviceId, Close.notAllowed, e.code);
    }
  }
}
