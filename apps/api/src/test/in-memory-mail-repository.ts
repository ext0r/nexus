import { randomUUID } from "node:crypto";
import type {
  EmailAccountStatus,
  EmailAttachmentSummary,
  EmailCategory,
  EmailNotifyMode,
  EmailProvider
} from "@nexus/shared-types";
import type {
  EmailAccountRecord,
  EmailAttachmentRecord,
  EmailMessageRecord,
  EmailThreadRecord,
  MailRepository,
  ThreadListRow,
  UpsertSyncedMessageInput
} from "../modules/mail/mail.repository.js";

export class InMemoryMailRepository implements MailRepository {
  private accounts: EmailAccountRecord[] = [];
  private threads: EmailThreadRecord[] = [];
  private messages: EmailMessageRecord[] = [];
  private attachments: EmailAttachmentRecord[] = [];

  async createOrUpdateAccount(input: {
    userId: string;
    provider: EmailProvider;
    emailAddress: string;
    displayName: string;
    credentialsEnc: string;
    notifyMode: EmailNotifyMode;
  }): Promise<EmailAccountRecord> {
    const normalizedEmail = input.emailAddress.trim().toLowerCase();
    const existing = this.accounts.find(
      (a) => a.userId === input.userId && a.emailAddress === normalizedEmail
    );
    if (existing) {
      existing.provider = input.provider;
      existing.displayName = input.displayName;
      existing.credentialsEnc = input.credentialsEnc;
      existing.notifyMode = input.notifyMode;
      existing.status = "active";
      existing.lastError = null;
      return existing;
    }

    const created: EmailAccountRecord = {
      id: randomUUID(),
      userId: input.userId,
      provider: input.provider,
      emailAddress: normalizedEmail,
      displayName: input.displayName,
      credentialsEnc: input.credentialsEnc,
      syncCursor: null,
      webhookSubscriptionId: null,
      webhookExpiresAt: null,
      notifyMode: input.notifyMode,
      status: "active",
      lastError: null,
      lastSyncedAt: null,
      createdAt: new Date()
    };
    this.accounts.push(created);
    return created;
  }

  async findAccountById(accountId: string, userId: string): Promise<EmailAccountRecord | null> {
    return this.accounts.find((a) => a.id === accountId && a.userId === userId) ?? null;
  }

  async findAccountByIdInternal(accountId: string): Promise<EmailAccountRecord | null> {
    return this.accounts.find((a) => a.id === accountId) ?? null;
  }

  async findAccountByEmail(
    emailAddress: string,
    provider: EmailProvider
  ): Promise<EmailAccountRecord | null> {
    const norm = emailAddress.trim().toLowerCase();
    return (
      this.accounts.find((a) => a.emailAddress === norm && a.provider === provider) ?? null
    );
  }

