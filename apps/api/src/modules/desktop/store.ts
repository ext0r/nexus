import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { NexusDb } from "../../db/client.js";
import { desktopTasks, desktopTaskSteps, type DesktopTaskState } from "../../db/schema.js";

export type { DesktopTaskState };

export interface DesktopTask {
  id: string;
  userId: string;
  instruction: string;
  state: DesktopTaskState;
  result: string | null;
  question: string | null;
  decision: "approved" | "declined" | null;
  cancelRequested: boolean;
  steps: number;
  costUsd: number;
  createdAt: Date;
  updatedAt: Date;
  finishedAt: Date | null;
}

export type StepKind = "action" | "say" | "ask" | "answer" | "error";

export interface DesktopStep {
  id: number;
  taskId: string;
  kind: StepKind;
  detail: Record<string, unknown>;
  hasScreenshot: boolean;
  createdAt: Date;
}

export const ACTIVE_STATES: DesktopTaskState[] = ["queued", "running", "awaiting_approval"];
export const SCREENSHOT_DAYS = 7;

export interface DesktopStore {
  create(userId: string, instruction: string): Promise<DesktopTask>;
  get(id: string, userId?: string): Promise<DesktopTask | null>;
  list(userId: string, limit: number): Promise<DesktopTask[]>;
  /** queued -> running, once: a task is never run twice */
  start(id: string): Promise<DesktopTask | null>;
  update(id: string, patch: Partial<Pick<DesktopTask, "state" | "result" | "question" | "decision" | "steps" | "costUsd" | "finishedAt">>): Promise<void>;
  /** the owner's answer to the question Claude asked; only while it waits */
  decide(id: string, userId: string, decision: "approved" | "declined"): Promise<boolean>;
  /** cancels the owner's unfinished tasks (one, or all for the emergency stop); a queued one ends at once */
  requestCancel(userId: string, id?: string): Promise<number>;
  addStep(taskId: string, kind: StepKind, detail: Record<string, unknown>, screenshot?: Buffer): Promise<void>;
  steps(taskId: string): Promise<DesktopStep[]>;
  screenshot(taskId: string, stepId: number): Promise<Buffer | null>;
  /** after a worker restart: what was running can not be resumed */
  failInterrupted(): Promise<number>;
  pruneScreenshots(before: Date): Promise<void>;
  /** what the owner's desktop tasks cost since then (the daily cap) */
  spentSince(userId: string, since: Date): Promise<number>;
}

type TaskRow = typeof desktopTasks.$inferSelect;
const toTask = (r: TaskRow): DesktopTask => ({ ...r, costUsd: Number(r.costUsd) });

export class DrizzleDesktopStore implements DesktopStore {
  constructor(private readonly db: NexusDb) {}

  async create(userId: string, instruction: string) {
    const [r] = await this.db.insert(desktopTasks).values({ userId, instruction }).returning();
    return toTask(r!);
  }

  async get(id: string, userId?: string) {
    const [r] = await this.db
      .select()
      .from(desktopTasks)
      .where(userId ? and(eq(desktopTasks.id, id), eq(desktopTasks.userId, userId)) : eq(desktopTasks.id, id));
    return r ? toTask(r) : null;
  }

  async list(userId: string, limit: number) {
    const rows = await this.db.select().from(desktopTasks).where(eq(desktopTasks.userId, userId)).orderBy(desc(desktopTasks.createdAt)).limit(limit);
    return rows.map(toTask);
  }

  async start(id: string) {
    const [r] = await this.db
      .update(desktopTasks)
      .set({ state: "running", updatedAt: new Date() })
      .where(and(eq(desktopTasks.id, id), eq(desktopTasks.state, "queued")))
      .returning();
    return r ? toTask(r) : null;
  }

  async update(id: string, patch: Partial<Pick<DesktopTask, "state" | "result" | "question" | "decision" | "steps" | "costUsd" | "finishedAt">>) {
    await this.db.update(desktopTasks).set({ ...patch, updatedAt: new Date() }).where(eq(desktopTasks.id, id));
  }

  async decide(id: string, userId: string, decision: "approved" | "declined") {
    const rows = await this.db
      .update(desktopTasks)
      .set({ decision, updatedAt: new Date() })
      .where(and(eq(desktopTasks.id, id), eq(desktopTasks.userId, userId), eq(desktopTasks.state, "awaiting_approval"), sql`${desktopTasks.decision} is null`))
      .returning({ id: desktopTasks.id });
    return rows.length > 0;
  }

  async requestCancel(userId: string, id?: string) {
    const mine = and(eq(desktopTasks.userId, userId), ...(id ? [eq(desktopTasks.id, id)] : []));
    const now = new Date();
    const queued = await this.db
      .update(desktopTasks)
      .set({ state: "cancelled", cancelRequested: true, result: "Cancelled before it started.", finishedAt: now, updatedAt: now })
      .where(and(mine, eq(desktopTasks.state, "queued")))
      .returning({ id: desktopTasks.id });
    const running = await this.db
      .update(desktopTasks)
      .set({ cancelRequested: true, updatedAt: now })
      .where(and(mine, inArray(desktopTasks.state, ["running", "awaiting_approval"])))
      .returning({ id: desktopTasks.id });
    return queued.length + running.length;
  }

  async addStep(taskId: string, kind: StepKind, detail: Record<string, unknown>, screenshot?: Buffer) {
    await this.db.insert(desktopTaskSteps).values({ taskId, kind, detail, ...(screenshot ? { screenshot } : {}) });
  }

  async steps(taskId: string) {
    const rows = await this.db
      .select({
        id: desktopTaskSteps.id,
        taskId: desktopTaskSteps.taskId,
        kind: desktopTaskSteps.kind,
        detail: desktopTaskSteps.detail,
        hasScreenshot: sql<boolean>`${desktopTaskSteps.screenshot} is not null`,
        createdAt: desktopTaskSteps.createdAt
      })
      .from(desktopTaskSteps)
      .where(eq(desktopTaskSteps.taskId, taskId))
      .orderBy(desktopTaskSteps.id)
      .limit(500);
    return rows;
  }

  async screenshot(taskId: string, stepId: number) {
    const [r] = await this.db
      .select({ s: desktopTaskSteps.screenshot })
      .from(desktopTaskSteps)
      .where(and(eq(desktopTaskSteps.taskId, taskId), eq(desktopTaskSteps.id, stepId)));
    return r?.s ?? null;
  }

  async failInterrupted() {
    const now = new Date();
    const rows = await this.db
      .update(desktopTasks)
      .set({ state: "failed", result: "Stopped: the worker restarted during the task.", finishedAt: now, updatedAt: now })
      .where(inArray(desktopTasks.state, ["running", "awaiting_approval"]))
      .returning({ id: desktopTasks.id });
    return rows.length;
  }

  async pruneScreenshots(before: Date) {
    await this.db
      .update(desktopTaskSteps)
      .set({ screenshot: null })
      .where(and(lt(desktopTaskSteps.createdAt, before), isNotNull(desktopTaskSteps.screenshot)));
  }

  async spentSince(userId: string, since: Date) {
    const [r] = await this.db
      .select({ total: sql<string>`coalesce(sum(${desktopTasks.costUsd}), 0)` })
      .from(desktopTasks)
      .where(and(eq(desktopTasks.userId, userId), gte(desktopTasks.updatedAt, since)));
    return Number(r?.total ?? 0);
  }
}
