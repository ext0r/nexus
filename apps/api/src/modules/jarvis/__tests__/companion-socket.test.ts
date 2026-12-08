import * as OTPAuth from "otpauth";
import { describe, expect, it } from "vitest";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryDeviceCommandStore } from "../../../test/in-memory-device-commands.js";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { bindKey, newMachineKey, signed, wsProof } from "../../../test/companion-signer.js";
import type { KeyObject } from "node:crypto";
import { Close, CompanionSocketHub } from "../companion-socket.js";
import { companionDeviceResolver, deviceTools } from "../device-tools.js";
import type { CompletionResult, ModelGateway, ToolCall } from "../gateway.js";
import { JobRunner } from "../jobs.js";
import { PermissionEngine } from "../permissions.js";
import { ToolRegistry } from "../tools.js";

const env = (extra: Record<string, string> = {}) =>
  loadConfig({
    NODE_ENV: "test", LOG_LEVEL: "silent", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x",
    JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long", JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
    NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", API_PUBLIC_URL: "https://nexus.example.com", JARVIS_COMPANION_ENABLED: "true", ...extra
  });
const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `c_${Math.random().toString(36).slice(2, 9)}`, type: "function", function: { name, arguments: JSON.stringify(args) } });

class Scripted implements ModelGateway {
  configured = true;
  turns: Array<ToolCall[] | string> = [];
  async complete(): Promise<CompletionResult> {
    const t = this.turns.shift() ?? "Done.";
    const attempts = [{ model: "m", ok: true, latencyMs: 1 }];
    return typeof t === "string" ? { model: "m", message: { content: t }, attempts } : { model: "m", message: { content: null, tool_calls: t }, attempts };
  }
}

type Msg = Record<string, any>;

