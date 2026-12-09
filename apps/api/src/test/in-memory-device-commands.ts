import { randomUUID } from "node:crypto";
import { LEASE_MS, PICKUP_MS, isInputKind, type CommandPatch, type CommandRecord, type CommandState, type DeviceCommandStore, type NewCommand } from "../modules/jarvis/device-commands.js";

export class InMemoryDeviceCommandStore implements DeviceCommandStore {
  readonly rows: CommandRecord[] = [];

  async dispatch(c: NewCommand, now: Date, pickupMs = PICKUP_MS) {
    const existing = this.rows.find((r) => r.key === c.key);
    if (existing) return { ...existing };
    const row: CommandRecord = { ...c, id: randomUUID(), state: "pending", attempts: 0, leaseExpiresAt: null, expiresAt: new Date(now.getTime() + pickupMs), result: null, error: null, createdAt: now, updatedAt: now };
    this.rows.push(row);
    return { ...row };
  }
  async forStep(stepId: string) {
    const r = this.rows.find((x) => x.stepId === stepId);
    return r ? { ...r } : null;
  }
  async get(id: string, deviceId: string) {
    const r = this.rows.find((x) => x.id === id && x.deviceId === deviceId);
    return r ? { ...r } : null;
  }
  async lease(deviceId: string, now: Date, max: number) {
    const picked = this.rows.filter((r) => r.deviceId === deviceId && r.state === "pending" && r.expiresAt > now).slice(0, max);
    for (const r of picked) Object.assign(r, { state: "leased", attempts: r.attempts + 1, leaseExpiresAt: new Date(now.getTime() + LEASE_MS), updatedAt: now });
    return picked.map((r) => ({ ...r }));
  }
  async transition(id: string, from: CommandState[], patch: CommandPatch, leaseAfter?: Date, attempt?: number) {
    const r = this.rows.find(
      (x) => x.id === id && from.includes(x.state) && (!leaseAfter || (x.leaseExpiresAt?.getTime() ?? 0) > leaseAfter.getTime()) && (attempt === undefined || x.attempts === attempt)
    );
    if (!r) return null;
    Object.assign(r, patch, { updatedAt: new Date() });
    return { ...r };
  }
  async hasPending(deviceId: string) {
    return this.rows.some((r) => r.deviceId === deviceId && r.state === "pending" && r.expiresAt > new Date());
  }
  async sweep(now: Date) {
    const jobs = new Set<string>();
    for (const r of this.rows) {
      const leaseOver = r.leaseExpiresAt !== null && r.leaseExpiresAt <= now;
      if ((r.state === "leased" || r.state === "acknowledged") && leaseOver && isInputKind(r.kind)) { Object.assign(r, { state: "expired", error: "The PC took the input but did not start it in time; it is never sent again." }); jobs.add(r.jobId); }
      else if ((r.state === "leased" || r.state === "acknowledged") && leaseOver) Object.assign(r, { state: "pending", leaseExpiresAt: null });
      else if (r.state === "pending" && r.expiresAt <= now) { Object.assign(r, { state: "expired", error: "The PC did not pick it up in time." }); jobs.add(r.jobId); }
      else if (r.state === "executing" && leaseOver) { Object.assign(r, { state: "uncertain", error: "The PC stopped reporting while the action was running." }); jobs.add(r.jobId); }
    }
    return [...jobs];
  }
}
