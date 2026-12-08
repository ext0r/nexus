import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  DevicePlatform,
  DeviceScope,
  DeviceSummary,
  PairingCompleteResponse,
  PairingInitResponse
} from "@nexus/shared-types";
import type { AppConfig } from "../config/env.js";
import {
  generateOpaqueToken,
  generatePairingCode,
  hashToken
} from "../crypto/tokens.js";
import { AppHttpError } from "../errors/http-error.js";
import { requireScopes } from "../plugins/auth.js";
import type { AuthRepository, DeviceRecord } from "../repositories/auth.repository.js";

const PAIRING_TTL_MS = 5 * 60 * 1000;

const PlatformSchema = Type.Union([
  Type.Literal("windows_desktop"),
  Type.Literal("ios"),
  Type.Literal("windows_agent"),
  Type.Literal("xcc_agent")
]);

const ScopeSchema = Type.Union([
  Type.Literal("client:full"),
  Type.Literal("ingest:pc"),
  Type.Literal("ingest:xcc")
]);

const PairInitBodySchema = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 100 }),
  platform: PlatformSchema,
  scopes: Type.Optional(Type.Array(ScopeSchema, { minItems: 1, maxItems: 3 }))
});

const PairCompleteBodySchema = Type.Object({
  pairingCode: Type.String({ minLength: 6, maxLength: 64 }),
  deviceName: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
  deviceFingerprint: Type.Optional(Type.String({ minLength: 1, maxLength: 200 }))
});

function defaultScopesForPlatform(platform: DevicePlatform): DeviceScope[] {
  switch (platform) {
    case "windows_agent":
      return ["ingest:pc"];
    case "xcc_agent":
      return ["ingest:xcc"];
    case "windows_desktop":
    case "ios":
      return ["client:full"];
    case "windows_companion":
      // only /jarvis/companion/enroll (fresh TOTP) creates these; pairing never does
      throw new AppHttpError(400, "PLATFORM_NOT_PAIRABLE", "The desktop companion is enrolled from the app with a 2FA code.");
  }
}

export function toDeviceSummary(device: DeviceRecord): DeviceSummary {
  return {
    id: device.id,
    name: device.name,
    platform: device.platform,
    scopes: device.scopes,
    lastSeenAt: device.lastSeenAt ? device.lastSeenAt.toISOString() : null,
    revokedAt: device.revokedAt ? device.revokedAt.toISOString() : null,
    createdAt: device.createdAt.toISOString()
  };
}

export function registerDeviceRoutes(
  app: FastifyInstance,
  config: AppConfig,
  authRepo: AuthRepository
): void {
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.post(
    "/api/v1/devices/pair/init",
    {
      preHandler: requireClient,
      schema: { body: PairInitBodySchema }
    },
    async (request, reply): Promise<PairingInitResponse> => {
      const auth = request.auth!;
      const body = request.body as {
        name: string;
        platform: DevicePlatform;
        scopes?: DeviceScope[];
      };

      const scopes = body.scopes ?? defaultScopesForPlatform(body.platform);
      const rawCode = generatePairingCode();
      const expiresAt = new Date(Date.now() + PAIRING_TTL_MS);

      await authRepo.createPairingCode({
        userId: auth.userId,
        name: body.name,
        platform: body.platform,
        scopes,
        codeHash: hashToken(rawCode),
        expiresAt
      });

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: auth.userId,
        eventType: "device_pairing_initiated",
        ipAddress: request.ip,
        metadata: { platform: body.platform, scopes }
      });

      reply.code(201);
      return {
        pairingCode: rawCode,
        platform: body.platform,
        scopes,
        expiresAt: expiresAt.toISOString()
      };
    }
  );

  app.post(
    "/api/v1/devices/pair/complete",
    {
      schema: { body: PairCompleteBodySchema },
      config: {
        rateLimit: { max: 10, timeWindow: "1 minute" }
      }
    },
    async (request, reply): Promise<PairingCompleteResponse> => {
      const body = request.body as {
        pairingCode: string;
        deviceName?: string;
        deviceFingerprint?: string;
      };

      const normalizedCode = body.pairingCode.trim().toUpperCase();
      const consumed = await authRepo.consumePairingCode(hashToken(normalizedCode), new Date());
      if (!consumed) {
        await authRepo.appendSecurityEvent({
          actorType: "system",
          actorId: null,
          eventType: "device_pairing_failed",
          ipAddress: request.ip
        });
        throw new AppHttpError(401, "INVALID_PAIRING_CODE", "Pairing code is invalid, expired, or already used.");
      }

      const rawDeviceToken = `nx_dev_${generateOpaqueToken(32)}`;
      const device = await authRepo.createDevice({
        userId: consumed.userId,
        name: body.deviceName ?? consumed.name,
        platform: consumed.platform,
        deviceFingerprint: body.deviceFingerprint ?? null,
        tokenHash: hashToken(rawDeviceToken),
        scopes: consumed.scopes
      });

      await authRepo.appendSecurityEvent({
        actorType: "device",
        actorId: device.id,
        eventType: "device_paired",
        ipAddress: request.ip,
        metadata: { platform: device.platform, scopes: device.scopes }
      });

      reply.code(201);
      return {
        device: toDeviceSummary(device),
        deviceToken: rawDeviceToken
      };
    }
  );
}
