import type { EmailCategory, EmailProvider } from "@nexus/shared-types";
import type { AppConfig } from "../../config/env.js";
import { decryptSecret, encryptSecret } from "../../crypto/encryption.js";
import type { NotificationDispatcher } from "../notifications/dispatcher.js";
import type { RealtimeHub } from "../realtime/hub.js";
import { categorizeEmail } from "./categorizer.js";
import type { EmailAccountRecord, MailRepository } from "./mail.repository.js";
import type { MailProviderAdapter, ProviderCredentials, SyncedMessage } from "./providers/types.js";
import { buildPreviewSnippet, sanitizeEmailHtml } from "./sanitizer.js";
import type { EmailTriage } from "./triage.js";

const IMPORTANT_CATEGORIES = new Set<EmailCategory>(["delivery", "finance", "infrastructure"]);

export interface NewlySyncedEmailContext {
  userId: string;
  accountId: string;
  messageId: string;
  threadId: string;
  message: SyncedMessage;
  category: EmailCategory;
}

export class MailSyncService {
  private readonly adapterMap: Map<EmailProvider, MailProviderAdapter>;

  constructor(
    private readonly deps: {
      config: Pick<AppConfig, "NEXUS_ENCRYPTION_KEY" | "NEXUS_ENCRYPTION_KEY_VERSION">;
      mailRepo: MailRepository;
      adapters: MailProviderAdapter[];
      notificationDispatcher: NotificationDispatcher;
      realtimeHub: RealtimeHub;
      onNewMessages?: (items: NewlySyncedEmailContext[]) => Promise<void> | void;
      triage?: EmailTriage | undefined;
    }
  ) {
    this.adapterMap = new Map(deps.adapters.map((a) => [a.provider, a]));
  }

  getAdapter(provider: EmailProvider): MailProviderAdapter | undefined {
    return this.adapterMap.get(provider);
  }

  async syncAccount(accountId: string): Promise<{ syncedCount: number; status: EmailAccountRecord["status"] }> {
    const account = await this.deps.mailRepo.findAccountByIdInternal(accountId);
    if (!account) {
      throw new Error(`Email account ${accountId} not found.`);
    }

    const adapter = this.adapterMap.get(account.provider);
    if (!adapter) {
      throw new Error(`No adapter registered for provider ${account.provider}.`);
    }

    await this.deps.mailRepo.updateAccountSyncState(account.id, {
      status: "syncing",
      lastError: null
    });

    try {
      const credentials = JSON.parse(
        decryptSecret(account.credentialsEnc, this.deps.config.NEXUS_ENCRYPTION_KEY)
      ) as ProviderCredentials;

      const result = await adapter.sync(account, credentials);

      if (result.updatedCredentials) {
        const reEncrypted = encryptSecret(
          JSON.stringify(result.updatedCredentials),
          this.deps.config.NEXUS_ENCRYPTION_KEY,
          this.deps.config.NEXUS_ENCRYPTION_KEY_VERSION
        );
        await this.deps.mailRepo.updateAccountCredentials(account.id, reEncrypted);
      }

      if (result.needsReauth) {
        const message = result.errorMessage ?? "Account requires reauthorization.";
        await this.deps.mailRepo.updateAccountSyncState(account.id, {
          status: "needs_reauth",
          lastError: message
        });
        await this.deps.notificationDispatcher.emit({
          userId: account.userId,
          category: "email_important",
          priority: "high",
          title: `Reconnect ${account.displayName}`,
          body: message,
          deepLink: `nexus://settings/mail/${account.id}`
        });
        return { syncedCount: 0, status: "needs_reauth" };
      }

      let newCount = 0;
      const newlySynced: NewlySyncedEmailContext[] = [];

      for (const msg of result.messages) {
        const snippet = buildPreviewSnippet(msg.bodyText || msg.subject);
        const category = categorizeEmail({
          from: msg.fromAddr,
          subject: msg.subject,
          snippet
        });
        const bodyHtmlSanitized = msg.bodyHtml ? sanitizeEmailHtml(msg.bodyHtml) : null;

        const stored = await this.deps.mailRepo.upsertSyncedMessage({
          accountId: account.id,
          providerThreadId: msg.providerThreadId,
          providerMessageId: msg.providerMessageId,
          fromAddr: msg.fromAddr,
          toAddrs: msg.toAddrs,
          ccAddrs: msg.ccAddrs,
          subject: msg.subject,
          snippet,
          bodyText: msg.bodyText,
          bodyHtmlSanitized,
          receivedAt: msg.receivedAt,
          isRead: msg.isRead,
          isStarred: msg.isStarred,
          isArchived: msg.isArchived,
          category,
          attachments: msg.attachments,
          listUnsubscribe: msg.listUnsubscribe?.slice(0, 2000) ?? null
        });

        if (stored.isNew) {
          newCount += 1;
          newlySynced.push({
            userId: account.userId,
            accountId: account.id,
            messageId: stored.messageId,
            threadId: stored.threadId,
            message: msg,
            category
          });

          if (!msg.isRead) {
            this.deps.realtimeHub.publishToUser(account.userId, "mail.new", {
              accountId: account.id,
              threadId: stored.threadId,
              messageId: stored.messageId,
              subject: msg.subject,
              from: msg.fromAddr,
              category
            });

            // the AI decides urgency; without an answer, the category rule stands in
            const verdict = account.notifyMode === "muted" ? null : await this.deps.triage?.(msg);
            const isImportant = verdict ? verdict.urgent : IMPORTANT_CATEGORIES.has(category);
            const shouldNotify = account.notifyMode === "all" || (account.notifyMode === "important" && isImportant);

            if (shouldNotify) {
              await this.deps.notificationDispatcher.emit({
                userId: account.userId,
                category: isImportant ? "email_important" : "email_new",
                // high, not critical: a wrong guess must not break through quiet hours
                priority: isImportant ? "high" : "normal",
                title: (verdict?.urgent ? "Urgent: " : "") + (msg.fromAddr || account.displayName),
                body: verdict?.urgent && verdict.reason ? `${msg.subject}\n${verdict.reason}` : msg.subject,
                deepLink: `nexus://inbox/${stored.threadId}`,
                sourceRef: { accountId: account.id, threadId: stored.threadId }
              });
            }
          }
        }
      }

      if (newlySynced.length > 0 && this.deps.onNewMessages) {
        await this.deps.onNewMessages(newlySynced);
      }

      await this.deps.mailRepo.updateAccountSyncState(account.id, {
        syncCursor: result.nextCursor,
        status: "active",
        lastError: null,
        lastSyncedAt: new Date()
      });

      return { syncedCount: newCount, status: "active" };
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Unknown mail sync error";
      await this.deps.mailRepo.updateAccountSyncState(account.id, {
        status: "error",
        lastError: msg
      });
      return { syncedCount: 0, status: "error" };
    }
  }

  async syncAllActiveAccounts(): Promise<void> {
    const accounts = await this.deps.mailRepo.listActiveAccounts();
    for (const account of accounts) {
      await this.syncAccount(account.id);
    }
  }
}
