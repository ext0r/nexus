import { describe, expect, it } from "vitest";
import type {
  AuthTokensResponse,
  PairingCompleteResponse,
  PairingInitResponse,
  PcAnalyticsRange,
  PcAnalyticsResponse,
  PcProcessHistoryResponse
} from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryPcRepository } from "../../../test/in-memory-pc-repository.js";
import { NotificationDispatcher } from "../../notifications/dispatcher.js";
import { RealtimeHub } from "../../realtime/hub.js";
import { PcMonitoringService } from "../pc.service.js";

function createTestConfig() {
  return loadConfig({
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: "3001",
    LOG_LEVEL: "silent",
    DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
    JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
    NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  });
}

describe("Phase 6 historical PC analytics and process history", () => {
  it("queries all 6 ranges, preserves explicit offline gap null buckets, aggregates process history, and enforces scopes", async () => {
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const pcRepo = new InMemoryPcRepository();
    const realtimeHub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, []);
    const pcService = new PcMonitoringService({
      pcRepo,
      notificationDispatcher: dispatcher,
      realtimeHub
    });

    const app = await buildApp({
      config: createTestConfig(),
      authRepo,
      notificationRepo,
      realtimeHub,
      pcRepo,
      pcService,
      healthChecker: {
        async checkDatabase() {
          return "ok";
        },
        async checkRedis() {
          return "ok";
        }
      }
    });

    try {
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/bootstrap",
        payload: {
          username: "xtor",
          displayName: "XTor",
          password: "StrongNexusPassword!2026"
        }
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "xtor", password: "StrongNexusPassword!2026" }
      });
      const userHeader = {
        authorization: `Bearer ${login.json<AuthTokensResponse>().accessToken}`
      };

      const pairInit = await app.inject({
        method: "POST",
        url: "/api/v1/devices/pair/init",
        headers: userHeader,
        payload: { name: "XTor Workstation", platform: "windows_agent" }
      });
      const pairComplete = await app.inject({
        method: "POST",
        url: "/api/v1/devices/pair/complete",
        payload: { pairingCode: pairInit.json<PairingInitResponse>().pairingCode }
      });
      const agentHeader = {
        authorization: `Bearer ${pairComplete.json<PairingCompleteResponse>().deviceToken}`
      };

      const nowMs = Date.now();
      const twoMinAgo = new Date(nowMs - 2 * 60_000).toISOString();
      const fourMinAgo = new Date(nowMs - 4 * 60_000).toISOString();
      const tenMinAgo = new Date(nowMs - 10 * 60_000).toISOString();

      await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/heartbeat",
        headers: agentHeader,
        payload: {
          hostname: "XTOR-PC",
          osVersion: "Windows 11 Pro 24H2",
          cpuModel: "Intel Core i7-13700KF",
          gpuModel: "NVIDIA GeForce RTX 4070",
          ramTotalMb: 32768,
          motherboard: "ASRock B760M Steel Legend WiFi",
          bootTimeAt: new Date(nowMs - 3600_000).toISOString()
        }
      });

      // Intentionally leave an offline gap between tenMinAgo and fourMinAgo
      await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/metrics/batch",
        headers: agentHeader,
        payload: {
          samples: [
            {
              recordedAt: tenMinAgo,
              cpuPct: 18.0,
              cpuTempC: 48.0,
              gpuPct: 8.0,
              gpuTempC: 40.0,
              gpuVramUsedMb: 1800,
              gpuVramTotalMb: 12288,
              ramUsedMb: 12000,
              ramTotalMb: 32768,
              diskUsedPct: 60.0,
              diskReadKbps: 100.0,
              diskWriteKbps: 50.0,
              netUpKbps: 40.0,
              netDownKbps: 200.0,
              uptimeSec: 3000
            },
            {
              recordedAt: fourMinAgo,
              cpuPct: 72.5,
              cpuTempC: 74.0,
              gpuPct: 65.0,
              gpuTempC: 66.0,
              gpuVramUsedMb: 6400,
              gpuVramTotalMb: 12288,
              ramUsedMb: 20480,
              ramTotalMb: 32768,
              diskUsedPct: 60.2,
              diskReadKbps: 540.0,
              diskWriteKbps: 310.0,
              netUpKbps: 120.0,
              netDownKbps: 900.0,
              uptimeSec: 3360
            },
            {
              recordedAt: twoMinAgo,
              cpuPct: 35.0,
              cpuTempC: 58.0,
              gpuPct: 22.0,
              gpuTempC: 49.0,
              gpuVramUsedMb: 3100,
              gpuVramTotalMb: 12288,
              ramUsedMb: 15000,
              ramTotalMb: 32768,
              diskUsedPct: 60.2,
              diskReadKbps: 80.0,
              diskWriteKbps: 40.0,
              netUpKbps: 55.0,
              netDownKbps: 310.0,
              uptimeSec: 3480
            }
          ]
        }
      });

      // Ingest multiple live snapshots so process history aggregates across timestamps
      await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/snapshot",
        headers: agentHeader,
        payload: {
          recordedAt: fourMinAgo,
          processes: [
            {
              pid: 1001,
              processName: "blender.exe",
              exePath: "C:\\Program Files\\Blender\\blender.exe",
              cpuPct: 55.0,
              ramMb: 4200,
              gpuPct: 60.0,
              diskKbps: 120,
              netKbps: 0,
              startedAt: tenMinAgo
            },
            {
              pid: 2002,
              processName: "Code.exe",
              exePath: "C:\\Program Files\\VS Code\\Code.exe",
              cpuPct: 4.0,
              ramMb: 900,
              gpuPct: 1.0,
              diskKbps: 10,
              netKbps: 2,
              startedAt: tenMinAgo
            }
          ],
          networkConnections: [],
          disksHealth: []
        }
      });

      await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/snapshot",
        headers: agentHeader,
        payload: {
          recordedAt: twoMinAgo,
          processes: [
            {
              pid: 1001,
              processName: "blender.exe",
              exePath: "C:\\Program Files\\Blender\\blender.exe",
              cpuPct: 25.0,
              ramMb: 2800,
              gpuPct: 15.0,
              diskKbps: 20,
              netKbps: 0,
              startedAt: tenMinAgo
            }
          ],
          networkConnections: [],
          disksHealth: []
        }
      });

      // 1. Auth enforcement: unauthenticated 401 and agent token 403
      const unauth = await app.inject({ method: "GET", url: "/api/v1/pc/analytics" });
      expect(unauth.statusCode).toBe(401);

      const agentDenied = await app.inject({
        method: "GET",
        url: "/api/v1/pc/analytics",
        headers: agentHeader
      });
      expect(agentDenied.statusCode).toBe(403);

      // 2. Verify all 6 supported ranges return expected bucket intervals and summary metrics
      const ranges: PcAnalyticsRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];
      for (const r of ranges) {
        const res = await app.inject({
          method: "GET",
          url: `/api/v1/pc/analytics?range=${r}`,
          headers: userHeader
        });
        expect(res.statusCode).toBe(200);
        const body = res.json<PcAnalyticsResponse>();
        expect(body.range).toBe(r);
        expect(body.points.length).toBeGreaterThan(0);
        expect(body.summary.populatedBuckets).toBeGreaterThanOrEqual(1);
        expect(body.summary.maxCpuPct).toBe(72.5);
        expect(body.summary.peakRamUsedMb).toBeGreaterThanOrEqual(15000);
        expect(body.summary.peakRamUsedMb).toBeLessThanOrEqual(20480);
      }

      // 3. Verify explicit null offline gaps in 15m view
      const res15m = await app.inject({
        method: "GET",
        url: "/api/v1/pc/analytics?range=15m",
        headers: userHeader
      });
      const body15m = res15m.json<PcAnalyticsResponse>();
      expect(body15m.summary.peakRamUsedMb).toBe(20480);
      const gaps = body15m.points.filter((p) => p.isOfflineGap);
      const populated = body15m.points.filter((p) => !p.isOfflineGap);
      expect(gaps.length).toBeGreaterThan(10);
      expect(gaps[0]?.cpuPctAvg).toBeNull();
      expect(gaps[0]?.sampleCount).toBe(0);
      expect(populated.length).toBe(3);

      // 4. Verify process history aggregation & sorting
      const procRes = await app.inject({
        method: "GET",
        url: "/api/v1/pc/analytics/processes?limit=10",
        headers: userHeader
      });
      expect(procRes.statusCode).toBe(200);
      const procBody = procRes.json<PcProcessHistoryResponse>();
      expect(procBody.processes).toHaveLength(2);
      expect(procBody.processes[0]?.processName).toBe("blender.exe");
      expect(procBody.processes[0]?.peakCpuPct).toBe(55);
      expect(procBody.processes[0]?.avgCpuPct).toBe(40);
      expect(procBody.processes[0]?.peakRamMb).toBe(4200);
      expect(procBody.processes[0]?.avgRamMb).toBe(3500);
      expect(procBody.processes[0]?.sampleCount).toBe(2);

      // 5. Reject invalid time window
      const badRange = await app.inject({
        method: "GET",
        url: `/api/v1/pc/analytics/processes?from=${twoMinAgo}&to=${fourMinAgo}`,
        headers: userHeader
      });
      expect(badRange.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
