import { randomUUID } from "node:crypto";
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
import {
  ANALYTICS_RANGE_CONFIG,
  buildGapfilledAnalyticsResponse,
  roundMetric,
  type RawAnalyticsBucketRow
} from "../modules/pc/analytics.js";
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
        alertThresholds: null,
        alertLevel: "ok",
        alertReasons: [],
        alertAt: null,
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

  async updateAlertState(hostId: string, state: { level: PcAlertLevel; reasons: string[]; alertAt: Date | null }): Promise<void> {
    const host = this.hosts.find((h) => h.id === hostId);
    if (!host) return;
    host.alertLevel = state.level;
    host.alertReasons = state.reasons;
    if (state.alertAt) host.alertAt = state.alertAt;
  }

  async updateThresholds(hostId: string, userId: string, thresholds: PcAlertThresholds): Promise<boolean> {
    const host = this.hosts.find((h) => h.id === hostId && h.userId === userId);
    if (!host) return false;
    host.alertThresholds = thresholds;
    return true;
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

  async queryAnalytics(
    hostId: string,
    range: PcAnalyticsRange,
    now: Date = new Date()
  ): Promise<PcAnalyticsResponse> {
    const cfg = ANALYTICS_RANGE_CONFIG[range];
    const toMs = now.getTime();
    const fromMs = toMs - cfg.windowSec * 1000;
    const stepMs = cfg.bucketIntervalSec * 1000;

    interface BucketAccum {
      count: number;
      cpuPctSum: number;
      cpuPctMax: number;
      cpuTempSum: number;
      cpuTempCount: number;
      gpuPctSum: number;
      gpuPctCount: number;
      gpuTempSum: number;
      gpuTempCount: number;
      gpuVramSum: number;
      gpuVramCount: number;
      ramUsedSum: number;
      ramTotalSum: number;
      diskUsedSum: number;
      diskReadSum: number;
      diskWriteSum: number;
      netUpSum: number;
      netDownSum: number;
    }

    const grouped = new Map<number, BucketAccum>();

    for (const s of this.metrics) {
      if (s.hostId !== hostId) continue;
      const t = Date.parse(s.recordedAt);
      if (Number.isNaN(t) || t < fromMs || t > toMs) continue;
      const bucketMs = Math.floor(t / stepMs) * stepMs;
      let acc = grouped.get(bucketMs);
      if (!acc) {
        acc = {
          count: 0,
          cpuPctSum: 0,
          cpuPctMax: s.cpuPct,
          cpuTempSum: 0,
          cpuTempCount: 0,
          gpuPctSum: 0,
          gpuPctCount: 0,
          gpuTempSum: 0,
          gpuTempCount: 0,
          gpuVramSum: 0,
          gpuVramCount: 0,
          ramUsedSum: 0,
          ramTotalSum: 0,
          diskUsedSum: 0,
          diskReadSum: 0,
          diskWriteSum: 0,
          netUpSum: 0,
          netDownSum: 0
        };
        grouped.set(bucketMs, acc);
      }

      acc.count += 1;
      acc.cpuPctSum += s.cpuPct;
      if (s.cpuPct > acc.cpuPctMax) acc.cpuPctMax = s.cpuPct;
      if (s.cpuTempC !== null) {
        acc.cpuTempSum += s.cpuTempC;
        acc.cpuTempCount += 1;
      }
      if (s.gpuPct !== null) {
        acc.gpuPctSum += s.gpuPct;
        acc.gpuPctCount += 1;
      }
      if (s.gpuTempC !== null) {
        acc.gpuTempSum += s.gpuTempC;
        acc.gpuTempCount += 1;
      }
      if (s.gpuVramUsedMb !== null) {
        acc.gpuVramSum += s.gpuVramUsedMb;
        acc.gpuVramCount += 1;
      }
      acc.ramUsedSum += s.ramUsedMb;
      acc.ramTotalSum += s.ramTotalMb;
      acc.diskUsedSum += s.diskUsedPct;
      acc.diskReadSum += s.diskReadKbps;
      acc.diskWriteSum += s.diskWriteKbps;
      acc.netUpSum += s.netUpKbps;
      acc.netDownSum += s.netDownKbps;
    }

    const rowsByBucketMs = new Map<number, RawAnalyticsBucketRow>();
    for (const [bucketMs, acc] of grouped.entries()) {
      rowsByBucketMs.set(bucketMs, {
        bucketMs,
        cpuPctAvg: acc.cpuPctSum / acc.count,
        cpuPctMax: acc.cpuPctMax,
        cpuTempCAvg: acc.cpuTempCount > 0 ? acc.cpuTempSum / acc.cpuTempCount : null,
        gpuPctAvg: acc.gpuPctCount > 0 ? acc.gpuPctSum / acc.gpuPctCount : null,
        gpuTempCAvg: acc.gpuTempCount > 0 ? acc.gpuTempSum / acc.gpuTempCount : null,
        gpuVramUsedMbAvg: acc.gpuVramCount > 0 ? acc.gpuVramSum / acc.gpuVramCount : null,
        ramUsedMbAvg: acc.ramUsedSum / acc.count,
        ramTotalMbAvg: acc.ramTotalSum / acc.count,
        diskUsedPctAvg: acc.diskUsedSum / acc.count,
        diskReadKbpsAvg: acc.diskReadSum / acc.count,
        diskWriteKbpsAvg: acc.diskWriteSum / acc.count,
        netUpKbpsAvg: acc.netUpSum / acc.count,
        netDownKbpsAvg: acc.netDownSum / acc.count,
        sampleCount: acc.count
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
    const fromMs = from.getTime();
    const toMs = to.getTime();

    interface ProcAccum {
      processName: string;
      exePath: string | null;
      peakCpuPct: number;
      cpuSum: number;
      peakRamMb: number;
      ramSum: number;
      sampleCount: number;
      firstSeenMs: number;
      lastSeenMs: number;
    }

    const grouped = new Map<string, ProcAccum>();

    for (const p of this.processSamples) {
      if (p.hostId !== hostId) continue;
      const t = Date.parse(p.recordedAt);
      if (Number.isNaN(t) || t < fromMs || t > toMs) continue;
      const key = `${p.processName}\u0000${p.exePath ?? ""}`;
      let acc = grouped.get(key);
      if (!acc) {
        acc = {
          processName: p.processName,
          exePath: p.exePath,
          peakCpuPct: p.cpuPct,
          cpuSum: 0,
          peakRamMb: p.ramMb,
          ramSum: 0,
          sampleCount: 0,
          firstSeenMs: t,
          lastSeenMs: t
        };
        grouped.set(key, acc);
      }
      acc.sampleCount += 1;
      acc.cpuSum += p.cpuPct;
      acc.ramSum += p.ramMb;
      if (p.cpuPct > acc.peakCpuPct) acc.peakCpuPct = p.cpuPct;
      if (p.ramMb > acc.peakRamMb) acc.peakRamMb = p.ramMb;
      if (t < acc.firstSeenMs) acc.firstSeenMs = t;
      if (t > acc.lastSeenMs) acc.lastSeenMs = t;
    }

    return [...grouped.values()]
      .sort((a, b) => {
        if (b.peakRamMb !== a.peakRamMb) return b.peakRamMb - a.peakRamMb;
        return b.peakCpuPct - a.peakCpuPct;
      })
      .slice(0, limit)
      .map((acc) => ({
        processName: acc.processName,
        exePath: acc.exePath,
        peakCpuPct: roundMetric(acc.peakCpuPct) ?? 0,
        avgCpuPct: roundMetric(acc.cpuSum / acc.sampleCount) ?? 0,
        peakRamMb: roundMetric(acc.peakRamMb) ?? 0,
        avgRamMb: roundMetric(acc.ramSum / acc.sampleCount) ?? 0,
        sampleCount: acc.sampleCount,
        firstSeenAt: new Date(acc.firstSeenMs).toISOString(),
        lastSeenAt: new Date(acc.lastSeenMs).toISOString()
      }));
  }
}
