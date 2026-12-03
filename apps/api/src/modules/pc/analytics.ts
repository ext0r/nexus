import type {
  PcAnalyticsBucket,
  PcAnalyticsRange,
  PcAnalyticsResponse
} from "@nexus/shared-types";

export interface AnalyticsRangeConfig {
  range: PcAnalyticsRange;
  windowSec: number;
  bucketIntervalSec: number;
  source: "raw" | "pc_metrics_1m" | "pc_metrics_15m" | "pc_metrics_1h";
}

export const ANALYTICS_RANGE_CONFIG: Record<PcAnalyticsRange, AnalyticsRangeConfig> = {
  "15m": { range: "15m", windowSec: 15 * 60, bucketIntervalSec: 15, source: "raw" },
  "1h": { range: "1h", windowSec: 60 * 60, bucketIntervalSec: 60, source: "raw" },
  "6h": { range: "6h", windowSec: 6 * 3600, bucketIntervalSec: 300, source: "raw" },
  "24h": { range: "24h", windowSec: 24 * 3600, bucketIntervalSec: 300, source: "pc_metrics_1m" },
  "7d": { range: "7d", windowSec: 7 * 24 * 3600, bucketIntervalSec: 900, source: "pc_metrics_15m" },
  "30d": { range: "30d", windowSec: 30 * 24 * 3600, bucketIntervalSec: 3600, source: "pc_metrics_1h" }
};

export interface RawAnalyticsBucketRow {
  bucketMs: number;
  cpuPctAvg: number | null;
  cpuPctMax: number | null;
  cpuTempCAvg: number | null;
  gpuPctAvg: number | null;
  gpuTempCAvg: number | null;
  gpuVramUsedMbAvg: number | null;
  ramUsedMbAvg: number | null;
  ramTotalMbAvg: number | null;
  diskUsedPctAvg: number | null;
  diskReadKbpsAvg: number | null;
  diskWriteKbpsAvg: number | null;
  netUpKbpsAvg: number | null;
  netDownKbpsAvg: number | null;
  sampleCount: number;
}

export function roundMetric(value: number | null, decimals = 2): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function buildGapfilledAnalyticsResponse(input: {
  hostId: string;
  range: PcAnalyticsRange;
  fromMs: number;
  toMs: number;
  bucketIntervalSec: number;
  rowsByBucketMs: Map<number, RawAnalyticsBucketRow>;
}): PcAnalyticsResponse {
  const { hostId, range, fromMs, toMs, bucketIntervalSec, rowsByBucketMs } = input;
  const stepMs = bucketIntervalSec * 1000;
  const alignedFrom = Math.floor(fromMs / stepMs) * stepMs;
  const alignedTo = Math.floor(toMs / stepMs) * stepMs;

  const points: PcAnalyticsBucket[] = [];
  let populatedBuckets = 0;
  let maxCpuPct: number | null = null;
  let maxCpuTempC: number | null = null;
  let maxGpuTempC: number | null = null;
  let peakRamUsedMb: number | null = null;

  for (let ts = alignedFrom; ts <= alignedTo; ts += stepMs) {
    const row = rowsByBucketMs.get(ts);
    if (!row || row.sampleCount <= 0) {
      points.push({
        bucketAt: new Date(ts).toISOString(),
        cpuPctAvg: null,
        cpuPctMax: null,
        cpuTempCAvg: null,
        gpuPctAvg: null,
        gpuTempCAvg: null,
        gpuVramUsedMbAvg: null,
        ramUsedMbAvg: null,
        ramTotalMbAvg: null,
        diskUsedPctAvg: null,
        diskReadKbpsAvg: null,
        diskWriteKbpsAvg: null,
        netUpKbpsAvg: null,
        netDownKbpsAvg: null,
        sampleCount: 0,
        isOfflineGap: true
      });
      continue;
    }

    populatedBuckets += 1;
    const cpuPctAvg = roundMetric(row.cpuPctAvg);
    const cpuPctMax = roundMetric(row.cpuPctMax);
    const cpuTempCAvg = roundMetric(row.cpuTempCAvg);
    const gpuPctAvg = roundMetric(row.gpuPctAvg);
    const gpuTempCAvg = roundMetric(row.gpuTempCAvg);
    const gpuVramUsedMbAvg = roundMetric(row.gpuVramUsedMbAvg, 0);
    const ramUsedMbAvg = roundMetric(row.ramUsedMbAvg, 0);
    const ramTotalMbAvg = roundMetric(row.ramTotalMbAvg, 0);
    const diskUsedPctAvg = roundMetric(row.diskUsedPctAvg);
    const diskReadKbpsAvg = roundMetric(row.diskReadKbpsAvg);
    const diskWriteKbpsAvg = roundMetric(row.diskWriteKbpsAvg);
    const netUpKbpsAvg = roundMetric(row.netUpKbpsAvg);
    const netDownKbpsAvg = roundMetric(row.netDownKbpsAvg);

    if (cpuPctMax !== null && (maxCpuPct === null || cpuPctMax > maxCpuPct)) {
      maxCpuPct = cpuPctMax;
    }
    if (cpuTempCAvg !== null && (maxCpuTempC === null || cpuTempCAvg > maxCpuTempC)) {
      maxCpuTempC = cpuTempCAvg;
    }
    if (gpuTempCAvg !== null && (maxGpuTempC === null || gpuTempCAvg > maxGpuTempC)) {
      maxGpuTempC = gpuTempCAvg;
    }
    if (ramUsedMbAvg !== null && (peakRamUsedMb === null || ramUsedMbAvg > peakRamUsedMb)) {
      peakRamUsedMb = ramUsedMbAvg;
    }

    points.push({
      bucketAt: new Date(ts).toISOString(),
      cpuPctAvg,
      cpuPctMax,
      cpuTempCAvg,
      gpuPctAvg,
      gpuTempCAvg,
      gpuVramUsedMbAvg,
      ramUsedMbAvg,
      ramTotalMbAvg,
      diskUsedPctAvg,
      diskReadKbpsAvg,
      diskWriteKbpsAvg,
      netUpKbpsAvg,
      netDownKbpsAvg,
      sampleCount: row.sampleCount,
      isOfflineGap: false
    });
  }

  const totalBuckets = points.length;
  const uptimePctInRange =
    totalBuckets > 0 ? roundMetric((populatedBuckets / totalBuckets) * 100, 2) : null;

  return {
    hostId,
    range,
    bucketIntervalSec,
    from: new Date(alignedFrom).toISOString(),
    to: new Date(alignedTo).toISOString(),
    points,
    summary: {
      totalBuckets,
      populatedBuckets,
      uptimePctInRange,
      maxCpuPct,
      maxCpuTempC,
      maxGpuTempC,
      peakRamUsedMb
    }
  };
}
