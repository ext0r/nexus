import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type {
  EmailAccountStatus,
  EmailAttachmentSummary,
  EmailCategory,
  EmailNotifyMode,
  EmailProvider
} from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import {
  emailAccounts,
  emailAttachments,
  emailMessages,
  emailThreads
} from "../../db/schema.js";

export interface EmailAccountRecord {
  id: string;
  userId: string;
  provider: EmailProvider;
  emailAddress: string;
  displayName: string;
  credentialsEnc: string;
  syncCursor: string | null;
  webhookSubscriptionId: string | null;
  webhookExpiresAt: Date | null;
  notifyMode: EmailNotifyMode;
  status: EmailAccountStatus;
  lastError: string | null;
  lastSyncedAt: Date | null;
  createdAt: Date;
}

export interface EmailThreadRecord {
  id: string;
  accountId: string;
  providerThreadId: string;
  subject: string;
  snippet: string;
  participants: string[];
  lastMessageAt: Date;
  unreadCount: number;
  isStarred: boolean;
  isArchived: boolean;
  category: EmailCategory;
  /** hidden from the inbox until then; it comes back at the top */
  snoozedUntil?: Date | null;
  createdAt: Date;
}

export interface EmailMessageRecord {
  id: string;
  accountId: string;
  threadId: string;
  providerMessageId: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  bodyText: string;
  bodyHtmlSanitized: string | null;
  receivedAt: Date;
  isRead: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  listUnsubscribe?: string | null;
  createdAt: Date;
}

export interface EmailAttachmentRecord {
  id: string;
  messageId: string;
  providerAttachmentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string | null;
}

export interface UpsertSyncedMessageInput {
  accountId: string;
  providerThreadId: string;
  providerMessageId: string;
  fromAddr: string;
  toAddrs: string[];
  ccAddrs: string[];
  subject: string;
  snippet: string;
  bodyText: string;
  bodyHtmlSanitized: string | null;
  receivedAt: Date;
  isRead: boolean;
  isStarred: boolean;
  isArchived: boolean;
  category: EmailCategory;
  attachments: Array<{
    providerAttachmentId: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  }>;
  listUnsubscribe?: string | null;
}

export interface ThreadListRow extends EmailThreadRecord {
  messageCount: number;
}

export interface MailRepository {
  createOrUpdateAccount(input: {
    userId: string;
    provider: EmailProvider;
    emailAddress: string;
    displayName: string;
    credentialsEnc: string;
    notifyMode: EmailNotifyMode;
  }): Promise<EmailAccountRecord>;
  findAccountById(accountId: string, userId: string): Promise<EmailAccountRecord | null>;
  findAccountByIdInternal(accountId: string): Promise<EmailAccountRecord | null>;
  findAccountByEmail(emailAddress: string, provider: EmailProvider): Promise<EmailAccountRecord | null>;
  listAccountsByUser(userId: string): Promise<EmailAccountRecord[]>;
  listActiveAccounts(): Promise<EmailAccountRecord[]>;
  updateAccountSettings(
    accountId: string,
    userId: string,
    patch: { displayName?: string; notifyMode?: EmailNotifyMode }
  ): Promise<EmailAccountRecord | null>;
  updateAccountSyncState(
    accountId: string,
    patch: {
      syncCursor?: string | null;
      status?: EmailAccountStatus;
      lastError?: string | null;
      lastSyncedAt?: Date | null;
      webhookSubscriptionId?: string | null;
      webhookExpiresAt?: Date | null;
    }
  ): Promise<void>;
  updateAccountCredentials(accountId: string, credentialsEnc: string): Promise<void>;
  deleteAccount(accountId: string, userId: string): Promise<boolean>;

  upsertSyncedMessage(
    input: UpsertSyncedMessageInput
  ): Promise<{ isNew: boolean; threadId: string; messageId: string }>;

  listThreads(input: {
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
  }): Promise<ThreadListRow[]>;

  getThreadDetail(
    threadId: string,
    userId: string
  ): Promise<{
    thread: ThreadListRow;
    account: EmailAccountRecord;
    messages: Array<EmailMessageRecord & { attachments: EmailAttachmentSummary[] }>;
  } | null>;

