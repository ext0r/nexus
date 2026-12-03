import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  PcAnalyticsRange,
  XccAlertThresholds,
  XccAnalyticsResponse,
  XccAvailabilityEventItem,
  XccHeartbeatRequest,
  XccMetricsBatchRequest,
  XccNodeSummary,
  XccServicesRequest
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { XccNodeRecord, XccRepository } from "./xcc.repository.js";
import type { XccMonitoringService } from "./xcc.service.js";

const UuidRegex = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const HeartbeatBodySchema = Type.Object({
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  hostname: Type.String({ minLength: 1, maxLength: 120 }),
  location: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
  osInfo: Type.String({ minLength: 1, maxLength: 160 }),
  instanceType: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
  cpuCores: Type.Integer({ minimum: 1 }),
  ramTotalMb: Type.Integer({ minimum: 1 }),
  diskTotalGb: Type.Number({ minimum: 0.1 })
});

const MetricPointSchema = Type.Object({
  recordedAt: Type.String({ minLength: 10 }),
  cpuPct: Type.Number({ minimum: 0, maximum: 100 }),
  ramUsedMb: Type.Integer({ minimum: 0 }),
  ramTotalMb: Type.Integer({ minimum: 1 }),
  swapUsedMb: Type.Integer({ minimum: 0 }),
  swapTotalMb: Type.Integer({ minimum: 0 }),
  diskUsedGb: Type.Number({ minimum: 0 }),
  diskTotalGb: Type.Number({ minimum: 0.1 }),
  load1m: Type.Number({ minimum: 0 }),
  load5m: Type.Number({ minimum: 0 }),
  load15m: Type.Number({ minimum: 0 }),
  netUpKbps: Type.Number({ minimum: 0 }),
  netDownKbps: Type.Number({ minimum: 0 }),
  uptimeSec: Type.Integer({ minimum: 0 })
});

const MetricsBatchSchema = Type.Object({
  samples: Type.Array(MetricPointSchema, { minItems: 1, maxItems: 500 })
});

const ServicesBodySchema = Type.Object({
  services: Type.Array(
    Type.Object({
      unitName: Type.String({ minLength: 1, maxLength: 160 }),
      activeState: Type.String({ minLength: 1, maxLength: 40 }),
      subState: Type.String({ minLength: 1, maxLength: 40 })
    }),
    { maxItems: 200 }
  )
});

const NodeParamsSchema = Type.Object({
  id: Type.String({ pattern: UuidRegex })
});

const MetricsQuerySchema = Type.Object({
  range: Type.Optional(
    Type.Union([
      Type.Literal("15m"),
      Type.Literal("1h"),
      Type.Literal("6h"),
      Type.Literal("24h"),
      Type.Literal("7d"),
      Type.Literal("30d")
    ])
  )
});

const ThresholdsBodySchema = Type.Object({
  cpuPctWarn: Type.Number({ minimum: 1, maximum: 100 }),
  cpuPctCrit: Type.Number({ minimum: 1, maximum: 100 }),
  ramPctWarn: Type.Number({ minimum: 1, maximum: 100 }),
  ramPctCrit: Type.Number({ minimum: 1, maximum: 100 }),
  diskPctWarn: Type.Number({ minimum: 1, maximum: 100 }),
  diskPctCrit: Type.Number({ minimum: 1, maximum: 100 })
});

async function buildNodeSummary(xccRepo: XccRepository, node: XccNodeRecord): Promise<XccNodeSummary> {
  const [latestMetric, services] = await Promise.all([
    xccRepo.getLatestMetric(node.id),
    xccRepo.listServices(node.id)
  ]);

  return {
    id: node.id,
    deviceId: node.deviceId,
    name: node.name,
    hostname: node.hostname,
    location: node.location,
    osInfo: node.osInfo,
    instanceType: node.instanceType,
    cpuCores: node.cpuCores,
    ramTotalMb: node.ramTotalMb,
    diskTotalGb: node.diskTotalGb,
    status: node.status,
    lastHeartbeatAt: node.lastHeartbeatAt ? node.lastHeartbeatAt.toISOString() : null,
    alertThresholds: node.alertThresholds,
    latestMetric,
    services
  };
}

