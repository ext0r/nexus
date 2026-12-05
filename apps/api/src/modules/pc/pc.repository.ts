import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type {
  PcAlertLevel,
  PcAlertThresholds,
  PcAnalyticsRange,
  PcAnalyticsResponse,
  PcDiskHealthInfo,
  PcMetricPoint,
  PcNetworkConnectionInfo,
  PcProcessHistoryItem,
  PcProcessInfo,
  PcStaticInventory,
  PcStatus
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import { pcHosts, pcLiveSnapshots, pcMetricsRaw, pcProcessSamples } from "../../db/schema.js";
import {
  ANALYTICS_RANGE_CONFIG,
  buildGapfilledAnalyticsResponse,
  roundMetric,
  type RawAnalyticsBucketRow
} from "./analytics.js";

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
  alertThresholds: PcAlertThresholds | null;
  alertLevel: PcAlertLevel;
  alertReasons: string[];
  alertAt: Date | null;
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
  updateAlertState(hostId: string, state: { level: PcAlertLevel; reasons: string[]; alertAt: Date | null }): Promise<void>;
  updateThresholds(hostId: string, userId: string, thresholds: PcAlertThresholds): Promise<boolean>;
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
  queryAnalytics(hostId: string, range: PcAnalyticsRange, now?: Date): Promise<PcAnalyticsResponse>;
  queryProcessHistory(
    hostId: string,
    from: Date,
    to: Date,
    limit: number
  ): Promise<PcProcessHistoryItem[]>;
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

  async updateAlertState(hostId: string, state: { level: PcAlertLevel; reasons: string[]; alertAt: Date | null }): Promise<void> {
    await this.db
      .update(pcHosts)
      .set({ alertLevel: state.level, alertReasons: state.reasons, ...(state.alertAt ? { alertAt: state.alertAt } : {}) })
      .where(eq(pcHosts.id, hostId));
  }

  async updateThresholds(hostId: string, userId: string, thresholds: PcAlertThresholds): Promise<boolean> {
    const rows = await this.db
      .update(pcHosts)
      .set({ alertThresholds: thresholds })
      .where(and(eq(pcHosts.id, hostId), eq(pcHosts.userId, userId)))
      .returning({ id: pcHosts.id });
    return rows.length > 0;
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

  async queryAnalytics(
    hostId: string,
    range: PcAnalyticsRange,
    now: Date = new Date()
  ): Promise<PcAnalyticsResponse> {
    const cfg = ANALYTICS_RANGE_CONFIG[range];
    const toMs = now.getTime();
    const fromMs = toMs - cfg.windowSec * 1000;
    const fromDate = new Date(fromMs);
    const toDate = new Date(toMs);
    const intervalLiteral = `${cfg.bucketIntervalSec} seconds`;

    interface DbBucketRow {
      bucket_epoch_ms: number | string;
      cpu_pct_avg: number | null;
      cpu_pct_max: number | null;
      cpu_temp_c_avg: number | null;
      gpu_pct_avg: number | null;
      gpu_temp_c_avg: number | null;
      gpu_vram_used_mb_avg: number | null;
      ram_used_mb_avg: number | null;
      ram_total_mb_avg: number | null;
      disk_used_pct_avg: number | null;
      disk_read_kbps_avg: number | null;
      disk_write_kbps_avg: number | null;
      net_up_kbps_avg: number | null;
      net_down_kbps_avg: number | null;
      sample_count: number | string;
    }

    let resultRows: DbBucketRow[] = [];

    if (cfg.source === "raw") {
      const res = await this.db.execute(sql`
        SELECT
          (EXTRACT(EPOCH FROM time_bucket(${intervalLiteral}::interval, recorded_at)) * 1000)::bigint AS bucket_epoch_ms,
          AVG(cpu_pct) AS cpu_pct_avg,
          MAX(cpu_pct) AS cpu_pct_max,
          AVG(cpu_temp_c) AS cpu_temp_c_avg,
          AVG(gpu_pct) AS gpu_pct_avg,
          AVG(gpu_temp_c) AS gpu_temp_c_avg,
          AVG(gpu_vram_used_mb) AS gpu_vram_used_mb_avg,
          AVG(ram_used_mb) AS ram_used_mb_avg,
          AVG(ram_total_mb) AS ram_total_mb_avg,
          AVG(disk_used_pct) AS disk_used_pct_avg,
          AVG(disk_read_kbps) AS disk_read_kbps_avg,
          AVG(disk_write_kbps) AS disk_write_kbps_avg,
          AVG(net_up_kbps) AS net_up_kbps_avg,
          AVG(net_down_kbps) AS net_down_kbps_avg,
          COUNT(*)::int AS sample_count
        FROM pc_metrics_raw
        WHERE host_id = ${hostId}::uuid
          AND recorded_at >= ${fromDate}
          AND recorded_at <= ${toDate}
        GROUP BY 1
        ORDER BY 1 ASC
      `);
      resultRows = res.rows as unknown as DbBucketRow[];
    } else {
      const viewName = sql.raw(cfg.source);
      const res = await this.db.execute(sql`
        SELECT
          (EXTRACT(EPOCH FROM time_bucket(${intervalLiteral}::interval, bucket)) * 1000)::bigint AS bucket_epoch_ms,
          SUM(cpu_pct_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS cpu_pct_avg,
          MAX(cpu_pct_max) AS cpu_pct_max,
          SUM(COALESCE(cpu_temp_c_avg, 0) * CASE WHEN cpu_temp_c_avg IS NULL THEN 0 ELSE sample_count END)
            / NULLIF(SUM(CASE WHEN cpu_temp_c_avg IS NULL THEN 0 ELSE sample_count END), 0) AS cpu_temp_c_avg,
          SUM(COALESCE(gpu_pct_avg, 0) * CASE WHEN gpu_pct_avg IS NULL THEN 0 ELSE sample_count END)
            / NULLIF(SUM(CASE WHEN gpu_pct_avg IS NULL THEN 0 ELSE sample_count END), 0) AS gpu_pct_avg,
          SUM(COALESCE(gpu_temp_c_avg, 0) * CASE WHEN gpu_temp_c_avg IS NULL THEN 0 ELSE sample_count END)
            / NULLIF(SUM(CASE WHEN gpu_temp_c_avg IS NULL THEN 0 ELSE sample_count END), 0) AS gpu_temp_c_avg,
          SUM(COALESCE(gpu_vram_used_mb_avg, 0) * CASE WHEN gpu_vram_used_mb_avg IS NULL THEN 0 ELSE sample_count END)
            / NULLIF(SUM(CASE WHEN gpu_vram_used_mb_avg IS NULL THEN 0 ELSE sample_count END), 0) AS gpu_vram_used_mb_avg,
          SUM(ram_used_mb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS ram_used_mb_avg,
          SUM(ram_total_mb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS ram_total_mb_avg,
          SUM(disk_used_pct_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS disk_used_pct_avg,
          SUM(disk_read_kbps_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS disk_read_kbps_avg,
          SUM(disk_write_kbps_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS disk_write_kbps_avg,
          SUM(net_up_kbps_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS net_up_kbps_avg,
          SUM(net_down_kbps_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS net_down_kbps_avg,
          SUM(sample_count)::int AS sample_count
        FROM ${viewName}
        WHERE host_id = ${hostId}::uuid
          AND bucket >= ${fromDate}
          AND bucket <= ${toDate}
        GROUP BY 1
        ORDER BY 1 ASC
      `);
      resultRows = res.rows as unknown as DbBucketRow[];
    }

    const rowsByBucketMs = new Map<number, RawAnalyticsBucketRow>();
    for (const r of resultRows) {
      const bucketMs = Number(r.bucket_epoch_ms);
      rowsByBucketMs.set(bucketMs, {
        bucketMs,
        cpuPctAvg: r.cpu_pct_avg === null ? null : Number(r.cpu_pct_avg),
        cpuPctMax: r.cpu_pct_max === null ? null : Number(r.cpu_pct_max),
        cpuTempCAvg: r.cpu_temp_c_avg === null ? null : Number(r.cpu_temp_c_avg),
        gpuPctAvg: r.gpu_pct_avg === null ? null : Number(r.gpu_pct_avg),
        gpuTempCAvg: r.gpu_temp_c_avg === null ? null : Number(r.gpu_temp_c_avg),
        gpuVramUsedMbAvg: r.gpu_vram_used_mb_avg === null ? null : Number(r.gpu_vram_used_mb_avg),
        ramUsedMbAvg: r.ram_used_mb_avg === null ? null : Number(r.ram_used_mb_avg),
        ramTotalMbAvg: r.ram_total_mb_avg === null ? null : Number(r.ram_total_mb_avg),
        diskUsedPctAvg: r.disk_used_pct_avg === null ? null : Number(r.disk_used_pct_avg),
        diskReadKbpsAvg: r.disk_read_kbps_avg === null ? null : Number(r.disk_read_kbps_avg),
        diskWriteKbpsAvg: r.disk_write_kbps_avg === null ? null : Number(r.disk_write_kbps_avg),
        netUpKbpsAvg: r.net_up_kbps_avg === null ? null : Number(r.net_up_kbps_avg),
        netDownKbpsAvg: r.net_down_kbps_avg === null ? null : Number(r.net_down_kbps_avg),
        sampleCount: Number(r.sample_count)
      });
    }

    return buildGapfilledAnalyticsResponse({
      hostId,
      range,
      fromMs,
      toMs,
      bucketIntervalSec: cfg.bucketIntervalSec,
      rowsByBucketMs
    });
  }

  async queryProcessHistory(
    hostId: string,
    from: Date,
    to: Date,
    limit: number
  ): Promise<PcProcessHistoryItem[]> {
    interface DbProcessHistoryRow {
      process_name: string;
      exe_path: string | null;
      peak_cpu_pct: number | string;
      avg_cpu_pct: number | string;
      peak_ram_mb: number | string;
      avg_ram_mb: number | string;
      sample_count: number | string;
      first_seen_at: Date | string;
      last_seen_at: Date | string;
    }

    const res = await this.db.execute(sql`
      SELECT
        process_name,
        exe_path,
        MAX(cpu_pct) AS peak_cpu_pct,
        AVG(cpu_pct) AS avg_cpu_pct,
        MAX(ram_mb) AS peak_ram_mb,
        AVG(ram_mb) AS avg_ram_mb,
        COUNT(*)::int AS sample_count,
        MIN(recorded_at) AS first_seen_at,
        MAX(recorded_at) AS last_seen_at
      FROM pc_process_samples
      WHERE host_id = ${hostId}::uuid
        AND recorded_at >= ${from}
        AND recorded_at <= ${to}
      GROUP BY process_name, exe_path
      ORDER BY peak_ram_mb DESC, peak_cpu_pct DESC
      LIMIT ${limit}
    `);

    return (res.rows as unknown as DbProcessHistoryRow[]).map((row) => ({
      processName: row.process_name,
      exePath: row.exe_path,
      peakCpuPct: roundMetric(Number(row.peak_cpu_pct)) ?? 0,
      avgCpuPct: roundMetric(Number(row.avg_cpu_pct)) ?? 0,
      peakRamMb: roundMetric(Number(row.peak_ram_mb)) ?? 0,
      avgRamMb: roundMetric(Number(row.avg_ram_mb)) ?? 0,
      sampleCount: Number(row.sample_count),
      firstSeenAt: new Date(row.first_seen_at).toISOString(),
      lastSeenAt: new Date(row.last_seen_at).toISOString()
    }));
  }
}
