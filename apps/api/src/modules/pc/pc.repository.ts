import { and, desc, eq, inArray, lt } from "drizzle-orm";
import type {
  PcDiskHealthInfo,
  PcMetricPoint,
  PcNetworkConnectionInfo,
  PcProcessInfo,
  PcStaticInventory,
  PcStatus
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import { pcHosts, pcLiveSnapshots, pcMetricsRaw, pcProcessSamples } from "../../db/schema.js";

export interface PcHostRecord {
  id: string;
  userId: string;
  deviceId: string;
  hostname: string;
  osVersion: string;
  cpuModel: string;
  gpuModel: string;
  ramTotalMb: number;
  motherboard: string;
  status: PcStatus;
  lastHeartbeatAt: Date | null;
  bootTimeAt: Date | null;
  staticInventory: PcStaticInventory | null;
  createdAt: Date;
}

export interface PcLiveSnapshotRecord {
  hostId: string;
  processes: PcProcessInfo[];
  networkConnections: PcNetworkConnectionInfo[];
  disksHealth: PcDiskHealthInfo[];
  updatedAt: Date;
}

export interface PcRepository {
  upsertHostHeartbeat(input: {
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
  }): Promise<{ host: PcHostRecord; previousStatus: PcStatus | null }>;
  findHostByDeviceId(deviceId: string): Promise<PcHostRecord | null>;
  findHostById(hostId: string, userId: string): Promise<PcHostRecord | null>;
  listHostsByUser(userId: string): Promise<PcHostRecord[]>;
  insertMetricsBatch(hostId: string, samples: PcMetricPoint[]): Promise<number>;
  getLatestMetric(hostId: string): Promise<PcMetricPoint | null>;
  upsertLiveSnapshot(input: {
    hostId: string;
    updatedAt: Date;
    processes: PcProcessInfo[];
    networkConnections: PcNetworkConnectionInfo[];
    disksHealth: PcDiskHealthInfo[];
  }): Promise<void>;
  insertProcessSamples(hostId: string, recordedAt: Date, processes: PcProcessInfo[]): Promise<number>;
  getLiveSnapshot(hostId: string): Promise<PcLiveSnapshotRecord | null>;
  updateInventory(hostId: string, inventory: PcStaticInventory): Promise<void>;
  markStaleHostsOffline(cutoff: Date, now: Date): Promise<PcHostRecord[]>;
}

export class DrizzlePcRepository implements PcRepository {
  constructor(private readonly db: NexusDb) {}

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
    const [existing] = await this.db
      .select()
      .from(pcHosts)
      .where(eq(pcHosts.deviceId, input.deviceId))
      .limit(1);

    const [row] = await this.db
      .insert(pcHosts)
      .values({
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
        bootTimeAt: input.bootTimeAt
      })
      .onConflictDoUpdate({
        target: pcHosts.deviceId,
        set: {
          hostname: input.hostname,
          osVersion: input.osVersion,
          cpuModel: input.cpuModel,
          gpuModel: input.gpuModel,
          ramTotalMb: input.ramTotalMb,
          motherboard: input.motherboard,
          status: "online",
          lastHeartbeatAt: input.seenAt,
          bootTimeAt: input.bootTimeAt
        }
      })
      .returning();

    if (!row) throw new Error("Failed to upsert PC host.");
    return { host: row, previousStatus: existing ? existing.status : null };
  }

  async findHostByDeviceId(deviceId: string): Promise<PcHostRecord | null> {
    const [row] = await this.db
      .select()
      .from(pcHosts)
      .where(eq(pcHosts.deviceId, deviceId))
      .limit(1);
    return row ?? null;
  }

  async findHostById(hostId: string, userId: string): Promise<PcHostRecord | null> {
    const [row] = await this.db
      .select()
      .from(pcHosts)
      .where(and(eq(pcHosts.id, hostId), eq(pcHosts.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async listHostsByUser(userId: string): Promise<PcHostRecord[]> {
    return this.db
      .select()
      .from(pcHosts)
      .where(eq(pcHosts.userId, userId))
      .orderBy(desc(pcHosts.createdAt));
  }

  async insertMetricsBatch(hostId: string, samples: PcMetricPoint[]): Promise<number> {
    if (samples.length === 0) return 0;
    const inserted = await this.db
      .insert(pcMetricsRaw)
      .values(
        samples.map((s) => ({
          hostId,
          recordedAt: new Date(s.recordedAt),
          cpuPct: s.cpuPct,
          cpuTempC: s.cpuTempC,
          gpuPct: s.gpuPct,
          gpuTempC: s.gpuTempC,
          gpuVramUsedMb: s.gpuVramUsedMb,
          gpuVramTotalMb: s.gpuVramTotalMb,
          ramUsedMb: s.ramUsedMb,
          ramTotalMb: s.ramTotalMb,
          diskUsedPct: s.diskUsedPct,
          diskReadKbps: s.diskReadKbps,
          diskWriteKbps: s.diskWriteKbps,
          netUpKbps: s.netUpKbps,
          netDownKbps: s.netDownKbps,
          uptimeSec: s.uptimeSec
        }))
      )
      .onConflictDoNothing()
      .returning({ recordedAt: pcMetricsRaw.recordedAt });

    await this.db
      .update(pcHosts)
      .set({ status: "online", lastHeartbeatAt: new Date() })
      .where(eq(pcHosts.id, hostId));

    return inserted.length;
  }

  async getLatestMetric(hostId: string): Promise<PcMetricPoint | null> {
    const [row] = await this.db
      .select()
      .from(pcMetricsRaw)
      .where(eq(pcMetricsRaw.hostId, hostId))
      .orderBy(desc(pcMetricsRaw.recordedAt))
      .limit(1);
    if (!row) return null;

    return {
      recordedAt: row.recordedAt.toISOString(),
      cpuPct: row.cpuPct,
      cpuTempC: row.cpuTempC,
      gpuPct: row.gpuPct,
      gpuTempC: row.gpuTempC,
      gpuVramUsedMb: row.gpuVramUsedMb,
      gpuVramTotalMb: row.gpuVramTotalMb,
      ramUsedMb: row.ramUsedMb,
      ramTotalMb: row.ramTotalMb,
      diskUsedPct: row.diskUsedPct,
      diskReadKbps: row.diskReadKbps,
      diskWriteKbps: row.diskWriteKbps,
      netUpKbps: row.netUpKbps,
      netDownKbps: row.netDownKbps,
      uptimeSec: row.uptimeSec
    };
  }

  async upsertLiveSnapshot(input: {
    hostId: string;
    updatedAt: Date;
    processes: PcProcessInfo[];
    networkConnections: PcNetworkConnectionInfo[];
    disksHealth: PcDiskHealthInfo[];
  }): Promise<void> {
    await this.db
      .insert(pcLiveSnapshots)
      .values({
        hostId: input.hostId,
        processes: input.processes,
        networkConnections: input.networkConnections,
        disksHealth: input.disksHealth,
        updatedAt: input.updatedAt
      })
      .onConflictDoUpdate({
        target: pcLiveSnapshots.hostId,
        set: {
          processes: input.processes,
          networkConnections: input.networkConnections,
          disksHealth: input.disksHealth,
          updatedAt: input.updatedAt
        }
      });
  }

  async insertProcessSamples(
    hostId: string,
    recordedAt: Date,
    processes: PcProcessInfo[]
  ): Promise<number> {
    if (processes.length === 0) return 0;
    await this.db.insert(pcProcessSamples).values(
      processes.map((p) => ({
        hostId,
        recordedAt,
        pid: p.pid,
        processName: p.processName,
        exePath: p.exePath,
        cpuPct: p.cpuPct,
        ramMb: p.ramMb,
        gpuPct: p.gpuPct,
        diskKbps: p.diskKbps,
        netKbps: p.netKbps,
        startedAt: p.startedAt ? new Date(p.startedAt) : null
      }))
    );
    return processes.length;
  }

  async getLiveSnapshot(hostId: string): Promise<PcLiveSnapshotRecord | null> {
    const [row] = await this.db
      .select()
      .from(pcLiveSnapshots)
      .where(eq(pcLiveSnapshots.hostId, hostId))
      .limit(1);
    return row ?? null;
  }

  async updateInventory(hostId: string, inventory: PcStaticInventory): Promise<void> {
    await this.db
      .update(pcHosts)
      .set({ staticInventory: inventory, lastHeartbeatAt: new Date() })
      .where(eq(pcHosts.id, hostId));
  }

  async markStaleHostsOffline(cutoff: Date, _now: Date): Promise<PcHostRecord[]> {
    const stale = await this.db
      .select()
      .from(pcHosts)
      .where(and(eq(pcHosts.status, "online"), lt(pcHosts.lastHeartbeatAt, cutoff)));
    if (stale.length === 0) return [];

    const ids = stale.map((h) => h.id);
    await this.db
      .update(pcHosts)
      .set({ status: "offline" })
      .where(inArray(pcHosts.id, ids));

    return stale.map((h) => ({ ...h, status: "offline" as const }));
  }
}
