import type {
  XccAlertThresholds,
  XccHeartbeatRequest,
  XccMetricPoint,
  XccMetricsBatchRequest,
  XccNodeStatus,
  XccServiceStatusItem,
  XccServicesRequest
} from "@nexus/shared-types";
import { AppHttpError } from "../../errors/http-error.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import type { RealtimeHub } from "../realtime/hub.js";
import type { XccNodeRecord, XccRepository } from "./xcc.repository.js";

const DEFAULT_OFFLINE_TIMEOUT_MS = 45_000;

export function evaluateNodeHealth(
  metric: XccMetricPoint | null,
  thresholds: XccAlertThresholds,
  services: XccServiceStatusItem[]
): { status: XccNodeStatus; reasons: string[] } {
  const reasons: string[] = [];
  let level: XccNodeStatus = "online";

  const elevate = (next: "degraded" | "critical", reason: string) => {
    reasons.push(reason);
    if (next === "critical") {
      level = "critical";
    } else if (level !== "critical") {
      level = "degraded";
    }
  };

  for (const svc of services) {
    if (svc.activeState === "failed") {
      elevate("critical", `Service ${svc.unitName} is failed`);
    }
  }

  if (metric) {
    if (metric.cpuPct >= thresholds.cpuPctCrit) {
      elevate("critical", `CPU ${metric.cpuPct.toFixed(1)}% >= ${thresholds.cpuPctCrit}%`);
    } else if (metric.cpuPct >= thresholds.cpuPctWarn) {
      elevate("degraded", `CPU ${metric.cpuPct.toFixed(1)}% >= ${thresholds.cpuPctWarn}%`);
    }

    const ramPct = metric.ramTotalMb > 0 ? (metric.ramUsedMb / metric.ramTotalMb) * 100 : 0;
    if (ramPct >= thresholds.ramPctCrit) {
      elevate("critical", `RAM ${ramPct.toFixed(1)}% >= ${thresholds.ramPctCrit}%`);
    } else if (ramPct >= thresholds.ramPctWarn) {
      elevate("degraded", `RAM ${ramPct.toFixed(1)}% >= ${thresholds.ramPctWarn}%`);
    }

    const diskPct = metric.diskTotalGb > 0 ? (metric.diskUsedGb / metric.diskTotalGb) * 100 : 0;
    if (diskPct >= thresholds.diskPctCrit) {
      elevate("critical", `Disk ${diskPct.toFixed(1)}% >= ${thresholds.diskPctCrit}%`);
    } else if (diskPct >= thresholds.diskPctWarn) {
      elevate("degraded", `Disk ${diskPct.toFixed(1)}% >= ${thresholds.diskPctWarn}%`);
    }
  }

  return { status: level, reasons };
}

export class XccMonitoringService {
  constructor(
    private readonly deps: {
      xccRepo: XccRepository;
      notificationDispatcher: NotificationDispatcher;
      realtimeHub: RealtimeHub;
    }
  ) {}

  async handleHeartbeat(
    auth: { userId: string; deviceId: string },
    body: XccHeartbeatRequest
  ): Promise<XccNodeRecord> {
    const now = new Date();
    const { node, previousStatus } = await this.deps.xccRepo.upsertNodeHeartbeat({
      userId: auth.userId,
      deviceId: auth.deviceId,
      name: body.name?.trim() || body.hostname,
      hostname: body.hostname,
      location: body.location ?? null,
      osInfo: body.osInfo,
      instanceType: body.instanceType ?? "amazon_k2_ubuntu",
      cpuCores: body.cpuCores,
      ramTotalMb: body.ramTotalMb,
      diskTotalGb: body.diskTotalGb,
      seenAt: now
    });

    if (previousStatus === null) {
      await this.deps.xccRepo.appendAvailabilityEvent(
        node.id,
        "node_registered",
        `${node.name} (${node.hostname}) registered.`
      );
    } else if (previousStatus === "offline") {
      await this.deps.xccRepo.appendAvailabilityEvent(
        node.id,
        "node_online",
        `${node.name} reconnected.`
      );
      this.deps.realtimeHub.publishToUser(auth.userId, "xcc.status", {
        nodeId: node.id,
        name: node.name,
        status: node.status,
        at: now.toISOString()
      });
      await this.deps.notificationDispatcher.emit({
        userId: auth.userId,
        category: "xcc_node_status",
        priority: "normal",
        title: `XCC Node Online: ${node.name}`,
        body: `${node.name} reconnected to Nexus.`,
        deepLink: "nexus://xcc",
        sourceRef: { nodeId: node.id }
      });
    }

    return node;
  }

