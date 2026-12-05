import { randomUUID } from "node:crypto";
import type { NewReminder, ReminderRecord, ReminderRepository } from "../modules/reminders/reminders.js";

export class InMemoryReminderRepository implements ReminderRepository {
  rows: ReminderRecord[] = [];

  async list(userId: string, includeDone: boolean) {
    return this.rows.filter((r) => r.userId === userId && (includeDone || r.status !== "done")).sort((a, b) => +a.dueAt - +b.dueAt);
  }

  async create(input: NewReminder) {
    const row: ReminderRecord = { id: randomUUID(), status: "pending", createdAt: new Date(), ...input, repeat: input.repeat ?? null, timeZone: input.timeZone ?? null };
    this.rows.push(row);
    return row;
  }

  async update(id: string, userId: string, patch: Partial<ReminderRecord>) {
    const row = this.rows.find((r) => r.id === id && r.userId === userId);
    if (!row) return null;
    Object.assign(row, patch);
    return row;
  }

  async remove(id: string, userId: string) {
    const before = this.rows.length;
    this.rows = this.rows.filter((r) => !(r.id === id && r.userId === userId));
    return this.rows.length < before;
  }

  async claimDue(now: Date) {
    const due = this.rows.filter((r) => r.status === "pending" && r.dueAt <= now);
    for (const r of due) r.status = "sent";
    return due;
  }
}
