import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  EmailAccountSummary,
  EmailCategory,
  EmailNotifyMode,
  EmailThreadDetail,
  EmailThreadSummary,
  OAuthStartResponse
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { decryptSecret, encryptSecret } from "../../crypto/encryption.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import type { AuthRepository } from "../../repositories/auth.repository.js";
import type { EmailAccountRecord, MailRepository, ThreadListRow } from "./mail.repository.js";
import {
  buildGmailAuthUrl,
  buildOutlookAuthUrl,
  defaultMailOAuthExchanger,
  signOAuthState,
  verifyOAuthState,
  type MailOAuthExchanger,
  type MailOAuthProvider
} from "./providers/oauth.js";
import type { ProviderCredentials } from "./providers/types.js";
import type { MailSyncService } from "./sync.service.js";

const UuidRegex = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const UuidParamsSchema = Type.Object({
  id: Type.String({ pattern: UuidRegex })
});

const OAuthProviderParamsSchema = Type.Object({
  provider: Type.Union([Type.Literal("gmail"), Type.Literal("outlook")])
});

const NotifyModeSchema = Type.Union([
  Type.Literal("all"),
  Type.Literal("important"),
  Type.Literal("muted")
]);

const CategorySchema = Type.Union([
  Type.Literal("primary"),
  Type.Literal("delivery"),
  Type.Literal("finance"),
  Type.Literal("infrastructure"),
  Type.Literal("newsletters")
]);

const ConnectImapBodySchema = Type.Object({
  emailAddress: Type.String({ minLength: 3, maxLength: 200 }),
  displayName: Type.String({ minLength: 1, maxLength: 120 }),
  host: Type.String({ minLength: 1, maxLength: 200 }),
  port: Type.Integer({ minimum: 1, maximum: 65535 }),
  secure: Type.Boolean(),
  username: Type.String({ minLength: 1, maxLength: 200 }),
  password: Type.String({ minLength: 1, maxLength: 500 }),
  notifyMode: Type.Optional(NotifyModeSchema)
});

const UpdateAccountBodySchema = Type.Object({
  displayName: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  notifyMode: Type.Optional(NotifyModeSchema)
});

