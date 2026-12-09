import { Type } from "@sinclair/typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppConfig } from "../../config/env.js";
import { registerScreenshotRoute, type ScreenshotDeps } from "./screenshot.js";
import { decryptSecret } from "../../crypto/encryption.js";
import { LoginGuard, type TotpReplayGuard } from "../../crypto/login-guard.js";
import { generateOpaqueToken, hashToken } from "../../crypto/tokens.js";
import { matchTotpStep } from "../../crypto/totp.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import { parsePublicKey } from "./machine-key.js";
import type { CompanionCommandService, JournalState, Outcome } from "./companion-service.js";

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
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    totpReplayGuard: TotpReplayGuard;
    now?: () => Date;
    onSwitch?: (userId: string, disabled: boolean) => void;
    onRevoke?: (deviceId: string) => void;
  }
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
          {
            code: Type.String({ minLength: 6, maxLength: 10 }), deviceId: Type.String({ minLength: 8, maxLength: 200 }), name: Type.String({ minLength: 1, maxLength: 100 }),
            // the PC's machine key (SPKI, base64): required, there is no unsigned companion
            publicKey: Type.String({ minLength: 80, maxLength: 300 })
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const userId = request.auth!.userId;
      const body = request.body as { code: string; deviceId: string; name: string; publicKey: string };
      parsePublicKey(body.publicKey); // a bad key fails before the 2FA code is spent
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
        if (d.platform === "windows_companion" && d.deviceFingerprint === body.deviceId && d.revokedAt === null) {
          await deps.authRepo.revokeDevice(d.id, userId, now());
          deps.onRevoke?.(d.id);
        }
      }
      const t = issue();
      const device = await deps.authRepo.createDevice({
        userId, name: body.name, platform: "windows_companion", deviceFingerprint: body.deviceId, tokenHash: t.tokenHash, scopes: ["companion:desktop"], tokenExpiresAt: t.expiresAt, publicKey: body.publicKey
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

  // the owner's runtime kill switch for every companion (no redeploy); stored in Postgres, so it survives restarts
  app.get("/api/v1/jarvis/companion/switch", { preHandler: requireClient }, async (request) => ({
    disabled: (await deps.authRepo.findUserById(request.auth!.userId))?.companionDisabled ?? false,
    serverEnabled: deps.config.JARVIS_COMPANION_ENABLED
  }));
  app.put(
    "/api/v1/jarvis/companion/switch",
    { preHandler: requireClient, schema: { body: Type.Object({ disabled: Type.Boolean() }, { additionalProperties: false }) } },
    async (request) => {
      const userId = request.auth!.userId;
      const disabled = (request.body as { disabled: boolean }).disabled;
      await deps.authRepo.setCompanionDisabled(userId, disabled);
      await deps.authRepo.appendSecurityEvent({ actorType: "user", actorId: userId, eventType: disabled ? "companion_switched_off" : "companion_switched_on", ipAddress: request.ip });
      deps.onSwitch?.(userId, disabled);
      return { disabled };
    }
  );

  // heartbeat: who the server thinks this is, and when to rotate
  app.get("/api/v1/jarvis/companion/status", { preHandler: [enabled, requireCompanion] }, async (request) => {
    const device = (await deps.authRepo.findDeviceById(request.auth!.deviceId))!;
    const expires = device.tokenExpiresAt!;
    return { deviceId: device.id, name: device.name, expiresAt: expires.toISOString(), rotateFrom: new Date(expires.getTime() - COMPANION_ROTATE_DAYS * DAY).toISOString() };
  });
}

const CommandParams = Type.Object({ id: Type.String({ format: "uuid" }) });
export const OutcomeFields = { ok: Type.Boolean(), result: Type.Optional(Type.Unknown()), error: Type.Optional(Type.String({ maxLength: 1000 })) };
export const AttemptField = Type.Integer({ minimum: 1, maximum: 1000 });
const Attempt = Type.Object({ attempt: AttemptField });
export const JournalField = Type.Union([Type.Literal("none"), Type.Literal("received"), Type.Literal("refused"), Type.Literal("started"), Type.Literal("finished")]);

/** HTTPS transport for the PC's commands (the polling fallback); the WebSocket calls the same service. */
export function registerCompanionCommandRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    service: CompanionCommandService;
    gate: (deviceId: string) => Promise<void>;
    /** D4: screenshot upload and analysis; without it the PC's upload route does not exist */
    screenshot?: Omit<ScreenshotDeps, "service">;
  }
): void {
  const requireCompanion = requireScopes(deps.config, deps.authRepo, ["companion:desktop"]);
  const enabled = async () => {
    if (!deps.config.JARVIS_COMPANION_ENABLED) throw new AppHttpError(503, "COMPANION_DISABLED", "The desktop companion is turned off on this server.");
  };
  const pre = { preHandler: [enabled, requireCompanion] };
  // delivery and start also need the live gate (revoked, expired, owner's switch); reports of what already ran do not
  const gated = { preHandler: [enabled, requireCompanion, async (r: FastifyRequest) => deps.gate(r.auth!.deviceId)] };
  const svc = deps.service;
  const ids = (r: FastifyRequest) => [r.auth!.deviceId, (r.params as { id: string }).id] as const;

  // D6: the PC ended a control session for a reason only it can see; reported even after the link came back
  app.post(
    "/api/v1/jarvis/companion/input-sessions/:id/end",
    { ...pre, schema: { params: CommandParams, body: Type.Object({ reason: Type.String({ minLength: 1, maxLength: 40 }), error: Type.Optional(Type.String({ maxLength: 300 })) }, { additionalProperties: false }) } },
    async (r) => {
      const b = r.body as { reason: string; error?: string };
      return svc.endSession(r.auth!.deviceId, (r.params as { id: string }).id, b.reason, b.error ? { error: b.error } : {});
    }
  );

  // emergency stop from the PC (tray item, Ctrl+Alt+End) while it is on polling; the socket has the same message
  app.post("/api/v1/jarvis/companion/stop", pre, async (r) => ({ cancelled: await svc.emergencyStop(r.auth!.userId) }));
  app.post("/api/v1/jarvis/companion/commands/poll", gated, async (r) => ({ commands: await svc.poll(r.auth!.deviceId) }));
  app.post("/api/v1/jarvis/companion/commands/:id/ack", { ...gated, schema: { params: CommandParams, body: Attempt } }, async (r) => svc.ack(...ids(r), (r.body as { attempt: number }).attempt));
  app.post("/api/v1/jarvis/companion/commands/:id/start", { ...gated, schema: { params: CommandParams, body: Attempt } }, async (r) => svc.start(...ids(r), (r.body as { attempt: number }).attempt));
  app.post("/api/v1/jarvis/companion/commands/:id/result", { ...pre, schema: { params: CommandParams, body: Type.Object(OutcomeFields) } }, async (r) =>
    svc.result(...ids(r), r.body as Outcome)
  );
  app.post(
    "/api/v1/jarvis/companion/commands/:id/decline",
    { ...pre, schema: { params: CommandParams, body: Type.Object({ attempt: AttemptField, reason: Type.String({ minLength: 1, maxLength: 300 }) }) } },
    async (r) => svc.decline(...ids(r), (r.body as { attempt: number }).attempt, (r.body as { reason: string }).reason)
  );
  // the screenshot of a running pc_screenshot command (HTTPS only: far over the socket's message size); gated like a start
  if (deps.screenshot) registerScreenshotRoute(app, gated, { ...deps.screenshot, service: svc });
  app.post(
    "/api/v1/jarvis/companion/commands/:id/reconcile",
    { ...pre, schema: { params: CommandParams, body: Type.Object({ journal: JournalField, attempt: AttemptField, ...OutcomeFields }) } },
    async (r) => svc.reconcile(...ids(r), r.body as Outcome & { journal: JournalState; attempt: number })
  );
}
