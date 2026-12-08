import { Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { decryptSecret } from "../../crypto/encryption.js";
import { LoginGuard, type TotpReplayGuard } from "../../crypto/login-guard.js";
import { generateOpaqueToken, hashToken } from "../../crypto/tokens.js";
import { matchTotpStep } from "../../crypto/totp.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import { PICKUP_MS, type CommandRecord, type DeviceCommandStore } from "./device-commands.js";
import { resolveUncertain, TERMINAL_STATES, type JobRepository } from "./jobs.js";
import type { ToolRegistry } from "./tools.js";

export const COMPANION_TOKEN_DAYS = 30;
export const COMPANION_ROTATE_DAYS = 7;
export const COMPANION_GRACE_MS = 5 * 60_000;
const DAY = 86_400_000;

/**
 * The desktop companion's own credential (companion:desktop): enrolled with a fresh 2FA code, bound to one machine,
 * expiring after 30 days, rotated in the last 7, revocable on its own in the Security Center.
 * It is never the owner's client:full session, and no other route accepts it.
 */
export function registerCompanionRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; totpReplayGuard: TotpReplayGuard; now?: () => Date }
): void {
  const now = deps.now ?? (() => new Date());
  const requireClient = requireScopes(deps.config, deps.authRepo, ["client:full"]);
  const requireCompanion = requireScopes(deps.config, deps.authRepo, ["companion:desktop"]);
  // wrong codes lock enrolment the same way they lock 2FA sign-in, so a stolen session can not guess its way in
  const guard = new LoginGuard();
  // kill switch without a deploy: JARVIS_COMPANION_ENABLED=false answers 503 before any credential is looked at
  const enabled = async () => {
    if (!deps.config.JARVIS_COMPANION_ENABLED) throw new AppHttpError(503, "COMPANION_DISABLED", "The desktop companion is turned off on this server.");
  };
  const issue = () => {
    const token = `nx_dev_${generateOpaqueToken(32)}`;
    return { token, tokenHash: hashToken(token), expiresAt: new Date(now().getTime() + COMPANION_TOKEN_DAYS * DAY) };
  };

  app.post(
    "/api/v1/jarvis/companion/enroll",
    {
      preHandler: [enabled, requireClient],
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: {
        body: Type.Object(
          { code: Type.String({ minLength: 6, maxLength: 10 }), deviceId: Type.String({ minLength: 8, maxLength: 200 }), name: Type.String({ minLength: 1, maxLength: 100 }) },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const userId = request.auth!.userId;
      const body = request.body as { code: string; deviceId: string; name: string };
      const key = "enroll:" + userId;
      const wait = guard.retryAfterSeconds(key);
      if (wait > 0) throw new AppHttpError(429, "ACCOUNT_LOCKED", `Too many failed attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`);
      const user = await deps.authRepo.findUserById(userId);
      if (!user?.totpEnabled) throw new AppHttpError(403, "TOTP_REQUIRED", "Turn on 2FA first: enrolling the companion needs a fresh 2FA code.");
      const step = matchTotpStep(decryptSecret(user.totpSecretEnc, deps.config.NEXUS_ENCRYPTION_KEY), body.code);
      if (step === null || !deps.totpReplayGuard.accept(userId, step)) {
        guard.recordFailure(key);
        await deps.authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "companion_enroll_failed", ipAddress: request.ip });
        throw new AppHttpError(401, "INVALID_TOTP_CODE", "Invalid or already used 2FA code.");
      }
      guard.reset(key);
      // one companion credential per machine: enrolling again replaces the old one
      for (const d of await deps.authRepo.listDevicesByUser(userId)) {
        if (d.platform === "windows_companion" && d.deviceFingerprint === body.deviceId && d.revokedAt === null) await deps.authRepo.revokeDevice(d.id, userId, now());
      }
      const t = issue();
      const device = await deps.authRepo.createDevice({
        userId, name: body.name, platform: "windows_companion", deviceFingerprint: body.deviceId, tokenHash: t.tokenHash, scopes: ["companion:desktop"], tokenExpiresAt: t.expiresAt
      });
      await deps.authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: "companion_enrolled", ipAddress: request.ip, metadata: { deviceId: device.id, name: body.name } });
      reply.code(201);
      // the only time the token is shown; the app keeps it with DPAPI
      return { token: t.token, deviceId: device.id, expiresAt: t.expiresAt.toISOString() };
    }
  );

  app.post("/api/v1/jarvis/companion/rotate", { preHandler: [enabled, requireCompanion] }, async (request) => {
    const auth = request.auth!;
    const device = (await deps.authRepo.findDeviceById(auth.deviceId))!;
    const presented = hashToken((request.headers.authorization ?? "").slice("Bearer ".length).trim());
    if (presented !== device.tokenHash) throw new AppHttpError(409, "COMPANION_TOKEN_SUPERSEDED", "This token was already rotated; use the new one.");
    const left = (device.tokenExpiresAt?.getTime() ?? 0) - now().getTime();
    if (left > COMPANION_ROTATE_DAYS * DAY) throw new AppHttpError(409, "COMPANION_ROTATE_TOO_EARLY", `Rotation opens ${COMPANION_ROTATE_DAYS} days before expiry.`);
    const t = issue();
    // conditional on the presented token: two rotations racing can not both win
    const rotated = await deps.authRepo.rotateDeviceToken(device.id, { presentedHash: presented, tokenHash: t.tokenHash, tokenExpiresAt: t.expiresAt, previousValidUntil: new Date(now().getTime() + COMPANION_GRACE_MS) });
    if (!rotated) throw new AppHttpError(409, "COMPANION_TOKEN_SUPERSEDED", "This token was already rotated; use the new one.");
    await deps.authRepo.appendSecurityEvent({ actorType: "device", actorId: device.id, eventType: "companion_rotated", ipAddress: request.ip });
    return { token: t.token, expiresAt: t.expiresAt.toISOString() };
  });

  // heartbeat: who the server thinks this is, and when to rotate
  app.get("/api/v1/jarvis/companion/status", { preHandler: [enabled, requireCompanion] }, async (request) => {
    const device = (await deps.authRepo.findDeviceById(request.auth!.deviceId))!;
    const expires = device.tokenExpiresAt!;
    return { deviceId: device.id, name: device.name, expiresAt: expires.toISOString(), rotateFrom: new Date(expires.getTime() - COMPANION_ROTATE_DAYS * DAY).toISOString() };
  });
}

