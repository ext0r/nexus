import { randomUUID } from "node:crypto";
import type {
  PcAnalyticsRange,
  XccAlertThresholds,
  XccAnalyticsResponse,
  XccAvailabilityEventItem,
  XccMetricPoint,
  XccNodeStatus,
  XccServiceStatusItem
} from "@nexus/shared-types";
import {
  buildGapfilledXccAnalyticsResponse,
  getXccRangeSpec,
  type RawXccBucketRow
} from "../modules/xcc/analytics.js";
import {
  DEFAULT_XCC_THRESHOLDS,
  type XccNodeRecord,
  type XccRepository
} from "../modules/xcc/xcc.repository.js";

export class InMemoryXccRepository implements XccRepository {
  private nodes: XccNodeRecord[] = [];
  private metrics: Array<XccMetricPoint & { nodeId: string }> = [];
  private services = new Map<string, XccServiceStatusItem[]>();
  private events: XccAvailabilityEventItem[] = [];
  private nextEventId = 1;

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
    const existing = this.nodes.find((n) => n.deviceId === input.deviceId);
    if (!existing) {
      const created: XccNodeRecord = {
        id: randomUUID(),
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
        status: "online",
        lastHeartbeatAt: input.seenAt,
        alertThresholds: { ...DEFAULT_XCC_THRESHOLDS },
        createdAt: new Date()
      };
      this.nodes.push(created);
      return { node: { ...created }, previousStatus: null };
    }

