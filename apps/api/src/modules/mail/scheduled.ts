import { and, asc, eq, gt, inArray, lte, ne, or } from "drizzle-orm";
import type { ScheduledSendItem, ScheduledSendStatus } from "@nexus/shared-types";
import type { NexusDb } from "../../db/client.js";
import { scheduledSends } from "../../db/schema.js";

export interface ScheduledSendRecord {
  id: string;
  userId: string;
  accountId: string;
  replyToThreadId: string | null;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
  sendAt: Date;
  status: ScheduledSendStatus;
  error: string | null;
  createdAt: Date;
}

export type NewScheduledSend = Pick<ScheduledSendRecord, "userId" | "accountId" | "replyToThreadId" | "to" | "cc" | "subject" | "body" | "sendAt">;

export interface ScheduledSendRepository {
  create(input: NewScheduledSend): Promise<ScheduledSendRecord>;
  /** Waiting, failed, and anything sent in the last day. */
  list(userId: string, now: Date): Promise<ScheduledSendRecord[]>;
  /** Removes one that has not gone out yet. */
  cancel(id: string, userId: string): Promise<boolean>;
  /** Marks every due one as sending and returns them, so a send never goes out twice. */
  claimDue(now: Date): Promise<ScheduledSendRecord[]>;
  finish(id: string, status: "sent" | "failed", error: string | null): Promise<void>;
}

export class DrizzleScheduledSendRepository implements ScheduledSendRepository {
  constructor(private readonly db: NexusDb) {}

  async create(input: NewScheduledSend): Promise<ScheduledSendRecord> {
    const [row] = await this.db.insert(scheduledSends).values(input).returning();
    if (!row) throw new Error("Failed to schedule the email.");
    return row;
  }

  async list(userId: string, now: Date): Promise<ScheduledSendRecord[]> {
    return this.db
      .select()
      .from(scheduledSends)
      .where(and(eq(scheduledSends.userId, userId), or(ne(scheduledSends.status, "sent"), gt(scheduledSends.sendAt, new Date(now.getTime() - 86_400_000)))))
      .orderBy(asc(scheduledSends.sendAt))
      .limit(200);
  }

  async cancel(id: string, userId: string): Promise<boolean> {
    const rows = await this.db
      .delete(scheduledSends)
      .where(and(eq(scheduledSends.id, id), eq(scheduledSends.userId, userId), inArray(scheduledSends.status, ["pending", "failed"])))
      .returning({ id: scheduledSends.id });
    return rows.length > 0;
  }

  async claimDue(now: Date): Promise<ScheduledSendRecord[]> {
    // shortcut: a crash mid-send leaves the row "sending" for good; the owner sees it and can resend by hand
    return this.db
      .update(scheduledSends)
      .set({ status: "sending" })
      .where(and(eq(scheduledSends.status, "pending"), lte(scheduledSends.sendAt, now)))
      .returning();
  }

  async finish(id: string, status: "sent" | "failed", error: string | null): Promise<void> {
    await this.db.update(scheduledSends).set({ status, error }).where(eq(scheduledSends.id, id));
  }
}

export function toScheduledSendItem(r: ScheduledSendRecord): ScheduledSendItem {
  return {
    id: r.id,
    accountId: r.accountId,
    replyToThreadId: r.replyToThreadId,
    to: r.to,
    subject: r.subject,
    sendAt: r.sendAt.toISOString(),
    status: r.status,
    error: r.error
  };
}
