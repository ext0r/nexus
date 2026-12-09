import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { NexusDb } from "../../db/client.js";
import { jarvisInputSessions } from "../../db/schema.js";
import type { AuditEntry } from "./jobs.js";

/**
 * D6 keyboard and mouse control sessions. A session is approved by the owner every time (pc_control_session),
 * names one PC, one Job, one window, its capabilities and at most 5 minutes, and is never extended or reused.
 * Each input action (pc_input) is checked against it on the server before it is queued and again before the PC
 * may start it; the PC enforces the same session locally and ends it on its own stop conditions.
 */
export type InputCapability = "keyboard" | "mouse";
export type InputSessionState = "approved" | "active" | "ended";

/** Why a session ended. The PC reports the ones only it can see (owner input, lock, secure desktop, window). */
export const END_REASONS = [
  "expired",
  "emergency_stop",
  "hotkey",
  "tray_stop",
  "owner_input",
  "owner_cancelled",
  "job_finished",
  "companion_disconnected",
  "pc_locked",
  "secure_desktop",
  "control_disabled",
  "permission_revoked",
  "companion_revoked",
  "window_changed",
  "start_refused",
  "never_started",
  "error"
] as const;
export type EndReason = (typeof END_REASONS)[number];
/** Reasons the PC may report; the rest are the server's own. */
export const PC_END_REASONS: ReadonlySet<EndReason> = new Set([
  "expired", "hotkey", "tray_stop", "owner_input", "owner_cancelled", "companion_disconnected", "pc_locked", "secure_desktop", "control_disabled", "window_changed", "error"
]);

export const MAX_SESSION_MINUTES = 5;
/** An input action not picked up this fast expires: a reconnecting PC never receives old input. */
export const INPUT_PICKUP_MS = 15_000;
/** Approved but never started (PC offline, refused): ended after this. */
const START_WINDOW_MS = 2 * 60_000;

export interface InputSessionRecord {
  id: string;
  userId: string;
  deviceId: string;
  jobId: string;
  stepId: string;
  purpose: string;
  capabilities: InputCapability[];
  window: { pid: number; title: string };
  minutes: number;
  state: InputSessionState;
  startedAt: Date | null;
  expiresAt: Date | null;
  endedAt: Date | null;
  endReason: string | null;
  actions: number;
  failedActions: number;
  createdAt: Date;
}

export type NewInputSession = Pick<InputSessionRecord, "userId" | "deviceId" | "jobId" | "stepId" | "purpose" | "capabilities" | "window" | "minutes">;

export interface InputSessionStore {
  /** idempotent on stepId: one session per approval */
  create(s: NewInputSession, now: Date): Promise<InputSessionRecord>;
  get(id: string): Promise<InputSessionRecord | null>;
  /** approved → active, only from approved */
  activate(id: string, startedAt: Date, expiresAt: Date): Promise<InputSessionRecord | null>;
  /** anything not ended → ended; null when it had already ended (the first reason wins) */
  end(id: string, reason: EndReason, at: Date): Promise<InputSessionRecord | null>;
  /** sessions not yet ended */
  open(userId: string, filter?: { deviceId?: string; jobId?: string }): Promise<InputSessionRecord[]>;
  /** every user's sessions that should end on time: active past expiry, approved and never started */
  due(now: Date, startWindowMs: number): Promise<InputSessionRecord[]>;
  countAction(id: string, ok: boolean): Promise<void>;
}

type Row = typeof jarvisInputSessions.$inferSelect;
const toRecord = (r: Row): InputSessionRecord => ({ ...r, state: r.state as InputSessionState, capabilities: r.capabilities as InputCapability[] });

export class DrizzleInputSessionStore implements InputSessionStore {
  constructor(private readonly db: NexusDb) {}

  async create(s: NewInputSession, now: Date) {
    await this.db.insert(jarvisInputSessions).values({ ...s, createdAt: now }).onConflictDoNothing();
    const [row] = await this.db.select().from(jarvisInputSessions).where(eq(jarvisInputSessions.stepId, s.stepId));
    return toRecord(row!);
  }

  async get(id: string) {
    const [row] = await this.db.select().from(jarvisInputSessions).where(eq(jarvisInputSessions.id, id));
    return row ? toRecord(row) : null;
  }

  async activate(id: string, startedAt: Date, expiresAt: Date) {
    const t = jarvisInputSessions;
    const [row] = await this.db.update(t).set({ state: "active", startedAt, expiresAt }).where(and(eq(t.id, id), eq(t.state, "approved"))).returning();
    return row ? toRecord(row) : null;
  }

