import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  CreateStatusIncidentRequest,
  PublicStatusResponse,
  StatusIncidentItem,
  UpdateStatusIncidentRequest
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { StatusService } from "./status.service.js";

const UuidRegex = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const ComponentKeySchema = Type.Union([
  Type.Literal("api"),
  Type.Literal("database"),
  Type.Literal("redis"),
  Type.Literal("workers"),
  Type.Literal("email_sync"),
  Type.Literal("package_tracking"),
  Type.Literal("pc_monitoring"),
  Type.Literal("xcc_monitoring")
]);

const IncidentStatusSchema = Type.Union([
  Type.Literal("investigating"),
  Type.Literal("identified"),
  Type.Literal("monitoring"),
  Type.Literal("resolved"),
  Type.Literal("scheduled")
]);

const IncidentImpactSchema = Type.Union([
  Type.Literal("none"),
  Type.Literal("minor"),
  Type.Literal("major"),
  Type.Literal("critical")
]);

const CreateIncidentSchema = Type.Object({
  title: Type.String({ minLength: 3, maxLength: 160 }),
  status: IncidentStatusSchema,
  impact: IncidentImpactSchema,
  isMaintenance: Type.Optional(Type.Boolean()),
  affectedComponents: Type.Array(ComponentKeySchema, { minItems: 1, maxItems: 8 }),
  message: Type.String({ minLength: 3, maxLength: 2000 }),
  startedAt: Type.Optional(Type.String({ minLength: 10 }))
});

const UpdateIncidentSchema = Type.Object({
  title: Type.Optional(Type.String({ minLength: 3, maxLength: 160 })),
  status: Type.Optional(IncidentStatusSchema),
  impact: Type.Optional(IncidentImpactSchema),
  affectedComponents: Type.Optional(Type.Array(ComponentKeySchema, { minItems: 1, maxItems: 8 })),
  message: Type.Optional(Type.String({ minLength: 3, maxLength: 2000 })),
  resolvedAt: Type.Optional(Type.Union([Type.String({ minLength: 10 }), Type.Null()]))
});

const IncidentParamsSchema = Type.Object({
  id: Type.String({ pattern: UuidRegex })
});

export function registerStatusRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    statusService: StatusService;
  }
): void {
  const { config, authRepo, statusService } = deps;
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.get(
    "/api/v1/status/public",
    {
      config: {
        rateLimit: { max: 60, timeWindow: "1 minute" }
      }
    },
    async (): Promise<PublicStatusResponse> => {
      return statusService.getPublicStatus(new Date());
    }
  );

  app.post(
    "/api/v1/status/incidents",
    {
      preHandler: requireClient,
      schema: { body: CreateIncidentSchema }
    },
    async (request, reply): Promise<{ incident: StatusIncidentItem }> => {
      const incident = await statusService.createIncident(
        request.body as CreateStatusIncidentRequest
      );
      reply.code(201);
      return { incident };
    }
  );

  app.patch(
    "/api/v1/status/incidents/:id",
    {
      preHandler: requireClient,
      schema: { params: IncidentParamsSchema, body: UpdateIncidentSchema }
    },
    async (request): Promise<{ incident: StatusIncidentItem }> => {
      const { id } = request.params as { id: string };
      const incident = await statusService.updateIncident(
        id,
        request.body as UpdateStatusIncidentRequest
      );
      if (!incident) {
        throw new AppHttpError(404, "INCIDENT_NOT_FOUND", "Incident record not found.");
      }
      return { incident };
    }
  );
}
