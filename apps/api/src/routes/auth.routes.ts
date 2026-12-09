import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  AuthTokensResponse,
  DevicePlatform,
  LoginResponse,
  OwnerBootstrapResponse,
  TotpSetupResponse,
  UserProfile
} from "@nexus/shared-types";
import type { AppConfig } from "../config/env.js";
import { decryptSecret, encryptSecret } from "../crypto/encryption.js";
import { hashPassword, verifyPassword } from "../crypto/password.js";
import {
  generateOpaqueToken,
  hashToken,
  signAccessToken,
  signChallengeToken,
  verifyChallengeToken
} from "../crypto/tokens.js";
import { LoginGuard, TotpReplayGuard } from "../crypto/login-guard.js";
import { generateTotpSecret, matchTotpStep } from "../crypto/totp.js";
import { AppHttpError } from "../errors/http-error.js";
import { requireScopes } from "../plugins/auth.js";
import type { AuthRepository, UserRecord } from "../repositories/auth.repository.js";

const ACCESS_TTL_SECONDS = 900; // 15 minutes
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const CHALLENGE_TTL_SECONDS = 300; // 5 minutes

function assertNotLocked(guard: LoginGuard, key: string): void {
  const retryAfter = guard.retryAfterSeconds(key);
  if (retryAfter > 0) {
    throw new AppHttpError(
      429,
      "ACCOUNT_LOCKED",
      `Too many failed attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).`
    );
  }
}

const PlatformSchema = Type.Union([
  Type.Literal("windows_desktop"),
  Type.Literal("ios"),
  Type.Literal("windows_agent"),
  Type.Literal("xcc_agent")
]);

const BootstrapBodySchema = Type.Object({
  username: Type.String({ minLength: 2, maxLength: 64, pattern: "^[a-zA-Z0-9._-]+$" }),
  displayName: Type.String({ minLength: 1, maxLength: 100 }),
  password: Type.String({ minLength: 12, maxLength: 256 })
});

const LoginBodySchema = Type.Object({
  username: Type.String({ minLength: 1, maxLength: 64 }),
  password: Type.String({ minLength: 1, maxLength: 256 }),
  deviceName: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
  platform: Type.Optional(PlatformSchema),
  deviceFingerprint: Type.Optional(Type.String({ minLength: 1, maxLength: 200 }))
});

const TotpEnableBodySchema = Type.Object({
  code: Type.String({ minLength: 6, maxLength: 12 })
});

const TotpVerifyBodySchema = Type.Object({
  challengeToken: Type.String({ minLength: 10 }),
  code: Type.String({ minLength: 6, maxLength: 12 }),
  deviceName: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
  platform: Type.Optional(PlatformSchema),
  deviceFingerprint: Type.Optional(Type.String({ minLength: 1, maxLength: 200 }))
});

const RefreshBodySchema = Type.Object({
  refreshToken: Type.String({ minLength: 16 })
});

function toUserProfile(user: UserRecord): UserProfile {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    totpEnabled: user.totpEnabled,
    createdAt: user.createdAt.toISOString()
  };
}

