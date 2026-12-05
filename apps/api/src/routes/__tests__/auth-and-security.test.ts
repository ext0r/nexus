import * as OTPAuth from "otpauth";
import { describe, expect, it } from "vitest";
import type {
  AuthTokensResponse,
  LoginResponse,
  OwnerBootstrapResponse,
  PairingCompleteResponse,
  PairingInitResponse
} from "@nexus/shared-types";
import { buildApp } from "../../app.js";
import { loadConfig } from "../../config/env.js";
import { InMemoryAuthRepository } from "../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../test/in-memory-notification-repository.js";

function createTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: "3001",
    LOG_LEVEL: "silent",
    DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
    JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
    NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  });
}

async function createTestApp() {
  const authRepo = new InMemoryAuthRepository();
  const notificationRepo = new InMemoryNotificationRepository();
  const app = await buildApp({
    config: createTestConfig(),
    authRepo,
    notificationRepo,
    healthChecker: {
      async checkDatabase() {
        return "ok";
      },
      async checkRedis() {
        return "ok";
      }
    }
  });
  return { app, authRepo };
}

function generateTotpFromUri(otpauthUri: string, stepOffset = 0): string {
  const parsed = OTPAuth.URI.parse(otpauthUri);
  return parsed.generate({ timestamp: Date.now() + stepOffset * 30_000 });
}

