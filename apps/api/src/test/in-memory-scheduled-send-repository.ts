import { randomUUID } from "node:crypto";
import type { NewScheduledSend, ScheduledSendRecord, ScheduledSendRepository } from "../modules/mail/scheduled.js";

export class InMemoryScheduledSendRepository implements ScheduledSendRepository {
  rows: ScheduledSendRecord[] = [];

  async create(input: NewScheduledSend) {
    const row: ScheduledSendRecord = { id: randomUUID(), status: "pending", error: null, createdAt: new Date(), ...input };
    this.rows.push(row);
    return row;
  }

  async list(userId: string, now: Date) {
    return this.rows.filter((r) => r.userId === userId && (r.status !== "sent" || +r.sendAt > +now - 86_400_000)).sort((a, b) => +a.sendAt - +b.sendAt);
  }

  async cancel(id: string, userId: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.id === id && r.userId === userId && (r.status === "pending" || r.status === "failed")));
    return this.rows.length < before;
  }

  async claimDue(now: Date) {
    const due = this.rows.filter((r) => r.status === "pending" && r.sendAt <= now);
    for (const r of due) r.status = "sending";
    return due;
  }

  async finish(id: string, status: "sent" | "failed", error: string | null) {
    const row = this.rows.find((r) => r.id === id);
    if (row) Object.assign(row, { status, error });
  }
}
