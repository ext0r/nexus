import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  PcAlertThresholds,
  PcAnalyticsRange,
  PcAnalyticsResponse,
  PcHeartbeatRequest,
  PcHostSummary,
  PcInventoryRequest,
  PcLiveSnapshotRequest,
  PcLiveSnapshotResponse,
  PcMetricsBatchRequest,
  PcProcessHistoryResponse,
  PcStaticInventory
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { DEFAULT_PC_THRESHOLDS, validThresholds } from "./alerts.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { PcRepository } from "./pc.repository.js";
import type { PcMonitoringService } from "./pc.service.js";

const NullableNumber = Type.Union([Type.Number(), Type.Null()]);
const NullableString = Type.Union([Type.String(), Type.Null()]);
const NullableBoolean = Type.Union([Type.Boolean(), Type.Null()]);
const UuidRegex = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const HeartbeatBodySchema = Type.Object({
  hostname: Type.String({ minLength: 1, maxLength: 120 }),
  osVersion: Type.String({ minLength: 1, maxLength: 160 }),
  cpuModel: Type.String({ minLength: 1, maxLength: 160 }),
  gpuModel: Type.String({ minLength: 1, maxLength: 160 }),
  ramTotalMb: Type.Integer({ minimum: 1 }),
  motherboard: Type.String({ minLength: 1, maxLength: 160 }),
  bootTimeAt: Type.String({ minLength: 10 })
});

const MetricPointSchema = Type.Object({
  recordedAt: Type.String({ minLength: 10 }),
  cpuPct: Type.Number({ minimum: 0, maximum: 100 }),
  cpuTempC: NullableNumber,
  gpuPct: NullableNumber,
  gpuTempC: NullableNumber,
  gpuVramUsedMb: NullableNumber,
  gpuVramTotalMb: NullableNumber,
  ramUsedMb: Type.Integer({ minimum: 0 }),
  ramTotalMb: Type.Integer({ minimum: 1 }),
  diskUsedPct: Type.Number({ minimum: 0, maximum: 100 }),
  diskReadKbps: Type.Number({ minimum: 0 }),
  diskWriteKbps: Type.Number({ minimum: 0 }),
  netUpKbps: Type.Number({ minimum: 0 }),
  netDownKbps: Type.Number({ minimum: 0 }),
  uptimeSec: Type.Integer({ minimum: 0 })
});

const MetricsBatchBodySchema = Type.Object({
  samples: Type.Array(MetricPointSchema, { minItems: 1, maxItems: 500 })
});

const SnapshotBodySchema = Type.Object({
  recordedAt: Type.String({ minLength: 10 }),
  processes: Type.Array(
    Type.Object({
      pid: Type.Integer(),
      processName: Type.String(),
      exePath: NullableString,
      cpuPct: Type.Number(),
      ramMb: Type.Number(),
      gpuPct: NullableNumber,
      diskKbps: NullableNumber,
      netKbps: NullableNumber,
      startedAt: NullableString
    }),
    { maxItems: 500 }
  ),
  networkConnections: Type.Array(
    Type.Object({
      protocol: Type.String(),
      localAddress: Type.String(),
      localPort: Type.Integer(),
      remoteAddress: Type.String(),
      remotePort: Type.Integer(),
      state: Type.String(),
      pid: NullableNumber,
      processName: NullableString
    }),
    { maxItems: 1000 }
  ),
  disksHealth: Type.Array(
    Type.Object({
      name: Type.String(),
      mount: Type.String(),
      totalGb: Type.Number(),
      usedGb: Type.Number(),
      freeGb: Type.Number(),
      healthStatus: Type.String(),
      temperatureC: NullableNumber
    }),
    { maxItems: 64 }
  )
});

const InventoryBodySchema = Type.Object({
  inventory: Type.Object({
    installedApps: Type.Array(
      Type.Object({
        name: Type.String(),
        version: NullableString,
        publisher: NullableString
      })
    ),
    startupApps: Type.Array(
      Type.Object({
        name: Type.String(),
        command: Type.String(),
        location: Type.String()
      })
    ),
    services: Type.Array(
      Type.Object({
        name: Type.String(),
        displayName: Type.String(),
        status: Type.String(),
        startType: Type.String()
      })
    ),
    securityStatus: Type.Object({
      defenderEnabled: NullableBoolean,
      firewallEnabled: NullableBoolean,
      realTimeProtection: NullableBoolean
    })
  })
});