  updateThreadFlags(
    threadId: string,
    userId: string,
    patch: {
      isRead?: boolean;
      isStarred?: boolean;
      isArchived?: boolean;
      category?: EmailCategory;
    }
  ): Promise<{
    thread: ThreadListRow;
    account: EmailAccountRecord;
    providerMessageIds: string[];
  } | null>;

  /** Hides a thread until the given time (null brings it back now); false when it is not the user's. */
  setSnooze(threadId: string, userId: string, until: Date | null): Promise<boolean>;

  /** Removes the thread from Nexus (messages and attachments cascade); returns what the provider must trash. */
  deleteThread(
    threadId: string,
    userId: string
  ): Promise<{ account: EmailAccountRecord; providerMessageIds: string[] } | null>;

  findAttachmentWithAccount(
    attachmentId: string,
    userId: string
  ): Promise<{
    attachment: EmailAttachmentRecord;
    message: EmailMessageRecord;
    account: EmailAccountRecord;
  } | null>;
}

export class DrizzleMailRepository implements MailRepository {
  constructor(private readonly db: NexusDb) {}

  async createOrUpdateAccount(input: {
    userId: string;
    provider: EmailProvider;
    emailAddress: string;
    displayName: string;
    credentialsEnc: string;
    notifyMode: EmailNotifyMode;
  }): Promise<EmailAccountRecord> {
    const normalizedEmail = input.emailAddress.trim().toLowerCase();
    const [row] = await this.db
      .insert(emailAccounts)
      .values({
        userId: input.userId,
        provider: input.provider,
        emailAddress: normalizedEmail,
        displayName: input.displayName,
        credentialsEnc: input.credentialsEnc,
        notifyMode: input.notifyMode,
        status: "active",
        lastError: null
      })
      .onConflictDoUpdate({
        target: [emailAccounts.userId, emailAccounts.emailAddress],
        set: {
          provider: input.provider,
          displayName: input.displayName,
          credentialsEnc: input.credentialsEnc,
          notifyMode: input.notifyMode,
          status: "active",
          lastError: null
        }
      })
      .returning();

    if (!row) {
      throw new Error("Failed to upsert email account.");
    }
    return row;
  }

