import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  DeviceSummary,
  SecurityAuditEvent,
  SessionSummary
} from "@nexus/shared-types";
import type { AppConfig } from "../config/env.js";
import { AppHttpError } from "../errors/http-error.js";
import { requireScopes } from "../plugins/auth.js";
import type { AuthRepository } from "../repositories/auth.repository.js";
import { toDeviceSummary } from "./devices.routes.js";

const IdParamsSchema = Type.Object({
  id: Type.String({
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
  })
});

const AuditQuerySchema = Type.Object({
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
});

export function registerSecurityRoutes(
  app: FastifyInstance,
  config: AppConfig,
  authRepo: AuthRepository
,
  onRevoke?: (deviceId: string) => void
): void {
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.get(
    "/api/v1/security/devices",
    { preHandler: requireClient },
    async (request): Promise<{ devices: DeviceSummary[] }> => {
      const rows = await authRepo.listDevicesByUser(request.auth!.userId);
      return { devices: rows.map(toDeviceSummary) };
    }
  );

  app.delete(
    "/api/v1/security/devices/:id",
    {
      preHandler: requireClient,
      schema: { params: IdParamsSchema }
    },
    async (request): Promise<{ revoked: boolean }> => {
      const auth = request.auth!;
      const params = request.params as { id: string };
      const now = new Date();
      const revoked = await authRepo.revokeDevice(params.id, auth.userId, now);
      if (!revoked) {
        throw new AppHttpError(404, "DEVICE_NOT_FOUND", "Active device not found.");
      }
      onRevoke?.(params.id); // a live companion socket is closed now, not at its next check

      await authRepo.revokeSessionsByDevice(params.id, now);
      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: auth.userId,
        eventType: "device_revoked",
        ipAddress: request.ip,
        metadata: { targetDeviceId: params.id }
      });

      return { revoked: true };
    }
  );

  app.get(
    "/api/v1/security/sessions",
    { preHandler: requireClient },
    async (request): Promise<{ sessions: SessionSummary[] }> => {
      const rows = await authRepo.listSessionsByUser(request.auth!.userId);
      return {
        sessions: rows.map((row) => ({
          id: row.id,
          deviceId: row.deviceId,
          ipAddress: row.ipAddress,
          userAgent: row.userAgent,
          expiresAt: row.expiresAt.toISOString(),
          revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
          createdAt: row.createdAt.toISOString()
        }))
      };
    }
  );

  app.delete(
    "/api/v1/security/sessions/:id",
    {
      preHandler: requireClient,
      schema: { params: IdParamsSchema }
    },
    async (request): Promise<{ revoked: boolean }> => {
      const auth = request.auth!;
      const params = request.params as { id: string };
      const revoked = await authRepo.revokeSession(params.id, auth.userId, new Date());
      if (!revoked) {
        throw new AppHttpError(404, "SESSION_NOT_FOUND", "Active session not found.");
      }

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: auth.userId,
        eventType: "session_revoked",
        ipAddress: request.ip,
        metadata: { targetSessionId: params.id }
      });

      return { revoked: true };
    }
  );

  app.get(
    "/api/v1/security/audit",
    {
      preHandler: requireClient,
      schema: { querystring: AuditQuerySchema }
    },
    async (request): Promise<{ events: SecurityAuditEvent[] }> => {
      const query = request.query as { limit?: number };
      const limit = query.limit ?? 50;
      const rows = await authRepo.listSecurityEvents(limit);
      return {
        events: rows.map((row) => ({
          id: row.id,
          actorType: row.actorType,
          actorId: row.actorId,
          eventType: row.eventType,
          ipAddress: row.ipAddress,
          metadata: row.metadata,
          createdAt: row.createdAt.toISOString()
        }))
      };
    }
  );
}
