import type { FastifyRequest } from "fastify";
import type { DeviceScope } from "@nexus/shared-types";
import type { AppConfig } from "../config/env.js";
import { hashToken, verifyAccessToken } from "../crypto/tokens.js";
import { AppHttpError } from "../errors/http-error.js";
import type { AuthRepository } from "../repositories/auth.repository.js";
import { checkRequestSignature } from "../modules/jarvis/machine-key.js";

export interface AuthContext {
  actorType: "user" | "device";
  userId: string;
  deviceId: string;
  sessionId?: string;
  scopes: DeviceScope[];
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthContext | null;
    /** the exact JSON body bytes, for the companion's request signature */
    rawBody?: Buffer;
  }
}

const DEVICE_TOKEN_PREFIX = "nx_dev_";

export function createAuthVerifier(config: AppConfig, authRepo: AuthRepository) {
  return async function authenticateRequest(request: FastifyRequest): Promise<AuthContext> {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new AppHttpError(401, "UNAUTHORIZED", "Missing or malformed Bearer authorization header.");
    }

    const token = authHeader.slice("Bearer ".length).trim();
    if (!token) {
      throw new AppHttpError(401, "UNAUTHORIZED", "Empty Bearer token.");
    }

    if (token.startsWith(DEVICE_TOKEN_PREFIX)) {
      const tokenHash = hashToken(token);
      const device = await authRepo.findDeviceByTokenHash(tokenHash);
      if (!device || device.revokedAt !== null) {
        throw new AppHttpError(401, "INVALID_DEVICE_TOKEN", "Device token is invalid or revoked.");
      }
      // the previous token after a rotation is valid only for its short grace, checked by the lookup
      const current = device.tokenHash === tokenHash;
      if (current && device.tokenExpiresAt && device.tokenExpiresAt.getTime() <= Date.now()) {
        await authRepo.appendSecurityEvent({ actorType: "device", actorId: device.id, eventType: "device_token_expired", ipAddress: request.ip });
        throw new AppHttpError(401, "DEVICE_TOKEN_EXPIRED", "Device token has expired; enroll again.");
      }
      // a companion credential is bound to the machine that enrolled it
      if (device.scopes.includes("companion:desktop") && request.headers["x-nexus-device-id"] !== device.deviceFingerprint) {
        await authRepo.appendSecurityEvent({ actorType: "device", actorId: device.id, eventType: "companion_device_mismatch", ipAddress: request.ip });
        throw new AppHttpError(401, "DEVICE_MISMATCH", "This credential belongs to another machine.");
      }
      // and every request is signed with the machine key that never left that PC
      if (device.scopes.includes("companion:desktop")) {
        try {
          checkRequestSignature(device.publicKey, request, Date.now(), device.id);
        } catch (err) {
          await authRepo.appendSecurityEvent({ actorType: "device", actorId: device.id, eventType: "companion_signature_rejected", ipAddress: request.ip, metadata: { code: (err as AppHttpError).code } });
          throw err;
        }
      }

      await authRepo.touchDeviceLastSeen(device.id, new Date());
      const ctx: AuthContext = {
        actorType: "device",
        userId: device.userId,
        deviceId: device.id,
        scopes: device.scopes
      };
      request.auth = ctx;
      return ctx;
    }

    let claims;
    try {
      claims = await verifyAccessToken(token, config.JWT_ACCESS_SECRET);
    } catch {
      throw new AppHttpError(401, "INVALID_ACCESS_TOKEN", "Access token is invalid or expired.");
    }

    const session = await authRepo.findSessionById(claims.sessionId);
    if (!session || session.revokedAt !== null || session.expiresAt.getTime() <= Date.now()) {
      throw new AppHttpError(401, "SESSION_REVOKED", "Session has been revoked or expired.");
    }

    const device = await authRepo.findDeviceById(claims.deviceId);
    if (!device || device.revokedAt !== null) {
      throw new AppHttpError(401, "DEVICE_REVOKED", "Device has been revoked.");
    }

    await authRepo.touchDeviceLastSeen(device.id, new Date());
    const ctx: AuthContext = {
      actorType: "user",
      userId: claims.userId,
      deviceId: claims.deviceId,
      sessionId: claims.sessionId,
      scopes: claims.scopes
    };
    request.auth = ctx;
    return ctx;
  };
}

export function requireScopes(
  config: AppConfig,
  authRepo: AuthRepository,
  requiredScopes: DeviceScope[]
) {
  const verify = createAuthVerifier(config, authRepo);

  return async function scopePreHandler(request: FastifyRequest): Promise<void> {
    const ctx = await verify(request);
    const hasAll = requiredScopes.every((scope) => ctx.scopes.includes(scope));
    if (!hasAll) {
      throw new AppHttpError(
        403,
        "FORBIDDEN",
        `Missing required scope: ${requiredScopes.join(", ")}`
      );
    }
  };
}
