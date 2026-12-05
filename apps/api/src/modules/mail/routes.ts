import type { FastifyInstance } from "fastify";
import { Type } from "@sinclair/typebox";
import type {
  EmailAccountSummary,
  EmailCategory,
  EmailNotifyMode,
  EmailThreadDetail,
  EmailThreadSummary,
  DeadlineSuggestion,
  OAuthStartResponse
} from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { decryptSecret, encryptSecret } from "../../crypto/encryption.js";
import { AppHttpError } from "../../errors/http-error.js";
import { requireScopes } from "../../plugins/auth.js";
import { SenderAvatarCache } from "./sender-avatars.js";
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
import { createThreadSummarizer, type ThreadSummarizer } from "./summary.js";
import { parseUnsubscribe } from "./unsubscribe.js";
import { createMailWriter, type MailWriter } from "./writer.js";
import { toScheduledSendItem, type ScheduledSendRepository } from "./scheduled.js";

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
  needsReply: Type.Optional(Type.Boolean()),
  archived: Type.Optional(Type.Boolean()),
  snoozed: Type.Optional(Type.Boolean()),
  q: Type.Optional(Type.String({ maxLength: 200 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 }))
});

const UpdateThreadFlagsBodySchema = Type.Object({
  isRead: Type.Optional(Type.Boolean()),
  isStarred: Type.Optional(Type.Boolean()),
  isArchived: Type.Optional(Type.Boolean()),
  category: Type.Optional(CategorySchema)
});

// one address, no display name and no line breaks, so nothing can be smuggled into the headers
const EMAIL_ADDRESS = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;
const Address = Type.String({ minLength: 3, maxLength: 254 });

const SendBodySchema = Type.Object({
  accountId: Type.Optional(Type.String({ pattern: UuidRegex })),
  replyToThreadId: Type.Optional(Type.String({ pattern: UuidRegex })),
  to: Type.Array(Address, { minItems: 1, maxItems: 50 }),
  cc: Type.Optional(Type.Array(Address, { maxItems: 50 })),
  subject: Type.String({ maxLength: 500 }),
  body: Type.String({ maxLength: 200_000 }),
  // set to send later: the server holds it and sends it at this time
  sendAt: Type.Optional(Type.String({ format: "date-time" }))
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
    messageCount: row.messageCount,
    snoozedUntil: row.snoozedUntil && row.snoozedUntil.getTime() > Date.now() ? row.snoozedUntil.toISOString() : null
  };
}

export interface MailRoutesDeps {
  config: AppConfig;
  authRepo: AuthRepository;
  mailRepo: MailRepository;
  senderAvatars?: SenderAvatarCache;
  syncService: MailSyncService;
  oauthExchanger?: MailOAuthExchanger;
  enqueueAccountSync?: (accountId: string) => Promise<void>;
  summarizeThread?: ThreadSummarizer;
  mailWriter?: MailWriter;
  scheduledSendRepo?: ScheduledSendRepository;
  /** how often due scheduled sends are checked (tests shorten it) */
  scheduledSendIntervalMs?: number;
}

const SenderAvatarQuerySchema = Type.Object({
  emails: Type.String({ minLength: 3, maxLength: 4000 })
});

