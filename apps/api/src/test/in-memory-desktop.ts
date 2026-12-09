import { randomUUID } from "node:crypto";
import type { DesktopStep, DesktopStore, DesktopTask, StepKind } from "../modules/desktop/store.js";

/** The desktop task store in memory, for tests; it mirrors DrizzleDesktopStore. */
export class InMemoryDesktopStore implements DesktopStore {
  tasks = new Map<string, DesktopTask>();
  stepRows: Array<DesktopStep & { screenshot: Buffer | null }> = [];
  private seq = 0;

  async create(userId: string, instruction: string) {
    const now = new Date();
    const t: DesktopTask = { id: randomUUID(), userId, instruction, state: "queued", result: null, question: null, decision: null, cancelRequested: false, steps: 0, costUsd: 0, createdAt: now, updatedAt: now, finishedAt: null };
    this.tasks.set(t.id, t);
    return { ...t };
  }
  async get(id: string, userId?: string) {
    const t = this.tasks.get(id);
    return t && (!userId || t.userId === userId) ? { ...t } : null;
  }
  async list(userId: string, limit: number) {
    return [...this.tasks.values()].filter((t) => t.userId === userId).reverse().slice(0, limit).map((t) => ({ ...t }));
  }
  async start(id: string) {
    const t = this.tasks.get(id);
    if (!t || t.state !== "queued") return null;
    t.state = "running";
    return { ...t };
  }
  async update(id: string, patch: Partial<DesktopTask>) {
    const t = this.tasks.get(id);
    if (t) Object.assign(t, patch, { updatedAt: new Date() });
  }
  async decide(id: string, userId: string, decision: "approved" | "declined") {
    const t = this.tasks.get(id);
    if (!t || t.userId !== userId || t.state !== "awaiting_approval" || t.decision) return false;
    t.decision = decision;
    return true;
  }
  async requestCancel(userId: string, id?: string) {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.userId !== userId || (id && t.id !== id)) continue;
      if (t.state === "queued") Object.assign(t, { state: "cancelled", cancelRequested: true, result: "Cancelled before it started.", finishedAt: new Date() });
      else if (t.state === "running" || t.state === "awaiting_approval") t.cancelRequested = true;
      else continue;
      n++;
    }
    return n;
  }
  async addStep(taskId: string, kind: StepKind, detail: Record<string, unknown>, screenshot?: Buffer) {
    this.stepRows.push({ id: ++this.seq, taskId, kind, detail, hasScreenshot: Boolean(screenshot), screenshot: screenshot ?? null, createdAt: new Date() });
  }
  async steps(taskId: string) {
    return this.stepRows.filter((s) => s.taskId === taskId).map(({ screenshot: _s, ...rest }) => rest);
  }
  async screenshot(taskId: string, stepId: number) {
    return this.stepRows.find((s) => s.taskId === taskId && s.id === stepId)?.screenshot ?? null;
  }
  async failInterrupted() {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.state !== "running" && t.state !== "awaiting_approval") continue;
      Object.assign(t, { state: "failed", result: "Stopped: the worker restarted during the task.", finishedAt: new Date() });
      n++;
    }
    return n;
  }
  async pruneScreenshots(before: Date) {
    for (const s of this.stepRows) if (s.createdAt < before) Object.assign(s, { screenshot: null, hasScreenshot: false });
  }
  async spentSince(userId: string, since: Date) {
    return [...this.tasks.values()].filter((t) => t.userId === userId && t.updatedAt >= since).reduce((a, t) => a + t.costUsd, 0);
  }
}
