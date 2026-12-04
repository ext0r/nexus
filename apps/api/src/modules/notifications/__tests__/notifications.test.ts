import { describe, expect, it, vi } from "vitest";
import type {
  AuthTokensResponse,
  NotificationItem,
  NotificationPreferenceItem
} from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { RealtimeHub } from "../../realtime/hub.js";
import { NotificationDispatcher } from "../dispatcher.js";
import { isInQuietHours, meetsMinimumPriority } from "../quiet-hours.js";
import { ApnsTransport, NtfyTransport } from "../transports.js";

function createTestConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    NODE_ENV: "test",
    API_HOST: "127.0.0.1",
    API_PORT: "3001",
    LOG_LEVEL: "silent",
    DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
    JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
    NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    NTFY_ENABLED: "true",
    NTFY_BASE_URL: "https://ntfy.example.com",
    NTFY_TOPIC: "nexus-xtor-alerts",
    NTFY_TOKEN: "tk_test_ntfy_token",
    APNS_ENABLED: "false",
    ...overrides
  });
}

describe("Quiet hours and priority rules", () => {
  it("handles overnight quiet hours and lets critical priority bypass", () => {
    const lateNight = new Date("2026-12-03T04:30:00.000Z"); // 23:30 in America/New_York (EST -5)
    expect(isInQuietHours(lateNight, "23:00", "07:00", "America/New_York", "normal")).toBe(true);
    expect(isInQuietHours(lateNight, "23:00", "07:00", "America/New_York", "critical")).toBe(false);

    const afternoon = new Date("2026-12-03T18:00:00.000Z"); // 13:00 EST
    expect(isInQuietHours(afternoon, "23:00", "07:00", "America/New_York", "normal")).toBe(false);
  });

  it("compares priority thresholds accurately", () => {
    expect(meetsMinimumPriority("low", "normal")).toBe(false);
    expect(meetsMinimumPriority("normal", "normal")).toBe(true);
    expect(meetsMinimumPriority("critical", "high")).toBe(true);
  });
});

describe("Notification transports and dispatcher", () => {
  it("sends ntfy push requests with expected headers and keeps APNs disabled by default", async () => {
    const config = createTestConfig();
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    const ntfy = new NtfyTransport(config, fetchMock as unknown as typeof fetch);
    const apns = new ApnsTransport(config);

    expect(ntfy.isEnabled()).toBe(true);
    expect(apns.isEnabled()).toBe(false);

    const repo = new InMemoryNotificationRepository();
    const hub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(repo, hub, [ntfy, apns]);

    const emitted = await dispatcher.emit({
      userId: "user-1",
      category: "xcc_node_status",
      priority: "critical",
      title: "XCC Node Offline",
      body: "k2-ubuntu-01 missed heartbeat",
      deepLink: "nexus://xcc/nodes/k2-ubuntu-01"
    });

    expect(emitted.deliveredChannels).toEqual(["ntfy"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://ntfy.example.com");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tk_test_ntfy_token");
    expect(JSON.parse(String(init.body))).toMatchObject({
      topic: "nexus-xtor-alerts",
      title: "XCC Node Offline",
      message: "k2-ubuntu-01 missed heartbeat",
      priority: 5
    });
  });

  it("suppresses non-critical remote pushes during quiet hours while storing notification", async () => {
    const config = createTestConfig();
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    const repo = new InMemoryNotificationRepository();
    const hub = new RealtimeHub();

    await repo.upsertPreference({
      userId: "user-1",
      category: "package_status",
      enabled: true,
      pushNtfy: true,
      pushWeb: true,
      pushWindows: true,
      pushApns: false,
      minPriority: "normal",
      quietHoursStart: "22:00",
      quietHoursEnd: "07:00",
      timezone: "UTC"
    });

    const dispatcher = new NotificationDispatcher(repo, hub, [
      new NtfyTransport(config, fetchMock as unknown as typeof fetch)
    ]);

    const quietTime = new Date("2026-12-03T01:00:00.000Z");
    const saved = await dispatcher.emit(
      {
        userId: "user-1",
        category: "package_status",
        priority: "normal",
        title: "Package In Transit",
        body: "UPS arrived at regional facility"
      },
      quietTime
    );

    expect(saved.id).toBeTruthy();
    expect(saved.deliveredChannels).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Notification HTTP routes", () => {
  it("lists, filters, marks read, and updates category preferences", async () => {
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
      const headers = { authorization: `Bearer ${tokens.accessToken}` };

      const dispatcher = new NotificationDispatcher(notificationRepo, hub, []);
      const n1 = await dispatcher.emit({
        userId: tokens.user.id,
        category: "package_delivered",
        priority: "high",
        title: "Delivered",
        body: "Front porch"
      });
      await dispatcher.emit({
        userId: tokens.user.id,
        category: "email_new",
        priority: "normal",
        title: "New Email",
        body: "Invoice attached"
      });

      const unreadRes = await app.inject({
        method: "GET",
        url: "/api/v1/notifications?unreadOnly=true",
        headers
      });
      expect(unreadRes.statusCode).toBe(200);
      expect(unreadRes.json<{ notifications: NotificationItem[] }>().notifications).toHaveLength(2);

      const markOne = await app.inject({
        method: "PATCH",
        url: `/api/v1/notifications/${n1.id}/read`,
        headers
      });
      expect(markOne.statusCode).toBe(200);

      const markAll = await app.inject({
        method: "POST",
        url: "/api/v1/notifications/read-all",
        headers
      });
      expect(markAll.statusCode).toBe(200);
      expect(markAll.json<{ markedCount: number }>().markedCount).toBe(1);

      const putPref = await app.inject({
        method: "PUT",
        url: "/api/v1/settings/notifications",
        headers,
        payload: {
          category: "email_new",
          enabled: true,
          pushNtfy: false,
          pushWeb: true,
          pushWindows: true,
          pushApns: false,
          minPriority: "high",
          quietHoursStart: "23:00",
          quietHoursEnd: "07:00",
          timezone: "America/New_York"
        }
      });
      expect(putPref.statusCode).toBe(200);

      const getPrefs = await app.inject({
        method: "GET",
        url: "/api/v1/settings/notifications",
        headers
      });
      expect(getPrefs.statusCode).toBe(200);
      const prefs = getPrefs.json<{ preferences: NotificationPreferenceItem[] }>().preferences;
      expect(prefs).toHaveLength(1);
      expect(prefs[0]?.quietHoursStart).toBe("23:00");
    } finally {
      await app.close();
    }
  });
});