  async findAccountById(accountId: string, userId: string): Promise<EmailAccountRecord | null> {
    const [row] = await this.db
      .select()
      .from(emailAccounts)
      .where(and(eq(emailAccounts.id, accountId), eq(emailAccounts.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async findAccountByIdInternal(accountId: string): Promise<EmailAccountRecord | null> {
    const [row] = await this.db
      .select()
      .from(emailAccounts)
      .where(eq(emailAccounts.id, accountId))
      .limit(1);
    return row ?? null;
  }

  async findAccountByEmail(
    emailAddress: string,
    provider: EmailProvider
  ): Promise<EmailAccountRecord | null> {
    const [row] = await this.db
      .select()
      .from(emailAccounts)
      .where(
        and(
          eq(emailAccounts.emailAddress, emailAddress.trim().toLowerCase()),
          eq(emailAccounts.provider, provider)
        )
      )
      .limit(1);
    return row ?? null;
  }

  async listAccountsByUser(userId: string): Promise<EmailAccountRecord[]> {
    return this.db
      .select()
      .from(emailAccounts)
      .where(eq(emailAccounts.userId, userId))
      .orderBy(desc(emailAccounts.createdAt));
  }

  async listActiveAccounts(): Promise<EmailAccountRecord[]> {
    return this.db
      .select()
      .from(emailAccounts)
      // "error" is retried each run: most sync errors are transient; needs_reauth stays out until reconnected
      .where(inArray(emailAccounts.status, ["active", "syncing", "error"]));
  }

  async updateAccountSettings(
    accountId: string,
    userId: string,
    patch: { displayName?: string; notifyMode?: EmailNotifyMode }
  ): Promise<EmailAccountRecord | null> {
    const updates: Partial<typeof emailAccounts.$inferInsert> = {};
    if (patch.displayName !== undefined) updates.displayName = patch.displayName;
    if (patch.notifyMode !== undefined) updates.notifyMode = patch.notifyMode;
    if (Object.keys(updates).length === 0) {
      return this.findAccountById(accountId, userId);
    }

    const [updated] = await this.db
      .update(emailAccounts)
      .set(updates)
      .where(and(eq(emailAccounts.id, accountId), eq(emailAccounts.userId, userId)))
      .returning();
    return updated ?? null;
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
    const updates: Partial<typeof emailAccounts.$inferInsert> = {};
    if (patch.syncCursor !== undefined) updates.syncCursor = patch.syncCursor;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.lastError !== undefined) updates.lastError = patch.lastError;
    if (patch.lastSyncedAt !== undefined) updates.lastSyncedAt = patch.lastSyncedAt;
    if (patch.webhookSubscriptionId !== undefined) {
      updates.webhookSubscriptionId = patch.webhookSubscriptionId;
    }
    if (patch.webhookExpiresAt !== undefined) updates.webhookExpiresAt = patch.webhookExpiresAt;

    if (Object.keys(updates).length > 0) {
      await this.db.update(emailAccounts).set(updates).where(eq(emailAccounts.id, accountId));
    }
  }

  async updateAccountCredentials(accountId: string, credentialsEnc: string): Promise<void> {
    await this.db
      .update(emailAccounts)
      .set({ credentialsEnc })
      .where(eq(emailAccounts.id, accountId));
  }

  async deleteAccount(accountId: string, userId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(emailAccounts)
      .where(and(eq(emailAccounts.id, accountId), eq(emailAccounts.userId, userId)))
      .returning({ id: emailAccounts.id });
    return deleted.length > 0;
  }

  async upsertSyncedMessage(
    input: UpsertSyncedMessageInput
  ): Promise<{ isNew: boolean; threadId: string; messageId: string }> {
    const participants = Array.from(
      new Set([input.fromAddr, ...input.toAddrs, ...input.ccAddrs].filter(Boolean))
    );

    const [existingThread] = await this.db
      .select()
      .from(emailThreads)
      .where(
        and(
          eq(emailThreads.accountId, input.accountId),
          eq(emailThreads.providerThreadId, input.providerThreadId)
        )
      )
      .limit(1);

    let threadId: string;
    if (!existingThread) {
      const [inserted] = await this.db
        .insert(emailThreads)
        .values({
          accountId: input.accountId,
          providerThreadId: input.providerThreadId,
          subject: input.subject,
          snippet: input.snippet,
          participants,
          lastMessageAt: input.receivedAt,
          unreadCount: input.isRead ? 0 : 1,
          isStarred: input.isStarred,
          isArchived: input.isArchived,
          category: input.category
        })
        .returning();
      if (!inserted) throw new Error("Failed to insert thread.");
      threadId = inserted.id;
    } else {
      threadId = existingThread.id;
    }

    const [existingMsg] = await this.db
      .select()
      .from(emailMessages)
      .where(
        and(
          eq(emailMessages.accountId, input.accountId),
          eq(emailMessages.providerMessageId, input.providerMessageId)
        )
      )
      .limit(1);

    let messageId: string;
    let isNew = false;

    if (!existingMsg) {
      isNew = true;
      const [insertedMsg] = await this.db
        .insert(emailMessages)
        .values({
          accountId: input.accountId,
          threadId,
          providerMessageId: input.providerMessageId,
          fromAddr: input.fromAddr,
          toAddrs: input.toAddrs,
          ccAddrs: input.ccAddrs,
          subject: input.subject,
          bodyText: input.bodyText,
          bodyHtmlSanitized: input.bodyHtmlSanitized,
          receivedAt: input.receivedAt,
          isRead: input.isRead,
          isStarred: input.isStarred,
          hasAttachments: input.attachments.length > 0,
          listUnsubscribe: input.listUnsubscribe ?? null
        })
        .returning();
      if (!insertedMsg) throw new Error("Failed to insert message.");
      messageId = insertedMsg.id;
      // a new message ends a snooze, the way Gmail does: the reply should not stay hidden
      await this.db.update(emailThreads).set({ snoozedUntil: null }).where(eq(emailThreads.id, threadId));

      if (input.attachments.length > 0) {
        await this.db.insert(emailAttachments).values(
          input.attachments.map((att) => ({
            messageId,
            providerAttachmentId: att.providerAttachmentId,
            filename: att.filename,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            storageKey: null
          }))
        );
      }
    } else {
      messageId = existingMsg.id;
      await this.db
        .update(emailMessages)
        .set({
          isRead: input.isRead,
          isStarred: input.isStarred
        })
        .where(eq(emailMessages.id, messageId));
    }

    await this.recomputeThreadAggregates(threadId);
    return { isNew, threadId, messageId };
  }

  private async recomputeThreadAggregates(threadId: string): Promise<void> {
    const msgs = await this.db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.threadId, threadId))
      .orderBy(desc(emailMessages.receivedAt));

    if (msgs.length === 0) {
      return;
    }

    const latest = msgs[0]!;
    const unreadCount = msgs.filter((m) => !m.isRead).length;
    const isStarred = msgs.some((m) => m.isStarred);
    const participantSet = new Set<string>();
    for (const msg of msgs) {
      if (msg.fromAddr) participantSet.add(msg.fromAddr);
      for (const addr of msg.toAddrs) participantSet.add(addr);
    }

    await this.db
      .update(emailThreads)
      .set({
        subject: latest.subject,
        lastMessageAt: latest.receivedAt,
        unreadCount,
        isStarred,
        participants: Array.from(participantSet)
      })
      .where(eq(emailThreads.id, threadId));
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
    const accounts = await this.listAccountsByUser(input.userId);
    const accountIds = accounts
      .map((a) => a.id)
      .filter((id) => (input.accountId ? id === input.accountId : true));
    if (accountIds.length === 0) {
      return [];
    }

    const conditions = [
      inArray(emailThreads.accountId, accountIds),
      eq(emailThreads.isArchived, input.archived ?? false),
      input.snoozed
        ? sql`${emailThreads.snoozedUntil} > now()`
        : sql`(${emailThreads.snoozedUntil} IS NULL OR ${emailThreads.snoozedUntil} <= now())`
    ];

    if (input.category) {
      conditions.push(eq(emailThreads.category, input.category));
    }
    if (input.unreadOnly) {
      conditions.push(sql`${emailThreads.unreadCount} > 0`);
    }
    if (input.starredOnly) {
      conditions.push(eq(emailThreads.isStarred, true));
    }
    if (input.needsReply) {
      // a person wrote last: primary mail whose newest message is not from one of my own addresses
      const mine = accounts.map((a) => `%${a.emailAddress.toLowerCase()}%`);
      conditions.push(eq(emailThreads.category, "primary"));
      conditions.push(
        sql`NOT (lower((SELECT m.from_addr FROM ${emailMessages} m WHERE m.thread_id = ${emailThreads.id} ORDER BY m.received_at DESC LIMIT 1)) LIKE ANY (ARRAY[${sql.join(mine.map((m) => sql`${m}`), sql`, `)}]::text[]))`
      );
    }
    if (input.q && input.q.trim().length > 0) {
      const pattern = `%${input.q.trim()}%`;
      conditions.push(
        or(
          ilike(emailThreads.subject, pattern),
          ilike(emailThreads.snippet, pattern),
          sql`${emailThreads.participants}::text ILIKE ${pattern}`,
          sql`EXISTS (SELECT 1 FROM ${emailMessages} m WHERE m.thread_id = ${emailThreads.id} AND (m.body_text ILIKE ${pattern} OR m.from_addr ILIKE ${pattern}))`
        )!
      );
    }

    const rows = await this.db
      .select()
      .from(emailThreads)
      .where(and(...conditions))
      // a thread back from snooze sorts as if it arrived when the snooze ended
      .orderBy(sql`greatest(${emailThreads.lastMessageAt}, coalesce(${emailThreads.snoozedUntil}, ${emailThreads.lastMessageAt})) desc`)
      .limit(input.limit);

    if (rows.length === 0) {
      return [];
    }

    const msgCounts = await this.db
      .select({
        threadId: emailMessages.threadId,
        count: sql<number>`count(*)::int`
      })
      .from(emailMessages)
      .where(inArray(emailMessages.threadId, rows.map((r) => r.id)))
      .groupBy(emailMessages.threadId);

    const countMap = new Map(msgCounts.map((c) => [c.threadId, c.count]));
    return rows.map((r) => ({
      ...r,
      messageCount: countMap.get(r.id) ?? 0
    }));
  }

  async getThreadDetail(threadId: string, userId: string) {
    const [thread] = await this.db
      .select()
      .from(emailThreads)
      .where(eq(emailThreads.id, threadId))
      .limit(1);
    if (!thread) return null;

    const account = await this.findAccountById(thread.accountId, userId);
    if (!account) return null;

    const msgs = await this.db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.threadId, threadId))
      .orderBy(emailMessages.receivedAt);