    const previousStatus = existing.status;
    existing.name = input.name;
    existing.hostname = input.hostname;
    existing.location = input.location;
    existing.osInfo = input.osInfo;
    existing.instanceType = input.instanceType;
    existing.cpuCores = input.cpuCores;
    existing.ramTotalMb = input.ramTotalMb;
    existing.diskTotalGb = input.diskTotalGb;
    existing.lastHeartbeatAt = input.seenAt;
    if (existing.status === "offline") {
      existing.status = "online";
    }
    return { node: { ...existing }, previousStatus };
  }

  async findNodeByDeviceId(deviceId: string): Promise<XccNodeRecord | null> {
    const row = this.nodes.find((n) => n.deviceId === deviceId);
    return row ? { ...row } : null;
  }

  async findNodeById(nodeId: string, userId: string): Promise<XccNodeRecord | null> {
    const row = this.nodes.find((n) => n.id === nodeId && n.userId === userId);
    return row ? { ...row } : null;
  }

  async listNodesByUser(userId: string): Promise<XccNodeRecord[]> {
    return this.nodes
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((n) => ({ ...n }));
  }

  async insertMetricsBatch(
    nodeId: string,
    samples: XccMetricPoint[],
    seenAt: Date
  ): Promise<number> {
    let added = 0;
    for (const s of samples) {
      const dup = this.metrics.some(
        (m) => m.nodeId === nodeId && m.recordedAt === s.recordedAt
      );
      if (!dup) {
        this.metrics.push({ ...s, nodeId });
        added += 1;
      }
    }
    const node = this.nodes.find((n) => n.id === nodeId);
    if (node) {
      node.lastHeartbeatAt = seenAt;
    }
    return added;
  }

  async getLatestMetric(nodeId: string): Promise<XccMetricPoint | null> {
    const list = this.metrics
      .filter((m) => m.nodeId === nodeId)
      .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
    const latest = list[0];
    if (!latest) return null;
    const { nodeId: _ignored, ...point } = latest;
    return point;
  }

  async upsertServices(
    nodeId: string,
    services: Array<{ unitName: string; activeState: string; subState: string }>,
    updatedAt: Date
  ): Promise<void> {
    const existing = this.services.get(nodeId) ?? [];
    const byName = new Map(existing.map((s) => [s.unitName, s]));
    for (const svc of services) {
      byName.set(svc.unitName, {
        unitName: svc.unitName,
        activeState: svc.activeState,
        subState: svc.subState,
        updatedAt: updatedAt.toISOString()
      });
    }
    this.services.set(nodeId, [...byName.values()]);
  }

  async listServices(nodeId: string): Promise<XccServiceStatusItem[]> {
    return [...(this.services.get(nodeId) ?? [])];
  }

  async updateNodeStatus(nodeId: string, status: XccNodeStatus): Promise<void> {
    const node = this.nodes.find((n) => n.id === nodeId);
    if (node) node.status = status;
  }

  async updateThresholds(
    nodeId: string,
    userId: string,
    thresholds: XccAlertThresholds
  ): Promise<XccNodeRecord | null> {
    const node = this.nodes.find((n) => n.id === nodeId && n.userId === userId);
    if (!node) return null;
    node.alertThresholds = { ...thresholds };
    return { ...node };
  }

  async appendAvailabilityEvent(nodeId: string, eventType: string, details: string): Promise<void> {
    this.events.push({
      id: this.nextEventId++,
      nodeId,
      eventType,
      details,
      createdAt: new Date().toISOString()
    });
  }

  async listAvailabilityEvents(nodeId: string, limit: number): Promise<XccAvailabilityEventItem[]> {
    return this.events
      .filter((e) => e.nodeId === nodeId)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  async markStaleNodesOffline(cutoff: Date): Promise<XccNodeRecord[]> {
    const changed: XccNodeRecord[] = [];
    for (const node of this.nodes) {
      if (
        (node.status === "online" || node.status === "degraded" || node.status === "critical") &&
        node.lastHeartbeatAt &&
        node.lastHeartbeatAt.getTime() < cutoff.getTime()
      ) {
        node.status = "offline";
        changed.push({ ...node });
      }
    }
    return changed;
  }

  async queryNodeAnalytics(
    nodeId: string,
    range: PcAnalyticsRange,
    now: Date = new Date()
  ): Promise<XccAnalyticsResponse> {
    const cfg = getXccRangeSpec(range);
    const toMs = now.getTime();
    const fromMs = toMs - cfg.windowSec * 1000;
    const stepMs = cfg.bucketIntervalSec * 1000;

    interface Acc {
      count: number;
      cpuSum: number;
      cpuMax: number;
      ramUsedSum: number;
      ramTotalSum: number;
      swapUsedSum: number;
      diskUsedSum: number;
      diskTotalSum: number;
      load1mSum: number;
      netUpSum: number;
      netDownSum: number;
    }

    const grouped = new Map<number, Acc>();
    for (const m of this.metrics) {
      if (m.nodeId !== nodeId) continue;
      const t = Date.parse(m.recordedAt);
      if (Number.isNaN(t) || t < fromMs || t > toMs) continue;
      const bucketMs = Math.floor(t / stepMs) * stepMs;
      let acc = grouped.get(bucketMs);
      if (!acc) {
        acc = {
          count: 0,
          cpuSum: 0,
          cpuMax: m.cpuPct,
          ramUsedSum: 0,
          ramTotalSum: 0,
          swapUsedSum: 0,
          diskUsedSum: 0,
          diskTotalSum: 0,
          load1mSum: 0,
          netUpSum: 0,
          netDownSum: 0
        };
        grouped.set(bucketMs, acc);
      }
      acc.count += 1;
      acc.cpuSum += m.cpuPct;
      if (m.cpuPct > acc.cpuMax) acc.cpuMax = m.cpuPct;
      acc.ramUsedSum += m.ramUsedMb;
      acc.ramTotalSum += m.ramTotalMb;
      acc.swapUsedSum += m.swapUsedMb;
      acc.diskUsedSum += m.diskUsedGb;
      acc.diskTotalSum += m.diskTotalGb;
      acc.load1mSum += m.load1m;
      acc.netUpSum += m.netUpKbps;
      acc.netDownSum += m.netDownKbps;
    }

    const rowsByBucketMs = new Map<number, RawXccBucketRow>();
    for (const [bucketMs, acc] of grouped.entries()) {
      rowsByBucketMs.set(bucketMs, {
        bucketMs,
        cpuPctAvg: acc.cpuSum / acc.count,
        cpuPctMax: acc.cpuMax,
        ramUsedMbAvg: acc.ramUsedSum / acc.count,
        ramTotalMbAvg: acc.ramTotalSum / acc.count,
        swapUsedMbAvg: acc.swapUsedSum / acc.count,
        diskUsedGbAvg: acc.diskUsedSum / acc.count,
        diskTotalGbAvg: acc.diskTotalSum / acc.count,
        load1mAvg: acc.load1mSum / acc.count,
        netUpKbpsAvg: acc.netUpSum / acc.count,
        netDownKbpsAvg: acc.netDownSum / acc.count,
        sampleCount: acc.count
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