describe("Auth, TOTP 2FA, Session Rotation, Pairing, and Security Center", () => {
  it("supports single-owner bootstrap and rejects second bootstrap", async () => {
    const { app } = await createTestApp();
    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/v1/auth/bootstrap",
        payload: {
          username: "xtor",
          displayName: "XTor",
          password: "StrongNexusPassword!2026"
        }
      });
      expect(first.statusCode).toBe(201);
      const body = first.json<OwnerBootstrapResponse>();
      expect(body.user.username).toBe("xtor");
      expect(body.user.totpEnabled).toBe(false);
      expect(body.totp.otpauthUri).toContain("otpauth://totp/");

      const second = await app.inject({
        method: "POST",
        url: "/api/v1/auth/bootstrap",
        payload: {
          username: "other",
          displayName: "Other",
          password: "StrongNexusPassword!2026"
        }
      });
      expect(second.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it("enforces password login, 2FA enrollment/challenge, and refresh-token reuse revocation", async () => {
    const { app } = await createTestApp();
    try {
      const boot = await app.inject({
        method: "POST",
        url: "/api/v1/auth/bootstrap",
        payload: {
          username: "xtor",
          displayName: "XTor",
          password: "StrongNexusPassword!2026"
        }
      });
      const bootBody = boot.json<OwnerBootstrapResponse>();

      const badLogin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "WrongPassword123!" }
      });
      expect(badLogin.statusCode).toBe(401);

      const loginNo2fa = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          username: "xtor",
          password: "StrongNexusPassword!2026",
          deviceName: "XTor Desktop",
          platform: "windows_desktop",
          deviceFingerprint: "win-desktop-1"
        }
      });
      expect(loginNo2fa.statusCode).toBe(200);
      const firstTokens = loginNo2fa.json<LoginResponse>();
      expect(firstTokens.requires2fa).toBe(false);
      if (firstTokens.requires2fa) {
        throw new Error("Expected immediate tokens before 2FA enabled");
      }

      // Enable TOTP 2FA
      const enableRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/2fa/enable",
        headers: { authorization: `Bearer ${firstTokens.accessToken}` },
        payload: { code: generateTotpFromUri(bootBody.totp.otpauthUri) }
      });
      expect(enableRes.statusCode).toBe(200);
      expect(enableRes.json<{ totpEnabled: boolean }>().totpEnabled).toBe(true);

      // Next login must require 2FA challenge
      const loginChallenge = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "StrongNexusPassword!2026" }
      });
      expect(loginChallenge.statusCode).toBe(200);
      const challengeBody = loginChallenge.json<LoginResponse>();
      expect(challengeBody.requires2fa).toBe(true);
      if (!challengeBody.requires2fa) {
        throw new Error("Expected 2FA challenge");
      }

      const bad2fa = await app.inject({
        method: "POST",
        url: "/api/v1/auth/2fa/verify",
        payload: {
          challengeToken: challengeBody.challengeToken,
          code: "000000"
        }
      });
      expect(bad2fa.statusCode).toBe(401);

      const good2fa = await app.inject({
        method: "POST",
        url: "/api/v1/auth/2fa/verify",
        payload: {
          challengeToken: challengeBody.challengeToken,
          code: generateTotpFromUri(bootBody.totp.otpauthUri, 1),
          deviceName: "iPhone 17 Pro Max",
          platform: "ios",
          deviceFingerprint: "ios-1"
        }
      });
      expect(good2fa.statusCode).toBe(200);

      // the same code cannot be used twice (replay protection)
      const challengeAgain = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "StrongNexusPassword!2026" }
      });
      expect(challengeAgain.statusCode).toBe(200);
      const again = challengeAgain.json<{ requires2fa: boolean; challengeToken: string }>();
      expect(again.requires2fa).toBe(true);
      const replayed2fa = await app.inject({
        method: "POST",
        url: "/api/v1/auth/2fa/verify",
        payload: { challengeToken: again.challengeToken, code: generateTotpFromUri(bootBody.totp.otpauthUri, 1) }
      });
      expect(replayed2fa.statusCode).toBe(401);
      const sessionTokens = good2fa.json<AuthTokensResponse>();

      // Rotate refresh token legitimately
      const rotated = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        payload: { refreshToken: sessionTokens.refreshToken }
      });
      expect(rotated.statusCode).toBe(200);
      const rotatedTokens = rotated.json<AuthTokensResponse>();
      expect(rotatedTokens.refreshToken).not.toBe(sessionTokens.refreshToken);

      // Replay the already-rotated refresh token -> triggers family revocation!
      const replay = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        payload: { refreshToken: sessionTokens.refreshToken }
      });
      expect(replay.statusCode).toBe(401);
      expect(replay.json<{ error: { code: string } }>().error.code).toBe("REFRESH_TOKEN_REUSE");

      // The newer rotated access token must now also be revoked!
      const blockedAfterReuse = await app.inject({
        method: "GET",
        url: "/api/v1/security/sessions",
        headers: { authorization: `Bearer ${rotatedTokens.accessToken}` }
      });
      expect(blockedAfterReuse.statusCode).toBe(401);

      // Audit log using firstTokens records login_failed and refresh_token_reuse_detected
      const auditRes = await app.inject({
        method: "GET",
        url: "/api/v1/security/audit",
        headers: { authorization: `Bearer ${firstTokens.accessToken}` }
      });
      expect(auditRes.statusCode).toBe(200);
      const eventTypes = auditRes
        .json<{ events: Array<{ eventType: string }> }>()
        .events.map((e) => e.eventType);
      expect(eventTypes).toContain("login_failed");
      expect(eventTypes).toContain("refresh_token_reuse_detected");
    } finally {
      await app.close();
    }
  });

  it("enforces device pairing scopes, single-use codes, device revocation, and OpenAPI schema", async () => {
    const { app } = await createTestApp();
    try {
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/bootstrap",
        payload: {
          username: "xtor",
          displayName: "XTor",
          password: "StrongNexusPassword!2026"
        }
      });

      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "StrongNexusPassword!2026" }
      });
      const authTokens = login.json<AuthTokensResponse>();

      const pairInit = await app.inject({
        method: "POST",
        url: "/api/v1/devices/pair/init",
        headers: { authorization: `Bearer ${authTokens.accessToken}` },
        payload: { name: "Main Gaming PC", platform: "windows_agent" }
      });
      expect(pairInit.statusCode).toBe(201);
      const initBody = pairInit.json<PairingInitResponse>();
      expect(initBody.scopes).toEqual(["ingest:pc"]);

      const pairComplete = await app.inject({
        method: "POST",
        url: "/api/v1/devices/pair/complete",
        payload: { pairingCode: initBody.pairingCode }
      });
      expect(pairComplete.statusCode).toBe(201);
      const completeBody = pairComplete.json<PairingCompleteResponse>();
      expect(completeBody.deviceToken.startsWith("nx_dev_")).toBe(true);

      // Reusing same pairing code must fail
      const reuseCode = await app.inject({
        method: "POST",
        url: "/api/v1/devices/pair/complete",
        payload: { pairingCode: initBody.pairingCode }
      });
      expect(reuseCode.statusCode).toBe(401);

      // Scoped ingest:pc token must receive 403 on client:full Security Center routes
      const forbiddenClientRoute = await app.inject({
        method: "GET",
        url: "/api/v1/security/devices",
        headers: { authorization: `Bearer ${completeBody.deviceToken}` }
      });
      expect(forbiddenClientRoute.statusCode).toBe(403);

      // Owner revokes the paired agent device
      const revokeDevice = await app.inject({
        method: "DELETE",
        url: `/api/v1/security/devices/${completeBody.device.id}`,
        headers: { authorization: `Bearer ${authTokens.accessToken}` }
      });
      expect(revokeDevice.statusCode).toBe(200);

      // Revoked device token must now receive 401
      const afterRevoke = await app.inject({
        method: "GET",
        url: "/api/v1/security/devices",
        headers: { authorization: `Bearer ${completeBody.deviceToken}` }
      });
      expect(afterRevoke.statusCode).toBe(401);

      // OpenAPI 3.1 document + Health check
      const openapiRes = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
      expect(openapiRes.statusCode).toBe(200);
      const openapi = openapiRes.json<{ openapi: string; paths: Record<string, unknown> }>();
      expect(openapi.openapi).toBe("3.1.0");
      expect(openapi.paths["/api/v1/auth/login"]).toBeDefined();
      expect(openapi.paths["/api/v1/devices/pair/init"]).toBeDefined();

      const healthRes = await app.inject({ method: "GET", url: "/api/v1/health" });
      expect(healthRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("updates the display name and stores only real PNG/JPEG/WebP profile pictures", async () => {
    const { app } = await createTestApp();
    try {
      await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } });
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "StrongNexusPassword!2026", deviceName: "Desk", platform: "windows_desktop", deviceFingerprint: "p1" }
      });
      const tokens = login.json<LoginResponse>();
      if (tokens.requires2fa) throw new Error("unexpected 2fa");
      const headers = { authorization: `Bearer ${tokens.accessToken}` };

      expect((await app.inject({ method: "GET", url: "/api/v1/profile" })).statusCode).toBe(401);
      const renamed = await app.inject({ method: "PATCH", url: "/api/v1/profile", headers, payload: { displayName: "  Alex  " } });
      expect(renamed.json()).toEqual({ displayName: "Alex" });
      expect((await app.inject({ method: "PATCH", url: "/api/v1/profile", headers, payload: { displayName: "   " } })).statusCode).toBe(400);

      const fake = Buffer.from("<svg onload=alert(1)>").toString("base64");
      expect((await app.inject({ method: "PUT", url: "/api/v1/profile/avatar", headers, payload: { data: fake } })).statusCode).toBe(415);
      const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(600 * 1024)]).toString("base64");
      expect((await app.inject({ method: "PUT", url: "/api/v1/profile/avatar", headers, payload: { data: big } })).statusCode).toBeGreaterThanOrEqual(400);

      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString("base64");
      expect((await app.inject({ method: "PUT", url: "/api/v1/profile/avatar", headers, payload: { data: png } })).statusCode).toBe(200);
      const profile = (await app.inject({ method: "GET", url: "/api/v1/profile", headers })).json();
      expect(profile.displayName).toBe("Alex");
      expect(profile.avatarUpdatedAt).toEqual(expect.any(String));
      const avatar = (await app.inject({ method: "GET", url: "/api/v1/profile/avatar", headers })).json();
      expect(avatar).toMatchObject({ mime: "image/png", data: png });

      await app.inject({ method: "DELETE", url: "/api/v1/profile/avatar", headers });
      expect((await app.inject({ method: "GET", url: "/api/v1/profile/avatar", headers })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
