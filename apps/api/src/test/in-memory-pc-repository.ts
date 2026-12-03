import { randomUUID } from "node:crypto";
import type {
  PcDiskHealthInfo,
  PcMetricPoint,
  PcNetworkConnectionInfo,
  PcProcessInfo,
  PcStaticInventory,
  PcStatus
} from "@nexus/shared-types";
import type {
  PcHostRecord,
  PcLiveSnapshotRecord,
  PcRepository
} from "../modules/pc/pc.repository.js";

export class InMemoryPcRepository implements PcRepository {
  private hosts: PcHostRecord[] = [];
  private metrics: Array<PcMetricPoint & { hostId: string }> = [];
  private processSamples: Array<PcProcessInfo & { hostId: string; recordedAt: string }> = [];
  private snapshots = new Map<string, PcLiveSnapshotRecord>();

  async upsertHostHeartbeat(input: {
    userId: string;
    deviceId: string;
    hostname: string;
    osVersion: string;
    cpuModel: string;
    gpuModel: string;
    ramTotalMb: number;
    motherboard: string;
    bootTimeAt: Date;
    seenAt: Date;
  }): Promise<{ host: PcHostRecord; previousStatus: PcStatus | null }> {
    const existing = this.hosts.find((h) => h.deviceId === input.deviceId);
    if (!existing) {
      const created: PcHostRecord = {
        id: randomUUID(),
        userId: input.userId,
        deviceId: input.deviceId,
        hostname: input.hostname,
        osVersion: input.osVersion,
        cpuModel: input.cpuModel,
        gpuModel: input.gpuModel,
        ramTotalMb: input.ramTotalMb,
        motherboard: input.motherboard,
        status: "online",
        lastHeartbeatAt: input.seenAt,
        bootTimeAt: input.bootTimeAt,
        staticInventory: null,
        createdAt: new Date()
      };
      this.hosts.push(created);
      return { host: created, previousStatus: null };
    }

    const previousStatus = existing.status;
    existing.hostname = input.hostname;
    existing.osVersion = input.osVersion;
    existing.cpuModel = input.cpuModel;
    existing.gpuModel = input.gpuModel;
    existing.ramTotalMb = input.ramTotalMb;
    existing.motherboard = input.motherboard;
    existing.status = "online";
    existing.lastHeartbeatAt = input.seenAt;
    existing.bootTimeAt = input.bootTimeAt;
    return { host: existing, previousStatus };
  }

  async findHostByDeviceId(deviceId: string): Promise<PcHostRecord | null> {
    return this.hosts.find((h) => h.deviceId === deviceId) ?? null;
  }

  async findHostById(hostId: string, userId: string): Promise<PcHostRecord | null> {
    return this.hosts.find((h) => h.id === hostId && h.userId === userId) ?? null;
  }

  async listHostsByUser(userId: string): Promise<PcHostRecord[]> {
    return this.hosts
      .filter((h) => h.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async insertMetricsBatch(hostId: string, samples: PcMetricPoint[]): Promise<number> {
    let added = 0;
    for (const s of samples) {
      const dup = this.metrics.some(
        (m) => m.hostId === hostId && m.recordedAt === s.recordedAt
      );
      if (!dup) {
        this.metrics.push({ ...s, hostId });
        added += 1;
      }
    }
    const host = this.hosts.find((h) => h.id === hostId);
    if (host) {
      host.status = "online";
      host.lastHeartbeatAt = new Date();
    }
    return added;
  }

  async getLatestMetric(hostId: string): Promise<PcMetricPoint | null> {
    const list = this.metrics
      .filter((m) => m.hostId === hostId)
      .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
    const latest = list[0];
    if (!latest) return null;
    const { hostId: _ignored, ...point } = latest;
    return point;
  }

  async upsertLiveSnapshot(input: {
    hostId: string;
    updatedAt: Date;
    processes: PcProcessInfo[];
    networkConnections: PcNetworkConnectionInfo[];
    disksHealth: PcDiskHealthInfo[];
  }): Promise<void> {
    this.snapshots.set(input.hostId, {
      hostId: input.hostId,
      processes: input.processes,
      networkConnections: input.networkConnections,
      disksHealth: input.disksHealth,
      updatedAt: input.updatedAt
    });
  }

  async insertProcessSamples(
    hostId: string,
    recordedAt: Date,
    processes: PcProcessInfo[]
  ): Promise<number> {
    for (const p of processes) {
      this.processSamples.push({ ...p, hostId, recordedAt: recordedAt.toISOString() });
    }
    return processes.length;
  }

  async getLiveSnapshot(hostId: string): Promise<PcLiveSnapshotRecord | null> {
    return this.snapshots.get(hostId) ?? null;
  }

  async updateInventory(hostId: string, inventory: PcStaticInventory): Promise<void> {
    const host = this.hosts.find((h) => h.id === hostId);
    if (host) {
      host.staticInventory = inventory;
      host.lastHeartbeatAt = new Date();
    }
  }

  async markStaleHostsOffline(cutoff: Date, _now: Date): Promise<PcHostRecord[]> {
    const changed: PcHostRecord[] = [];
    for (const host of this.hosts) {
      if (
        host.status === "online" &&
        host.lastHeartbeatAt &&
        host.lastHeartbeatAt.getTime() < cutoff.getTime()
      ) {
        host.status = "offline";
        changed.push({ ...host });
      }
    }
    return changed;
  }
}
