import { describe, expect, it } from "vitest";
import type { AuthTokensResponse, EmailThreadSummary, ReminderItem } from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryMailRepository } from "../../../test/in-memory-mail-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryReminderRepository } from "../../../test/in-memory-reminder-repository.js";
import { MailSyncService } from "../../mail/sync.service.js";
import { NotificationDispatcher } from "../../notifications/dispatcher.js";
import { RealtimeHub } from "../../realtime/hub.js";

const config = loadConfig({
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  DATABASE_URL: "postgresql://nexus:test@127.0.0.1:5432/nexus",
  REDIS_URL: "redis://127.0.0.1:6379",
  JWT_ACCESS_SECRET: "test-access-secret-minimum-32-characters-long",
  JWT_REFRESH_SECRET: "test-refresh-secret-minimum-32-characters-long",
  NEXUS_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  API_PUBLIC_URL: "https://nexus.example.com"
});

const message = (id: string) => ({
  providerThreadId: "t1", providerMessageId: id, fromAddr: "sam@example.com", toAddrs: ["me@example.com"], ccAddrs: [],
  subject: "Lunch", snippet: "Lunch?", bodyText: "Lunch?", bodyHtmlSanitized: null, receivedAt: new Date(), isRead: false,
  isStarred: false, isArchived: false, category: "primary" as const, attachments: []
});

describe("snooze and reminder routes", () => {
  it("hides, lists and returns snoozed mail; re-arms and completes reminders", async () => {
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const mailRepo = new InMemoryMailRepository();
    const realtimeHub = new RealtimeHub();
    const syncService = new MailSyncService({ config, mailRepo, adapters: [], notificationDispatcher: new NotificationDispatcher(notificationRepo, realtimeHub, []), realtimeHub });
    const reminderRepo = new InMemoryReminderRepository();
    const app = await buildApp({
      config, authRepo, notificationRepo, realtimeHub, mailRepo, mailSyncService: syncService, reminderRepo,
      healthChecker: { async checkDatabase() { return "ok"; }, async checkRedis() { return "ok"; } }
    });
    try {
      await app.inject({ method: "POST", url: "/api/v1/auth/bootstrap", payload: { username: "xtor", displayName: "XTor", password: "StrongNexusPassword!2026" } });
      const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { username: "xtor", password: "StrongNexusPassword!2026" } });
      const headers = { authorization: `Bearer ${login.json<AuthTokensResponse>().accessToken}` };
      const userId = (await authRepo.findUserByUsername("xtor"))!.id;
      const account = await mailRepo.createOrUpdateAccount({ userId, provider: "imap", emailAddress: "me@example.com", displayName: "Me", credentialsEnc: "x", notifyMode: "all" });
      const { threadId } = await mailRepo.upsertSyncedMessage({ accountId: account.id, ...message("m1") });

      const list = async (q = "") => (await app.inject({ method: "GET", url: `/api/v1/mail/threads${q}`, headers })).json<{ threads: EmailThreadSummary[] }>().threads.map((t) => t.id);
      const snooze = (until: string | null) => app.inject({ method: "PUT", url: `/api/v1/mail/threads/${threadId}/snooze`, headers, payload: { until } });

      expect((await snooze(new Date(Date.now() - 1000).toISOString())).statusCode).toBe(400);
      expect((await snooze(new Date(Date.now() + 3_600_000).toISOString())).statusCode).toBe(200);
      expect(await list()).toEqual([]);
      expect(await list("?snoozed=true")).toEqual([threadId]);
      expect((await snooze(null)).statusCode).toBe(200);
      expect(await list()).toEqual([threadId]);

      // a new message in a snoozed thread brings it back
      await snooze(new Date(Date.now() + 3_600_000).toISOString());
      await mailRepo.upsertSyncedMessage({ accountId: account.id, ...message("m2") });
      expect(await list()).toEqual([threadId]);

      const created = await app.inject({ method: "POST", url: "/api/v1/reminders", headers, payload: { title: "Reply to Sam", dueAt: new Date(Date.now() + 60_000).toISOString(), threadId } });
      expect(created.statusCode).toBe(201);
      const id = created.json<{ reminder: ReminderItem }>().reminder.id;
      reminderRepo.rows[0]!.status = "sent";
      const moved = await app.inject({ method: "PATCH", url: `/api/v1/reminders/${id}`, headers, payload: { dueAt: new Date(Date.now() + 7_200_000).toISOString() } });
      expect(moved.json<{ reminder: ReminderItem }>().reminder.status).toBe("pending");
      await app.inject({ method: "PATCH", url: `/api/v1/reminders/${id}`, headers, payload: { done: true } });
      expect((await app.inject({ method: "GET", url: "/api/v1/reminders", headers })).json<{ reminders: ReminderItem[] }>().reminders).toEqual([]);

      // done on a repeating reminder moves it to the next day instead of closing it
      const due = new Date(Date.now() + 3_600_000);
      const daily = (await app.inject({ method: "POST", url: "/api/v1/reminders", headers, payload: { title: "Meds", dueAt: due.toISOString(), repeat: "daily", timeZone: "UTC" } })).json<{ reminder: ReminderItem }>().reminder;
      expect(daily.repeat).toBe("daily");
      const ticked = (await app.inject({ method: "PATCH", url: `/api/v1/reminders/${daily.id}`, headers, payload: { done: true } })).json<{ reminder: ReminderItem }>().reminder;
      expect(ticked.status).toBe("pending");
      expect(new Date(ticked.dueAt).getTime()).toBe(due.getTime() + 86_400_000);
      await app.inject({ method: "DELETE", url: `/api/v1/reminders/${daily.id}`, headers });
      const strange = await app.inject({ method: "POST", url: "/api/v1/reminders", headers, payload: { title: "x", dueAt: new Date().toISOString(), threadId: "00000000-0000-4000-8000-000000000000" } });
      expect(strange.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
