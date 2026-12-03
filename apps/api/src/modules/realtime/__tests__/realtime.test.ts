import { describe, expect, it } from "vitest";
import type { AuthTokensResponse } from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { RealtimeHub, type RealtimeSocket } from "../hub.js";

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

describe("RealtimeHub and WebSocket tickets", () => {
  it("issues single-use tickets, rejects expired/reused tickets, and broadcasts events", () => {
    const hub = new RealtimeHub();
    const t0 = 1_000_000;
    const issued = hub.issueTicket("user-1", t0);
    expect(issued.expiresInSeconds).toBe(30);

    expect(hub.consumeTicket(issued.ticket, t0 + 5_000)).toBe("user-1");
    // Reusing same ticket returns null
    expect(hub.consumeTicket(issued.ticket, t0 + 6_000)).toBeNull();

    // Expired ticket returns null
    const expired = hub.issueTicket("user-1", t0);
    expect(hub.consumeTicket(expired.ticket, t0 + 31_000)).toBeNull();

    const sentPayloads: string[] = [];
    const mockSocket: RealtimeSocket = {
      readyState: 1,
      send(data) {
        sentPayloads.push(data);
      },
      close() {}
    };

    hub.addSocket("user-1", mockSocket);
    expect(hub.getConnectionCount("user-1")).toBe(1);

    const count = hub.publishToUser("user-1", "pc.status", { status: "online" });
    expect(count).toBe(1);
    expect(sentPayloads).toHaveLength(1);
    expect(JSON.parse(sentPayloads[0] ?? "{}")).toMatchObject({
      type: "pc.status",
      payload: { status: "online" }
    });

    hub.removeSocket("user-1", mockSocket);
    expect(hub.getConnectionCount("user-1")).toBe(0);
  });

  it("issues authenticated WebSocket tickets over HTTP", async () => {
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const hub = new RealtimeHub();
    const app = await buildApp({
      config: createTestConfig(),
      authRepo,
      notificationRepo,
      realtimeHub: hub,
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
      const tokens = login.json<AuthTokensResponse>();

      const unauth = await app.inject({ method: "POST", url: "/api/v1/ws/ticket" });
      expect(unauth.statusCode).toBe(401);

      const ticketRes = await app.inject({
        method: "POST",
        url: "/api/v1/ws/ticket",
        headers: { authorization: `Bearer ${tokens.accessToken}` }
      });
      expect(ticketRes.statusCode).toBe(200);
      const body = ticketRes.json<{ ticket: string; expiresInSeconds: number }>();
      expect(body.ticket.length).toBeGreaterThanOrEqual(20);
      expect(hub.consumeTicket(body.ticket)).toBe(tokens.user.id);
    } finally {
      await app.close();
    }
  });
});
