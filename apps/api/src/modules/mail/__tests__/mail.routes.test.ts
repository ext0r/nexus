import { describe, expect, it, vi } from "vitest";
import type {
  AuthTokensResponse,
  EmailAccountSummary,
  EmailThreadDetail,
  EmailThreadSummary,
  NotificationItem,
  OAuthStartResponse
} from "@nexus/shared-types";
import { buildApp } from "../../../app.js";
import { loadConfig } from "../../../config/env.js";
import { InMemoryAuthRepository } from "../../../test/in-memory-auth-repository.js";
import { InMemoryMailRepository } from "../../../test/in-memory-mail-repository.js";
import { InMemoryNotificationRepository } from "../../../test/in-memory-notification-repository.js";
import { InMemoryScheduledSendRepository } from "../../../test/in-memory-scheduled-send-repository.js";
import { NotificationDispatcher } from "../../notifications/dispatcher.js";
import { RealtimeHub } from "../../realtime/hub.js";
import { GmailAdapter } from "../providers/gmail.adapter.js";
import { MsGraphAdapter } from "../providers/msgraph.adapter.js";
import type { MailOAuthExchanger } from "../providers/oauth.js";
import { MailSyncService } from "../sync.service.js";

function accountFromRedirect(location: unknown): string {
  const params = new URL(String(location), "http://x").searchParams;
  expect(params.get("mail")).toBe("connected");
  return params.get("account") ?? "";
}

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
    API_PUBLIC_URL: "https://nexus.example.com",
    GMAIL_CLIENT_ID: "gmail-client-id",
    GMAIL_CLIENT_SECRET: "gmail-client-secret",
    MSGRAPH_CLIENT_ID: "msgraph-client-id",
    MSGRAPH_CLIENT_SECRET: "msgraph-client-secret",
    MAIL_WEBHOOK_SECRET: "webhook-shared-secret",
    ...overrides
  });
}