async function harness(extraEnv: Record<string, string> = {}) {
  const log: string[] = [];
  const registry = new ToolRegistry(deviceTools());
  const jobs = new InMemoryJobRepository();
  const commands = new InMemoryDeviceCommandStore();
  const gateway = new Scripted();
  const authRepo = new InMemoryAuthRepository();
  const hub = new CompanionSocketHub();
  const runner = new JobRunner({ repo: jobs, gateway, tools: registry, permissions: new PermissionEngine(new InMemoryPermissionStore({ "pc:read": 1 })) /* D5: pc:read is off until the owner switches it on */, modelLog: new InMemoryJarvisRepository(), commands, companionDevice: companionDeviceResolver(authRepo) });
  const app = await buildApp({
    config: env(extraEnv), authRepo, notificationRepo: new InMemoryNotificationRepository(), jarvisRepo: new InMemoryJarvisRepository(), jarvisGateway: gateway, jarvisJobs: jobs,
    jarvisPermissions: new InMemoryPermissionStore(), jarvisTools: registry, jarvisCommands: commands, companionHub: hub, enqueueJarvisJob: (id) => runner.advance(id),
    logStream: { write: (line: string) => void log.push(line) },
    healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
  });
  await app.ready();
  const boot = (await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } })).json<{ totp: { otpauthUri: string } }>();
  const code = (offset: number) => OTPAuth.URI.parse(boot.totp.otpauthUri).generate({ timestamp: Date.now() + offset * 30_000 });
  const login = (await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } })).json<{ accessToken: string }>();
  const owner = { authorization: `Bearer ${login.accessToken}` };
  const http = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, headers: Record<string, string>, payload?: object) => {
    const r = await app.inject(signed(method, `/api/v1${url}`, headers, payload));
    return { status: r.statusCode, body: r.json<Msg>() };
  };
  const enroll = async (machine: string, offset: number) => {
    const key = newMachineKey();
    const r = await http("POST", "/jarvis/companion/enroll", owner, { code: code(offset), deviceId: machine, name: `PC ${machine}`, publicKey: key.publicKey });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    bindKey(machine, key.privateKey);
    return { token: r.body.token as string, rowId: r.body.deviceId as string, key: key.privateKey, headers: { authorization: `Bearer ${r.body.token}`, "x-nexus-device-id": machine } };
  };
  let pc = { token: "", rowId: "", key: null as unknown as KeyObject, headers: {} as Record<string, string> };
  if (extraEnv.JARVIS_COMPANION_ENABLED !== "false") {
    await http("POST", "/auth/2fa/enable", owner, { code: code(-1) });
    pc = await enroll("desk-pc-0001", 0);
  }
  const ticket = async (as = pc.headers) => http("POST", "/jarvis/companion/ws-ticket", as);

  // a real loopback listener and Node's own WebSocket client: the same upgrade path as production, minus TLS
  const address = await app.listen({ port: 0, host: "127.0.0.1" });
  const wsUrl = `${address.replace("http", "ws")}/api/v1/jarvis/companion/ws`;
  /** a WebSocket client with an inbox */
  const open = async () => {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("socket did not open")), { once: true });
    });
    const inbox: Msg[] = [];
    let waiting: ((m: Msg) => void) | null = null;
    let closedWith: { code: number; reason: string } | null = null;
    let onClose: ((c: { code: number; reason: string }) => void) | null = null;
    ws.addEventListener("message", (e) => {
      const m = JSON.parse(String(e.data)) as Msg;
      if (waiting) { const w = waiting; waiting = null; w(m); } else inbox.push(m);
    });
    ws.addEventListener("close", (e) => {
      closedWith = { code: e.code, reason: e.reason };
      onClose?.(closedWith);
    });
    let req = 0;
    const client = {
      ws,
      send: (m: unknown) => ws.send(typeof m === "string" ? m : JSON.stringify(m)),
      next: (ms = 2000) => new Promise<Msg>((resolve, reject) => {
        if (inbox.length) return resolve(inbox.shift()!);
        const t = setTimeout(() => reject(new Error("no message")), ms);
        waiting = (m) => { clearTimeout(t); resolve(m); };
      }),
      /** the next message of a type, skipping notifications */
      expect: async (type: string) => { for (;;) { const m = await client.next(); if (m.type === type) return m; } },
      closed: () => new Promise<{ code: number; reason: string }>((resolve) => (closedWith ? resolve(closedWith) : (onClose = resolve))),
      /** a request/response over the socket */
      ask: async (m: Msg) => {
        const id = ++req;
        client.send({ v: 1, req: id, ...m });
        for (;;) { const r = await client.next(); if (r.type === "reply" && r.req === id) return r; }
      },
      /** ticket, then the machine-key proof over the server's nonce */
      auth: async (t: string, as: { rowId: string; key: KeyObject } = pc) => {
        client.send({ v: 1, type: "auth", ticket: t });
        const challenge = await client.next();
        if (challenge.type !== "challenge") return challenge;
        client.send({ v: 1, type: "proof", signature: wsProof(as.key, as.rowId, challenge.nonce) });
        return client.next();
      }
    };
    return client;
  };
  /** an authenticated, ready connection */
  const connect = async () => {
    const t = (await ticket()).body.ticket as string;
    const c = await open();
    expect(await c.auth(t)).toMatchObject({ type: "ready", deviceId: pc.rowId });
    return c;
  };
  const job = async (objective: string, turns: Array<ToolCall[] | string>) => {
    gateway.turns.push(...turns);
    return (await http("POST", "/jarvis/jobs", owner, { objective })).body.job.id as string;
  };
  const view = async (id: string) => (await http("GET", `/jarvis/jobs/${id}`, owner)).body;
  return { app, hub, authRepo, commands, gateway, owner, http, enroll, pc: () => pc, ticket, open, connect, job, view, log, code };
}

