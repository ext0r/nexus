import { describe, expect, it } from "vitest";
import type { PcMetricPoint } from "@nexus/shared-types";
import { DEFAULT_PC_THRESHOLDS, PC_ALERT_COOLDOWN_MS, evaluatePcAlerts, shouldNotify } from "../alerts.js";

const sample = (over: Partial<PcMetricPoint>): PcMetricPoint => ({
  recordedAt: new Date().toISOString(), cpuPct: 20, cpuTempC: 50, gpuPct: 10, gpuTempC: 45, gpuVramUsedMb: null, gpuVramTotalMb: null,
  ramUsedMb: 4000, ramTotalMb: 16000, diskUsedPct: 40, diskReadKbps: 0, diskWriteKbps: 0, netUpKbps: 0, netDownKbps: 0, ...over
} as PcMetricPoint);

describe("PC alerts", () => {
  it("averages load over the batch, so one spike stays ok", () => {
    expect(evaluatePcAlerts([sample({ cpuPct: 100 }), sample({ cpuPct: 20 }), sample({ cpuPct: 20 })], DEFAULT_PC_THRESHOLDS).level).toBe("ok");
    const hot = evaluatePcAlerts([sample({ cpuPct: 99 }), sample({ cpuPct: 99, cpuTempC: 96 })], DEFAULT_PC_THRESHOLDS);
    expect(hot.level).toBe("crit");
    expect(hot.reasons.join()).toContain("CPU 99%");
  });

  it("reads disk from the latest sample", () => {
    expect(evaluatePcAlerts([sample({ diskUsedPct: 95 }), sample({ diskUsedPct: 86 })], DEFAULT_PC_THRESHOLDS).level).toBe("warn");
  });

  it("pushes on a rise only, critical always, and a returning warning waits out the cooldown", () => {
    const now = new Date();
    const recent = new Date(now.getTime() - 60_000);
    const old = new Date(now.getTime() - PC_ALERT_COOLDOWN_MS - 1);
    expect(shouldNotify("ok", "warn", null, now)).toBe(true);
    expect(shouldNotify("warn", "warn", old, now)).toBe(false);
    expect(shouldNotify("crit", "warn", old, now)).toBe(false);
    expect(shouldNotify("ok", "warn", recent, now)).toBe(false);
    expect(shouldNotify("ok", "warn", old, now)).toBe(true);
    expect(shouldNotify("warn", "crit", recent, now)).toBe(true);
    expect(shouldNotify("warn", "ok", null, now)).toBe(false);
  });
});