const HostQuerySchema = Type.Object({
  hostId: Type.Optional(Type.String({ pattern: UuidRegex }))
});

const AnalyticsRangeSchema = Type.Union([
  Type.Literal("15m"),
  Type.Literal("1h"),
  Type.Literal("6h"),
  Type.Literal("24h"),
  Type.Literal("7d"),
  Type.Literal("30d")
]);

const AnalyticsQuerySchema = Type.Object({
  hostId: Type.Optional(Type.String({ pattern: UuidRegex })),
  range: Type.Optional(AnalyticsRangeSchema)
});

const ProcessHistoryQuerySchema = Type.Object({
  hostId: Type.Optional(Type.String({ pattern: UuidRegex })),
  from: Type.Optional(Type.String({ minLength: 10 })),
  to: Type.Optional(Type.String({ minLength: 10 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 }))
});

const PcHostParamsSchema = Type.Object({ id: Type.String({ pattern: UuidRegex }) });

const Pct = Type.Number({ minimum: 1, maximum: 100 });
const Temp = Type.Number({ minimum: 30, maximum: 120 });
const PcThresholdsBodySchema = Type.Object(
  {
    cpuPctWarn: Pct, cpuPctCrit: Pct,
    ramPctWarn: Pct, ramPctCrit: Pct,
    diskPctWarn: Pct, diskPctCrit: Pct,
    cpuTempWarn: Temp, cpuTempCrit: Temp,
    gpuTempWarn: Temp, gpuTempCrit: Temp
  },
  { additionalProperties: false }
);

