import { describe, expect, it } from "vitest";
import type {
  AuthTokensResponse,
  PublicStatusResponse,
  StatusIncidentItem
} from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryStatusRepository } from "../../../test/in-memory-status-repository.js";
import { StatusService } from "../status.service.js";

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

describe("Public status service and health telemetry routes", () => {
  it("reports real verified component health, honest not_monitored states, calculated uptime, and incident lifecycle without leaking private data", async () => {
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const statusRepo = new InMemoryStatusRepository();

    let dbState: "ok" | "unavailable" = "ok";
    let redisState: "ok" | "unavailable" = "ok";
    let workerAlive = true;

    const healthChecker = {
      async checkDatabase() {
        return dbState;
      },
      async checkRedis() {
        return redisState;
      }
    };

    const statusService = new StatusService({
      statusRepo,
      healthChecker,
      workerChecker: {
        async checkWorker() {
          return { alive: workerAlive, lastBeatAt: workerAlive ? new Date().toISOString() : null };
        }
      }
    });

    const app = await buildApp({
      config: createTestConfig(),
      authRepo,
      notificationRepo,
      statusRepo,
      statusService,
      healthChecker
    });

    try {
      // 1. Initially 0 samples, public route works without authentication
      const initialRes = await app.inject({ method: "GET", url: "/api/v1/status/public" });
      expect(initialRes.statusCode).toBe(200);
      const initial = initialRes.json<PublicStatusResponse>();
      expect(initial.overallStatus).toBe("operational");
      expect(initial.overallLabel).toBe("Operational");
      expect(initial.components).toHaveLength(8);

      const xcc = initial.components.find((c) => c.key === "xcc_monitoring");
      expect(xcc?.status).toBe("not_monitored");
      expect(xcc?.uptime24hPct).toBeNull();

      const email = initial.components.find((c) => c.key === "email_sync");
      expect(email?.status).toBe("not_monitored");
      const pc = initial.components.find((c) => c.key === "pc_monitoring");
      expect(pc?.status).toBe("not_monitored");

      const apiComp = initial.components.find((c) => c.key === "api");
      expect(apiComp?.status).toBe("operational");
      expect(apiComp?.sampleCount24h).toBe(0);
      expect(apiComp?.uptime24hPct).toBeNull();

      // 2. Record 3 healthy snapshots + 1 worker outage snapshot -> 75% worker uptime, 100% api uptime
      const now = Date.now();
      await statusService.recordHealthSnapshot(new Date(now - 180_000));
      await statusService.recordHealthSnapshot(new Date(now - 120_000));
      await statusService.recordHealthSnapshot(new Date(now - 60_000));
      workerAlive = false;
      await statusService.recordHealthSnapshot(new Date(now - 10_000));

      const partialRes = await app.inject({ method: "GET", url: "/api/v1/status/public" });
      expect(partialRes.statusCode).toBe(200);
      const partial = partialRes.json<PublicStatusResponse>();
      expect(partial.overallStatus).toBe("partial_outage");
      expect(partial.overallLabel).toBe("Partial Outage");

      const workersComp = partial.components.find((c) => c.key === "workers");
      expect(workersComp?.status).toBe("outage");
      expect(workersComp?.sampleCount24h).toBe(4);
      expect(workersComp?.uptime24hPct).toBe(75);

      const dbComp = partial.components.find((c) => c.key === "database");
      expect(dbComp?.sampleCount24h).toBe(4);
      expect(dbComp?.uptime24hPct).toBe(100);

      // Restore worker and set connected email + online PC host
      workerAlive = true;
      statusRepo.setModuleAggregates({
        emailAccountsTotal: 1,
        emailAccountsErrored: 0,
        pcHostsTotal: 1,
        pcHostsOnline: 0
      });
      statusService.invalidateCache();

      const degradedRes = await app.inject({ method: "GET", url: "/api/v1/status/public" });
      const degraded = degradedRes.json<PublicStatusResponse>();
      expect(degraded.overallStatus).toBe("degraded_performance");
      expect(degraded.components.find((c) => c.key === "email_sync")?.status).toBe("operational");
      expect(degraded.components.find((c) => c.key === "pc_monitoring")?.status).toBe("degraded");

      // Ensure private details never appear in public payload
      const rawJson = JSON.stringify(degraded);
      expect(rawJson).not.toContain("XTOR-PC");
      expect(rawJson).not.toContain("127.0.0.1");
      expect(rawJson).not.toContain("@");

      // Bring PC online and simulate database outage -> major_outage
      statusRepo.setModuleAggregates({
        emailAccountsTotal: 1,
        emailAccountsErrored: 0,
        pcHostsTotal: 1,
        pcHostsOnline: 1,
        xccNodesTotal: 1,
        xccNodesOnline: 1,
        xccNodesAttention: 0
      });
      statusService.invalidateCache();
      const allOperational = (
        await app.inject({ method: "GET", url: "/api/v1/status/public" })
      ).json<PublicStatusResponse>();
      expect(allOperational.overallStatus).toBe("operational");
      expect(allOperational.components.find((c) => c.key === "xcc_monitoring")?.status).toBe(
        "operational"
      );

      dbState = "unavailable";
      statusService.invalidateCache();
      const majorRes = await app.inject({ method: "GET", url: "/api/v1/status/public" });
      expect(majorRes.json<PublicStatusResponse>().overallStatus).toBe("major_outage");

      // Restore DB for incident management tests
      dbState = "ok";
      redisState = "ok";
      statusService.invalidateCache();

      // 3. Unauthenticated incident write rejected (401)
      const unauthCreate = await app.inject({
        method: "POST",
        url: "/api/v1/status/incidents",
        payload: {
          title: "Carrier maintenance",
          status: "investigating",
          impact: "minor",
          affectedComponents: ["package_tracking"],
          message: "Investigating elevated latency."
        }
      });
      expect(unauthCreate.statusCode).toBe(401);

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

      const createIncident = await app.inject({
        method: "POST",
        url: "/api/v1/status/incidents",
        headers: userHeader,
        payload: {
          title: "Carrier API maintenance",
          status: "investigating",
          impact: "minor",
          affectedComponents: ["package_tracking"],
          message: "Monitoring carrier gateway response times."
        }
      });
      expect(createIncident.statusCode).toBe(201);
      const incidentId = createIncident.json<{ incident: StatusIncidentItem }>().incident.id;

      const duringIncident = (
        await app.inject({ method: "GET", url: "/api/v1/status/public" })
      ).json<PublicStatusResponse>();
      expect(duringIncident.overallStatus).toBe("degraded_performance");
      expect(duringIncident.activeIncidents).toHaveLength(1);

      const resolveIncident = await app.inject({
        method: "PATCH",
        url: `/api/v1/status/incidents/${incidentId}`,
        headers: userHeader,
        payload: {
          status: "resolved",
          message: "Carrier API latency returned to normal."
        }
      });
      expect(resolveIncident.statusCode).toBe(200);

      const afterResolve = (
        await app.inject({ method: "GET", url: "/api/v1/status/public" })
      ).json<PublicStatusResponse>();
      expect(afterResolve.overallStatus).toBe("operational");
      expect(afterResolve.activeIncidents).toHaveLength(0);
      expect(afterResolve.recentIncidents).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
