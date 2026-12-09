import { randomUUID } from "node:crypto";
import type { EventFields, GoogleEvent } from "../modules/calendar/google.js";
import type { CalendarAccountRecord, CalendarEventRecord, CalendarStore, SyncState } from "../modules/calendar/store.js";

/** The calendar store in memory, for tests; it mirrors DrizzleCalendarStore. */
export class InMemoryCalendarStore implements CalendarStore {
  accounts = new Map<string, CalendarAccountRecord & { leaseUntil: Date | null }>();
  events = new Map<string, CalendarEventRecord>();

  async getAccount(userId: string) {
    const a = [...this.accounts.values()].find((x) => x.userId === userId);
    return a ? { ...a } : null;
  }
  async saveAccount(userId: string, emailAddress: string, credentialsEnc: string) {
    const existing = [...this.accounts.values()].find((x) => x.userId === userId);
    const a = { id: existing?.id ?? randomUUID(), userId, emailAddress, credentialsEnc, syncToken: null, status: "active" as const, lastError: null, lastSyncedAt: existing?.lastSyncedAt ?? null, leaseUntil: null };
    this.accounts.set(a.id, a);
    return { ...a };
  }
  async updateAccount(id: string, patch: Partial<CalendarAccountRecord>) {
    const a = this.accounts.get(id);
    if (a) Object.assign(a, patch);
  }
  async removeAccount(userId: string) {
    const a = [...this.accounts.values()].find((x) => x.userId === userId);
    if (!a) return;
    for (const e of [...this.events.values()]) {
      if (e.accountId !== a.id) continue;
      if (e.syncState === "pending_delete") this.events.delete(e.id);
      else Object.assign(e, { accountId: null, externalId: null, syncState: "local" });
    }
    this.accounts.delete(a.id);
  }
  async claimSync(accountId: string, now: Date, leaseMs: number) {
    const a = this.accounts.get(accountId);
    if (!a || (a.leaseUntil && a.leaseUntil > now)) return false;
    a.leaseUntil = new Date(now.getTime() + leaseMs);
    return true;
  }
  async releaseSync(accountId: string) {
    const a = this.accounts.get(accountId);
    if (a) a.leaseUntil = null;
  }
  async listEvents(userId: string, from: Date, to: Date) {
    const day = (d: Date, s: number) => new Date(d.getTime() + s * 86_400_000).toISOString().slice(0, 10);
    return [...this.events.values()]
      .filter((e) => e.userId === userId && e.syncState !== "pending_delete")
      .filter((e) => (e.allDay ? e.start <= day(to, 1) && e.end > day(from, -1) : new Date(e.start) < to && new Date(e.end) > from))
      .sort((a, b) => a.start.localeCompare(b.start))
      .map((e) => ({ ...e }));
  }
  async getEvent(id: string, userId: string) {
    const e = this.events.get(id);
    return e && e.userId === userId ? { ...e } : null;
  }
  async createEvent(userId: string, accountId: string | null, f: EventFields, syncState: SyncState) {
    const e: CalendarEventRecord = { id: randomUUID(), userId, accountId, externalId: null, ...f, syncState, updatedAt: new Date() };
    this.events.set(e.id, e);
    return { ...e };
  }
  async updateEvent(id: string, patch: Partial<EventFields> & { syncState?: SyncState; externalId?: string | null }) {
    const e = this.events.get(id);
    if (e) Object.assign(e, patch, { updatedAt: new Date() });
  }
  async deleteEvent(id: string) {
    this.events.delete(id);
  }
  async pendingEvents(accountId: string) {
    return [...this.events.values()].filter((e) => e.accountId === accountId && e.syncState.startsWith("pending")).map((e) => ({ ...e }));
  }
  async applyRemote(userId: string, accountId: string, g: GoogleEvent) {
    const existing = [...this.events.values()].find((e) => e.accountId === accountId && e.externalId === g.id);
    if (existing && existing.syncState !== "synced") return;
    if (g.cancelled) {
      if (existing) this.events.delete(existing.id);
      return;
    }
    const f = { title: g.title, location: g.location, notes: g.notes, allDay: g.allDay, start: g.start, end: g.end };
    if (existing) Object.assign(existing, f);
    else this.events.set(randomUUID(), { id: "", userId, accountId, externalId: g.id, ...f, syncState: "synced", updatedAt: new Date() });
    for (const [id, e] of this.events) if (!e.id) e.id = id;
  }
  async clearSynced(accountId: string) {
    for (const e of [...this.events.values()]) if (e.accountId === accountId && e.syncState === "synced") this.events.delete(e.id);
  }
}