const ListThreadsQuerySchema = Type.Object({
  accountId: Type.Optional(Type.String({ pattern: UuidRegex })),
  category: Type.Optional(CategorySchema),
  unreadOnly: Type.Optional(Type.Boolean()),
  starredOnly: Type.Optional(Type.Boolean()),
  archived: Type.Optional(Type.Boolean()),
  q: Type.Optional(Type.String({ maxLength: 200 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
});

const UpdateThreadFlagsBodySchema = Type.Object({
  isRead: Type.Optional(Type.Boolean()),
  isStarred: Type.Optional(Type.Boolean()),
  isArchived: Type.Optional(Type.Boolean()),
  category: Type.Optional(CategorySchema)
});

const OAuthCallbackQuerySchema = Type.Object({
  code: Type.Optional(Type.String({ minLength: 1 })),
  state: Type.Optional(Type.String()),
  error: Type.Optional(Type.String())
});

// the provider sends the browser here, so every outcome lands back on the console, never on raw JSON
function consoleRedirect(params: Record<string, string>): string {
  return "/dashboard?" + new URLSearchParams({ view: "inbox", ...params }).toString();
}

function toAccountSummary(account: EmailAccountRecord): EmailAccountSummary {
  return {
    id: account.id,
    provider: account.provider,
    emailAddress: account.emailAddress,
    displayName: account.displayName,
    notifyMode: account.notifyMode,
    status: account.status,
    lastError: account.lastError,
    lastSyncedAt: account.lastSyncedAt ? account.lastSyncedAt.toISOString() : null,
    createdAt: account.createdAt.toISOString()
  };
}

function toThreadSummary(row: ThreadListRow): EmailThreadSummary {
  return {
    id: row.id,
    accountId: row.accountId,
    subject: row.subject,
    snippet: row.snippet,
    participants: row.participants,
    lastMessageAt: row.lastMessageAt.toISOString(),
    unreadCount: row.unreadCount,
    isStarred: row.isStarred,
    isArchived: row.isArchived,
    category: row.category,
    messageCount: row.messageCount
  };
}

export interface MailRoutesDeps {
  config: AppConfig;
  authRepo: AuthRepository;
  mailRepo: MailRepository;
  syncService: MailSyncService;
  oauthExchanger?: MailOAuthExchanger;
  enqueueAccountSync?: (accountId: string) => Promise<void>;
}

export function registerMailRoutes(app: FastifyInstance, deps: MailRoutesDeps): void {
  const { config, authRepo, mailRepo, syncService } = deps;
  const oauthExchanger = deps.oauthExchanger ?? defaultMailOAuthExchanger;
  const requireClient = requireScopes(config, authRepo, ["client:full"]);

  const triggerAccountSync = async (accountId: string): Promise<void> => {
    if (deps.enqueueAccountSync) {
      await deps.enqueueAccountSync(accountId);
      return;
    }
    await syncService.syncAccount(accountId);
  };

  app.get(
    "/api/v1/mail/accounts",
    { preHandler: requireClient },
    async (request): Promise<{ accounts: EmailAccountSummary[] }> => {
      const rows = await mailRepo.listAccountsByUser(request.auth!.userId);
      return { accounts: rows.map(toAccountSummary) };
    }
  );

  app.post(
    "/api/v1/mail/accounts/oauth/:provider/start",
    {
      preHandler: requireClient,
      schema: { params: OAuthProviderParamsSchema }
    },
    async (request): Promise<OAuthStartResponse> => {
      const { provider } = request.params as { provider: MailOAuthProvider };
      if (provider === "gmail" && (!config.GMAIL_CLIENT_ID || !config.GMAIL_CLIENT_SECRET)) {
        throw new AppHttpError(400, "OAUTH_NOT_CONFIGURED", "Gmail sign-in is not set up yet: GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET are missing from the VPS .env.");
      }
      if (provider === "outlook" && (!config.MSGRAPH_CLIENT_ID || !config.MSGRAPH_CLIENT_SECRET)) {
        throw new AppHttpError(400, "OAUTH_NOT_CONFIGURED", "Outlook sign-in is not set up yet: MSGRAPH_CLIENT_ID and MSGRAPH_CLIENT_SECRET are missing from the VPS .env.");
      }

      const state = await signOAuthState(
        request.auth!.userId,
        provider,
        config.JWT_ACCESS_SECRET
      );
      const authorizationUrl =
        provider === "gmail"
          ? buildGmailAuthUrl(config, state)
          : buildOutlookAuthUrl(config, state);

      return { provider, authorizationUrl, state };
    }
  );

  app.get(
    "/api/v1/mail/accounts/oauth/:provider/callback",
    {
      schema: {
        params: OAuthProviderParamsSchema,
        querystring: OAuthCallbackQuerySchema
      }
    },
    async (request, reply) => {
      const { provider } = request.params as { provider: MailOAuthProvider };
      const { code, state, error } = request.query as { code?: string; state?: string; error?: string };

      if (error || !code || !state) {
        return reply.redirect(consoleRedirect({ mail: "error", provider, reason: error === "access_denied" ? "cancelled" : "provider" }));
      }

      let userId: string;
      try {
        userId = await verifyOAuthState(state, provider, config.JWT_ACCESS_SECRET);
      } catch {
        return reply.redirect(consoleRedirect({ mail: "error", provider, reason: "expired" }));
      }

      let exchanged: Awaited<ReturnType<typeof oauthExchanger.exchangeGmailCode>>;
      try {
        exchanged =
          provider === "gmail"
            ? await oauthExchanger.exchangeGmailCode(config, code)
            : await oauthExchanger.exchangeOutlookCode(config, code);
      } catch (err) {
        request.log.warn({ err, provider }, "mail OAuth code exchange failed");
        return reply.redirect(consoleRedirect({ mail: "error", provider, reason: "exchange" }));
      }

      const credentialsEnc = encryptSecret(
        JSON.stringify(exchanged.credentials),
        config.NEXUS_ENCRYPTION_KEY,
        config.NEXUS_ENCRYPTION_KEY_VERSION
      );

      const saved = await mailRepo.createOrUpdateAccount({
        userId,
        provider,
        emailAddress: exchanged.emailAddress,
        displayName: exchanged.displayName,
        credentialsEnc,
        notifyMode: "all"
      });

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: userId,
        eventType: "mail_account_connected",
        ipAddress: request.ip,
        metadata: { provider, accountId: saved.id }
      });

      return reply.redirect(
        consoleRedirect({ mail: "connected", provider, account: saved.id, email: saved.emailAddress })
      );
    }
  );

  app.post(
    "/api/v1/mail/accounts/imap",
    {
      preHandler: requireClient,
      schema: { body: ConnectImapBodySchema }
    },
    async (request, reply): Promise<{ account: EmailAccountSummary }> => {
      const body = request.body as {
        emailAddress: string;
        displayName: string;
        host: string;
        port: number;
        secure: boolean;
        username: string;
        password: string;
        notifyMode?: EmailNotifyMode;
      };

      const credentialsEnc = encryptSecret(
        JSON.stringify({
          provider: "imap",
          host: body.host.trim(),
          port: body.port,
          secure: body.secure,
          username: body.username.trim(),
          password: body.password
        }),
        config.NEXUS_ENCRYPTION_KEY,
        config.NEXUS_ENCRYPTION_KEY_VERSION
      );

      const saved = await mailRepo.createOrUpdateAccount({
        userId: request.auth!.userId,
        provider: "imap",
        emailAddress: body.emailAddress,
        displayName: body.displayName,
        credentialsEnc,
        notifyMode: body.notifyMode ?? "all"
      });

      await authRepo.appendSecurityEvent({
        actorType: "user",
        actorId: request.auth!.userId,
        eventType: "mail_account_connected",
        ipAddress: request.ip,
        metadata: { provider: "imap", accountId: saved.id }
      });

      reply.code(201);
      return { account: toAccountSummary(saved) };
    }
  );

  app.patch(
    "/api/v1/mail/accounts/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema, body: UpdateAccountBodySchema }
    },
    async (request): Promise<{ account: EmailAccountSummary }> => {
      const params = request.params as { id: string };
      const body = request.body as { displayName?: string; notifyMode?: EmailNotifyMode };
      const patch: { displayName?: string; notifyMode?: EmailNotifyMode } = {};
      if (body.displayName !== undefined) patch.displayName = body.displayName;
      if (body.notifyMode !== undefined) patch.notifyMode = body.notifyMode;

      const updated = await mailRepo.updateAccountSettings(
        params.id,
        request.auth!.userId,
        patch
      );
      if (!updated) {
        throw new AppHttpError(404, "MAIL_ACCOUNT_NOT_FOUND", "Email account not found.");
      }
      return { account: toAccountSummary(updated) };
    }
  );

  app.delete(
    "/api/v1/mail/accounts/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request): Promise<{ deleted: boolean }> => {
      const params = request.params as { id: string };
      const deleted = await mailRepo.deleteAccount(params.id, request.auth!.userId);
      if (!deleted) {
        throw new AppHttpError(404, "MAIL_ACCOUNT_NOT_FOUND", "Email account not found.");
      }
      return { deleted: true };
    }
  );

  app.post(
    "/api/v1/mail/accounts/:id/sync",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request) => {
      const params = request.params as { id: string };
      const owned = await mailRepo.findAccountById(params.id, request.auth!.userId);
      if (!owned) {
        throw new AppHttpError(404, "MAIL_ACCOUNT_NOT_FOUND", "Email account not found.");
      }
      return syncService.syncAccount(owned.id);
    }
  );

  app.get(
    "/api/v1/mail/threads",
    {
      preHandler: requireClient,
      schema: { querystring: ListThreadsQuerySchema }
    },
    async (request): Promise<{ threads: EmailThreadSummary[] }> => {
      const query = request.query as {
        accountId?: string;
        category?: EmailCategory;
        unreadOnly?: boolean;
        starredOnly?: boolean;
        archived?: boolean;
        q?: string;
        limit?: number;
      };

      const rows = await mailRepo.listThreads({
        userId: request.auth!.userId,
        limit: query.limit ?? 50,
        ...(query.accountId ? { accountId: query.accountId } : {}),
        ...(query.category ? { category: query.category } : {}),
        ...(query.unreadOnly !== undefined ? { unreadOnly: query.unreadOnly } : {}),
        ...(query.starredOnly !== undefined ? { starredOnly: query.starredOnly } : {}),
        ...(query.archived !== undefined ? { archived: query.archived } : {}),
        ...(query.q ? { q: query.q } : {})
      });
      return { threads: rows.map(toThreadSummary) };
    }
  );

  app.get(
    "/api/v1/mail/threads/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request): Promise<EmailThreadDetail> => {
      const params = request.params as { id: string };
      const detail = await mailRepo.getThreadDetail(params.id, request.auth!.userId);
      if (!detail) {
        throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      }

      return {
        thread: toThreadSummary(detail.thread),
        messages: detail.messages.map((m) => ({
          id: m.id,
          accountId: m.accountId,
          threadId: m.threadId,
          fromAddr: m.fromAddr,
          toAddrs: m.toAddrs,
          ccAddrs: m.ccAddrs,
          subject: m.subject,
          bodyText: m.bodyText,
          bodyHtmlSanitized: m.bodyHtmlSanitized,
          receivedAt: m.receivedAt.toISOString(),
          isRead: m.isRead,
          isStarred: m.isStarred,
          hasAttachments: m.hasAttachments,
          attachments: m.attachments
        }))
      };
    }
  );

  app.patch(
    "/api/v1/mail/threads/:id",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema, body: UpdateThreadFlagsBodySchema }
    },
    async (request): Promise<{ thread: EmailThreadSummary }> => {
      const params = request.params as { id: string };
      const body = request.body as {
        isRead?: boolean;
        isStarred?: boolean;
        isArchived?: boolean;
        category?: EmailCategory;
      };

      const patch: {
        isRead?: boolean;
        isStarred?: boolean;
        isArchived?: boolean;
        category?: EmailCategory;
      } = {};
      if (body.isRead !== undefined) patch.isRead = body.isRead;
      if (body.isStarred !== undefined) patch.isStarred = body.isStarred;
      if (body.isArchived !== undefined) patch.isArchived = body.isArchived;
      if (body.category !== undefined) patch.category = body.category;

      const updated = await mailRepo.updateThreadFlags(params.id, request.auth!.userId, patch);
      if (!updated) {
        throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      }

      const adapter = syncService.getAdapter(updated.account.provider);
      if (
        adapter &&
        (patch.isRead !== undefined ||
          patch.isStarred !== undefined ||
          patch.isArchived !== undefined)
      ) {
        try {
          const creds = JSON.parse(
            decryptSecret(updated.account.credentialsEnc, config.NEXUS_ENCRYPTION_KEY)
          ) as ProviderCredentials;
          const flagPatch: { isRead?: boolean; isStarred?: boolean; isArchived?: boolean } = {};
          if (patch.isRead !== undefined) flagPatch.isRead = patch.isRead;
          if (patch.isStarred !== undefined) flagPatch.isStarred = patch.isStarred;
          if (patch.isArchived !== undefined) flagPatch.isArchived = patch.isArchived;

          const refreshed = await adapter.updateFlags(
            creds,
            updated.providerMessageIds,
            flagPatch
          );
          if (refreshed) {
            await mailRepo.updateAccountCredentials(
              updated.account.id,
              encryptSecret(
                JSON.stringify(refreshed),
                config.NEXUS_ENCRYPTION_KEY,
                config.NEXUS_ENCRYPTION_KEY_VERSION
              )
            );
          }
        } catch {
          // Local Nexus flag update succeeded; remote flag sync errors stay non-fatal.
        }
      }

      return { thread: toThreadSummary(updated.thread) };
    }
  );

  app.get(
    "/api/v1/mail/attachments/:id/download",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema }
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const found = await mailRepo.findAttachmentWithAccount(params.id, request.auth!.userId);
      if (!found) {
        throw new AppHttpError(404, "ATTACHMENT_NOT_FOUND", "Attachment not found.");
      }

      const adapter = syncService.getAdapter(found.account.provider);
      if (!adapter) {
        throw new AppHttpError(501, "PROVIDER_UNSUPPORTED", "Provider adapter unavailable.");
      }

      const creds = JSON.parse(
        decryptSecret(found.account.credentialsEnc, config.NEXUS_ENCRYPTION_KEY)
      ) as ProviderCredentials;

      const downloaded = await adapter.downloadAttachment(
        creds,
        found.message.providerMessageId,
        found.attachment.providerAttachmentId
      );

      if (downloaded.updatedCredentials) {
        await mailRepo.updateAccountCredentials(
          found.account.id,
          encryptSecret(
            JSON.stringify(downloaded.updatedCredentials),
            config.NEXUS_ENCRYPTION_KEY,
            config.NEXUS_ENCRYPTION_KEY_VERSION
          )
        );
      }

      const safeFilename = found.attachment.filename.replace(/["\r\n]/g, "_");
      reply.header("Content-Type", found.attachment.mimeType);
      reply.header("Content-Disposition", `attachment; filename="${safeFilename}"`);
      reply.header("X-Content-Type-Options", "nosniff");
      return reply.send(downloaded.data);
    }
  );

  // Public Google Cloud Pub/Sub push webhook for Gmail
  app.post("/api/v1/webhooks/gmail", async (request, reply) => {
    if (config.MAIL_WEBHOOK_SECRET) {
      const query = request.query as { token?: string };
      if (query.token !== config.MAIL_WEBHOOK_SECRET) {
        throw new AppHttpError(401, "INVALID_WEBHOOK_SECRET", "Invalid webhook token.");
      }
    }

    const body = (request.body ?? {}) as {
      message?: { data?: string };
    };
    const encoded = body.message?.data;
    if (encoded) {
      try {
        const decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as {
          emailAddress?: string;
        };
        if (decoded.emailAddress) {
          const account = await mailRepo.findAccountByEmail(decoded.emailAddress, "gmail");
          if (account) {
            await triggerAccountSync(account.id);
          }
        }
      } catch {
        // Ignore malformed Pub/Sub data payloads to prevent endless provider retries.
      }
    }

    reply.code(202);
    return { accepted: true };
  });

  // Public Microsoft Graph Change Notification webhook
  app.post("/api/v1/webhooks/msgraph", async (request, reply) => {
    const query = request.query as { validationToken?: string };
    if (typeof query.validationToken === "string" && query.validationToken.length > 0) {
      reply.code(200);
      reply.header("Content-Type", "text/plain");
      return reply.send(query.validationToken);
    }

    const body = (request.body ?? {}) as {
      value?: Array<{ clientState?: string; subscriptionId?: string }>;
    };
    const notifications = body.value ?? [];
    if (config.MAIL_WEBHOOK_SECRET) {
      const allValid = notifications.every(
        (item) => item.clientState === config.MAIL_WEBHOOK_SECRET
      );
      if (!allValid) {
        throw new AppHttpError(401, "INVALID_WEBHOOK_SECRET", "Invalid Graph clientState.");
      }
    }

    const active = await mailRepo.listActiveAccounts();
    for (const item of notifications) {
      if (!item.subscriptionId) continue;
      const match = active.find(
        (a) => a.provider === "outlook" && a.webhookSubscriptionId === item.subscriptionId
      );
      if (match) {
        await triggerAccountSync(match.id);
      }
    }

    reply.code(202);
    return { accepted: true };
  });
}