  async listAccountsByUser(userId: string): Promise<EmailAccountRecord[]> {
    return this.accounts
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async listActiveAccounts(): Promise<EmailAccountRecord[]> {
    return this.accounts.filter((a) => a.status === "active" || a.status === "syncing" || a.status === "error");
  }

  async updateAccountSettings(
    accountId: string,
    userId: string,
    patch: { displayName?: string; notifyMode?: EmailNotifyMode }
  ): Promise<EmailAccountRecord | null> {
    const account = await this.findAccountById(accountId, userId);
    if (!account) return null;
    if (patch.displayName !== undefined) account.displayName = patch.displayName;
    if (patch.notifyMode !== undefined) account.notifyMode = patch.notifyMode;
    return account;
  }

  async updateAccountSyncState(
    accountId: string,
    patch: {
      syncCursor?: string | null;
      status?: EmailAccountStatus;
      lastError?: string | null;
      lastSyncedAt?: Date | null;
      webhookSubscriptionId?: string | null;
      webhookExpiresAt?: Date | null;
    }
  ): Promise<void> {
    const account = await this.findAccountByIdInternal(accountId);
    if (!account) return;
    if (patch.syncCursor !== undefined) account.syncCursor = patch.syncCursor;
    if (patch.status !== undefined) account.status = patch.status;
    if (patch.lastError !== undefined) account.lastError = patch.lastError;
    if (patch.lastSyncedAt !== undefined) account.lastSyncedAt = patch.lastSyncedAt;
    if (patch.webhookSubscriptionId !== undefined) {
      account.webhookSubscriptionId = patch.webhookSubscriptionId;
    }
    if (patch.webhookExpiresAt !== undefined) account.webhookExpiresAt = patch.webhookExpiresAt;
  }

  async updateAccountCredentials(accountId: string, credentialsEnc: string): Promise<void> {
    const account = await this.findAccountByIdInternal(accountId);
    if (account) {
      account.credentialsEnc = credentialsEnc;
    }
  }

  async deleteAccount(accountId: string, userId: string): Promise<boolean> {
    const idx = this.accounts.findIndex((a) => a.id === accountId && a.userId === userId);
    if (idx === -1) return false;
    this.accounts.splice(idx, 1);
    const removedThreadIds = new Set(
      this.threads.filter((t) => t.accountId === accountId).map((t) => t.id)
    );
    this.threads = this.threads.filter((t) => t.accountId !== accountId);
    const removedMsgIds = new Set(
      this.messages.filter((m) => removedThreadIds.has(m.threadId)).map((m) => m.id)
    );
    this.messages = this.messages.filter((m) => !removedMsgIds.has(m.id));
    this.attachments = this.attachments.filter((a) => !removedMsgIds.has(a.messageId));
    return true;
  }

  async upsertSyncedMessage(
    input: UpsertSyncedMessageInput
  ): Promise<{ isNew: boolean; threadId: string; messageId: string }> {
    let thread = this.threads.find(
      (t) => t.accountId === input.accountId && t.providerThreadId === input.providerThreadId
    );
    if (!thread) {
      thread = {
        id: randomUUID(),
        accountId: input.accountId,
        providerThreadId: input.providerThreadId,
        subject: input.subject,
        snippet: input.snippet,
        participants: [],
        lastMessageAt: input.receivedAt,
        unreadCount: 0,
        isStarred: input.isStarred,
        isArchived: input.isArchived,
        category: input.category,
        createdAt: new Date()
      };
      this.threads.push(thread);
    }

    let message = this.messages.find(
      (m) => m.accountId === input.accountId && m.providerMessageId === input.providerMessageId
    );
    let isNew = false;

    if (!message) {
      isNew = true;
      thread.snoozedUntil = null;
      message = {
        id: randomUUID(),
        accountId: input.accountId,
        threadId: thread.id,
        providerMessageId: input.providerMessageId,
        fromAddr: input.fromAddr,
        toAddrs: [...input.toAddrs],
        ccAddrs: [...input.ccAddrs],
        subject: input.subject,
        bodyText: input.bodyText,
        bodyHtmlSanitized: input.bodyHtmlSanitized,
        listUnsubscribe: input.listUnsubscribe ?? null,
        receivedAt: input.receivedAt,
        isRead: input.isRead,
        isStarred: input.isStarred,
        hasAttachments: input.attachments.length > 0,
        createdAt: new Date()
      };
      this.messages.push(message);

      for (const att of input.attachments) {
        this.attachments.push({
          id: randomUUID(),
          messageId: message.id,
          providerAttachmentId: att.providerAttachmentId,
          filename: att.filename,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          storageKey: null
        });
      }
    } else {
      message.isRead = input.isRead;
      message.isStarred = input.isStarred;
    }

    const threadMsgs = this.messages
      .filter((m) => m.threadId === thread.id)
      .sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
    const latest = threadMsgs[0]!;
    thread.subject = latest.subject;
    thread.lastMessageAt = latest.receivedAt;
    thread.unreadCount = threadMsgs.filter((m) => !m.isRead).length;
    thread.isStarred = threadMsgs.some((m) => m.isStarred);
    const participants = new Set<string>();
    for (const m of threadMsgs) {
      if (m.fromAddr) participants.add(m.fromAddr);
      for (const t of m.toAddrs) participants.add(t);
    }
    thread.participants = Array.from(participants);

    return { isNew, threadId: thread.id, messageId: message.id };
  }

  async listThreads(input: {
    userId: string;
    accountId?: string;
    category?: EmailCategory;
    unreadOnly?: boolean;
    starredOnly?: boolean;
    needsReply?: boolean;
    archived?: boolean;
    snoozed?: boolean;
    q?: string;
    limit: number;
  }): Promise<ThreadListRow[]> {
    const ownedIds = new Set(
      this.accounts
        .filter((a) => a.userId === input.userId && (!input.accountId || a.id === input.accountId))
        .map((a) => a.id)
    );
    const qLower = input.q?.trim().toLowerCase() ?? "";

    return this.threads
      .filter((t) => {
        if (!ownedIds.has(t.accountId)) return false;
        if (t.isArchived !== (input.archived ?? false)) return false;
        const snoozed = !!t.snoozedUntil && t.snoozedUntil.getTime() > Date.now();
        if (snoozed !== (input.snoozed ?? false)) return false;
        if (input.category && t.category !== input.category) return false;
        if (input.unreadOnly && t.unreadCount === 0) return false;
        if (input.starredOnly && !t.isStarred) return false;
        if (input.needsReply) {
          if (t.category !== "primary") return false;
          const mine = this.accounts.filter((a) => a.userId === input.userId).map((a) => a.emailAddress.toLowerCase());
          const last = this.messages.filter((m) => m.threadId === t.id).sort((a, b) => +b.receivedAt - +a.receivedAt)[0];
          if (last && mine.some((addr) => last.fromAddr.toLowerCase().includes(addr))) return false;
        }
        if (qLower) {
          const msgs = this.messages.filter((m) => m.threadId === t.id);
          const hit =
            t.subject.toLowerCase().includes(qLower) ||
            t.snippet.toLowerCase().includes(qLower) ||
            t.participants.some((p) => p.toLowerCase().includes(qLower)) ||
            msgs.some(
              (m) =>
                m.bodyText.toLowerCase().includes(qLower) ||
                m.fromAddr.toLowerCase().includes(qLower)
            );
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime())
      .slice(0, input.limit)
      .map((t) => ({
        ...t,
        messageCount: this.messages.filter((m) => m.threadId === t.id).length
      }));
  }

  async getThreadDetail(threadId: string, userId: string) {
    const thread = this.threads.find((t) => t.id === threadId);
    if (!thread) return null;
    const account = await this.findAccountById(thread.accountId, userId);
    if (!account) return null;

    const msgs = this.messages
      .filter((m) => m.threadId === threadId)
      .sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());

    return {
      thread: {
        ...thread,
        messageCount: msgs.length
      },
      account,
      messages: msgs.map((m) => ({
        ...m,
        attachments: this.attachments
          .filter((a) => a.messageId === m.id)
          .map(
            (a): EmailAttachmentSummary => ({
              id: a.id,
              filename: a.filename,
              mimeType: a.mimeType,
              sizeBytes: a.sizeBytes
            })
          )
      }))
    };
  }

  async updateThreadFlags(
    threadId: string,
    userId: string,
    patch: {
      isRead?: boolean;
      isStarred?: boolean;
      isArchived?: boolean;
      category?: EmailCategory;
    }
  ) {
    const detail = await this.getThreadDetail(threadId, userId);
    if (!detail) return null;

    const thread = this.threads.find((t) => t.id === threadId)!;
    const msgs = this.messages.filter((m) => m.threadId === threadId);
    for (const m of msgs) {
      if (patch.isRead !== undefined) m.isRead = patch.isRead;
      if (patch.isStarred !== undefined) m.isStarred = patch.isStarred;
    }

    if (patch.isRead !== undefined) thread.unreadCount = patch.isRead ? 0 : msgs.length;
    if (patch.isStarred !== undefined) thread.isStarred = patch.isStarred;
    if (patch.isArchived !== undefined) thread.isArchived = patch.isArchived;
    if (patch.category !== undefined) thread.category = patch.category;

    const refreshed = await this.getThreadDetail(threadId, userId);
    if (!refreshed) return null;
    return {
      thread: refreshed.thread,
      account: refreshed.account,
      providerMessageIds: msgs.map((m) => m.providerMessageId)
    };
  }

  async setSnooze(threadId: string, userId: string, until: Date | null): Promise<boolean> {
    if (!(await this.getThreadDetail(threadId, userId))) return false;
    const t = this.threads.find((x) => x.id === threadId);
    if (t) t.snoozedUntil = until;
    return !!t;
  }

  async deleteThread(threadId: string, userId: string) {
    const detail = await this.getThreadDetail(threadId, userId);
    if (!detail) return null;
    const ids = new Set(this.messages.filter((m) => m.threadId === threadId).map((m) => m.id));
    const providerMessageIds = this.messages.filter((m) => ids.has(m.id)).map((m) => m.providerMessageId);
    this.attachments = this.attachments.filter((a) => !ids.has(a.messageId));
    this.messages = this.messages.filter((m) => !ids.has(m.id));
    this.threads = this.threads.filter((t) => t.id !== threadId);
    return { account: detail.account, providerMessageIds };
  }

  async findAttachmentWithAccount(attachmentId: string, userId: string) {
    const attachment = this.attachments.find((a) => a.id === attachmentId);
    if (!attachment) return null;
    const message = this.messages.find((m) => m.id === attachment.messageId);
    if (!message) return null;
    const account = await this.findAccountById(message.accountId, userId);
    if (!account) return null;
    return { attachment, message, account };
  }
}