async function issueInteractiveSession(params: {
  config: AppConfig;
  authRepo: AuthRepository;
  user: UserRecord;
  platform: DevicePlatform;
  deviceName: string;
  deviceFingerprint: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}): Promise<AuthTokensResponse> {
  const { config, authRepo, user, platform, deviceName, deviceFingerprint, ipAddress, userAgent } = params;

  let device = await authRepo.findReusableInteractiveDevice(
    user.id,
    platform,
    deviceFingerprint
  );
  if (!device) {
    device = await authRepo.createDevice({
      userId: user.id,
      name: deviceName,
      platform,
      deviceFingerprint,
      tokenHash: null,
      scopes: ["client:full"]
    });
  } else {
    await authRepo.touchDeviceLastSeen(device.id, new Date());
  }

  const rawRefreshToken = generateOpaqueToken(48);
  const refreshTokenHash = hashToken(rawRefreshToken);
  const session = await authRepo.createSession({
    userId: user.id,
    deviceId: device.id,
    familyId: randomUUID(),
    refreshTokenHash,
    ipAddress,
    userAgent,
    expiresAt: new Date(Date.now() + REFRESH_TTL_MS)
  });

  const accessToken = await signAccessToken(
    {
      userId: user.id,
      deviceId: device.id,
      sessionId: session.id,
      scopes: device.scopes
    },
    config.JWT_ACCESS_SECRET,
    ACCESS_TTL_SECONDS
  );

  return {
    accessToken,
    refreshToken: rawRefreshToken,
    expiresInSeconds: ACCESS_TTL_SECONDS,
    deviceId: device.id,
    sessionId: session.id,
    user: toUserProfile(user)
  };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  config: AppConfig,
  authRepo: AuthRepository,
  /** shared with companion enrollment, so a code used to sign in can not also enroll a machine */
  totpReplayGuard: TotpReplayGuard = new TotpReplayGuard()
): void {
  const requireClient = requireScopes(config, authRepo, ["client:full"]);
  const loginGuard = new LoginGuard();
  let dummyHash: Promise<string> | null = null;
  const dummyPasswordHash = (): Promise<string> =>
    (dummyHash ??= hashPassword(generateOpaqueToken(24)));

  app.post(
    "/api/v1/auth/bootstrap",
    {
      schema: {
        body: BootstrapBodySchema
      },
      config: {
        rateLimit: { max: 10, timeWindow: "1 minute" }
      }
    },
    async (request, reply): Promise<OwnerBootstrapResponse> => {
      const existingCount = await authRepo.countUsers();
      if (existingCount > 0) {
        throw new AppHttpError(409, "OWNER_ALREADY_EXISTS", "Owner account has already been initialized.");
      }

      const body = request.body as {
        username: string;
        displayName: string;
        password: string;
      };

      const passwordHash = await hashPassword(body.password);
      const totp = generateTotpSecret(body.username);
      const totpSecretEnc = encryptSecret(
        totp.secretBase32,
        config.NEXUS_ENCRYPTION_KEY,
        config.NEXUS_ENCRYPTION_KEY_VERSION
      );

      const user = await authRepo.createUser({
        username: body.username.toLowerCase(),
        displayName: body.displayName,
        passwordHash,
        totpSecretEnc,
        totpEnabled: false
      });

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: user.id,
        eventType: "owner_bootstrapped",
        ipAddress: request.ip,
        metadata: { username: user.username }
      });

      reply.code(201);
      return {
        user: toUserProfile(user),
        totp: {
          otpauthUri: totp.otpauthUri
        }
      };
    }
  );

  app.post(
    "/api/v1/auth/login",
    {
      schema: {
        body: LoginBodySchema
      },
      config: {
        rateLimit: { max: 10, timeWindow: "1 minute" }
      }
    },
    async (request): Promise<LoginResponse> => {
      const body = request.body as {
        username: string;
        password: string;
        deviceName?: string;
        platform?: DevicePlatform;
        deviceFingerprint?: string;
      };

      const loginKey = "login:" + body.username.toLowerCase();
      assertNotLocked(loginGuard, loginKey);

      const user = await authRepo.findUserByUsername(body.username.toLowerCase());
      // Unknown usernames still pay for one Argon2 verify, so response time does not reveal which names exist.
      const passwordValid = user
        ? await verifyPassword(user.passwordHash, body.password)
        : (await verifyPassword(await dummyPasswordHash(), body.password)) && false;

      if (!user || !passwordValid) {
        loginGuard.recordFailure(loginKey);
        await authRepo.appendSecurityEvent({
          actorType: "system",
          actorId: user?.id ?? null,
          eventType: "login_failed",
          ipAddress: request.ip,
          metadata: { username: body.username.toLowerCase() }
        });
        throw new AppHttpError(401, "INVALID_CREDENTIALS", "Invalid username or password.");
      }

      loginGuard.reset(loginKey);

      if (user.totpEnabled) {
        const challengeToken = await signChallengeToken(
          user.id,
          config.JWT_ACCESS_SECRET,
          CHALLENGE_TTL_SECONDS
        );
        await authRepo.appendSecurityEvent({
          actorType: "user",
          actorId: user.id,
          eventType: "login_password_verified_awaiting_2fa",
          ipAddress: request.ip
        });
        return {
          requires2fa: true,
          challengeToken,
          expiresInSeconds: CHALLENGE_TTL_SECONDS
        };
      }

      const tokens = await issueInteractiveSession({
        config,
        authRepo,
        user,
        platform: body.platform ?? "windows_desktop",
        deviceName: body.deviceName ?? "Interactive Client",
        deviceFingerprint: body.deviceFingerprint ?? null,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: user.id,
        eventType: "login_succeeded",
        ipAddress: request.ip,
        metadata: { deviceId: tokens.deviceId, sessionId: tokens.sessionId }
      });

      return {
        requires2fa: false,
        ...tokens
      };
    }
  );

  app.get("/api/v1/auth/2fa", { preHandler: requireClient }, async (request) => {
    const user = await authRepo.findUserById(request.auth!.userId);
    if (!user) throw new AppHttpError(404, "USER_NOT_FOUND", "User not found.");
    return { enabled: user.totpEnabled };
  });

  app.post(
    "/api/v1/auth/2fa/setup",
    { preHandler: requireClient },
    async (request): Promise<TotpSetupResponse> => {
      const auth = request.auth!;
      const user = await authRepo.findUserById(auth.userId);
      if (!user) {
        throw new AppHttpError(404, "USER_NOT_FOUND", "User not found.");
      }
      // a new secret would switch 2FA off: a stolen session must not be able to do that
      if (user.totpEnabled) {
        throw new AppHttpError(409, "TOTP_ALREADY_ENABLED", "2FA is already on.");
      }

      const totp = generateTotpSecret(user.username);
      const totpSecretEnc = encryptSecret(
        totp.secretBase32,
        config.NEXUS_ENCRYPTION_KEY,
        config.NEXUS_ENCRYPTION_KEY_VERSION
      );
      await authRepo.updateUserTotp(user.id, totpSecretEnc, false);

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: user.id,
        eventType: "totp_secret_rotated",
        ipAddress: request.ip
      });

      return {
        otpauthUri: totp.otpauthUri
      };
    }
  );

  app.post(
    "/api/v1/auth/2fa/enable",
    {
      preHandler: requireClient,
      schema: {
        body: TotpEnableBodySchema
      }
    },
    async (request): Promise<{ totpEnabled: boolean }> => {
      const auth = request.auth!;
      const body = request.body as { code: string };
      const user = await authRepo.findUserById(auth.userId);
      if (!user) {
        throw new AppHttpError(404, "USER_NOT_FOUND", "User not found.");
      }

      const secretBase32 = decryptSecret(user.totpSecretEnc, config.NEXUS_ENCRYPTION_KEY);
      const step = matchTotpStep(secretBase32, body.code);
      if (step === null || !totpReplayGuard.accept(user.id, step)) {
        throw new AppHttpError(401, "INVALID_TOTP_CODE", "Verification code is invalid.");
      }

      await authRepo.updateUserTotp(user.id, user.totpSecretEnc, true);
      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: user.id,
        eventType: "totp_enabled",
        ipAddress: request.ip
      });

      return { totpEnabled: true };
    }
  );

  app.post(
    "/api/v1/auth/2fa/verify",
    {
      schema: {
        body: TotpVerifyBodySchema
      },
      config: {
        rateLimit: { max: 10, timeWindow: "1 minute" }
      }
    },
    async (request): Promise<AuthTokensResponse> => {
      const body = request.body as {
        challengeToken: string;
        code: string;
        deviceName?: string;
        platform?: DevicePlatform;
        deviceFingerprint?: string;
      };

      let userId: string;
      try {
        userId = await verifyChallengeToken(body.challengeToken, config.JWT_ACCESS_SECRET);
      } catch {
        throw new AppHttpError(401, "INVALID_CHALLENGE_TOKEN", "2FA challenge token is invalid or expired.");
      }

      const twoFactorKey = "2fa:" + userId;
      assertNotLocked(loginGuard, twoFactorKey);

      const user = await authRepo.findUserById(userId);
      if (!user || !user.totpEnabled) {
        throw new AppHttpError(401, "INVALID_CHALLENGE_TOKEN", "2FA is not active for this account.");
      }

      const secretBase32 = decryptSecret(user.totpSecretEnc, config.NEXUS_ENCRYPTION_KEY);
      const step = matchTotpStep(secretBase32, body.code);
      // A code is accepted once: a replayed (already used) step fails like a wrong code.
      if (step === null || !totpReplayGuard.accept(user.id, step)) {
        loginGuard.recordFailure(twoFactorKey);
        await authRepo.appendSecurityEvent({
          actorType: "user",
          actorId: user.id,
          eventType: "login_2fa_failed",
          ipAddress: request.ip
        });
        throw new AppHttpError(401, "INVALID_TOTP_CODE", "Invalid 2FA verification code.");
      }

      loginGuard.reset(twoFactorKey);

      const tokens = await issueInteractiveSession({
        config,
        authRepo,
        user,
        platform: body.platform ?? "windows_desktop",
        deviceName: body.deviceName ?? "Interactive Client",
        deviceFingerprint: body.deviceFingerprint ?? null,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null
      });

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: user.id,
        eventType: "login_succeeded_2fa",
        ipAddress: request.ip,
        metadata: { deviceId: tokens.deviceId, sessionId: tokens.sessionId }
      });

      return tokens;
    }
  );

  app.post(
    "/api/v1/auth/refresh",
    {
      schema: {
        body: RefreshBodySchema
      },
      config: {
        rateLimit: { max: 30, timeWindow: "1 minute" }
      }
    },
    async (request): Promise<AuthTokensResponse> => {
      const body = request.body as { refreshToken: string };
      const now = new Date();
      const refreshHash = hashToken(body.refreshToken);
      const existing = await authRepo.findSessionByRefreshHash(refreshHash);

      if (!existing) {
        throw new AppHttpError(401, "INVALID_REFRESH_TOKEN", "Refresh token is invalid.");
      }

      if (existing.rotatedAt !== null) {
        // Reuse of a previously rotated token signals theft; revoke the entire family.
        await authRepo.revokeSessionFamily(existing.familyId, now);
        await authRepo.appendSecurityEvent({
          actorType: "system",
          actorId: existing.userId,
          eventType: "refresh_token_reuse_detected",
          ipAddress: request.ip,
          metadata: { familyId: existing.familyId, sessionId: existing.id }
        });
        throw new AppHttpError(
          401,
          "REFRESH_TOKEN_REUSE",
          "Refresh token reuse detected. Session family has been revoked."
        );
      }

      if (existing.revokedAt !== null || existing.expiresAt.getTime() <= now.getTime()) {
        throw new AppHttpError(401, "SESSION_EXPIRED", "Session is revoked or expired.");
      }

      const device = await authRepo.findDeviceById(existing.deviceId);
      const user = await authRepo.findUserById(existing.userId);
      if (!device || device.revokedAt !== null || !user) {
        throw new AppHttpError(401, "DEVICE_REVOKED", "Associated device or user is inactive.");
      }

      await authRepo.markSessionRotated(existing.id, now);
      const nextRefreshRaw = generateOpaqueToken(48);
      const nextSession = await authRepo.createSession({
        userId: user.id,
        deviceId: device.id,
        familyId: existing.familyId,
        refreshTokenHash: hashToken(nextRefreshRaw),
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"] ?? null,
        expiresAt: new Date(now.getTime() + REFRESH_TTL_MS)
      });

      const accessToken = await signAccessToken(
        {
          userId: user.id,
          deviceId: device.id,
          sessionId: nextSession.id,
          scopes: device.scopes
        },
        config.JWT_ACCESS_SECRET,
        ACCESS_TTL_SECONDS
      );

      return {
        accessToken,
        refreshToken: nextRefreshRaw,
        expiresInSeconds: ACCESS_TTL_SECONDS,
        deviceId: device.id,
        sessionId: nextSession.id,
        user: toUserProfile(user)
      };
    }
  );

  app.post(
    "/api/v1/auth/logout",
    { preHandler: requireClient },
    async (request): Promise<{ revoked: boolean }> => {
      const auth = request.auth!;
      let revoked = false;
      if (auth.sessionId) {
        revoked = await authRepo.revokeSession(auth.sessionId, auth.userId, new Date());
      }
      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: auth.userId,
        eventType: "logout",
        ipAddress: request.ip,
        metadata: { sessionId: auth.sessionId ?? null }
      });
      return { revoked };
    }
  );
}
