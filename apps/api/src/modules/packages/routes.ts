import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  CarrierCode,
  PackageDetail,
  PackageStatus,
  PackageSummary
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { PackageRecord, PackageRepository } from "./package.repository.js";
import type { PackageTrackingService } from "./tracking.service.js";

const UuidParamsSchema = Type.Object({
  id: Type.String({
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
  })
});

const CarrierSchema = Type.Union([
  Type.Literal("usps"),
  Type.Literal("ups"),
  Type.Literal("fedex"),
  Type.Literal("dhl"),
  Type.Literal("amazon_logistics"),
  Type.Literal("other")
]);

const PackageStatusSchema = Type.Union([
  Type.Literal("pending"),
  Type.Literal("info_received"),
  Type.Literal("in_transit"),
  Type.Literal("out_for_delivery"),
  Type.Literal("delivered"),
  Type.Literal("exception"),
  Type.Literal("expired")
]);

const CreatePackageBodySchema = Type.Object({
  trackingNumber: Type.String({ minLength: 6, maxLength: 64 }),
  carrierCode: Type.Optional(CarrierSchema),
  customLabel: Type.Optional(Type.String({ minLength: 1, maxLength: 120 }))
});

const UpdatePackageBodySchema = Type.Object({
  customLabel: Type.Optional(Type.Union([Type.String({ minLength: 1, maxLength: 120 }), Type.Null()])),
  isArchived: Type.Optional(Type.Boolean())
});

const ListPackagesQuerySchema = Type.Object({
  status: Type.Optional(PackageStatusSchema),
  archived: Type.Optional(Type.Boolean()),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
});

function toPackageSummary(record: PackageRecord): PackageSummary {
  return {
    id: record.id,
    trackingNumber: record.trackingNumber,
    carrierCode: record.carrierCode,
    carrierName: record.carrierName,
    customLabel: record.customLabel,
    trackingSource: record.trackingSource,
    status: record.status,
    estimatedDeliveryAt: record.estimatedDeliveryAt
      ? record.estimatedDeliveryAt.toISOString()
      : null,
    deliveredAt: record.deliveredAt ? record.deliveredAt.toISOString() : null,
    sourceEmailId: record.sourceEmailId,
    trackingUrl: record.trackingUrl,
    isArchived: record.isArchived,
    lastCheckedAt: record.lastCheckedAt ? record.lastCheckedAt.toISOString() : null,
    createdAt: record.createdAt.toISOString()
  };
}

export function registerPackageRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    packageRepo: PackageRepository;
    trackingService: PackageTrackingService;
  }
): void {
  const { config, authRepo, packageRepo, trackingService } = deps;
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.get(
    "/api/v1/packages",
    {
      preHandler: requireClient,
      schema: { querystring: ListPackagesQuerySchema }
    },
    async (request): Promise<{ packages: PackageSummary[] }> => {
      const query = request.query as {
        status?: PackageStatus;
        archived?: boolean;
        limit?: number;
      };
      const rows = await packageRepo.listPackages({
        userId: request.auth!.userId,
        limit: query.limit ?? 50,
        ...(query.status ? { status: query.status } : {}),
        ...(query.archived !== undefined ? { archived: query.archived } : {})
      });
      return { packages: rows.map(toPackageSummary) };
    }
  );

  app.post(
    "/api/v1/packages",
    {
      preHandler: requireClient,
      schema: { body: CreatePackageBodySchema }
    },
    async (request, reply): Promise<{ package: PackageSummary }> => {
      const body = request.body as {
        trackingNumber: string;
        carrierCode?: CarrierCode;
        customLabel?: string;
      };
      const created = await trackingService.addManualPackage(request.auth!.userId, {
        trackingNumber: body.trackingNumber,
        ...(body.carrierCode ? { carrierCode: body.carrierCode } : {}),
        ...(body.customLabel ? { customLabel: body.customLabel } : {})
      });
      reply.code(201);
      return { package: toPackageSummary(created) };
    }
  );

  app.get(
    "/api/v1/packages/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request): Promise<PackageDetail> => {
      const params = request.params as { id: string };
      const found = await packageRepo.findById(params.id, request.auth!.userId);
      if (!found) {
        throw new AppHttpError(404, "PACKAGE_NOT_FOUND", "Package not found.");
      }
      const events = await packageRepo.listEvents(found.id);
      return {
        package: toPackageSummary(found),
        events: events.map((ev) => ({
          id: ev.id,
          occurredAt: ev.occurredAt.toISOString(),
          status: ev.status,
          description: ev.description,
          location: ev.location
        }))
      };
    }
  );

  app.patch(
    "/api/v1/packages/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema, body: UpdatePackageBodySchema }
    },
    async (request): Promise<{ package: PackageSummary }> => {
      const params = request.params as { id: string };
      const body = request.body as {
        customLabel?: string | null;
        isArchived?: boolean;
      };

      const patch: { customLabel?: string | null; isArchived?: boolean } = {};
      if (body.customLabel !== undefined) patch.customLabel = body.customLabel;
      if (body.isArchived !== undefined) patch.isArchived = body.isArchived;

      const updated = await packageRepo.updatePackage(
        params.id,
        request.auth!.userId,
        patch
      );
      if (!updated) {
        throw new AppHttpError(404, "PACKAGE_NOT_FOUND", "Package not found.");
      }
      return { package: toPackageSummary(updated) };
    }
  );

  app.delete(
    "/api/v1/packages/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request): Promise<{ deleted: boolean }> => {
      const params = request.params as { id: string };
      const deleted = await packageRepo.deletePackage(params.id, request.auth!.userId);
      if (!deleted) {
        throw new AppHttpError(404, "PACKAGE_NOT_FOUND", "Package not found.");
      }
      return { deleted: true };
    }
  );

  app.post(
    "/api/v1/packages/:id/refresh",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request): Promise<{ package: PackageSummary }> => {
      const params = request.params as { id: string };
      const updated = await trackingService.refreshPackage(params.id, request.auth!.userId);
      if (!updated) {
        throw new AppHttpError(404, "PACKAGE_NOT_FOUND", "Package not found.");
      }
      return { package: toPackageSummary(updated) };
    }
  );
}