  private async reconcileNodeStatus(
    node: XccNodeRecord,
    metric: XccMetricPoint | null,
    services: XccServiceStatusItem[]
  ): Promise<XccNodeStatus> {
    const evaluation = evaluateNodeHealth(metric, node.alertThresholds, services);
    if (evaluation.status !== node.status) {
      await this.deps.xccRepo.updateNodeStatus(node.id, evaluation.status);
      const summary =
        evaluation.reasons.length > 0 ? evaluation.reasons.join("; ") : "Metrics within normal range.";
      await this.deps.xccRepo.appendAvailabilityEvent(
        node.id,
        `status_${evaluation.status}`,
        `${node.name} transitioned ${node.status} -> ${evaluation.status}: ${summary}`
      );
      this.deps.realtimeHub.publishToUser(node.userId, "xcc.status", {
        nodeId: node.id,
        name: node.name,
        status: evaluation.status,
        reasons: evaluation.reasons
      });

      if (evaluation.status === "critical" || evaluation.status === "degraded") {
        const hasServiceFailure = services.some((s) => s.activeState === "failed");
        await this.deps.notificationDispatcher.emit({
          userId: node.userId,
          category: hasServiceFailure ? "xcc_service_alert" : "xcc_resource",
          priority: evaluation.status === "critical" ? "high" : "normal",
          title: `XCC ${evaluation.status === "critical" ? "Critical" : "Warning"}: ${node.name}`,
          body: summary,
          deepLink: "nexus://xcc",
          sourceRef: { nodeId: node.id }
        });
      }
    }
    return evaluation.status;
  }

  async handleMetricsBatch(
    auth: { userId: string; deviceId: string },
    body: XccMetricsBatchRequest
  ): Promise<{ insertedCount: number; status: XccNodeStatus }> {
    const node = await this.deps.xccRepo.findNodeByDeviceId(auth.deviceId);
    if (!node) {
      throw new AppHttpError(409, "XCC_NODE_NOT_REGISTERED", "Send XCC heartbeat before posting metrics.");
    }

    const now = new Date();
    const insertedCount = await this.deps.xccRepo.insertMetricsBatch(node.id, body.samples, now);
    const latest = body.samples[body.samples.length - 1] ?? null;
    const services = await this.deps.xccRepo.listServices(node.id);
    const status = await this.reconcileNodeStatus(node, latest, services);

    if (latest) {
      this.deps.realtimeHub.publishToUser(auth.userId, "xcc.telemetry", {
        nodeId: node.id,
        name: node.name,
        status,
        metric: latest
      });
    }

    return { insertedCount, status };
  }

  async handleServices(
    auth: { userId: string; deviceId: string },
    body: XccServicesRequest
  ): Promise<{ status: XccNodeStatus }> {
    const node = await this.deps.xccRepo.findNodeByDeviceId(auth.deviceId);
    if (!node) {
      throw new AppHttpError(409, "XCC_NODE_NOT_REGISTERED", "Send XCC heartbeat before posting services.");
    }

    await this.deps.xccRepo.upsertServices(node.id, body.services, new Date());
    const [latest, services] = await Promise.all([
      this.deps.xccRepo.getLatestMetric(node.id),
      this.deps.xccRepo.listServices(node.id)
    ]);
    const status = await this.reconcileNodeStatus(node, latest, services);
    return { status };
  }

  async checkOfflineNodes(
    now = new Date(),
    timeoutMs = DEFAULT_OFFLINE_TIMEOUT_MS
  ): Promise<number> {
    const cutoff = new Date(now.getTime() - timeoutMs);
    const turnedOffline = await this.deps.xccRepo.markStaleNodesOffline(cutoff);

    for (const node of turnedOffline) {
      await this.deps.xccRepo.appendAvailabilityEvent(
        node.id,
        "node_offline",
        `No heartbeat received from ${node.name} before cutoff.`
      );
      this.deps.realtimeHub.publishToUser(node.userId, "xcc.status", {
        nodeId: node.id,
        name: node.name,
        status: "offline",
        lastHeartbeatAt: node.lastHeartbeatAt?.toISOString() ?? null
      });
      await this.deps.notificationDispatcher.emit({
        userId: node.userId,
        category: "xcc_node_status",
        priority: "high",
        title: `XCC Node Offline: ${node.name}`,
        body: `No telemetry heartbeat received from ${node.name}.`,
        deepLink: "nexus://xcc",
        sourceRef: { nodeId: node.id }
      });
    }

    return turnedOffline.length;
  }
}