export function registerXccRoutes(
  app: FastifyInstance,
  deps: {
    config: AppConfig;
    authRepo: AuthRepository;
    xccRepo: XccRepository;
    xccService: XccMonitoringService;
  }
): void {
  const { config, authRepo, xccRepo, xccService } = deps;
  const requireIngest = requireScopes(config, authRepo, ["ingest:xcc"]);
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  app.post(
    "/api/v1/ingest/xcc/heartbeat",
    { preHandler: requireIngest, schema: { body: HeartbeatBodySchema } },
    async (request) => {
      const node = await xccService.handleHeartbeat(
        request.auth!,
        request.body as XccHeartbeatRequest
      );
      return { nodeId: node.id, status: node.status };
    }
  );

  app.post(
    "/api/v1/ingest/xcc/metrics/batch",
    { preHandler: requireIngest, schema: { body: MetricsBatchSchema } },
    async (request) => {
      return xccService.handleMetricsBatch(
        request.auth!,
        request.body as XccMetricsBatchRequest
      );
    }
  );

  app.post(
    "/api/v1/ingest/xcc/services",
    { preHandler: requireIngest, schema: { body: ServicesBodySchema } },
    async (request) => {
      return xccService.handleServices(request.auth!, request.body as XccServicesRequest);
    }
  );

  app.get(
    "/api/v1/xcc/nodes",
    { preHandler: requireClient },
    async (request): Promise<{ nodes: XccNodeSummary[] }> => {
      const rows = await xccRepo.listNodesByUser(request.auth!.userId);
      const nodes = await Promise.all(rows.map((node) => buildNodeSummary(xccRepo, node)));
      return { nodes };
    }
  );

  app.get(
    "/api/v1/xcc/nodes/:id",
    { preHandler: requireClient, schema: { params: NodeParamsSchema } },
    async (
      request
    ): Promise<{ node: XccNodeSummary; availabilityEvents: XccAvailabilityEventItem[] }> => {
      const { id } = request.params as { id: string };
      const row = await xccRepo.findNodeById(id, request.auth!.userId);
      if (!row) {
        throw new AppHttpError(404, "XCC_NODE_NOT_FOUND", "XCC server node not found.");
      }
      const [node, availabilityEvents] = await Promise.all([
        buildNodeSummary(xccRepo, row),
        xccRepo.listAvailabilityEvents(row.id, 30)
      ]);
      return { node, availabilityEvents };
    }
  );

  app.get(
    "/api/v1/xcc/nodes/:id/metrics",
    {
      preHandler: requireClient,
      schema: { params: NodeParamsSchema, querystring: MetricsQuerySchema }
    },
    async (request): Promise<XccAnalyticsResponse> => {
      const { id } = request.params as { id: string };
      const { range } = request.query as { range?: PcAnalyticsRange };
      const row = await xccRepo.findNodeById(id, request.auth!.userId);
      if (!row) {
        throw new AppHttpError(404, "XCC_NODE_NOT_FOUND", "XCC server node not found.");
      }
      return xccRepo.queryNodeAnalytics(row.id, range ?? "1h", new Date());
    }
  );

  app.patch(
    "/api/v1/xcc/nodes/:id/thresholds",
    {
      preHandler: requireClient,
      schema: { params: NodeParamsSchema, body: ThresholdsBodySchema }
    },
    async (request): Promise<{ nodeId: string; alertThresholds: XccAlertThresholds }> => {
      const { id } = request.params as { id: string };
      const thresholds = request.body as XccAlertThresholds;
      if (
        thresholds.cpuPctWarn > thresholds.cpuPctCrit ||
        thresholds.ramPctWarn > thresholds.ramPctCrit ||
        thresholds.diskPctWarn > thresholds.diskPctCrit
      ) {
        throw new AppHttpError(
          400,
          "INVALID_THRESHOLDS",
          "Warning thresholds must be less than or equal to critical thresholds."
        );
      }

      const updated = await xccRepo.updateThresholds(id, request.auth!.userId, thresholds);
      if (!updated) {
        throw new AppHttpError(404, "XCC_NODE_NOT_FOUND", "XCC server node not found.");
      }
      return { nodeId: updated.id, alertThresholds: updated.alertThresholds };
    }
  );
}
