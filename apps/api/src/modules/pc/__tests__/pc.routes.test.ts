import { describe, expect, it } from "vitest";
import type {
  AuthTokensResponse,
  NotificationItem,
  PairingCompleteResponse,
  PairingInitResponse,
  PcHostSummary,
  PcLiveSnapshotResponse,
  PcStaticInventory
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

describe("PC telemetry ingestion, client monitoring API, and offline watchdog", () => {
  it("ingests Windows agent telemetry, enforces ingest:pc scopes, and detects offline/online transitions", async () => {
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
      const agentToken = pairComplete.json<PairingCompleteResponse>().deviceToken;
      const agentHeader = { authorization: `Bearer ${agentToken}` };

      // 1. Client token cannot ingest PC telemetry (403)
      const clientDenied = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/heartbeat",
        headers: userHeader,
        payload: {
          hostname: "XTOR-PC",
          osVersion: "Windows 11",
          cpuModel: "Intel Core i7-13700KF",
          gpuModel: "NVIDIA GeForce RTX 4070",
          ramTotalMb: 32768,
          motherboard: "ASRock B760M Steel Legend WiFi",
          bootTimeAt: "2026-12-02T12:00:00.000Z"
        }
      });
      expect(clientDenied.statusCode).toBe(403);

      // 2. Agent sends heartbeat
      const hb = await app.inject({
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
          bootTimeAt: "2026-12-02T12:00:00.000Z"
        }
      });
      expect(hb.statusCode).toBe(200);

      // 3. Agent uploads metrics batch
      const batch = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/metrics/batch",
        headers: agentHeader,
        payload: {
          samples: [
            {
              recordedAt: "2026-12-02T22:00:00.000Z",
              cpuPct: 24.5,
              cpuTempC: 54.0,
              gpuPct: 12.0,
              gpuTempC: 43.0,
              gpuVramUsedMb: 2150,
              gpuVramTotalMb: 12288,
              ramUsedMb: 14200,
              ramTotalMb: 32768,
              diskUsedPct: 62.4,
              diskReadKbps: 420.5,
              diskWriteKbps: 180.2,
              netUpKbps: 120.0,
              netDownKbps: 840.0,
              uptimeSec: 36000
            }
          ]
        }
      });
      expect(batch.statusCode).toBe(200);
      expect(batch.json<{ insertedCount: number }>().insertedCount).toBe(1);

      // 4. Agent uploads live snapshot + inventory
      const snap = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/snapshot",
        headers: agentHeader,
        payload: {
          recordedAt: "2026-12-02T22:00:05.000Z",
          processes: [
            {
              pid: 4120,
              processName: "Code.exe",
              exePath: "C:\\Program Files\\Microsoft VS Code\\Code.exe",
              cpuPct: 6.4,
              ramMb: 980.5,
              gpuPct: 1.5,
              diskKbps: 12.0,
              netKbps: 0.4,
              startedAt: "2026-12-02T14:00:00.000Z"
            }
          ],
          networkConnections: [
            {
              protocol: "TCP",
              localAddress: "192.168.1.50",
              localPort: 54321,
              remoteAddress: "3.141.103.132",
              remotePort: 443,
              state: "Established",
              pid: 4120,
              processName: "Code.exe"
            }
          ],
          disksHealth: [
            {
              name: "NVMe SSD 0",
              mount: "C:\\",
              totalGb: 1000,
              usedGb: 624,
              freeGb: 376,
              healthStatus: "Healthy",
              temperatureC: 39
            }
          ]
        }
      });
      expect(snap.statusCode).toBe(200);

      const inv = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/pc/inventory",
        headers: agentHeader,
        payload: {
          inventory: {
            installedApps: [
              { name: "NVIDIA App", version: "11.0", publisher: "NVIDIA" }
            ],
            startupApps: [
              { name: "NexusAgent", command: "C:\\Program Files\\Nexus\\Nexus.Agent.exe", location: "Services" }
            ],
            services: [
              { name: "NexusAgent", displayName: "Nexus Monitoring Agent", status: "Running", startType: "Automatic" }
            ],
            securityStatus: {
              defenderEnabled: true,
              firewallEnabled: true,
              realTimeProtection: true
            }
          }
        }
      });
      expect(inv.statusCode).toBe(200);

      // 5. Client reads PC status, live processes, and inventory
      const statusRes = await app.inject({
        method: "GET",
        url: "/api/v1/pc/status",
        headers: userHeader
      });
      expect(statusRes.statusCode).toBe(200);
      const hosts = statusRes.json<{ hosts: PcHostSummary[] }>().hosts;
      expect(hosts).toHaveLength(1);
      expect(hosts[0]?.status).toBe("online");
      expect(hosts[0]?.latestMetric?.gpuVramTotalMb).toBe(12288);

      const procRes = await app.inject({
        method: "GET",
        url: "/api/v1/pc/processes",
        headers: userHeader
      });
      expect(procRes.statusCode).toBe(200);
      expect(procRes.json<PcLiveSnapshotResponse>().processes[0]?.processName).toBe("Code.exe");

      const invRes = await app.inject({
        method: "GET",
        url: "/api/v1/pc/inventory",
        headers: userHeader
      });
      expect(invRes.statusCode).toBe(200);
      expect(
        invRes.json<{ inventory: PcStaticInventory | null }>().inventory?.securityStatus.defenderEnabled
      ).toBe(true);

      // 6. Watchdog marks host offline after 45s timeout and emits pc_connection alert
      const future = new Date(Date.now() + 60_000);
      const offlineCount = await pcService.checkOfflineHosts(future, 45_000);
      expect(offlineCount).toBe(1);

      const afterOffline = await app.inject({
        method: "GET",
        url: "/api/v1/pc/status",
        headers: userHeader
      });
      expect(afterOffline.json<{ hosts: PcHostSummary[] }>().hosts[0]?.status).toBe("offline");

      const notifs = await app.inject({
        method: "GET",
        url: "/api/v1/notifications",
        headers: userHeader
      });
      expect(
        notifs.json<{ notifications: NotificationItem[] }>().notifications.map((n) => n.title)
      ).toContain("PC Offline: XTOR-PC");

      // 7. Reconnecting heartbeat transitions offline -> online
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
          bootTimeAt: "2026-12-02T12:00:00.000Z"
        }
      });
      const reconnected = await app.inject({
        method: "GET",
        url: "/api/v1/pc/status",
        headers: userHeader
      });
      expect(reconnected.json<{ hosts: PcHostSummary[] }>().hosts[0]?.status).toBe("online");
    } finally {
      await app.close();
    }
  });
});
