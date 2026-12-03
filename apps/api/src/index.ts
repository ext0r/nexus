import type { HealthCheckResponse } from "@nexus/shared-types";

/**
 * Phase 1 workspace verification bootstrap.
 * Phase 2 replaces this entry point with the Fastify server, Drizzle/TimescaleDB
 * connection pool, BullMQ workers, authentication, and device pairing routes.
 */
export function getBootstrapHealth(): HealthCheckResponse {
  return {
    service: "nexus-api",
    status: "ok",
    timestamp: new Date().toISOString(),
    phase: "phase-2-foundation",
    checks: {
      database: "not_configured",
      redis: "not_configured"
    }
  };
}