function toBase64Url(str: string): string {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

describe("Unified Inbox routes, providers, sync service, and webhooks", () => {
  it("fails cleanly when OAuth env credentials are missing", async () => {
    const config = createTestConfig({
      GMAIL_CLIENT_ID: "",
      GMAIL_CLIENT_SECRET: ""
    });
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const mailRepo = new InMemoryMailRepository();
    const realtimeHub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, []);
    const syncService = new MailSyncService({
      config,
      mailRepo,
      adapters: [],
      notificationDispatcher: dispatcher,
      realtimeHub
    });

    const app = await buildApp({
      config,
      authRepo,
      notificationRepo,
      realtimeHub,
      mailRepo,
      mailSyncService: syncService,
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
      const token = login.json<AuthTokensResponse>().accessToken;

      const startRes = await app.inject({
        method: "POST",
        url: "/api/v1/mail/accounts/oauth/gmail/start",
        headers: { authorization: `Bearer ${token}` }
      });
      expect(startRes.statusCode).toBe(400);
      expect(startRes.json<{ error: { code: string } }>().error.code).toBe("OAUTH_NOT_CONFIGURED");
    } finally {
      await app.close();
    }
  });

  it("connects IMAP + OAuth accounts, syncs Gmail/Outlook, sanitizes HTML, searches cross-inbox, and handles webhooks", async () => {
    const config = createTestConfig();
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const mailRepo = new InMemoryMailRepository();
    const realtimeHub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, []);

    const gmailModifySpy = vi.fn();
    const gmailFetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.includes("/messages?maxResults=25")) {
        return new Response(JSON.stringify({ messages: [{ id: "gm-1" }] }), { status: 200 });
      }
      if (url.endsWith("/profile")) {
        return new Response(JSON.stringify({ emailAddress: "xtor@gmail.com", historyId: "hist-100" }), {
          status: 200
        });
      }
      if (url.includes("/messages/gm-1?")) {
        return new Response(
          JSON.stringify({
            id: "gm-1",
            threadId: "gth-1",
            labelIds: ["INBOX", "UNREAD"],
            internalDate: String(Date.parse("2026-12-02T20:00:00.000Z")),
            payload: {
              headers: [
                { name: "From", value: "receipts@stripe.com" },
                { name: "To", value: "xtor@gmail.com" },
                { name: "Subject", value: "Your Stripe receipt #4242" },
                { name: "Message-ID", value: "<r4242@stripe.com>" }
              ],
              parts: [
                {
                  mimeType: "text/plain",
                  body: { data: toBase64Url("Payment of $15.00 to OpenRouter succeeded.") }
                },
                {
                  mimeType: "text/html",
                  body: {
                    data: toBase64Url(
                      '<div onclick="xss()"><script>alert(1)</script><p>Paid $15.00</p></div>'
                    )
                  }
                },
                {
                  filename: "receipt-4242.pdf",
                  mimeType: "application/pdf",
                  body: { attachmentId: "att-1", size: 12345 }
                }
              ]
            }
          }),
          { status: 200 }
        );
      }
      if (url.includes("/messages/batchModify")) {
        gmailModifySpy(JSON.parse(String(init?.body ?? "{}")));
        return new Response("", { status: 204 });
      }
      if (url.endsWith("/messages/send")) {
        gmailSendSpy(JSON.parse(String(init?.body ?? "{}")));
        return Response.json({ id: "sent-1" });
      }
      return new Response("not found", { status: 404 });
    });
    const gmailSendSpy = vi.fn();
    const graphMoveSpy = vi.fn();

    const graphFetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url.endsWith("/move")) graphMoveSpy(url, JSON.parse(String(init?.body ?? "{}")));
      if (url.includes("/messages/delta")) {
        return new Response(
          JSON.stringify({
            value: [
              {
                id: "ms-1",
                conversationId: "msc-1",
                subject: "Your UPS package is out for delivery",
                receivedDateTime: "2026-12-02T21:00:00.000Z",
                isRead: false,
                hasAttachments: false,
                flag: { flagStatus: "notFlagged" },
                from: { emailAddress: { address: "pkginfo@ups.com" } },
                toRecipients: [{ emailAddress: { address: "xtor@outlook.com" } }],
                body: { contentType: "text", content: "Tracking 1Z999AA10123456784 arrives today." }
              }
            ],
            "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/delta?token=delta-abc"
          }),
          { status: 200 }
        );
      }
      return new Response("", { status: 200 });
    });

    const syncService = new MailSyncService({
      config,
      mailRepo,
      adapters: [
        new GmailAdapter(config, gmailFetchMock as unknown as typeof fetch),
        new MsGraphAdapter(config, graphFetchMock as unknown as typeof fetch)
      ],
      notificationDispatcher: dispatcher,
      realtimeHub
    });

    const mockOAuthExchanger: MailOAuthExchanger = {
      async exchangeGmailCode() {
        return {
          emailAddress: "xtor@gmail.com",
          displayName: "Personal Gmail",
          credentials: {
            provider: "gmail",
            accessToken: "gmail-access-1",
            refreshToken: "gmail-refresh-1",
            expiresAtMs: Date.now() + 3600_000
          }
        };
      },
      async exchangeOutlookCode() {
        return {
          emailAddress: "xtor@outlook.com",
          displayName: "Personal Outlook",
          credentials: {
            provider: "outlook",
            accessToken: "ms-access-1",
            refreshToken: "ms-refresh-1",
            expiresAtMs: Date.now() + 3600_000
          }
        };
      }
    };

    const scheduledSendRepo = new InMemoryScheduledSendRepository();
    const app = await buildApp({
      config,
      authRepo,
      notificationRepo,
      realtimeHub,
      mailRepo,
      mailSyncService: syncService,
      mailOAuthExchanger: mockOAuthExchanger,
      scheduledSendRepo,
      scheduledSendIntervalMs: 20,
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
      const token = login.json<AuthTokensResponse>().accessToken;
      const authHeader = { authorization: `Bearer ${token}` };

      // 1. Connect IMAP account and verify password is never leaked
      const imapRes = await app.inject({
        method: "POST",
        url: "/api/v1/mail/accounts/imap",
        headers: authHeader,
        payload: {
          emailAddress: "ops@xcc.internal",
          displayName: "XCC IMAP",
          host: "mail.xcc.internal",
          port: 993,
          secure: true,
          username: "ops@xcc.internal",
          password: "super-secret-imap-password",
          notifyMode: "muted"
        }
      });
      expect(imapRes.statusCode).toBe(201);
      expect(imapRes.body).not.toContain("super-secret-imap-password");

      // 2. Connect Gmail & Outlook via OAuth start + callback
      const gmailStart = await app.inject({
        method: "POST",
        url: "/api/v1/mail/accounts/oauth/gmail/start",
        headers: authHeader
      });
      expect(gmailStart.statusCode).toBe(200);
      const gStart = gmailStart.json<OAuthStartResponse>();
      expect(gStart.authorizationUrl).toContain("accounts.google.com");

      const gmailCb = await app.inject({
        method: "GET",
        url: `/api/v1/mail/accounts/oauth/gmail/callback?code=auth-code-g&state=${encodeURIComponent(gStart.state)}`
      });
      expect(gmailCb.statusCode).toBe(302);
      const denied = await app.inject({ method: "GET", url: "/api/v1/mail/accounts/oauth/gmail/callback?error=access_denied" });
      expect(denied.headers.location).toBe("/dashboard?view=inbox&mail=error&provider=gmail&reason=cancelled");
      const forged = await app.inject({ method: "GET", url: "/api/v1/mail/accounts/oauth/gmail/callback?code=x&state=not-a-real-state-token" });
      expect(forged.headers.location).toContain("reason=expired");
      const gmailAccount = { id: accountFromRedirect(gmailCb.headers.location) };

      const outlookStart = await app.inject({
        method: "POST",
        url: "/api/v1/mail/accounts/oauth/outlook/start",
        headers: authHeader
      });
      expect(outlookStart.statusCode).toBe(200);
      const oStart = outlookStart.json<OAuthStartResponse>();
      const outlookCb = await app.inject({
        method: "GET",
        url: `/api/v1/mail/accounts/oauth/outlook/callback?code=auth-code-o&state=${encodeURIComponent(oStart.state)}`
      });
      expect(outlookCb.statusCode).toBe(302);
      const outlookAccount = { id: accountFromRedirect(outlookCb.headers.location) };

      // 3. Sync both Gmail and Outlook accounts
      const gSync = await app.inject({
        method: "POST",
        url: `/api/v1/mail/accounts/${gmailAccount.id}/sync`,
        headers: authHeader
      });
      expect(gSync.statusCode).toBe(200);
      expect(gSync.json<{ syncedCount: number; status: string }>()).toEqual({
        syncedCount: 1,
        status: "active"
      });

      const oSync = await app.inject({
        method: "POST",
        url: `/api/v1/mail/accounts/${outlookAccount.id}/sync`,
        headers: authHeader
      });
      expect(oSync.statusCode).toBe(200);
      expect(oSync.json<{ syncedCount: number; status: string }>()).toEqual({
        syncedCount: 1,
        status: "active"
      });

      // Verify delta cursor saved on Outlook account
      const savedOutlook = await mailRepo.findAccountByIdInternal(outlookAccount.id);
      expect(savedOutlook?.syncCursor).toContain("delta-abc");

      // 4. Unified inbox listing + cross-inbox search + category filter
      const allThreadsRes = await app.inject({
        method: "GET",
        url: "/api/v1/mail/threads",
        headers: authHeader
      });
      expect(allThreadsRes.statusCode).toBe(200);
      const allThreads = allThreadsRes.json<{ threads: EmailThreadSummary[] }>().threads;
      expect(allThreads).toHaveLength(2);

      const stripeSearch = await app.inject({
        method: "GET",
        url: "/api/v1/mail/threads?q=OpenRouter",
        headers: authHeader
      });
      const stripeThreads = stripeSearch.json<{ threads: EmailThreadSummary[] }>().threads;
      expect(stripeThreads).toHaveLength(1);
      expect(stripeThreads[0]?.category).toBe("finance");

      const deliveryFilter = await app.inject({
        method: "GET",
        url: "/api/v1/mail/threads?category=delivery",
        headers: authHeader
      });
      expect(deliveryFilter.json<{ threads: EmailThreadSummary[] }>().threads).toHaveLength(1);

      // 5. Thread detail verifies sanitized HTML and attachments
      const stripeThreadId = stripeThreads[0]!.id;
      const detailRes = await app.inject({
        method: "GET",
        url: `/api/v1/mail/threads/${stripeThreadId}`,
        headers: authHeader
      });
      expect(detailRes.statusCode).toBe(200);
      const detail = detailRes.json<EmailThreadDetail>();
      expect(detail.messages[0]?.bodyHtmlSanitized).not.toContain("<script>");
      expect(detail.messages[0]?.bodyHtmlSanitized).not.toContain("onclick");
      expect(detail.messages[0]?.attachments[0]?.filename).toBe("receipt-4242.pdf");

      // 6. Mark read + star + archive pushes remote flags to Gmail
      const patchThread = await app.inject({
        method: "PATCH",
        url: `/api/v1/mail/threads/${stripeThreadId}`,
        headers: authHeader,
        payload: { isRead: true, isStarred: true, isArchived: true }
      });
      expect(patchThread.statusCode).toBe(200);
      const patched = patchThread.json<{ thread: EmailThreadSummary }>().thread;
      expect(patched.unreadCount).toBe(0);
      expect(patched.isStarred).toBe(true);
      expect(patched.isArchived).toBe(true);
      expect(gmailModifySpy).toHaveBeenCalledWith({
        ids: ["gm-1"],
        addLabelIds: ["STARRED"],
        removeLabelIds: ["UNREAD", "INBOX"]
      });

      // 6b. Reply stays in the Gmail thread with the original's Message-ID; header injection is refused
      const sent = await app.inject({
        method: "POST",
        url: "/api/v1/mail/send",
        headers: authHeader,
        payload: { replyToThreadId: stripeThreadId, to: ["receipts@stripe.com"], subject: "Re: Your Stripe receipt #4242", body: "Thanks, got it." }
      });
      expect(sent.statusCode).toBe(200);
      const sentBody = gmailSendSpy.mock.calls[0]![0] as { raw: string; threadId: string };
      expect(sentBody.threadId).toBe("gth-1");
      const raw = Buffer.from(sentBody.raw, "base64url").toString("utf8");
      expect(raw).toContain("In-Reply-To: <r4242@stripe.com>");
      expect(raw).toContain("From: Personal Gmail <xtor@gmail.com>");
      const injected = await app.inject({
        method: "POST",
        url: "/api/v1/mail/send",
        headers: authHeader,
        payload: { accountId: gmailAccount.id, to: ["a@b.com\r\nBcc: evil@x.com"], subject: "x", body: "x" }
      });
      expect(injected.statusCode).toBe(400);
      const imapSend = await app.inject({
        method: "POST",
        url: "/api/v1/mail/send",
        headers: authHeader,
        payload: { accountId: imapRes.json<{ account: { id: string } }>().account.id, to: ["a@b.com"], subject: "x", body: "x" }
      });
      expect(imapSend.statusCode).toBe(501);

      // 6b2. Send later: held by the server, sent by the loop once due; a future one can be cancelled
      const later = await app.inject({
        method: "POST", url: "/api/v1/mail/send", headers: authHeader,
        payload: { replyToThreadId: stripeThreadId, to: ["receipts@stripe.com"], subject: "Re: later", body: "Later.", sendAt: new Date(Date.now() - 1000).toISOString() }
      });
      expect(later.statusCode).toBe(200);
      expect(gmailSendSpy).toHaveBeenCalledTimes(1); // not sent inline
      await vi.waitFor(() => expect(gmailSendSpy).toHaveBeenCalledTimes(2), { timeout: 2000 });
      await vi.waitFor(() => expect(scheduledSendRepo.rows[0]?.status).toBe("sent"));
      const future = await app.inject({
        method: "POST", url: "/api/v1/mail/send", headers: authHeader,
        payload: { accountId: gmailAccount.id, to: ["a@b.com"], subject: "Tomorrow", body: "x", sendAt: new Date(Date.now() + 86_400_000).toISOString() }
      });
      const futureId = future.json<{ scheduled: { id: string } }>().scheduled.id;
      const listed = await app.inject({ method: "GET", url: "/api/v1/mail/scheduled", headers: authHeader });
      expect(listed.json<{ scheduled: Array<{ id: string; status: string }> }>().scheduled.map((x) => x.status)).toEqual(["sent", "pending"]);
      expect((await app.inject({ method: "DELETE", url: `/api/v1/mail/scheduled/${futureId}`, headers: authHeader })).statusCode).toBe(200);
      expect((await app.inject({ method: "DELETE", url: `/api/v1/mail/scheduled/${scheduledSendRepo.rows[0]!.id}`, headers: authHeader })).statusCode).toBe(404);

      // 6c. Delete moves the Outlook thread to Deleted Items, then it leaves Nexus
      const upsThread = allThreads.find((t) => t.subject.includes("UPS"))!;
      const del = await app.inject({ method: "DELETE", url: `/api/v1/mail/threads/${upsThread.id}`, headers: authHeader });
      expect(del.statusCode).toBe(200);
      expect(graphMoveSpy).toHaveBeenCalledWith(expect.stringContaining("/messages/ms-1/move"), { destinationId: "deleteditems" });
      const gone = await app.inject({ method: "GET", url: `/api/v1/mail/threads/${upsThread.id}`, headers: authHeader });
      expect(gone.statusCode).toBe(404);

      // 7. Notifications were emitted for important incoming messages
      const notifRes = await app.inject({
        method: "GET",
        url: "/api/v1/notifications",
        headers: authHeader
      });
      const notifs = notifRes.json<{ notifications: NotificationItem[] }>().notifications;
      expect(notifs.length).toBeGreaterThanOrEqual(2);

      // 8. MS Graph validationToken handshake + Gmail Pub/Sub webhook
      const msValidation = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/msgraph?validationToken=graph-verify-123"
      });
      expect(msValidation.statusCode).toBe(200);
      expect(msValidation.headers["content-type"]).toContain("text/plain");
      expect(msValidation.body).toBe("graph-verify-123");

      const gmailPush = await app.inject({
        method: "POST",
        url: "/api/v1/webhooks/gmail?token=webhook-shared-secret",
        payload: {
          message: {
            data: Buffer.from(JSON.stringify({ emailAddress: "xtor@gmail.com", historyId: "hist-101" })).toString("base64")
          }
        }
      });
      expect(gmailPush.statusCode).toBe(202);
    } finally {
      await app.close();
    }
  });

  it("skips a Gmail message deleted mid-sync instead of failing the whole sync", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/history")) {
        return Response.json({ historyId: "200", history: [{ messagesAdded: [{ message: { id: "gone" } }, { message: { id: "ok" } }] }] });
      }
      if (url.includes("/messages/gone")) return new Response("{}", { status: 404 });
      return Response.json({
        id: "ok",
        threadId: "t1",
        labelIds: ["INBOX", "UNREAD"],
        internalDate: "1796400000000",
        payload: { mimeType: "text/plain", headers: [{ name: "Subject", value: "Hi" }], body: { data: toBase64Url("hello") } }
      });
    });
    const adapter = new GmailAdapter(createTestConfig(), fetchMock as unknown as typeof fetch);
    const result = await adapter.sync(
      { syncCursor: "100" } as never,
      { provider: "gmail", accessToken: "a", refreshToken: "r", expiresAtMs: Date.now() + 3_600_000 }
    );
    expect(result.messages.map((m) => m.providerMessageId)).toEqual(["ok"]);
    expect(result.nextCursor).toBe("200");
  });

  it("marks Gmail account as needs_reauth and notifies user on invalid_grant refresh failure", async () => {
    const config = createTestConfig();
    const authRepo = new InMemoryAuthRepository();
    const notificationRepo = new InMemoryNotificationRepository();
    const mailRepo = new InMemoryMailRepository();
    const realtimeHub = new RealtimeHub();
    const dispatcher = new NotificationDispatcher(notificationRepo, realtimeHub, []);

    const expiredFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    });

    const syncService = new MailSyncService({
      config,
      mailRepo,
      adapters: [new GmailAdapter(config, expiredFetch as unknown as typeof fetch)],
      notificationDispatcher: dispatcher,
      realtimeHub
    });

    const app = await buildApp({
      config,
      authRepo,
      notificationRepo,
      realtimeHub,
      mailRepo,
      mailSyncService: syncService,
      mailOAuthExchanger: {
        async exchangeGmailCode() {
          return {
            emailAddress: "expired@gmail.com",
            displayName: "Expired Gmail",
            credentials: {
              provider: "gmail",
              accessToken: "old",
              refreshToken: "old-refresh",
              expiresAtMs: Date.now() - 10_000
            }
          };
        },
        async exchangeOutlookCode() {
          throw new Error("unused");
        }
      },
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
      const token = login.json<AuthTokensResponse>().accessToken;
      const authHeader = { authorization: `Bearer ${token}` };

      const start = await app.inject({
        method: "POST",
        url: "/api/v1/mail/accounts/oauth/gmail/start",
        headers: authHeader
      });
      const cb = await app.inject({
        method: "GET",
        url: `/api/v1/mail/accounts/oauth/gmail/callback?code=c&state=${encodeURIComponent(start.json<OAuthStartResponse>().state)}`
      });
      const accountId = accountFromRedirect(cb.headers.location);

      const syncRes = await app.inject({
        method: "POST",
        url: `/api/v1/mail/accounts/${accountId}/sync`,
        headers: authHeader
      });
      expect(syncRes.statusCode).toBe(200);
      expect(syncRes.json<{ status: string }>().status).toBe("needs_reauth");

      const notifRes = await app.inject({
        method: "GET",
        url: "/api/v1/notifications",
        headers: authHeader
      });
      const titles = notifRes
        .json<{ notifications: NotificationItem[] }>()
        .notifications.map((n) => n.title);
      expect(titles).toContain("Reconnect Expired Gmail");
    } finally {
      await app.close();
    }
  });
});