export function registerMailRoutes(app: FastifyInstance, deps: MailRoutesDeps): void {
  const { config, authRepo, mailRepo, syncService } = deps;
  const oauthExchanger = deps.oauthExchanger ?? defaultMailOAuthExchanger;
  const requireClient = requireScopes(config, authRepo, ["client:full"]);
  const senderAvatars = deps.senderAvatars ?? new SenderAvatarCache();

  // pictures for senders who have one; emails is a comma-separated list (up to 50)
  app.get(
    "/api/v1/mail/sender-avatars",
    { preHandler: requireClient, schema: { querystring: SenderAvatarQuerySchema } },
    async (request) => {
      const emails = (request.query as { emails: string }).emails.split(",").slice(0, 50);
      return senderAvatars.lookup(emails);
    }
  );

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
        needsReply?: boolean;
        archived?: boolean;
        snoozed?: boolean;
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
        ...(query.needsReply ? { needsReply: true } : {}),
        ...(query.archived !== undefined ? { archived: query.archived } : {}),
        ...(query.snoozed ? { snoozed: true } : {}),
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
          attachments: m.attachments,
          unsubscribe: parseUnsubscribe(m.listUnsubscribe, m.bodyHtmlSanitized)
        }))
      };
    }
  );

  // summaries are keyed by the thread's newest message, so a reply makes a fresh one
  const summarize = deps.summarizeThread ?? createThreadSummarizer(config);
  const summaryCache = new Map<string, { summary: string; createdAt: string }>();
  app.post(
    "/api/v1/mail/threads/:id/summary",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
    },
    async (request): Promise<{ summary: string; createdAt: string }> => {
      if (!summarize) {
        throw new AppHttpError(503, "AI_NOT_CONFIGURED", "Summaries need OPENROUTER_API_KEY in the server .env.");
      }
      const params = request.params as { id: string };
      const detail = await mailRepo.getThreadDetail(params.id, request.auth!.userId);
      if (!detail) throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      const key = `${params.id}:${detail.thread.lastMessageAt.toISOString()}`;
      const cached = summaryCache.get(key);
      if (cached) return cached;
      let summary: string | null;
      try {
        summary = await summarize(detail.thread.subject, detail.messages);
      } catch (err) {
        request.log.warn({ err }, "thread summary failed");
        summary = null;
      }
      if (!summary) throw new AppHttpError(502, "AI_UPSTREAM", "The model did not answer. Try again in a moment.");
      const result = { summary, createdAt: new Date().toISOString() };
      if (summaryCache.size >= 500) summaryCache.delete(summaryCache.keys().next().value!);
      summaryCache.set(key, result);
      return result;
    }
  );

  // ---- AI help on one thread: plain model calls with no tools; the owner edits and sends, or accepts a reminder ----
  const writer = deps.mailWriter ?? createMailWriter(config);
  const threadFor = async (id: string, userId: string) => {
    if (!writer) throw new AppHttpError(503, "AI_NOT_CONFIGURED", "AI help needs OPENROUTER_API_KEY in the server .env.");
    const detail = await mailRepo.getThreadDetail(id, userId);
    if (!detail) throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
    return detail;
  };

  app.post(
    "/api/v1/mail/threads/:id/draft",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema, body: Type.Object({ instructions: Type.Optional(Type.String({ maxLength: 500 })) }) },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
    },
    async (request): Promise<{ draft: string }> => {
      const userId = request.auth!.userId;
      const detail = await threadFor((request.params as { id: string }).id, userId);
      const user = await authRepo.findUserById(userId);
      const accounts = await mailRepo.listAccountsByUser(userId);
      const draft = await writer!
        .draftReply({
          subject: detail.thread.subject,
          messages: detail.messages,
          ownerName: user?.displayName ?? "",
          ownerAddresses: accounts.map((a) => a.emailAddress),
          ...((request.body as { instructions?: string }).instructions ? { instructions: (request.body as { instructions: string }).instructions } : {})
        })
        .catch(() => null);
      if (!draft) throw new AppHttpError(502, "AI_UPSTREAM", "The model did not answer. Try again in a moment.");
      return { draft };
    }
  );

  app.post(
    "/api/v1/mail/threads/:id/deadlines",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema, body: Type.Object({ timeZone: Type.Optional(Type.String({ maxLength: 64 })) }) },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
    },
    async (request): Promise<{ deadlines: DeadlineSuggestion[] }> => {
      const detail = await threadFor((request.params as { id: string }).id, request.auth!.userId);
      let timeZone = (request.body as { timeZone?: string }).timeZone ?? "UTC";
      try {
        new Intl.DateTimeFormat("en-US", { timeZone });
      } catch {
        timeZone = "UTC";
      }
      try {
        return { deadlines: await writer!.findDeadlines({ subject: detail.thread.subject, messages: detail.messages, now: new Date(), timeZone }) };
      } catch (err) {
        request.log.warn({ err }, "deadline extraction failed");
        throw new AppHttpError(502, "AI_UPSTREAM", "The model did not answer. Try again in a moment.");
      }
    }
  );

  // hides the thread from the inbox until the time given; null brings it back now
  app.put(
    "/api/v1/mail/threads/:id/snooze",
    {
      preHandler: requireClient,
      schema: { params: UuidParamsSchema, body: Type.Object({ until: Type.Union([Type.String({ format: "date-time" }), Type.Null()]) }) }
    },
    async (request) => {
      const { until } = request.body as { until: string | null };
      const at = until ? new Date(until) : null;
      if (at && (at.getTime() <= Date.now() || at.getTime() > Date.now() + 366 * 86_400_000)) {
        throw new AppHttpError(400, "INVALID_SNOOZE", "Pick a time in the next year.");
      }
      if (!(await mailRepo.setSnooze((request.params as { id: string }).id, request.auth!.userId, at))) {
        throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      }
      return { snoozedUntil: at ? at.toISOString() : null };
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

  /** Runs a provider call with the account's decrypted credentials and stores refreshed tokens. */
  const withProvider = async (
    account: EmailAccountRecord,
    run: (adapter: NonNullable<ReturnType<MailSyncService["getAdapter"]>>, creds: ProviderCredentials) => Promise<ProviderCredentials | null>
  ): Promise<void> => {
    const adapter = syncService.getAdapter(account.provider);
    if (!adapter) throw new AppHttpError(501, "PROVIDER_UNSUPPORTED", "This account type is read-only in Nexus.");
    const creds = JSON.parse(decryptSecret(account.credentialsEnc, config.NEXUS_ENCRYPTION_KEY)) as ProviderCredentials;
    let refreshed: ProviderCredentials | null;
    try {
      refreshed = await run(adapter, creds);
    } catch (err) {
      if (err instanceof AppHttpError) throw err;
      throw new AppHttpError(502, "PROVIDER_FAILED", err instanceof Error ? err.message : "The mail provider refused.");
    }
    if (refreshed) {
      await mailRepo.updateAccountCredentials(
        account.id,
        encryptSecret(JSON.stringify(refreshed), config.NEXUS_ENCRYPTION_KEY, config.NEXUS_ENCRYPTION_KEY_VERSION)
      );
    }
  };

  // moves the thread to the provider's trash first, then forgets it locally; a provider error keeps it in Nexus
  app.delete(
    "/api/v1/mail/threads/:id",
    { preHandler: requireClient, schema: { params: UuidParamsSchema } },
    async (request) => {
      const { id } = request.params as { id: string };
      const detail = await mailRepo.getThreadDetail(id, request.auth!.userId);
      if (!detail) throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      await withProvider(detail.account, async (adapter, creds) => {
        if (!adapter.trash) throw new AppHttpError(501, "PROVIDER_UNSUPPORTED", "This account type cannot delete from Nexus.");
        return adapter.trash(creds, detail.messages.map((m) => m.providerMessageId));
      });
      await mailRepo.deleteThread(id, request.auth!.userId);
      return { ok: true };
    }
  );

  type Outgoing = { accountId?: string | undefined; replyToThreadId?: string | undefined; to: string[]; cc: string[]; subject: string; body: string };

  /** Which account sends it and, for a reply, what it answers. */
  const resolveSender = async (userId: string, msg: Pick<Outgoing, "accountId" | "replyToThreadId">) => {
    if (msg.replyToThreadId) {
      const detail = await mailRepo.getThreadDetail(msg.replyToThreadId, userId);
      const last = detail?.messages.at(-1);
      if (!detail || !last) throw new AppHttpError(404, "MAIL_THREAD_NOT_FOUND", "Email thread not found.");
      return { account: detail.account, reply: { providerThreadId: detail.thread.providerThreadId, providerMessageId: last.providerMessageId } };
    }
    const account = msg.accountId ? await mailRepo.findAccountById(msg.accountId, userId) : null;
    if (!account) throw new AppHttpError(400, "ACCOUNT_REQUIRED", "Choose which account to send from.");
    return { account, reply: undefined };
  };

  const deliver = async (userId: string, msg: Outgoing): Promise<void> => {
    const { account, reply } = await resolveSender(userId, msg);
    const from = account.displayName && account.displayName !== account.emailAddress
      ? `${account.displayName.replace(/["\r\n]/g, "")} <${account.emailAddress}>`
      : account.emailAddress;
    await withProvider(account, async (adapter, creds) => {
      if (!adapter.send) throw new AppHttpError(501, "PROVIDER_UNSUPPORTED", "This account type cannot send from Nexus.");
      return adapter.send(creds, { from, to: msg.to, cc: msg.cc, subject: msg.subject, body: msg.body, ...(reply ? { reply } : {}) });
    });
    // the sent copy arrives through the next sync; ask for it now
    void triggerAccountSync(account.id).catch(() => {});
  };

  // the owner's own send: only a person pressing Send reaches this, the assistant has no tool for it
  app.post(
    "/api/v1/mail/send",
    {
      preHandler: requireClient,
      schema: { body: SendBodySchema },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
    },
    async (request) => {
      const userId = request.auth!.userId;
      const body = request.body as { accountId?: string; replyToThreadId?: string; to: string[]; cc?: string[]; subject: string; body: string; sendAt?: string };
      const bad = [...body.to, ...(body.cc ?? [])].find((a) => !EMAIL_ADDRESS.test(a.trim()));
      if (bad !== undefined) throw new AppHttpError(400, "BAD_ADDRESS", `"${bad}" is not an email address.`);
      const msg: Outgoing = {
        accountId: body.accountId,
        replyToThreadId: body.replyToThreadId,
        to: body.to.map((a) => a.trim()),
        cc: (body.cc ?? []).map((a) => a.trim()),
        subject: body.subject.replace(/[\r\n]+/g, " ").trim(),
        body: body.body
      };

      if (body.sendAt !== undefined) {
        const repo = deps.scheduledSendRepo;
        if (!repo) throw new AppHttpError(501, "SCHEDULE_UNAVAILABLE", "Send later is not set up on this server.");
        const sendAt = new Date(body.sendAt);
        if (Number.isNaN(sendAt.getTime()) || sendAt.getTime() > Date.now() + 366 * 86_400_000) {
          throw new AppHttpError(400, "INVALID_SEND_AT", "Pick a time within the next year.");
        }
        const { account } = await resolveSender(userId, msg); // fail now, not at send time, for a wrong account or thread
        const scheduled = await repo.create({
          userId, accountId: account.id, replyToThreadId: msg.replyToThreadId ?? null,
          to: msg.to, cc: msg.cc, subject: msg.subject, body: msg.body, sendAt
        });
        return { ok: true, scheduled: toScheduledSendItem(scheduled) };
      }

      await deliver(userId, msg);
      return { ok: true };
    }
  );

  if (deps.scheduledSendRepo) {
    const repo = deps.scheduledSendRepo;
    const drain = async (): Promise<void> => {
      for (const due of await repo.claimDue(new Date())) {
        try {
          await deliver(due.userId, {
            accountId: due.accountId, replyToThreadId: due.replyToThreadId ?? undefined,
            to: due.to, cc: due.cc, subject: due.subject, body: due.body
          });
          await repo.finish(due.id, "sent", null);
        } catch (err) {
          app.log.warn({ err, scheduledSendId: due.id }, "scheduled send failed");
          await repo.finish(due.id, "failed", err instanceof Error ? err.message.slice(0, 500) : "Sending failed.");
        }
      }
    };
    const timer = setInterval(() => void drain().catch((err) => app.log.warn({ err }, "scheduled send loop failed")), deps.scheduledSendIntervalMs ?? 30_000);
    timer.unref();
    app.addHook("onClose", async () => clearInterval(timer));

    app.get("/api/v1/mail/scheduled", { preHandler: requireClient }, async (request) => ({
      scheduled: (await repo.list(request.auth!.userId, new Date())).map(toScheduledSendItem)
    }));

    app.delete("/api/v1/mail/scheduled/:id", { preHandler: requireClient, schema: { params: UuidParamsSchema } }, async (request) => {
      if (!(await repo.cancel((request.params as { id: string }).id, request.auth!.userId))) {
        throw new AppHttpError(404, "SCHEDULED_NOT_FOUND", "That email has already gone out or was cancelled.");
      }
      return { ok: true };
    });
  }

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
