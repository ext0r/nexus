import type {
  PcHeartbeatRequest,
  PcInventoryRequest,
  PcLiveSnapshotRequest,
  PcMetricsBatchRequest
} from "@nexus/shared-types";
import { AppHttpError } from "../../errors/http-error.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import type { RealtimeHub } from "../realtime/hub.js";
import type { PcHostRecord, PcRepository } from "./pc.repository.js";

const DEFAULT_OFFLINE_TIMEOUT_MS = 45_000;

export class PcMonitoringService {
  constructor(
    private readonly deps: {
      pcRepo: PcRepository;
      notificationDispatcher: NotificationDispatcher;
      realtimeHub: RealtimeHub;
    }
  ) {}

  async handleHeartbeat(
    auth: { userId: string; deviceId: string },
    body: PcHeartbeatRequest
  ): Promise<PcHostRecord> {
    const now = new Date();
    const { host, previousStatus } = await this.deps.pcRepo.upsertHostHeartbeat({
      userId: auth.userId,
      deviceId: auth.deviceId,
      hostname: body.hostname,
      osVersion: body.osVersion,
      cpuModel: body.cpuModel,
      gpuModel: body.gpuModel,
      ramTotalMb: body.ramTotalMb,
      motherboard: body.motherboard,
      bootTimeAt: new Date(body.bootTimeAt),
      seenAt: now
    });

    if (previousStatus === "offline") {
      this.deps.realtimeHub.publishToUser(auth.userId, "pc.status", {
        hostId: host.id,
        hostname: host.hostname,
        status: "online",
        at: now.toISOString()
      });
      await this.deps.notificationDispatcher.emit({
        userId: auth.userId,
        category: "pc_connection",
        priority: "normal",
        title: `PC Online: ${host.hostname}`,
        body: `${host.hostname} reconnected to Nexus.`,
        deepLink: "nexus://pc",
        sourceRef: { hostId: host.id }
      });
    }

    return host;
  }

  async handleMetricsBatch(
    auth: { userId: string; deviceId: string },
    body: PcMetricsBatchRequest
  ): Promise<{ insertedCount: number }> {
    const host = await this.deps.pcRepo.findHostByDeviceId(auth.deviceId);
    if (!host) {
      throw new AppHttpError(409, "PC_NOT_REGISTERED", "Send PC heartbeat before posting metrics.");
    }

    const insertedCount = await this.deps.pcRepo.insertMetricsBatch(host.id, body.samples);
    const latest = body.samples[body.samples.length - 1];
    if (latest) {
      this.deps.realtimeHub.publishToUser(auth.userId, "pc.telemetry", {
        hostId: host.id,
        hostname: host.hostname,
        metric: latest
      });

      if (latest.diskUsedPct >= 92) {
        await this.deps.notificationDispatcher.emit({
          userId: auth.userId,
          category: "pc_storage",
          priority: "high",
          title: `Low Disk Space: ${host.hostname}`,
          body: `Disk usage reached ${latest.diskUsedPct.toFixed(1)}%.`,
          deepLink: "nexus://pc",
          sourceRef: { hostId: host.id }
        });
      }

      if (
        (latest.cpuTempC !== null && latest.cpuTempC >= 95) ||
        (latest.gpuTempC !== null && latest.gpuTempC >= 90)
      ) {
        await this.deps.notificationDispatcher.emit({
          userId: auth.userId,
          category: "pc_resource",
          priority: "high",
          title: `High Temperature: ${host.hostname}`,
          body: `CPU ${latest.cpuTempC ?? "N/A"}C, GPU ${latest.gpuTempC ?? "N/A"}C.`,
          deepLink: "nexus://pc",
          sourceRef: { hostId: host.id }
        });
      }
    }

    return { insertedCount };
  }

  async handleLiveSnapshot(
    auth: { userId: string; deviceId: string },
    body: PcLiveSnapshotRequest
  ): Promise<{ storedProcesses: number }> {
    const host = await this.deps.pcRepo.findHostByDeviceId(auth.deviceId);
    if (!host) {
      throw new AppHttpError(409, "PC_NOT_REGISTERED", "Send PC heartbeat before posting snapshot.");
    }

    const recordedAt = new Date(body.recordedAt);
    await this.deps.pcRepo.upsertLiveSnapshot({
      hostId: host.id,
      updatedAt: recordedAt,
      processes: body.processes,
      networkConnections: body.networkConnections,
      disksHealth: body.disksHealth
    });

    const notableProcesses = body.processes
      .filter((p) => p.cpuPct >= 2 || p.ramMb >= 150)
      .slice(0, 15);
    const storedProcesses = await this.deps.pcRepo.insertProcessSamples(
      host.id,
      recordedAt,
      notableProcesses
    );

    return { storedProcesses };
  }

  async handleInventory(
    auth: { userId: string; deviceId: string },
    body: PcInventoryRequest
  ): Promise<void> {
    const host = await this.deps.pcRepo.findHostByDeviceId(auth.deviceId);
    if (!host) {
      throw new AppHttpError(409, "PC_NOT_REGISTERED", "Send PC heartbeat before posting inventory.");
    }
    await this.deps.pcRepo.updateInventory(host.id, body.inventory);
  }

  async checkOfflineHosts(
    now = new Date(),
    timeoutMs = DEFAULT_OFFLINE_TIMEOUT_MS
  ): Promise<number> {
    const cutoff = new Date(now.getTime() - timeoutMs);
    const turnedOffline = await this.deps.pcRepo.markStaleHostsOffline(cutoff, now);

    for (const host of turnedOffline) {
      this.deps.realtimeHub.publishToUser(host.userId, "pc.status", {
        hostId: host.id,
        hostname: host.hostname,
        status: "offline",
        lastHeartbeatAt: host.lastHeartbeatAt?.toISOString() ?? null
      });
      await this.deps.notificationDispatcher.emit({
        userId: host.userId,
        category: "pc_connection",
        priority: "normal",
        title: `PC Offline: ${host.hostname}`,
        body: `No telemetry heartbeat received from ${host.hostname}.`,
        deepLink: "nexus://pc",
        sourceRef: { hostId: host.id }
      });
    }

    return turnedOffline.length;
  }
}
