import { and, eq, gt, inArray, lte, not, sql } from "drizzle-orm";
import type { NexusDb } from "../../db/client.js";
import { jarvisDeviceCommands } from "../../db/schema.js";

/**
 * Desktop commands: one row per device step. Every change is a conditional update on the current state, so a
 * command is delivered, started and finished at most once whatever races (two polls, cancel against start).
 * States and transitions: docs/JARVIS_DESKTOP_COMPANION.md, "D2 command state machine".
 */
export type CommandState =
  | "pending" | "leased" | "acknowledged" | "executing"
  | "succeeded" | "failed" | "declined" | "cancelled" | "expired" | "uncertain";

export const COMMAND_FINAL: ReadonlySet<CommandState> = new Set(["succeeded", "failed", "declined", "cancelled", "expired"]);
export const LEASE_MS = 30_000;
export const PICKUP_MS = 2 * 60_000;
/** D6 input: a delivery whose lease lapses is expired, never offered again, so old input is never replayed. */
export const isInputKind = (kind: string) => kind === "pc_input" || kind === "pc_control_session";

export interface CommandRecord {
  id: string;
  userId: string;
  deviceId: string;
  jobId: string;
  stepId: string;
  key: string;
  kind: string;
  input: Record<string, unknown>;
  state: CommandState;
  attempts: number;
  leaseExpiresAt: Date | null;
  expiresAt: Date;
  result: unknown;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export type NewCommand = Pick<CommandRecord, "userId" | "deviceId" | "jobId" | "stepId" | "key" | "kind" | "input">;
export type CommandPatch = Partial<Pick<CommandRecord, "state" | "leaseExpiresAt" | "expiresAt" | "result" | "error">>;

export interface DeviceCommandStore {
  /** idempotent on key: a second dispatch of the same step returns the first command */
  dispatch(c: NewCommand, now: Date, pickupMs?: number): Promise<CommandRecord>;
  forStep(stepId: string): Promise<CommandRecord | null>;
  get(id: string, deviceId: string): Promise<CommandRecord | null>;
  /** pending, unexpired commands of this device become leased; each is leased by exactly one poll */
  lease(deviceId: string, now: Date, max: number): Promise<CommandRecord[]>;
  /**
   * The update happens only from one of `from` (with leaseAfter: while the lease lasts; with attempt: only for that
   * delivery, so a handler of an older, expired delivery can not act on a newer one); null when it did not.
   */
  transition(id: string, from: CommandState[], patch: CommandPatch, leaseAfter?: Date, attempt?: number): Promise<CommandRecord | null>;
  /** lease and pickup timeouts; returns the job ids to advance */
  sweep(now: Date): Promise<string[]>;
  /** is anything waiting to be picked up by this PC? (the WebSocket announces it; the PC pulls) */
  hasPending(deviceId: string): Promise<boolean>;
}

type Row = typeof jarvisDeviceCommands.$inferSelect;
const toRecord = (r: Row): CommandRecord => ({ ...r, state: r.state as CommandState, result: r.result ?? null });

export class DrizzleDeviceCommandStore implements DeviceCommandStore {
  constructor(private readonly db: NexusDb) {}

  async dispatch(c: NewCommand, now: Date, pickupMs = PICKUP_MS) {
    await this.db.insert(jarvisDeviceCommands).values({ ...c, expiresAt: new Date(now.getTime() + pickupMs) }).onConflictDoNothing(); // key and step_id are both unique and name the same step: either conflict means "already dispatched"
    const [row] = await this.db.select().from(jarvisDeviceCommands).where(eq(jarvisDeviceCommands.key, c.key));
    return toRecord(row!);
  }

  async forStep(stepId: string) {
    const [row] = await this.db.select().from(jarvisDeviceCommands).where(eq(jarvisDeviceCommands.stepId, stepId));
    return row ? toRecord(row) : null;
  }

  async get(id: string, deviceId: string) {
    const [row] = await this.db.select().from(jarvisDeviceCommands).where(and(eq(jarvisDeviceCommands.id, id), eq(jarvisDeviceCommands.deviceId, deviceId)));
    return row ? toRecord(row) : null;
  }

  async lease(deviceId: string, now: Date, max: number) {
    // SKIP LOCKED: two polls at once take different rows, never the same one
    const rows = await this.db.execute<{ id: string }>(sql`
      UPDATE jarvis_device_commands SET state = 'leased', attempts = attempts + 1, lease_expires_at = ${new Date(now.getTime() + LEASE_MS)}, updated_at = ${now}
      WHERE id IN (SELECT id FROM jarvis_device_commands WHERE device_id = ${deviceId} AND state = 'pending' AND expires_at > ${now}
                   ORDER BY created_at LIMIT ${max} FOR UPDATE SKIP LOCKED)
      RETURNING id`);
    const ids = rows.rows.map((r) => r.id);
    if (ids.length === 0) return [];
    return (await this.db.select().from(jarvisDeviceCommands).where(inArray(jarvisDeviceCommands.id, ids))).map(toRecord);
  }

  async transition(id: string, from: CommandState[], patch: CommandPatch, leaseAfter?: Date, attempt?: number) {
    const c = jarvisDeviceCommands;
    const [row] = await this.db
      .update(c)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(c.id, id), inArray(c.state, from), ...(leaseAfter ? [gt(c.leaseExpiresAt, leaseAfter)] : []), ...(attempt !== undefined ? [eq(c.attempts, attempt)] : [])))
      .returning();
    return row ? toRecord(row) : null;
  }

  async hasPending(deviceId: string) {
    const c = jarvisDeviceCommands;
    const rows = await this.db.select({ id: c.id }).from(c).where(and(eq(c.deviceId, deviceId), eq(c.state, "pending"), gt(c.expiresAt, new Date()))).limit(1);
    return rows.length > 0;
  }

  async sweep(now: Date) {
    const c = jarvisDeviceCommands;
    const at = { updatedAt: now };
    // never acknowledged, or acknowledged but never told to start: nothing ran, so it can be leased again
    const input = inArray(c.kind, ["pc_input", "pc_control_session"]);
    await this.db.update(c).set({ state: "pending", leaseExpiresAt: null, ...at }).where(and(inArray(c.state, ["leased", "acknowledged"]), lte(c.leaseExpiresAt, now), not(input)));
    const lapsed = await this.db.update(c).set({ state: "expired", error: "The PC took the input but did not start it in time; it is never sent again.", ...at })
      .where(and(inArray(c.state, ["leased", "acknowledged"]), lte(c.leaseExpiresAt, now), input)).returning({ jobId: c.jobId });
    const expired = await this.db.update(c).set({ state: "expired", error: "The PC did not pick it up in time.", ...at }).where(and(eq(c.state, "pending"), lte(c.expiresAt, now))).returning({ jobId: c.jobId });
    // told to start and never reported back: it may or may not have happened; never leased again
    const lost = await this.db.update(c).set({ state: "uncertain", error: "The PC stopped reporting while the action was running.", ...at }).where(and(eq(c.state, "executing"), lte(c.leaseExpiresAt, now))).returning({ jobId: c.jobId });
    return [...new Set([...expired, ...lost, ...lapsed].map((r) => r.jobId))];
  }
}