const CommandParams = Type.Object({ id: Type.String({ format: "uuid" }) });
const Outcome = { ok: Type.Boolean(), result: Type.Optional(Type.Unknown()), error: Type.Optional(Type.String({ maxLength: 1000 })) };

/**
 * The PC's side of the D2 command state machine. Every route only moves the command row (conditionally) and
 * enqueues the Job; the runner writes the step. Cancel and emergency stop refuse to start; they do not interrupt.
 */
export function registerCompanionCommandRoutes(
  app: FastifyInstance,
  deps: { config: AppConfig; authRepo: AuthRepository; commands: DeviceCommandStore; jobs: JobRepository; tools: ToolRegistry; enqueue: (jobId: string) => Promise<void> }
): void {
  const requireCompanion = requireScopes(deps.config, deps.authRepo, ["companion:desktop"]);
  const enabled = async () => {
    if (!deps.config.JARVIS_COMPANION_ENABLED) throw new AppHttpError(503, "COMPANION_DISABLED", "The desktop companion is turned off on this server.");
  };
  const pre = { preHandler: [enabled, requireCompanion] };
  const own = async (request: FastifyRequest) => {
    const cmd = await deps.commands.get((request.params as { id: string }).id, request.auth!.deviceId);
    if (!cmd) throw new AppHttpError(404, "COMMAND_NOT_FOUND", "No such command for this PC.");
    return cmd;
  };
  const conflict = (cmd: CommandRecord) => new AppHttpError(409, "COMMAND_STATE", `The command is ${cmd.state}.`);
  const view = (c: CommandRecord) => ({ id: c.id, key: c.key, kind: c.kind, input: c.input, state: c.state, leaseExpiresAt: c.leaseExpiresAt?.toISOString() ?? null });

  /** A reported outcome: once per key; a repeat of the same outcome is fine, a different one is refused. */
  const settle = async (cmd: CommandRecord, body: { ok: boolean; result?: unknown; error?: string }) => {
    const to = body.ok ? "succeeded" : "failed";
    const done = await deps.commands.transition(cmd.id, ["executing", "uncertain"], { state: to, result: body.result ?? null, error: body.ok ? null : (body.error ?? "Failed on the PC.") });
    if (!done) {
      const now = (await deps.commands.get(cmd.id, cmd.deviceId))!;
      if (now.state === to) return view(now);
      throw conflict(now);
    }
    if (cmd.state === "uncertain") await settleUncertainStep(done, body);
    await deps.enqueue(cmd.jobId);
    return view(done);
  };

  // the outcome arrived after the step was marked uncertain: settle it with the PC's evidence, unless the owner already did
  const settleUncertainStep = async (cmd: CommandRecord, body: { ok: boolean; result?: unknown }) => {
    const step = (await deps.jobs.listSteps(cmd.jobId)).find((s) => s.id === cmd.stepId);
    if (step?.status === "dispatched") return; // the runner has not marked it uncertain yet; it reads the command itself
    if (step?.status !== "uncertain") {
      await deps.jobs.audit({ userId: cmd.userId, jobId: cmd.jobId, stepId: cmd.stepId, toolId: cmd.kind, event: "device_result_after_owner", detail: { ok: body.ok, ownerSaid: step?.status ?? null } });
      return;
    }
    const tool = deps.tools.get(cmd.kind);
    const check = body.ok && tool?.verify ? await tool.verify(cmd.userId, step.input, body.result).catch(() => null) : null;
    if (body.ok && !check?.ok) return; // no confirmation: the owner still decides
    await resolveUncertain(deps.jobs, {
      userId: cmd.userId, jobId: cmd.jobId, stepId: cmd.stepId, happened: body.ok, now: new Date(),
      note: body.ok ? `The PC reported afterwards. ${check!.evidence}` : "The PC reported afterwards: it failed.", result: body.result
    });
  };

  app.post("/api/v1/jarvis/companion/commands/poll", pre, async (request) => ({
    commands: (await deps.commands.lease(request.auth!.deviceId, new Date(), 5)).map(view)
  }));

  app.post("/api/v1/jarvis/companion/commands/:id/ack", { ...pre, schema: { params: CommandParams } }, async (request) => {
    const cmd = await own(request);
    const done = await deps.commands.transition(cmd.id, ["leased"], { state: "acknowledged" }, new Date());
    if (done || cmd.state === "acknowledged") return view(done ?? cmd);
    throw conflict(cmd);
  });

  app.post("/api/v1/jarvis/companion/commands/:id/start", { ...pre, schema: { params: CommandParams } }, async (request) => {
    const cmd = await own(request);
    if (cmd.state === "executing") return view(cmd); // a repeated start: the PC's journal keeps it to one run
    const job = await deps.jobs.getJob(cmd.jobId);
    if (!job || job.cancelRequested || TERMINAL_STATES.has(job.state)) {
      await deps.commands.transition(cmd.id, ["leased", "acknowledged"], { state: "cancelled", error: "Cancelled by the owner before it started." });
      await deps.enqueue(cmd.jobId);
      throw new AppHttpError(409, "COMMAND_CANCELLED", "The Job was cancelled; do not start.");
    }
    const timeout = deps.tools.get(cmd.kind)?.timeoutMs ?? 15_000;
    const now = new Date();
    const done = await deps.commands.transition(cmd.id, ["acknowledged"], { state: "executing", leaseExpiresAt: new Date(now.getTime() + timeout + 30_000) }, now);
    if (!done) throw conflict((await deps.commands.get(cmd.id, cmd.deviceId))!);
    return view(done);
  });

  app.post("/api/v1/jarvis/companion/commands/:id/result", { ...pre, schema: { params: CommandParams, body: Type.Object(Outcome) } }, async (request) =>
    settle(await own(request), request.body as { ok: boolean; result?: unknown; error?: string })
  );

  // the PC will not run it: control switched off, an unknown kind, or an app outside its own allowlist
  app.post(
    "/api/v1/jarvis/companion/commands/:id/decline",
    { ...pre, schema: { params: CommandParams, body: Type.Object({ reason: Type.String({ minLength: 1, maxLength: 300 }) }) } },
    async (request) => {
      const cmd = await own(request);
      const done = await deps.commands.transition(cmd.id, ["leased", "acknowledged"], { state: "declined", error: (request.body as { reason: string }).reason });
      if (!done) {
        if (cmd.state === "declined") return view(cmd);
        throw conflict(cmd);
      }
      await deps.enqueue(cmd.jobId);
      return view(done);
    }
  );

  /**
   * After a PC restart, for every journal entry it has not finished reporting. The journal is the evidence:
   * finished = that outcome; received or refused = it never started; started without an outcome, or no entry = unknown.
   */
  app.post(
    "/api/v1/jarvis/companion/commands/:id/reconcile",
    { ...pre, schema: { params: CommandParams, body: Type.Object({ journal: Type.Union([Type.Literal("none"), Type.Literal("received"), Type.Literal("refused"), Type.Literal("started"), Type.Literal("finished")]), ...Outcome }) } },
    async (request) => {
      const cmd = await own(request);
      const body = request.body as { journal: string; ok: boolean; result?: unknown; error?: string };
      if (body.journal === "finished") return settle(cmd, body);
      let done: CommandRecord | null = null;
      if (cmd.state === "leased" || cmd.state === "acknowledged") {
        // the server never said start, so nothing ran: deliver it again, with a fresh pickup window
        done = await deps.commands.transition(cmd.id, ["leased", "acknowledged"], { state: "pending", leaseExpiresAt: null, expiresAt: new Date(Date.now() + PICKUP_MS) });
      } else if (body.journal === "received" || body.journal === "refused") {
        // told to start, but the journal shows it never did: it did not happen; never delivered again after this
        done = await deps.commands.transition(cmd.id, ["executing", "uncertain"], { state: "failed", error: "The PC's journal shows it never started." });
        if (done && cmd.state === "uncertain") await settleUncertainStep(done, { ok: false });
      } else {
        done = await deps.commands.transition(cmd.id, ["executing"], { state: "uncertain", error: "The PC restarted during the action; it may or may not have happened." });
      }
      if (done) await deps.enqueue(cmd.jobId);
      return view(done ?? (await deps.commands.get(cmd.id, cmd.deviceId))!);
    }
  );
}