  async end(id: string, reason: EndReason, at: Date) {
    const t = jarvisInputSessions;
    const [row] = await this.db.update(t).set({ state: "ended", endReason: reason, endedAt: at }).where(and(eq(t.id, id), ne(t.state, "ended"))).returning();
    return row ? toRecord(row) : null;
  }

  async open(userId: string, filter: { deviceId?: string; jobId?: string } = {}) {
    const t = jarvisInputSessions;
    const rows = await this.db
      .select()
      .from(t)
      .where(and(eq(t.userId, userId), inArray(t.state, ["approved", "active"]), ...(filter.deviceId ? [eq(t.deviceId, filter.deviceId)] : []), ...(filter.jobId ? [eq(t.jobId, filter.jobId)] : [])));
    return rows.map(toRecord);
  }

  async due(now: Date, startWindowMs: number) {
    const t = jarvisInputSessions;
    const rows = await this.db
      .select()
      .from(t)
      .where(sql`(${t.state} = 'active' AND ${t.expiresAt} <= ${now}) OR (${t.state} = 'approved' AND ${t.createdAt} <= ${new Date(now.getTime() - startWindowMs)})`);
    return rows.map(toRecord);
  }

  async countAction(id: string, ok: boolean) {
    const t = jarvisInputSessions;
    await this.db
      .update(t)
      .set(ok ? { actions: sql`${t.actions} + 1` } : { actions: sql`${t.actions} + 1`, failedActions: sql`${t.failedActions} + 1` })
      .where(eq(t.id, id));
  }
}

export type Publish = (userId: string, type: string, payload: Record<string, unknown>) => void;

/** What an action needs from the session. */
export const capabilityFor = (action: string): InputCapability => (action === "type" || action === "key" ? "keyboard" : "mouse");

/**
 * Ends sessions in one place, so every end is audited and announced to the PC (jarvis.input_session; the companion
 * socket turns it into input_session_end). Checks whether an action may use a session.
 */
export class InputSessions {
  constructor(
    readonly store: InputSessionStore,
    private readonly deps: { audit: (e: AuditEntry) => Promise<void>; publish?: Publish; now?: () => Date }
  ) {}

  private now() {
    return this.deps.now?.() ?? new Date();
  }

  async end(session: InputSessionRecord, reason: EndReason, detail: Record<string, unknown> = {}): Promise<InputSessionRecord | null> {
    const done = await this.store.end(session.id, reason, this.now());
    if (!done) return null;
    await this.deps.audit({
      userId: done.userId, jobId: done.jobId, stepId: done.stepId, toolId: "pc_control_session", event: "input_session_ended",
      detail: { sessionId: done.id, deviceId: done.deviceId, reason, actions: done.actions, failedActions: done.failedActions, startedAt: done.startedAt?.toISOString() ?? null, ...detail }
    });
    this.deps.publish?.(done.userId, "jarvis.input_session", { sessionId: done.id, jobId: done.jobId, deviceId: done.deviceId, state: "ended", reason });
    return done;
  }

  async endAll(userId: string, reason: EndReason, filter: { deviceId?: string; jobId?: string } = {}): Promise<number> {
    let n = 0;
    for (const s of await this.store.open(userId, filter)) if (await this.end(s, reason)) n++;
    return n;
  }

  /** Expired and never-started sessions; returns the Job ids to advance. */
  async sweep(): Promise<string[]> {
    const now = this.now();
    const jobs: string[] = [];
    for (const s of await this.store.due(now, START_WINDOW_MS)) {
      if (await this.end(s, s.state === "active" ? "expired" : "never_started")) jobs.push(s.jobId);
    }
    return [...new Set(jobs)];
  }

  /** null when the action may use the session; otherwise why not (an ended session is ended here if its time ran out). */
  async refusal(sessionId: string, deviceId: string, capability: InputCapability): Promise<string | null> {
    const s = await this.store.get(sessionId);
    if (!s || s.deviceId !== deviceId) return "No control session on this PC.";
    if (s.state === "active" && s.expiresAt && s.expiresAt <= this.now()) {
      await this.end(s, "expired");
      return "The control session expired; ask the owner to approve a new one.";
    }
    if (s.state !== "active") return s.state === "ended" ? `The control session ended (${s.endReason ?? "ended"}); ask the owner to approve a new one.` : "The control session has not started yet.";
    if (!s.capabilities.includes(capability)) return `The approved session does not include ${capability} control.`;
    return null;
  }
}

