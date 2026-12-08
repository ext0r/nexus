import { randomUUID } from "node:crypto";
import {
  ACTIVE_STATES,
  type AuditEntry,
  type AuditRecord,
  type JobRecord,
  type JobRepository,
  type NewJob,
  type NewStep,
  type StepRecord
} from "../modules/jarvis/jobs.js";
import type { PermissionLevel, PermissionStore } from "../modules/jarvis/permissions.js";
import type { JarvisScope } from "../modules/jarvis/tools.js";

export class InMemoryJobRepository implements JobRepository {
  jobs: JobRecord[] = [];
  steps: StepRecord[] = [];
  auditLog: AuditRecord[] = [];

  async createJob(input: NewJob) {
    const at = new Date();
    const job: JobRecord = {
      id: randomUUID(), state: "QUEUED", outcome: null, model: null, cancelRequested: false, pauseRequested: false, createdAt: at, updatedAt: at, finishedAt: null,
      ...input, skillVersionId: input.skillVersionId ?? null, skillInputs: input.skillInputs ?? null, dryRun: input.dryRun ?? false
    };
    this.jobs.push(job);
    return structuredClone(job);
  }

  async getJob(id: string, userId?: string) {
    const j = this.jobs.find((x) => x.id === id && (!userId || x.userId === userId));
    return j ? structuredClone(j) : null;
  }

  async listJobs(userId: string, limit: number) {
    return structuredClone(this.jobs.filter((j) => j.userId === userId).reverse().slice(0, limit));
  }

  async updateJob(id: string, patch: Partial<JobRecord>) {
    const j = this.jobs.find((x) => x.id === id);
    if (j) Object.assign(j, structuredClone(patch), { updatedAt: new Date() });
  }

  async addSteps(job: JobRecord, steps: NewStep[], patch: Partial<JobRecord>) {
    for (const s of steps) {
      if (this.steps.some((x) => x.idempotencyKey === s.idempotencyKey)) throw new Error(`duplicate key ${s.idempotencyKey}`); // the unique index
    }
    const rows: StepRecord[] = steps.map((s) => ({
      id: randomUUID(), jobId: job.id, userId: job.userId, status: "planned", approvalExpiresAt: null, decidedAt: null, result: null, error: null,
      verified: null, verification: null, startedAt: null, finishedAt: null, createdAt: new Date(), ...structuredClone(s)
    }));
    this.steps.push(...rows);
    await this.updateJob(job.id, patch);
    return structuredClone(rows);
  }

  async listSteps(jobId: string) {
    return structuredClone(this.steps.filter((s) => s.jobId === jobId).sort((a, b) => a.seq - b.seq));
  }

  async updateStep(id: string, patch: Partial<StepRecord>, whenStatus?: StepRecord["status"]) {
    const s = this.steps.find((x) => x.id === id && (!whenStatus || x.status === whenStatus));
    if (s) Object.assign(s, structuredClone(patch));
    return !!s;
  }

  async activeJobIds() {
    return this.jobs.filter((j) => ACTIVE_STATES.includes(j.state)).map((j) => j.id);
  }

  async expireApprovals(now: Date) {
    const ids = new Set<string>();
    for (const s of this.steps) {
      if (s.status === "awaiting_approval" && s.approvalExpiresAt && s.approvalExpiresAt < now) {
        Object.assign(s, { status: "expired", decidedAt: now });
        ids.add(s.jobId);
      }
    }
    for (const id of ids) await this.updateJob(id, { state: "OBSERVING" });
    return [...ids];
  }

  async requestPause(userId: string, jobId: string, pause: boolean) {
    const j = this.jobs.find((x) => x.userId === userId && x.id === jobId && !["COMPLETED", "FAILED", "CANCELLED"].includes(x.state));
    if (!j) return false;
    j.pauseRequested = pause;
    if (!pause && j.state === "PAUSED") j.state = "OBSERVING";
    return true;
  }

  async requestCancel(userId: string, jobId?: string) {
    const hit = this.jobs.filter((j) => j.userId === userId && (!jobId || j.id === jobId) && !["COMPLETED", "FAILED", "CANCELLED"].includes(j.state));
    for (const j of hit) j.cancelRequested = true;
    return hit.map((j) => j.id);
  }

  async audit(e: AuditEntry) {
    this.auditLog.push({ id: randomUUID(), userId: e.userId, jobId: e.jobId ?? null, stepId: e.stepId ?? null, toolId: e.toolId ?? null, event: e.event, detail: e.detail ?? {}, createdAt: new Date() });
  }

  async listAudit(userId: string, limit: number) {
    return this.auditLog.filter((a) => a.userId === userId).reverse().slice(0, limit);
  }
}

export class InMemoryPermissionStore implements PermissionStore {
  levels = new Map<string, PermissionLevel>();
  /** granted: levels every user has already set (e.g. pc:read switched on), unless set again */
  constructor(private readonly granted: Partial<Record<JarvisScope, PermissionLevel>> = {}) {}
  async getLevel(userId: string, scope: JarvisScope) {
    return this.levels.get(`${userId}|${scope}`) ?? this.granted[scope] ?? null;
  }
  async setLevel(userId: string, scope: JarvisScope, level: PermissionLevel) {
    this.levels.set(`${userId}|${scope}`, level);
  }
  async list(userId: string) {
    return [...this.levels.entries()].filter(([k]) => k.startsWith(`${userId}|`)).map(([k, level]) => ({ scope: k.split("|")[1] as JarvisScope, level }));
  }
}