export function registerPcRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    pcRepo: PcRepository;
    pcService: PcMonitoringService;
  }
): void {
  const { config, authRepo, pcRepo, pcService } = deps;
  const requireIngest = requireScopes(config, authRepo, ["ingest:pc"]);
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.post(
    "/api/v1/ingest/pc/heartbeat",
    { preHandler: requireIngest, schema: { body: HeartbeatBodySchema } },
    async (request) => {
      const host = await pcService.handleHeartbeat(
        request.auth!,
        request.body as PcHeartbeatRequest
      );
      return { hostId: host.id, status: host.status };
    }
  );

  app.post(
    "/api/v1/ingest/pc/metrics/batch",
    { preHandler: requireIngest, schema: { body: MetricsBatchBodySchema } },
    async (request) => {
      return pcService.handleMetricsBatch(
        request.auth!,
        request.body as PcMetricsBatchRequest
      );
    }
  );

  app.post(
    "/api/v1/ingest/pc/snapshot",
    { preHandler: requireIngest, schema: { body: SnapshotBodySchema } },
    async (request) => {
      return pcService.handleLiveSnapshot(
        request.auth!,
        request.body as PcLiveSnapshotRequest
      );
    }
  );

  app.post(
    "/api/v1/ingest/pc/inventory",
    { preHandler: requireIngest, schema: { body: InventoryBodySchema } },
    async (request) => {
      await pcService.handleInventory(request.auth!, request.body as PcInventoryRequest);
      return { updated: true };
    }
  );

  app.get(
    "/api/v1/pc/status",
    { preHandler: requireClient },
    async (request): Promise<{ hosts: PcHostSummary[] }> => {
      const rows = await pcRepo.listHostsByUser(request.auth!.userId);
      const hosts: PcHostSummary[] = await Promise.all(
        rows.map(async (host) => ({
          id: host.id,
          deviceId: host.deviceId,
          hostname: host.hostname,
          osVersion: host.osVersion,
          cpuModel: host.cpuModel,
          gpuModel: host.gpuModel,
          ramTotalMb: host.ramTotalMb,
          motherboard: host.motherboard,
          status: host.status,
          lastHeartbeatAt: host.lastHeartbeatAt ? host.lastHeartbeatAt.toISOString() : null,
          bootTimeAt: host.bootTimeAt ? host.bootTimeAt.toISOString() : null,
          latestMetric: await pcRepo.getLatestMetric(host.id),
          alertLevel: host.alertLevel,
          alertReasons: host.alertReasons,
          alertThresholds: host.alertThresholds ?? DEFAULT_PC_THRESHOLDS
        }))
      );
      return { hosts };
    }
  );

  // warning and critical lines for one PC; alerts push through the notification channels (ntfy included)
  app.patch(
    "/api/v1/pc/hosts/:id/thresholds",
    { preHandler: requireClient, schema: { params: PcHostParamsSchema, body: PcThresholdsBodySchema } },
    async (request) => {
      const { id } = request.params as { id: string };
      const thresholds = request.body as PcAlertThresholds;
      if (!validThresholds(thresholds)) {
        throw new AppHttpError(400, "INVALID_THRESHOLDS", "Warning thresholds must be less than or equal to critical thresholds.");
      }
      if (!(await pcRepo.updateThresholds(id, request.auth!.userId, thresholds))) {
        throw new AppHttpError(404, "PC_HOST_NOT_FOUND", "PC not found.");
      }
      return { hostId: id, alertThresholds: thresholds };
    }
  );

  app.get(
    "/api/v1/pc/processes",
    { preHandler: requireClient, schema: { querystring: HostQuerySchema } },
    async (request): Promise<PcLiveSnapshotResponse> => {
      const query = request.query as { hostId?: string };
      const host = query.hostId
        ? await pcRepo.findHostById(query.hostId, request.auth!.userId)
        : (await pcRepo.listHostsByUser(request.auth!.userId))[0] ?? null;
      if (!host) {
        throw new AppHttpError(404, "PC_HOST_NOT_FOUND", "No PC monitoring host registered yet.");
      }

      const snap = await pcRepo.getLiveSnapshot(host.id);
      return {
        hostId: host.id,
        updatedAt: snap ? snap.updatedAt.toISOString() : null,
        processes: snap?.processes ?? [],
        networkConnections: snap?.networkConnections ?? [],
        disksHealth: snap?.disksHealth ?? []
      };
    }
  );

  app.get(
    "/api/v1/pc/inventory",
    { preHandler: requireClient, schema: { querystring: HostQuerySchema } },
    async (request): Promise<{ hostId: string; inventory: PcStaticInventory | null }> => {
      const query = request.query as { hostId?: string };
      const host = query.hostId
        ? await pcRepo.findHostById(query.hostId, request.auth!.userId)
        : (await pcRepo.listHostsByUser(request.auth!.userId))[0] ?? null;
      if (!host) {
        throw new AppHttpError(404, "PC_HOST_NOT_FOUND", "No PC monitoring host registered yet.");
      }
      return {
        hostId: host.id,
        inventory: host.staticInventory
      };
    }
  );

  app.get(
    "/api/v1/pc/analytics",
    { preHandler: requireClient, schema: { querystring: AnalyticsQuerySchema } },
    async (request): Promise<PcAnalyticsResponse> => {
      const query = request.query as { hostId?: string; range?: PcAnalyticsRange };
      const host = query.hostId
        ? await pcRepo.findHostById(query.hostId, request.auth!.userId)
        : (await pcRepo.listHostsByUser(request.auth!.userId))[0] ?? null;
      if (!host) {
        throw new AppHttpError(404, "PC_HOST_NOT_FOUND", "No PC monitoring host registered yet.");
      }

      const range: PcAnalyticsRange = query.range ?? "1h";
      return pcRepo.queryAnalytics(host.id, range, new Date());
    }
  );

  app.get(
    "/api/v1/pc/analytics/processes",
    { preHandler: requireClient, schema: { querystring: ProcessHistoryQuerySchema } },
    async (request): Promise<PcProcessHistoryResponse> => {
      const query = request.query as {
        hostId?: string;
        from?: string;
        to?: string;
        limit?: number;
      };
      const host = query.hostId
        ? await pcRepo.findHostById(query.hostId, request.auth!.userId)
        : (await pcRepo.listHostsByUser(request.auth!.userId))[0] ?? null;
      if (!host) {
        throw new AppHttpError(404, "PC_HOST_NOT_FOUND", "No PC monitoring host registered yet.");
      }

      const toDate = query.to ? new Date(query.to) : new Date();
      const fromDate = query.from
        ? new Date(query.from)
        : new Date(toDate.getTime() - 24 * 60 * 60 * 1000);

      if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
        throw new AppHttpError(400, "INVALID_DATE_RANGE", "from and to must be valid ISO timestamps.");
      }
      if (fromDate.getTime() >= toDate.getTime()) {
        throw new AppHttpError(400, "INVALID_DATE_RANGE", "from must be strictly earlier than to.");
      }

      const limit = query.limit ?? 25;
      const processes = await pcRepo.queryProcessHistory(host.id, fromDate, toDate, limit);
      return {
        hostId: host.id,
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        processes
      };
    }
  );
}
