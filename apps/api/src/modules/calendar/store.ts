import { and, eq, gt, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { NexusDb } from "../../db/client.js";
import { calendarAccounts, calendarEvents } from "../../db/schema.js";
import type { EventFields, GoogleEvent } from "./google.js";

export type SyncState = "local" | "synced" | "pending_create" | "pending_update" | "pending_delete";

export interface CalendarEventRecord extends EventFields {
  id: string;
  userId: string;
  accountId: string | null;
  externalId: string | null;
  syncState: SyncState;
  updatedAt: Date;
}

export interface CalendarAccountRecord {
  id: string;
  userId: string;
  emailAddress: string;
  credentialsEnc: string;
  syncToken: string | null;
  status: "active" | "error";
  lastError: string | null;
  lastSyncedAt: Date | null;
}

export interface CalendarStore {
  getAccount(userId: string): Promise<CalendarAccountRecord | null>;
  /** one Google account per owner: signing in again replaces it and starts a fresh sync */
  saveAccount(userId: string, emailAddress: string, credentialsEnc: string): Promise<CalendarAccountRecord>;
  updateAccount(id: string, patch: Partial<Pick<CalendarAccountRecord, "credentialsEnc" | "syncToken" | "status" | "lastError" | "lastSyncedAt">>): Promise<void>;
  /** the account goes; its events stay, as Nexus's own */
  removeAccount(userId: string): Promise<void>;
  /** a lease so the API and the worker never sync one account at once */
  claimSync(accountId: string, now: Date, leaseMs: number): Promise<boolean>;
  releaseSync(accountId: string): Promise<void>;

  listEvents(userId: string, from: Date, to: Date): Promise<CalendarEventRecord[]>;
  getEvent(id: string, userId: string): Promise<CalendarEventRecord | null>;
  createEvent(userId: string, accountId: string | null, f: EventFields, syncState: SyncState): Promise<CalendarEventRecord>;
  updateEvent(id: string, patch: Partial<EventFields> & { syncState?: SyncState; externalId?: string | null }): Promise<void>;
  deleteEvent(id: string): Promise<void>;
  pendingEvents(accountId: string): Promise<CalendarEventRecord[]>;
  /** Google's version wins unless the owner changed the event in Nexus and that change is not pushed yet */
  applyRemote(userId: string, accountId: string, e: GoogleEvent): Promise<void>;
  /** before a full resync: the synced copies go, unpushed changes stay */
  clearSynced(accountId: string): Promise<void>;
}

const day = (d: Date, shift: number) => new Date(d.getTime() + shift * 86_400_000).toISOString().slice(0, 10);

type Row = typeof calendarEvents.$inferSelect;
const toRecord = (r: Row): CalendarEventRecord => ({
  id: r.id,
  userId: r.userId,
  accountId: r.accountId,
  externalId: r.externalId,
  title: r.title,
  location: r.location,
  notes: r.notes,
  allDay: r.allDay,
  start: r.allDay ? r.startDate! : r.startsAt!.toISOString(),
  end: r.allDay ? r.endDate! : r.endsAt!.toISOString(),
  syncState: r.syncState,
  updatedAt: r.updatedAt
});

const columns = (f: Partial<EventFields>) => ({
  ...(f.title !== undefined ? { title: f.title } : {}),
  ...(f.location !== undefined ? { location: f.location } : {}),
  ...(f.notes !== undefined ? { notes: f.notes } : {}),
  ...(f.allDay !== undefined && f.start !== undefined && f.end !== undefined
    ? f.allDay
      ? { allDay: true, startDate: f.start, endDate: f.end, startsAt: null, endsAt: null }
      : { allDay: false, startsAt: new Date(f.start), endsAt: new Date(f.end), startDate: null, endDate: null }
    : {})
});

type AccountRow = typeof calendarAccounts.$inferSelect;
const toAccount = (a: AccountRow): CalendarAccountRecord => ({
  id: a.id,
  userId: a.userId,
  emailAddress: a.emailAddress,
  credentialsEnc: a.credentialsEnc,
  syncToken: a.syncToken,
  status: a.status,
  lastError: a.lastError,
  lastSyncedAt: a.lastSyncedAt
});

export class DrizzleCalendarStore implements CalendarStore {
  constructor(private readonly db: NexusDb) {}

  async getAccount(userId: string) {
    const [a] = await this.db.select().from(calendarAccounts).where(eq(calendarAccounts.userId, userId));
    return a ? toAccount(a) : null;
  }

  async saveAccount(userId: string, emailAddress: string, credentialsEnc: string) {
    const [a] = await this.db
      .insert(calendarAccounts)
      .values({ userId, provider: "google", emailAddress, credentialsEnc })
      .onConflictDoUpdate({ target: calendarAccounts.userId, set: { emailAddress, credentialsEnc, syncToken: null, status: "active", lastError: null } })
      .returning();
    return toAccount(a!);
  }

  async updateAccount(id: string, patch: Partial<Pick<CalendarAccountRecord, "credentialsEnc" | "syncToken" | "status" | "lastError" | "lastSyncedAt">>) {
    await this.db.update(calendarAccounts).set(patch).where(eq(calendarAccounts.id, id));
  }

  async removeAccount(userId: string) {
    await this.db.transaction(async (tx) => {
      const [a] = await tx.select({ id: calendarAccounts.id }).from(calendarAccounts).where(eq(calendarAccounts.userId, userId));
      if (!a) return;
      await tx.delete(calendarEvents).where(and(eq(calendarEvents.accountId, a.id), eq(calendarEvents.syncState, "pending_delete")));
      await tx.update(calendarEvents).set({ accountId: null, externalId: null, syncState: "local" }).where(eq(calendarEvents.accountId, a.id));
      await tx.delete(calendarAccounts).where(eq(calendarAccounts.id, a.id));
    });
  }

  async claimSync(accountId: string, now: Date, leaseMs: number) {
    const rows = await this.db
      .update(calendarAccounts)
      .set({ syncLeaseUntil: new Date(now.getTime() + leaseMs) })
      .where(and(eq(calendarAccounts.id, accountId), or(isNull(calendarAccounts.syncLeaseUntil), lt(calendarAccounts.syncLeaseUntil, now))))
      .returning({ id: calendarAccounts.id });
    return rows.length > 0;
  }

  async releaseSync(accountId: string) {
    await this.db.update(calendarAccounts).set({ syncLeaseUntil: null }).where(eq(calendarAccounts.id, accountId));
  }

  async listEvents(userId: string, from: Date, to: Date) {
    const rows = await this.db
      .select()
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.userId, userId),
          ne(calendarEvents.syncState, "pending_delete"),
          or(
            and(eq(calendarEvents.allDay, false), lt(calendarEvents.startsAt, to), gt(calendarEvents.endsAt, from)),
            // a day either side: the owner's day is not the UTC day; the client places all-day events by date
            and(eq(calendarEvents.allDay, true), lte(calendarEvents.startDate, day(to, 1)), gt(calendarEvents.endDate, day(from, -1)))
          )
        )
      )
      .orderBy(sql`coalesce(${calendarEvents.startsAt}, ${calendarEvents.startDate}::timestamptz)`)
      .limit(2000);
    return rows.map(toRecord);
  }

  async getEvent(id: string, userId: string) {
    const [r] = await this.db.select().from(calendarEvents).where(and(eq(calendarEvents.id, id), eq(calendarEvents.userId, userId)));
    return r ? toRecord(r) : null;
  }

  async createEvent(userId: string, accountId: string | null, f: EventFields, syncState: SyncState) {
    const [r] = await this.db.insert(calendarEvents).values({ userId, accountId, ...columns(f), title: f.title, syncState }).returning();
    return toRecord(r!);
  }

  async updateEvent(id: string, patch: Partial<EventFields> & { syncState?: SyncState; externalId?: string | null }) {
    await this.db
      .update(calendarEvents)
      .set({ ...columns(patch), ...(patch.syncState ? { syncState: patch.syncState } : {}), ...(patch.externalId !== undefined ? { externalId: patch.externalId } : {}), updatedAt: new Date() })
      .where(eq(calendarEvents.id, id));
  }

  async deleteEvent(id: string) {
    await this.db.delete(calendarEvents).where(eq(calendarEvents.id, id));
  }

  async pendingEvents(accountId: string) {
    const rows = await this.db
      .select()
      .from(calendarEvents)
      .where(and(eq(calendarEvents.accountId, accountId), inArray(calendarEvents.syncState, ["pending_create", "pending_update", "pending_delete"])));
    return rows.map(toRecord);
  }

  async applyRemote(userId: string, accountId: string, e: GoogleEvent) {
    const [existing] = await this.db
      .select({ id: calendarEvents.id, syncState: calendarEvents.syncState })
      .from(calendarEvents)
      .where(and(eq(calendarEvents.accountId, accountId), eq(calendarEvents.externalId, e.id)));
    if (existing && existing.syncState !== "synced") return; // the owner's unpushed change wins
    if (e.cancelled) {
      if (existing) await this.db.delete(calendarEvents).where(eq(calendarEvents.id, existing.id));
      return;
    }
    if (existing) await this.db.update(calendarEvents).set({ ...columns(e), updatedAt: new Date() }).where(eq(calendarEvents.id, existing.id));
    else await this.db.insert(calendarEvents).values({ userId, accountId, externalId: e.id, ...columns(e), title: e.title, syncState: "synced" });
  }

  async clearSynced(accountId: string) {
    await this.db.delete(calendarEvents).where(and(eq(calendarEvents.accountId, accountId), eq(calendarEvents.syncState, "synced")));
  }
}
