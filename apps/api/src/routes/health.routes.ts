import type { FastifyInstance } from "fastify";
import type { DependencyHealthState, HealthCheckResponse } from "@nexus/shared-types";

export interface HealthChecker {
  checkDatabase(): Promise<DependencyHealthState>;
  checkRedis(): Promise<DependencyHealthState>;
}

export function registerHealthRoutes(
  app: FastifyInstance,
  healthChecker: HealthChecker
): void {
  app.get("/", async () => {
    return {
      service: "nexus",
      status: "ok",
      endpoints: {
        health: "/api/v1/health",
        openapi: "/api/v1/openapi.json"
      }
    };
  });

  app.get("/api/v1/health", async (_request, reply): Promise<HealthCheckResponse> => {
    const [database, redis] = await Promise.all([
      healthChecker.checkDatabase(),
      healthChecker.checkRedis()
    ]);

    const degraded = database === "unavailable" || redis === "unavailable";
    if (degraded) {
      reply.code(503);
    }

    return {
      service: "nexus-api",
      status: degraded ? "degraded" : "ok",
      timestamp: new Date().toISOString(),
      phase: "phase-5-windows-agent",
      checks: {
        database,
        redis
      }
    };
  });
}
