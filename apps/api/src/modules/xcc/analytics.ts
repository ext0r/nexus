import type {
  PcAnalyticsRange,
  XccAnalyticsBucket,
  XccAnalyticsResponse
} from "@nexus/shared-types";
import { ANALYTICS_RANGE_CONFIG, roundMetric } from "../pc/analytics.js";

export interface XccAnalyticsRangeSpec {
  range: PcAnalyticsRange;
  windowSec: number;
  bucketIntervalSec: number;
  source: "raw" | "xcc_node_metrics_1m" | "xcc_node_metrics_15m" | "xcc_node_metrics_1h";
}

export function getXccRangeSpec(range: PcAnalyticsRange): XccAnalyticsRangeSpec {
  const pcCfg = ANALYTICS_RANGE_CONFIG[range];
  const sourceMap = {
    raw: "raw",
    pc_metrics_1m: "xcc_node_metrics_1m",
    pc_metrics_15m: "xcc_node_metrics_15m",
    pc_metrics_1h: "xcc_node_metrics_1h"
  } as const;

  return {
    range: pcCfg.range,
    windowSec: pcCfg.windowSec,
    bucketIntervalSec: pcCfg.bucketIntervalSec,
    source: sourceMap[pcCfg.source]
  };
}

export interface RawXccBucketRow {
  bucketMs: number;
  cpuPctAvg: number | null;
  cpuPctMax: number | null;
  ramUsedMbAvg: number | null;
  ramTotalMbAvg: number | null;
  swapUsedMbAvg: number | null;
  diskUsedGbAvg: number | null;
  diskTotalGbAvg: number | null;
  load1mAvg: number | null;
  netUpKbpsAvg: number | null;
  netDownKbpsAvg: number | null;
  sampleCount: number;
}

export function buildGapfilledXccAnalyticsResponse(input: {
  nodeId: string;
  range: PcAnalyticsRange;
  fromMs: number;
  toMs: number;
  bucketIntervalSec: number;
  rowsByBucketMs: Map<number, RawXccBucketRow>;
}): XccAnalyticsResponse {
  const { nodeId, range, fromMs, toMs, bucketIntervalSec, rowsByBucketMs } = input;
  const stepMs = bucketIntervalSec * 1000;
  const alignedFrom = Math.floor(fromMs / stepMs) * stepMs;
  const alignedTo = Math.floor(toMs / stepMs) * stepMs;

  const points: XccAnalyticsBucket[] = [];
  for (let ts = alignedFrom; ts <= alignedTo; ts += stepMs) {
    const row = rowsByBucketMs.get(ts);
    if (!row || row.sampleCount <= 0) {
      points.push({
        bucketAt: new Date(ts).toISOString(),
        cpuPctAvg: null,
        cpuPctMax: null,
        ramUsedMbAvg: null,
        ramTotalMbAvg: null,
        swapUsedMbAvg: null,
        diskUsedGbAvg: null,
        diskTotalGbAvg: null,
        load1mAvg: null,
        netUpKbpsAvg: null,
        netDownKbpsAvg: null,
        sampleCount: 0,
        isOfflineGap: true
      });
      continue;
    }

    points.push({
      bucketAt: new Date(ts).toISOString(),
      cpuPctAvg: roundMetric(row.cpuPctAvg),
      cpuPctMax: roundMetric(row.cpuPctMax),
      ramUsedMbAvg: roundMetric(row.ramUsedMbAvg, 0),
      ramTotalMbAvg: roundMetric(row.ramTotalMbAvg, 0),
      swapUsedMbAvg: roundMetric(row.swapUsedMbAvg, 0),
      diskUsedGbAvg: roundMetric(row.diskUsedGbAvg),
      diskTotalGbAvg: roundMetric(row.diskTotalGbAvg),
      load1mAvg: roundMetric(row.load1mAvg),
      netUpKbpsAvg: roundMetric(row.netUpKbpsAvg),
      netDownKbpsAvg: roundMetric(row.netDownKbpsAvg),
      sampleCount: row.sampleCount,
      isOfflineGap: false
    });
  }

  return {
    nodeId,
    range,
    bucketIntervalSec,
    from: new Date(alignedFrom).toISOString(),
    to: new Date(alignedTo).toISOString(),
    points
  };
}