describe("Companion WebSocket (D3)", () => {
  it("authenticates with a single-use ticket in the first message; reuse, expiry, garbage and other versions are refused", async () => {
    const t = await harness();
    try {
      const issued = await t.ticket();
      expect(issued.body).toMatchObject({ expiresInSeconds: 30, protocol: 1 });
      const ticket = issued.body.ticket as string;
      const a = await t.open();
      expect(await a.auth(ticket)).toMatchObject({ type: "ready", heartbeatSeconds: 15 });
      const b = await t.open();
      b.send({ v: 1, type: "auth", ticket });
      expect(await b.closed()).toEqual({ code: Close.unauthenticated, reason: "Invalid or expired ticket." }); // reused

      const old = t.hub.issueTicket(t.pc().rowId, "u", Date.now() - 31_000);
      const c = await t.open();
      c.send({ v: 1, type: "auth", ticket: old });
      expect((await c.closed()).code).toBe(Close.unauthenticated); // expired

      const d = await t.open();
      d.send({ v: 1, type: "auth", ticket: "x".repeat(40) });
      expect((await d.closed()).code).toBe(Close.unauthenticated); // never issued

      const e = await t.open();
      e.send({ v: 2, type: "auth", ticket: (await t.ticket()).body.ticket });
      expect((await e.closed()).code).toBe(Close.unsupported); // the PC falls back to polling

      const f = await t.open();
      f.send("not json");
      expect((await f.closed()).code).toBe(Close.badMessage);

      // the owner's session can not get a companion ticket, a companion can not get the owner's
      expect((await t.http("POST", "/jarvis/companion/ws-ticket", t.owner)).status).toBe(403);
      expect((await t.http("POST", "/ws/ticket", t.pc().headers)).status).toBe(403);
      expect(a.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      await t.app.close();
    }
  });

  it("a ticket only ever authenticates its own PC; a second connection of the same PC replaces the first", async () => {
    const t = await harness();
    try {
      const other = await t.enroll("other-pc-0002", 1);
      const mine = (await t.ticket()).body.ticket as string;
      const theirs = (await t.ticket(other.headers)).body.ticket as string;
      const a = await t.open();
      expect(await a.auth(theirs, other)).toMatchObject({ type: "ready", deviceId: other.rowId });
      const b = await t.open();
      expect(await b.auth(mine)).toMatchObject({ type: "ready", deviceId: t.pc().rowId });
      const c = await t.open();
      expect(await c.auth((await t.ticket()).body.ticket)).toMatchObject({ type: "ready" });
      expect((await b.closed()).code).toBe(Close.replaced);
      expect(a.ws.readyState).toBe(WebSocket.OPEN);
    } finally {
      await t.app.close();
    }
  });

  it("revocation, expiry and both switches refuse tickets and close a live connection", async () => {
    const t = await harness();
    try {
      let c = await t.connect();
      await t.http("PUT", "/jarvis/companion/switch", t.owner, { disabled: true });
      expect(await c.closed()).toEqual({ code: Close.notAllowed, reason: "COMPANION_PAUSED" });
      expect((await t.ticket()).body).toMatchObject({ error: { code: "COMPANION_PAUSED" } });
      await t.http("PUT", "/jarvis/companion/switch", t.owner, { disabled: false });

      c = await t.connect();
      const device = (t.authRepo as unknown as { devices: Array<{ id: string; tokenExpiresAt: Date }> }).devices.find((d) => d.id === t.pc().rowId)!;
      device.tokenExpiresAt = new Date(Date.now() - 1);
      await t.hub.tickAll(); // the 5 s check
      expect(await c.closed()).toEqual({ code: Close.notAllowed, reason: "DEVICE_TOKEN_EXPIRED" });
      expect((await t.ticket()).status).toBe(401);
      device.tokenExpiresAt = new Date(Date.now() + 86_400_000);

      c = await t.connect();
      expect((await t.http("DELETE", `/security/devices/${t.pc().rowId}`, t.owner)).status).toBe(200);
      expect(await c.closed()).toEqual({ code: Close.notAllowed, reason: "COMPANION_REVOKED" }); // at once, not at the next tick
      expect((await t.ticket()).status).toBe(401);
    } finally {
      await t.app.close();
    }
    const off = await harness({ JARVIS_COMPANION_ENABLED: "false" });
    try {
      expect((await off.http("POST", "/jarvis/companion/ws-ticket", {})).body).toMatchObject({ error: { code: "COMPANION_DISABLED" } });
      const c = await off.open();
      c.send({ v: 1, type: "auth", ticket: "y".repeat(40) });
      expect((await c.closed()).code).toBe(Close.unauthenticated);
    } finally {
      await off.app.close();
    }
  });

  it("delivers through the shared queue: announce, pull, ack, start, result; the Job completes", async () => {
    const t = await harness();
    try {
      const c = await t.connect();
      const id = await t.job("Disk?", [[call("pc_disk_usage")], "Plenty."]);
      await t.hub.tickAll();
      expect(await c.expect("commands_available")).toMatchObject({ v: 1 });
      const polled = await c.ask({ type: "poll" });
      const cmd = polled.data.commands[0];
      expect(cmd).toMatchObject({ jobId: id, kind: "pc_disk_usage", attempt: 1, state: "leased" });
      expect(cmd.key).toBe(`${id}:0`);
      const acked = await c.ask({ type: "ack", commandId: cmd.id, attempt: 1 });
      expect(acked, JSON.stringify(acked)).toMatchObject({ ok: true, data: { state: "acknowledged" } });
      expect(t.commands.rows[0]!.state).toBe("acknowledged"); // durable state, not socket state
      expect((await c.ask({ type: "start", commandId: cmd.id, attempt: 1 })).data.state).toBe("executing");
      expect((await c.ask({ type: "progress", commandId: cmd.id, attempt: 1 })).ok).toBe(true);
      expect((await c.ask({ type: "result", commandId: cmd.id, ok: true, result: { drives: [] } })).data.state).toBe("succeeded");
      expect((await c.ask({ type: "result", commandId: cmd.id, ok: false, error: "x" })).error).toMatchObject({ status: 409 }); // once per key
      expect((await t.view(id)).job.state).toBe("COMPLETED");
    } finally {
      await t.app.close();
    }
  });

  it("socket and HTTPS polling share one lease: a command is never handed out twice", async () => {
    const t = await harness();
    try {
      const c = await t.connect();
      for (let i = 0; i < 5; i++) await t.job(`Disk ${i}?`, [[call("pc_disk_usage")]]);
      const [ws, http] = await Promise.all([c.ask({ type: "poll" }), t.http("POST", "/jarvis/companion/commands/poll", t.pc().headers)]);
      const ids = [...ws.data.commands, ...http.body.commands].map((x: { id: string }) => x.id);
      expect(ids).toHaveLength(5);
      expect(new Set(ids).size).toBe(5);
      // a duplicate "commands available" changes nothing: there is nothing left to lease
      expect((await c.ask({ type: "poll" })).data.commands).toEqual([]);
    } finally {
      await t.app.close();
    }
  });

  it("emergency stop over the socket cancels the owner's Jobs and nothing new starts", async () => {
    const t = await harness();
    try {
      const c = await t.connect();
      const id = await t.job("Open notepad", [[call("pc_open_app", { app: "notepad" })]]);
      const step = (await t.view(id)).steps[0];
      await t.http("POST", `/jarvis/jobs/${id}/approve`, t.owner, { stepId: step.id, approve: true, inputDigest: step.inputDigest });
      const cmd = (await c.ask({ type: "poll" })).data.commands[0];
      await c.ask({ type: "ack", commandId: cmd.id, attempt: cmd.attempt });
      expect((await c.ask({ type: "emergency_stop" })).data).toEqual({ cancelled: 1 });
      expect((await c.ask({ type: "start", commandId: cmd.id, attempt: cmd.attempt })).error).toMatchObject({ code: "COMMAND_CANCELLED" });
      expect((await t.view(id)).job.state).toBe("CANCELLED");
    } finally {
      await t.app.close();
    }
  });

  it("a start whose reply was lost is refused on retry after an emergency stop over HTTPS; the journal settles it", async () => {
    const t = await harness();
    try {
      const c = await t.connect();
      const id = await t.job("Disk?", [[call("pc_disk_usage")]]);
      const cmd = (await c.ask({ type: "poll" })).data.commands[0];
      await c.ask({ type: "ack", commandId: cmd.id, attempt: 1 });
      expect((await c.ask({ type: "start", commandId: cmd.id, attempt: 1 })).data.state).toBe("executing"); // the PC never saw this reply
      expect((await t.http("POST", "/jarvis/companion/stop", t.pc().headers)).body).toEqual({ cancelled: 1 }); // the polling-fallback stop
      expect((await c.ask({ type: "start", commandId: cmd.id, attempt: 1 })).error).toMatchObject({ code: "COMMAND_CANCELLED" });
      const settled = await c.ask({ type: "reconcile", commandId: cmd.id, attempt: 1, journal: "received", ok: false });
      expect(settled.data.state).toBe("failed");
      expect((await t.view(id)).job.state).toBe("CANCELLED");
      expect((await t.http("POST", "/jarvis/companion/stop", t.owner)).status).toBe(403); // the owner uses /jarvis/stop
    } finally {
      await t.app.close();
    }
  });

  it("the socket needs the machine-key proof over its own nonce", async () => {
    const t = await harness();
    try {
      const stranger = newMachineKey(); // a stolen token and ticket, signed with the wrong key
      const c = await t.open();
      c.send({ v: 1, type: "auth", ticket: (await t.ticket()).body.ticket });
      const { nonce } = await c.expect("challenge");
      c.send({ v: 1, type: "proof", signature: wsProof(stranger.privateKey, t.pc().rowId, nonce) });
      expect(await c.closed()).toEqual({ code: Close.unauthenticated, reason: "SIGNATURE_INVALID" });
    } finally {
      await t.app.close();
    }
    const u = await harness();
    try {
      const c = await u.open();
      c.send({ v: 1, type: "auth", ticket: (await u.ticket()).body.ticket });
      const challenge = await c.next();
      expect(challenge).toMatchObject({ type: "challenge" });
      c.send({ v: 1, type: "proof", signature: wsProof(u.pc().key, u.pc().rowId, "some-other-nonce") });
      expect(await c.closed()).toEqual({ code: Close.unauthenticated, reason: "SIGNATURE_INVALID" });
      const d = await u.open();
      d.send({ v: 1, type: "auth", ticket: (await u.ticket()).body.ticket });
      await d.next();
      d.send({ v: 1, type: "heartbeat" });
      expect(await d.closed()).toEqual({ code: Close.unauthenticated, reason: "SIGNATURE_REQUIRED" });
    } finally {
      await u.app.close();
    }
  });

  it("rejects malformed, unknown, binary and oversized messages by closing", async () => {
    const t = await harness();
    try {
      let c = await t.connect();
      expect((await c.ask({ type: "start", commandId: "not-a-uuid", attempt: 1 })).error).toMatchObject({ code: "BAD_MESSAGE" });
      expect((await c.closed()).code).toBe(Close.badMessage);
      c = await t.connect();
      c.send({ v: 1, type: "run_shell", command: "whoami" });
      expect((await c.closed()).code).toBe(Close.badMessage);
      c = await t.connect();
      c.send({ v: 1, type: "heartbeat", extra: true });
      expect((await c.closed()).code).toBe(Close.badMessage);
      c = await t.connect();
      c.ws.send(new Uint8Array([1, 2, 3]));
      expect((await c.closed()).code).toBe(Close.badMessage);
      c = await t.connect();
      c.send({ v: 1, type: "heartbeat", pad: "x".repeat(20_000) });
      expect((await c.closed()).code).toBe(1009); // over maxPayload: the socket library refuses it
      c = await t.connect();
      for (let i = 0; i < 45; i++) c.send({ v: 1, type: "heartbeat" });
      expect((await c.closed()).code).toBe(Close.tooMany);
    } finally {
      await t.app.close();
    }
  });

  it("no ticket or credential ever reaches the log, also on failed attempts", async () => {
    const t = await harness();
    try {
      const ticket = (await t.ticket()).body.ticket as string;
      const c = await t.open();
      await c.auth(ticket);
      const reused = await t.open();
      reused.send({ v: 1, type: "auth", ticket });
      await reused.closed();
      await t.http("POST", "/jarvis/companion/ws-ticket", { authorization: `Bearer ${t.pc().token}`, "x-nexus-device-id": "wrong-machine" });
      expect(t.log.length).toBeGreaterThan(5); // the debug log really was captured
      const all = t.log.join("\n");
      expect(all).not.toContain(ticket);
      expect(all).not.toContain(t.pc().token);
      expect(all).not.toContain(t.pc().token.slice(7, 30));
      expect(all).toContain("/api/v1/jarvis/companion/ws");
    } finally {
      await t.app.close();
    }
  });
});
