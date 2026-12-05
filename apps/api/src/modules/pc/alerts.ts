import type { PcAlertLevel, PcAlertThresholds, PcMetricPoint } from "@nexus/shared-types";

export const DEFAULT_PC_THRESHOLDS: PcAlertThresholds = {
  cpuPctWarn: 90,
  cpuPctCrit: 98,
  ramPctWarn: 88,
  ramPctCrit: 95,
  diskPctWarn: 85,
  diskPctCrit: 92,
  cpuTempWarn: 85,
  cpuTempCrit: 95,
  gpuTempWarn: 83,
  gpuTempCrit: 90
};

/** A repeat alert at the same or a lower level waits this long after the last one. */
export const PC_ALERT_COOLDOWN_MS = 15 * 60 * 1000;

const RANK: Record<PcAlertLevel, number> = { ok: 0, warn: 1, crit: 2 };

/**
 * Load and temperature are averaged over the batch, so a one-second spike does not alert;
 * disk uses the latest sample.
 */
export function evaluatePcAlerts(samples: PcMetricPoint[], t: PcAlertThresholds): { level: PcAlertLevel; reasons: string[] } {
  if (samples.length === 0) return { level: "ok", reasons: [] };
  const avg = (pick: (s: PcMetricPoint) => number | null): number | null => {
    const values = samples.map(pick).filter((v): v is number => v !== null && Number.isFinite(v));
    return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
  };
  const latest = samples[samples.length - 1]!;
  let level: PcAlertLevel = "ok";
  const reasons: string[] = [];
  const check = (name: string, value: number | null, warn: number, crit: number, unit: string): void => {
    if (value === null) return;
    const hit: PcAlertLevel = value >= crit ? "crit" : value >= warn ? "warn" : "ok";
    if (hit === "ok") return;
    reasons.push(`${name} ${value.toFixed(0)}${unit} (${hit === "crit" ? "critical" : "warning"} at ${hit === "crit" ? crit : warn}${unit})`);
    if (RANK[hit] > RANK[level]) level = hit;
  };
  check("CPU", avg((s) => s.cpuPct), t.cpuPctWarn, t.cpuPctCrit, "%");
  check("RAM", avg((s) => (s.ramTotalMb > 0 ? (s.ramUsedMb / s.ramTotalMb) * 100 : null)), t.ramPctWarn, t.ramPctCrit, "%");
  check("Disk", latest.diskUsedPct, t.diskPctWarn, t.diskPctCrit, "%");
  check("CPU temperature", avg((s) => s.cpuTempC), t.cpuTempWarn, t.cpuTempCrit, "°C");
  check("GPU temperature", avg((s) => s.gpuTempC), t.gpuTempWarn, t.gpuTempCrit, "°C");
  return { level, reasons };
}

/**
 * Push only when the level rises (staying elevated never repeats). Critical always pushes;
 * a warning that returns within the cooldown of the last push stays quiet, so a load that
 * hovers around the line does not flap.
 */
export function shouldNotify(previous: PcAlertLevel, next: PcAlertLevel, lastAlertAt: Date | null, now: Date): boolean {
  if (RANK[next] <= RANK[previous]) return false;
  if (next === "crit") return true;
  return !(lastAlertAt && now.getTime() - lastAlertAt.getTime() < PC_ALERT_COOLDOWN_MS);
}

export function validThresholds(t: PcAlertThresholds): boolean {
  return t.cpuPctWarn <= t.cpuPctCrit && t.ramPctWarn <= t.ramPctCrit && t.diskPctWarn <= t.diskPctCrit && t.cpuTempWarn <= t.cpuTempCrit && t.gpuTempWarn <= t.gpuTempCrit;
}
