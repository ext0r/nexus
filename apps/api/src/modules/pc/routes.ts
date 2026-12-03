import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  PcHeartbeatRequest,
  PcHostSummary,
  PcInventoryRequest,
  PcLiveSnapshotRequest,
  PcLiveSnapshotResponse,
  PcMetricsBatchRequest,
  PcStaticInventory
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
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
          latestMetric: await pcRepo.getLatestMetric(host.id)
        }))
      );
      return { hosts };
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
}
