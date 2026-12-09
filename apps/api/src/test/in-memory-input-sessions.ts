import { randomUUID } from "node:crypto";
import type { EndReason, InputSessionRecord, InputSessionStore, NewInputSession } from "../modules/jarvis/input-sessions.js";

export class InMemoryInputSessionStore implements InputSessionStore {
  readonly rows: InputSessionRecord[] = [];

  async create(s: NewInputSession, now: Date) {
    const existing = this.rows.find((r) => r.stepId === s.stepId);
    if (existing) return { ...existing };
    const row: InputSessionRecord = { ...s, id: randomUUID(), state: "approved", startedAt: null, expiresAt: null, endedAt: null, endReason: null, actions: 0, failedActions: 0, createdAt: now };
    this.rows.push(row);
    return { ...row };
  }
  async get(id: string) {
    const r = this.rows.find((x) => x.id === id);
    return r ? { ...r } : null;
  }
  async activate(id: string, startedAt: Date, expiresAt: Date) {
    const r = this.rows.find((x) => x.id === id && x.state === "approved");
    if (!r) return null;
    Object.assign(r, { state: "active", startedAt, expiresAt });
    return { ...r };
  }
  async end(id: string, reason: EndReason, at: Date) {
    const r = this.rows.find((x) => x.id === id && x.state !== "ended");
    if (!r) return null;
    Object.assign(r, { state: "ended", endReason: reason, endedAt: at });
    return { ...r };
  }
  async open(userId: string, filter: { deviceId?: string; jobId?: string } = {}) {
    return this.rows
      .filter((r) => r.userId === userId && r.state !== "ended" && (!filter.deviceId || r.deviceId === filter.deviceId) && (!filter.jobId || r.jobId === filter.jobId))
      .map((r) => ({ ...r }));
  }
  async due(now: Date, startWindowMs: number) {
    return this.rows
      .filter((r) => (r.state === "active" && r.expiresAt! <= now) || (r.state === "approved" && r.createdAt.getTime() <= now.getTime() - startWindowMs))
      .map((r) => ({ ...r }));
  }
  async countAction(id: string, ok: boolean) {
    const r = this.rows.find((x) => x.id === id);
    if (r) {
      r.actions++;
      if (!ok) r.failedActions++;
    }
  }
}
