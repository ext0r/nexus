import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type {
  PcAnalyticsRange,
  XccAlertThresholds,
  XccAnalyticsResponse,
  XccAvailabilityEventItem,
  XccMetricPoint,
  XccNodeStatus,
  XccServiceStatusItem
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import {
  xccAvailabilityEvents,
  xccNodeMetricsRaw,
  xccNodes,
  xccServiceStatuses
} from "../../db/schema.js";
import {
  buildGapfilledXccAnalyticsResponse,
  getXccRangeSpec,
  type RawXccBucketRow
} from "./analytics.js";

export interface XccNodeRecord {
  id: string;
  userId: string;
  deviceId: string;
  name: string;
  hostname: string;
  location: string | null;
  osInfo: string;
  instanceType: string;
  cpuCores: number;
  ramTotalMb: number;
  diskTotalGb: number;
  status: XccNodeStatus;
  lastHeartbeatAt: Date | null;
  alertThresholds: XccAlertThresholds;
  createdAt: Date;
}

export const DEFAULT_XCC_THRESHOLDS: XccAlertThresholds = {
  cpuPctWarn: 80,
  cpuPctCrit: 95,
  ramPctWarn: 80,
  ramPctCrit: 92,
  diskPctWarn: 80,
  diskPctCrit: 90
};

export interface XccRepository {
  upsertNodeHeartbeat(input: {
    userId: string;
    deviceId: string;
    name: string;
    hostname: string;
    location: string | null;
    osInfo: string;
    instanceType: string;
    cpuCores: number;
    ramTotalMb: number;
    diskTotalGb: number;
    seenAt: Date;
  }): Promise<{ node: XccNodeRecord; previousStatus: XccNodeStatus | null }>;
  findNodeByDeviceId(deviceId: string): Promise<XccNodeRecord | null>;
  findNodeById(nodeId: string, userId: string): Promise<XccNodeRecord | null>;
  listNodesByUser(userId: string): Promise<XccNodeRecord[]>;
  insertMetricsBatch(nodeId: string, samples: XccMetricPoint[], seenAt: Date): Promise<number>;
  getLatestMetric(nodeId: string): Promise<XccMetricPoint | null>;
  upsertServices(
    nodeId: string,
    services: Array<{ unitName: string; activeState: string; subState: string }>,
    updatedAt: Date
  ): Promise<void>;
  listServices(nodeId: string): Promise<XccServiceStatusItem[]>;
  updateNodeStatus(nodeId: string, status: XccNodeStatus): Promise<void>;
  updateThresholds(
    nodeId: string,
    userId: string,
    thresholds: XccAlertThresholds
  ): Promise<XccNodeRecord | null>;
  appendAvailabilityEvent(nodeId: string, eventType: string, details: string): Promise<void>;
  listAvailabilityEvents(nodeId: string, limit: number): Promise<XccAvailabilityEventItem[]>;
  markStaleNodesOffline(cutoff: Date): Promise<XccNodeRecord[]>;
  queryNodeAnalytics(
    nodeId: string,
    range: PcAnalyticsRange,
    now?: Date
  ): Promise<XccAnalyticsResponse>;
}

export class DrizzleXccRepository implements XccRepository {
  constructor(private readonly db: NexusDb) {}

  async upsertNodeHeartbeat(input: {
    userId: string;
    deviceId: string;
    name: string;
    hostname: string;
    location: string | null;
    osInfo: string;
    instanceType: string;
    cpuCores: number;
    ramTotalMb: number;
    diskTotalGb: number;
    seenAt: Date;
  }): Promise<{ node: XccNodeRecord; previousStatus: XccNodeStatus | null }> {
    const [existing] = await this.db
      .select()
      .from(xccNodes)
      .where(eq(xccNodes.deviceId, input.deviceId))
      .limit(1);

    const nextStatus: XccNodeStatus =
      existing && (existing.status === "degraded" || existing.status === "critical")
        ? existing.status
        : "online";

    const [row] = await this.db
      .insert(xccNodes)
      .values({
        userId: input.userId,
        deviceId: input.deviceId,
        name: input.name,
        hostname: input.hostname,
        location: input.location,
        osInfo: input.osInfo,
        instanceType: input.instanceType,
        cpuCores: input.cpuCores,
        ramTotalMb: input.ramTotalMb,
        diskTotalGb: input.diskTotalGb,
        status: nextStatus,
        lastHeartbeatAt: input.seenAt,
        alertThresholds: existing?.alertThresholds ?? DEFAULT_XCC_THRESHOLDS
      })
      .onConflictDoUpdate({
        target: xccNodes.deviceId,
        set: {
          name: input.name,
          hostname: input.hostname,
          location: input.location,
          osInfo: input.osInfo,
          instanceType: input.instanceType,
          cpuCores: input.cpuCores,
          ramTotalMb: input.ramTotalMb,
          diskTotalGb: input.diskTotalGb,
          status: nextStatus,
          lastHeartbeatAt: input.seenAt
        }
      })
      .returning();

    if (!row) throw new Error("Failed to upsert XCC node.");
    return { node: row, previousStatus: existing ? existing.status : null };
  }

  async findNodeByDeviceId(deviceId: string): Promise<XccNodeRecord | null> {
    const [row] = await this.db
      .select()
      .from(xccNodes)
      .where(eq(xccNodes.deviceId, deviceId))
      .limit(1);
    return row ?? null;
  }

  async findNodeById(nodeId: string, userId: string): Promise<XccNodeRecord | null> {
    const [row] = await this.db
      .select()
      .from(xccNodes)
      .where(and(eq(xccNodes.id, nodeId), eq(xccNodes.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async listNodesByUser(userId: string): Promise<XccNodeRecord[]> {
    return this.db
      .select()
      .from(xccNodes)
      .where(eq(xccNodes.userId, userId))
      .orderBy(desc(xccNodes.createdAt));
  }

  async insertMetricsBatch(
    nodeId: string,
    samples: XccMetricPoint[],
    seenAt: Date
  ): Promise<number> {
    if (samples.length === 0) return 0;
    const inserted = await this.db
      .insert(xccNodeMetricsRaw)
      .values(
        samples.map((s) => ({
          nodeId,
          recordedAt: new Date(s.recordedAt),
          cpuPct: s.cpuPct,
          ramUsedMb: s.ramUsedMb,
          ramTotalMb: s.ramTotalMb,
          swapUsedMb: s.swapUsedMb,
          swapTotalMb: s.swapTotalMb,
          diskUsedGb: s.diskUsedGb,
          diskTotalGb: s.diskTotalGb,
          load1m: s.load1m,
          load5m: s.load5m,
          load15m: s.load15m,
          netUpKbps: s.netUpKbps,
          netDownKbps: s.netDownKbps,
          uptimeSec: s.uptimeSec
        }))
      )
      .onConflictDoNothing()
      .returning({ recordedAt: xccNodeMetricsRaw.recordedAt });

    await this.db
      .update(xccNodes)
      .set({ lastHeartbeatAt: seenAt })
      .where(eq(xccNodes.id, nodeId));

    return inserted.length;
  }

  async getLatestMetric(nodeId: string): Promise<XccMetricPoint | null> {
    const [row] = await this.db
      .select()
      .from(xccNodeMetricsRaw)
      .where(eq(xccNodeMetricsRaw.nodeId, nodeId))
      .orderBy(desc(xccNodeMetricsRaw.recordedAt))
      .limit(1);
    if (!row) return null;

    return {
      recordedAt: row.recordedAt.toISOString(),
      cpuPct: row.cpuPct,
      ramUsedMb: row.ramUsedMb,
      ramTotalMb: row.ramTotalMb,
      swapUsedMb: row.swapUsedMb,
      swapTotalMb: row.swapTotalMb,
      diskUsedGb: row.diskUsedGb,
      diskTotalGb: row.diskTotalGb,
      load1m: row.load1m,
      load5m: row.load5m,
      load15m: row.load15m,
      netUpKbps: row.netUpKbps,
      netDownKbps: row.netDownKbps,
      uptimeSec: row.uptimeSec
    };
  }

  async upsertServices(
    nodeId: string,
    services: Array<{ unitName: string; activeState: string; subState: string }>,
    updatedAt: Date
  ): Promise<void> {
    for (const svc of services) {
      await this.db
        .insert(xccServiceStatuses)
        .values({
          nodeId,
          unitName: svc.unitName,
          activeState: svc.activeState,
          subState: svc.subState,
          updatedAt
        })
        .onConflictDoUpdate({
          target: [xccServiceStatuses.nodeId, xccServiceStatuses.unitName],
          set: {
            activeState: svc.activeState,
            subState: svc.subState,
            updatedAt
          }
        });
    }
  }

  async listServices(nodeId: string): Promise<XccServiceStatusItem[]> {
    const rows = await this.db
      .select()
      .from(xccServiceStatuses)
      .where(eq(xccServiceStatuses.nodeId, nodeId));
    return rows.map((r) => ({
      unitName: r.unitName,
      activeState: r.activeState,
      subState: r.subState,
      updatedAt: r.updatedAt.toISOString()
    }));
  }

  async updateNodeStatus(nodeId: string, status: XccNodeStatus): Promise<void> {
    await this.db.update(xccNodes).set({ status }).where(eq(xccNodes.id, nodeId));
  }

  async updateThresholds(
    nodeId: string,
    userId: string,
    thresholds: XccAlertThresholds
  ): Promise<XccNodeRecord | null> {
    const [row] = await this.db
      .update(xccNodes)
      .set({ alertThresholds: thresholds })
      .where(and(eq(xccNodes.id, nodeId), eq(xccNodes.userId, userId)))
      .returning();
    return row ?? null;
  }

  async appendAvailabilityEvent(nodeId: string, eventType: string, details: string): Promise<void> {
    await this.db.insert(xccAvailabilityEvents).values({
      nodeId,
      eventType,
      details
    });
  }

  async listAvailabilityEvents(nodeId: string, limit: number): Promise<XccAvailabilityEventItem[]> {
    const rows = await this.db
      .select()
      .from(xccAvailabilityEvents)
      .where(eq(xccAvailabilityEvents.nodeId, nodeId))
      .orderBy(desc(xccAvailabilityEvents.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      nodeId: r.nodeId,
      eventType: r.eventType,
      details: r.details,
      createdAt: r.createdAt.toISOString()
    }));
  }

  async markStaleNodesOffline(cutoff: Date): Promise<XccNodeRecord[]> {
    const stale = await this.db
      .select()
      .from(xccNodes)
      .where(
        and(
          inArray(xccNodes.status, ["online", "degraded", "critical"]),
          lt(xccNodes.lastHeartbeatAt, cutoff)
        )
      );
    if (stale.length === 0) return [];

    const ids = stale.map((n) => n.id);
    await this.db.update(xccNodes).set({ status: "offline" }).where(inArray(xccNodes.id, ids));
    return stale.map((n) => ({ ...n, status: "offline" as const }));
  }

  async queryNodeAnalytics(
    nodeId: string,
    range: PcAnalyticsRange,
    now: Date = new Date()
  ): Promise<XccAnalyticsResponse> {
    const cfg = getXccRangeSpec(range);
    const toMs = now.getTime();
    const fromMs = toMs - cfg.windowSec * 1000;
    const fromDate = new Date(fromMs);
    const toDate = new Date(toMs);
    const intervalLiteral = `${cfg.bucketIntervalSec} seconds`;

    interface DbRow {
      bucket_epoch_ms: number | string;
      cpu_pct_avg: number | null;
      cpu_pct_max: number | null;
      ram_used_mb_avg: number | null;
      ram_total_mb_avg: number | null;
      swap_used_mb_avg: number | null;
      disk_used_gb_avg: number | null;
      disk_total_gb_avg: number | null;
      load_1m_avg: number | null;
      net_up_kbps_avg: number | null;
      net_down_kbps_avg: number | null;
      sample_count: number | string;
    }

    let resultRows: DbRow[] = [];
    if (cfg.source === "raw") {
      const res = await this.db.execute(sql`
        SELECT
          (EXTRACT(EPOCH FROM time_bucket(${intervalLiteral}::interval, recorded_at)) * 1000)::bigint AS bucket_epoch_ms,
          AVG(cpu_pct) AS cpu_pct_avg,
          MAX(cpu_pct) AS cpu_pct_max,
          AVG(ram_used_mb) AS ram_used_mb_avg,
          AVG(ram_total_mb) AS ram_total_mb_avg,
          AVG(swap_used_mb) AS swap_used_mb_avg,
          AVG(disk_used_gb) AS disk_used_gb_avg,
          AVG(disk_total_gb) AS disk_total_gb_avg,
          AVG(load_1m) AS load_1m_avg,
          AVG(net_up_kbps) AS net_up_kbps_avg,
          AVG(net_down_kbps) AS net_down_kbps_avg,
          COUNT(*)::int AS sample_count
        FROM xcc_node_metrics_raw
        WHERE node_id = ${nodeId}::uuid
          AND recorded_at >= ${fromDate}
          AND recorded_at <= ${toDate}
        GROUP BY 1
        ORDER BY 1 ASC
      `);
      resultRows = res.rows as unknown as DbRow[];
    } else {
      const viewName = sql.raw(cfg.source);
      const res = await this.db.execute(sql`
        SELECT
          (EXTRACT(EPOCH FROM time_bucket(${intervalLiteral}::interval, bucket)) * 1000)::bigint AS bucket_epoch_ms,
          SUM(cpu_pct_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS cpu_pct_avg,
          MAX(cpu_pct_max) AS cpu_pct_max,
          SUM(ram_used_mb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS ram_used_mb_avg,
          SUM(ram_total_mb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS ram_total_mb_avg,
          SUM(swap_used_mb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS swap_used_mb_avg,
          SUM(disk_used_gb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS disk_used_gb_avg,
          SUM(disk_total_gb_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS disk_total_gb_avg,
          SUM(load_1m_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS load_1m_avg,
          SUM(net_up_kbps_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS net_up_kbps_avg,
          SUM(net_down_kbps_avg * sample_count) / NULLIF(SUM(sample_count), 0) AS net_down_kbps_avg,
          SUM(sample_count)::int AS sample_count
        FROM ${viewName}
        WHERE node_id = ${nodeId}::uuid
          AND bucket >= ${fromDate}
          AND bucket <= ${toDate}
        GROUP BY 1
        ORDER BY 1 ASC
      `);
      resultRows = res.rows as unknown as DbRow[];
    }

    const rowsByBucketMs = new Map<number, RawXccBucketRow>();
    for (const r of resultRows) {
      const bucketMs = Number(r.bucket_epoch_ms);
      rowsByBucketMs.set(bucketMs, {
        bucketMs,
        cpuPctAvg: r.cpu_pct_avg === null ? null : Number(r.cpu_pct_avg),
        cpuPctMax: r.cpu_pct_max === null ? null : Number(r.cpu_pct_max),
        ramUsedMbAvg: r.ram_used_mb_avg === null ? null : Number(r.ram_used_mb_avg),
        ramTotalMbAvg: r.ram_total_mb_avg === null ? null : Number(r.ram_total_mb_avg),
        swapUsedMbAvg: r.swap_used_mb_avg === null ? null : Number(r.swap_used_mb_avg),
        diskUsedGbAvg: r.disk_used_gb_avg === null ? null : Number(r.disk_used_gb_avg),
        diskTotalGbAvg: r.disk_total_gb_avg === null ? null : Number(r.disk_total_gb_avg),
        load1mAvg: r.load_1m_avg === null ? null : Number(r.load_1m_avg),
        netUpKbpsAvg: r.net_up_kbps_avg === null ? null : Number(r.net_up_kbps_avg),
        netDownKbpsAvg: r.net_down_kbps_avg === null ? null : Number(r.net_down_kbps_avg),
        sampleCount: Number(r.sample_count)
      });
    }

    return buildGapfilledXccAnalyticsResponse({
      nodeId,
      range,
      fromMs,
      toMs,
      bucketIntervalSec: cfg.bucketIntervalSec,
      rowsByBucketMs
    });
  }
}