    const attachments =
      msgs.length > 0
        ? await this.db
            .select()
            .from(emailAttachments)
            .where(inArray(emailAttachments.messageId, msgs.map((m) => m.id)))
        : [];

    const attByMsg = new Map<string, EmailAttachmentSummary[]>();
    for (const att of attachments) {
      const list = attByMsg.get(att.messageId) ?? [];
      list.push({
        id: att.id,
        filename: att.filename,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes
      });
      attByMsg.set(att.messageId, list);
    }

    return {
      thread: {
        ...thread,
        messageCount: msgs.length
      },
      account,
      messages: msgs.map((m) => ({
        ...m,
        attachments: attByMsg.get(m.id) ?? []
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

    const msgUpdates: Partial<typeof emailMessages.$inferInsert> = {};
    if (patch.isRead !== undefined) msgUpdates.isRead = patch.isRead;
    if (patch.isStarred !== undefined) msgUpdates.isStarred = patch.isStarred;
    if (Object.keys(msgUpdates).length > 0) {
      await this.db
        .update(emailMessages)
        .set(msgUpdates)
        .where(eq(emailMessages.threadId, threadId));
    }

    const threadUpdates: Partial<typeof emailThreads.$inferInsert> = {};
    if (patch.isRead !== undefined) {
      threadUpdates.unreadCount = patch.isRead ? 0 : detail.messages.length;
    }
    if (patch.isStarred !== undefined) threadUpdates.isStarred = patch.isStarred;
    if (patch.isArchived !== undefined) threadUpdates.isArchived = patch.isArchived;
    if (patch.category !== undefined) threadUpdates.category = patch.category;

    if (Object.keys(threadUpdates).length > 0) {
      await this.db.update(emailThreads).set(threadUpdates).where(eq(emailThreads.id, threadId));
    }

    const updated = await this.getThreadDetail(threadId, userId);
    if (!updated) return null;

    return {
      thread: updated.thread,
      account: updated.account,
      providerMessageIds: detail.messages.map((m) => m.providerMessageId)
    };
  }

  async setSnooze(threadId: string, userId: string, until: Date | null): Promise<boolean> {
    const accounts = await this.listAccountsByUser(userId);
    if (accounts.length === 0) return false;
    const rows = await this.db
      .update(emailThreads)
      .set({ snoozedUntil: until })
      .where(and(eq(emailThreads.id, threadId), inArray(emailThreads.accountId, accounts.map((a) => a.id))))
      .returning({ id: emailThreads.id });
    return rows.length > 0;
  }

  async deleteThread(threadId: string, userId: string) {
    const detail = await this.getThreadDetail(threadId, userId);
    if (!detail) return null;
    await this.db.delete(emailThreads).where(eq(emailThreads.id, threadId));
    return { account: detail.account, providerMessageIds: detail.messages.map((m) => m.providerMessageId) };
  }

  async findAttachmentWithAccount(attachmentId: string, userId: string) {
    const [attachment] = await this.db
      .select()
      .from(emailAttachments)
      .where(eq(emailAttachments.id, attachmentId))
      .limit(1);
    if (!attachment) return null;

    const [message] = await this.db
      .select()
      .from(emailMessages)
      .where(eq(emailMessages.id, attachment.messageId))
      .limit(1);
    if (!message) return null;

    const account = await this.findAccountById(message.accountId, userId);
    if (!account) return null;

    return { attachment, message, account };
  }
}
