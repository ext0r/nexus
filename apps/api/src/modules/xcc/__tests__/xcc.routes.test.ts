import { describe, expect, it } from "vitest";
import type {
  AuthTokensResponse,
  NotificationItem,
  PairingCompleteResponse,
  PairingInitResponse,
  XccAnalyticsResponse,
  XccNodeSummary
} from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryXccRepository } from "../../../test/in-memory-xcc-repository.js";
import { NotificationDispatcher } from "../../notifications/dispatcher.js";
import { RealtimeHub } from "../../realtime/hub.js";
import { XccMonitoringService } from "../xcc.service.js";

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

describe("Phase 7 XCC infrastructure monitoring API and watchdog", () => {
  it("enforces ingest:xcc scopes, evaluates thresholds, tracks services, detects offline nodes, and returns gapfilled node analytics", async () => {
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const xccRepo = new InMemoryXccRepository();
    const realtimeHub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, []);
    const xccService = new XccMonitoringService({
      xccRepo,
      notificationDispatcher: dispatcher,
      realtimeHub
    });

    const app = await buildApp({
      config: createTestConfig(),
      authRepo,
      notificationRepo,
      realtimeHub,
      xccRepo,
      xccService,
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
        payload: { name: "XCC-K2-Node-01", platform: "xcc_agent" }
      });
      const pairComplete = await app.inject({
        method: "POST",
        url: "/api/v1/devices/pair/complete",
        payload: { pairingCode: pairInit.json<PairingInitResponse>().pairingCode }
      });
      const agentHeader = {
        authorization: `Bearer ${pairComplete.json<PairingCompleteResponse>().deviceToken}`
      };

      // Client token cannot ingest XCC telemetry
      const deniedIngest = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/xcc/heartbeat",
        headers: userHeader,
        payload: {
          hostname: "k2-us-east-01",
          osInfo: "Ubuntu 24.04.2 LTS",
          cpuCores: 4,
          ramTotalMb: 8192,
          diskTotalGb: 100
        }
      });
      expect(deniedIngest.statusCode).toBe(403);

      // Agent token cannot read client list
      const deniedRead = await app.inject({
        method: "GET",
        url: "/api/v1/xcc/nodes",
        headers: agentHeader
      });
      expect(deniedRead.statusCode).toBe(403);

      // Register heartbeat
      const hb = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/xcc/heartbeat",
        headers: agentHeader,
        payload: {
          name: "XCC-K2-Node-01",
          hostname: "k2-us-east-01",
          location: "us-east",
          osInfo: "Ubuntu 24.04.2 LTS",
          instanceType: "amazon_k2_ubuntu",
          cpuCores: 4,
          ramTotalMb: 8192,
          diskTotalGb: 100
        }
      });
      expect(hb.statusCode).toBe(200);
      const nodeId = hb.json<{ nodeId: string }>().nodeId;

      const nowMs = Date.now();
      // Healthy telemetry -> online
      const healthyBatch = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/xcc/metrics/batch",
        headers: agentHeader,
        payload: {
          samples: [
            {
              recordedAt: new Date(nowMs - 4 * 60_000).toISOString(),
              cpuPct: 12.5,
              ramUsedMb: 2048,
              ramTotalMb: 8192,
              swapUsedMb: 128,
              swapTotalMb: 2048,
              diskUsedGb: 32.5,
              diskTotalGb: 100,
              load1m: 0.45,
              load5m: 0.5,
              load15m: 0.52,
              netUpKbps: 120,
              netDownKbps: 340,
              uptimeSec: 86400
            }
          ]
        }
      });
      expect(healthyBatch.statusCode).toBe(200);
      expect(healthyBatch.json<{ status: string }>().status).toBe("online");

      // High RAM -> degraded warning alert
      const warnBatch = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/xcc/metrics/batch",
        headers: agentHeader,
        payload: {
          samples: [
            {
              recordedAt: new Date(nowMs - 60_000).toISOString(),
              cpuPct: 24.0,
              ramUsedMb: 7000,
              ramTotalMb: 8192,
              swapUsedMb: 512,
              swapTotalMb: 2048,
              diskUsedGb: 40.0,
              diskTotalGb: 100,
              load1m: 1.2,
              load5m: 1.0,
              load15m: 0.9,
              netUpKbps: 200,
              netDownKbps: 500,
              uptimeSec: 86580
            }
          ]
        }
      });
      expect(warnBatch.statusCode).toBe(200);
      expect(warnBatch.json<{ status: string }>().status).toBe("degraded");

      // Failed systemd service -> critical alert
      const svcRes = await app.inject({
        method: "POST",
        url: "/api/v1/ingest/xcc/services",
        headers: agentHeader,
        payload: {
          services: [{ unitName: "nginx.service", activeState: "failed", subState: "failed" }]
        }
      });
      expect(svcRes.statusCode).toBe(200);
      expect(svcRes.json<{ status: string }>().status).toBe("critical");

      // Quick actions: refused until the agent polls, restart needs confirmation, unwatched units refused
      const act = (payload: object) =>
        app.inject({ method: "POST", url: `/api/v1/xcc/nodes/${nodeId}/actions`, headers: userHeader, payload });
      expect((await act({ kind: "logs", unit: "nginx.service" })).json<{ error: { code: string } }>().error.code).toBe("AGENT_OUTDATED");
      const poll = () => app.inject({ method: "POST", url: "/api/v1/ingest/xcc/commands/poll", headers: agentHeader, payload: {} });
      expect((await poll()).json<{ commands: unknown[] }>().commands).toEqual([]);
      expect((await act({ kind: "restart", unit: "nginx.service" })).statusCode).toBe(409);
      expect((await act({ kind: "logs", unit: "docker" })).statusCode).toBe(400);
      const queued = await act({ kind: "restart", unit: "nginx.service", confirmed: true });
      expect(queued.statusCode).toBe(202);
      const actionId = queued.json<{ action: { id: string } }>().action.id;
      const picked = (await poll()).json<{ commands: Array<{ id: string; kind: string; unit: string }> }>().commands;
      expect(picked).toEqual([{ id: actionId, kind: "restart", unit: "nginx.service" }]);
      expect((await app.inject({ method: "POST", url: `/api/v1/ingest/xcc/commands/${actionId}/result`, headers: userHeader, payload: { ok: true, output: "x" } })).statusCode).toBe(403);
      const done = await app.inject({ method: "POST", url: `/api/v1/ingest/xcc/commands/${actionId}/result`, headers: agentHeader, payload: { ok: true, output: "nginx restarted." } });
      expect(done.statusCode).toBe(200);
      const status = await app.inject({ method: "GET", url: `/api/v1/xcc/actions/${actionId}`, headers: userHeader });
      expect(status.json<{ action: { status: string; output: string } }>().action).toMatchObject({ status: "done", output: "nginx restarted." });

      // Update thresholds and query node detail + analytics
      const threshRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/xcc/nodes/${nodeId}/thresholds`,
        headers: userHeader,
        payload: {
          cpuPctWarn: 75,
          cpuPctCrit: 90,
          ramPctWarn: 85,
          ramPctCrit: 95,
          diskPctWarn: 80,
          diskPctCrit: 92
        }
      });
      expect(threshRes.statusCode).toBe(200);

      const listRes = await app.inject({
        method: "GET",
        url: "/api/v1/xcc/nodes",
        headers: userHeader
      });
      expect(listRes.statusCode).toBe(200);
      const nodes = listRes.json<{ nodes: XccNodeSummary[] }>().nodes;
      expect(nodes).toHaveLength(1);
      expect(nodes[0]?.status).toBe("critical");
      expect(nodes[0]?.services[0]?.unitName).toBe("nginx.service");

      const metricsRes = await app.inject({
        method: "GET",
        url: `/api/v1/xcc/nodes/${nodeId}/metrics?range=15m`,
        headers: userHeader
      });
      expect(metricsRes.statusCode).toBe(200);
      const analytics = metricsRes.json<XccAnalyticsResponse>();
      expect(analytics.points.some((p) => p.isOfflineGap && p.cpuPctAvg === null)).toBe(true);
      expect(analytics.points.some((p) => !p.isOfflineGap && p.cpuPctAvg !== null)).toBe(true);

      // Watchdog offline detection + notifications
      const offlineCount = await xccService.checkOfflineNodes(new Date(Date.now() + 60_000), 45_000);
      expect(offlineCount).toBe(1);

      const notifs = await app.inject({
        method: "GET",
        url: "/api/v1/notifications",
        headers: userHeader
      });
      const titles = notifs.json<{ notifications: NotificationItem[] }>().notifications.map(
        (n) => n.title
      );
      expect(titles).toContain("XCC Node Offline: XCC-K2-Node-01");
      expect(titles).toContain("XCC Critical: XCC-K2-Node-01");
    } finally {
      await app.close();
    }
  });
});
