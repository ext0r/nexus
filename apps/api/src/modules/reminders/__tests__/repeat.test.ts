import { describe, expect, it } from "vitest";
import { InMemoryReminderRepository } from "../../../test/in-memory-reminder-repository.js";
import { fireDueReminders, nextAfter, nextOccurrence } from "../reminders.js";

const NY = "America/New_York";

describe("repeating reminders", () => {
  it("keeps the local hour across a DST change", () => {
    // 9:00 New York on Sat 31 Oct 2026 (EDT, -4) -> 9:00 on Sun 1 Nov (EST, -5)
    expect(nextOccurrence(new Date("2026-10-31T13:00:00Z"), "daily", NY).toISOString()).toBe("2026-11-01T14:00:00.000Z");
  });

  it("skips weekends, steps weeks and clamps months", () => {
    // Fri 4 Dec 2026 9:00 NY -> Mon 7 Dec
    expect(nextOccurrence(new Date("2026-12-04T14:00:00Z"), "weekdays", NY).toISOString()).toBe("2026-12-07T14:00:00.000Z");
    expect(nextOccurrence(new Date("2026-12-04T14:00:00Z"), "weekly", NY).toISOString()).toBe("2026-12-11T14:00:00.000Z");
    expect(nextOccurrence(new Date("2027-01-31T14:00:00Z"), "monthly", NY).toISOString()).toBe("2027-02-28T14:00:00.000Z");
  });

  it("catches up past now after downtime", () => {
    const now = new Date("2026-12-05T20:00:00Z");
    expect(nextAfter(new Date("2026-12-01T14:00:00Z"), "daily", NY, now).toISOString()).toBe("2026-12-06T14:00:00.000Z");
  });

  it("re-arms a repeating reminder when it fires; a one-off stays sent", async () => {
    const repo = new InMemoryReminderRepository();
    const now = new Date("2026-12-05T14:00:30Z");
    await repo.create({ userId: "u", title: "Meds", notes: null, dueAt: new Date("2026-12-05T14:00:00Z"), threadId: null, repeat: "daily", timeZone: NY });
    await repo.create({ userId: "u", title: "Once", notes: null, dueAt: new Date("2026-12-05T14:00:00Z"), threadId: null });
    const sent: string[] = [];
    await fireDueReminders(repo, { emit: async (n) => { sent.push(n.title); return null as never; } }, now);
    expect(sent.sort()).toEqual(["Meds", "Once"]);
    const [meds, once] = [repo.rows[0]!, repo.rows[1]!];
    expect(meds.status).toBe("pending");
    expect(meds.dueAt.toISOString()).toBe("2026-12-06T14:00:00.000Z");
    expect(once.status).toBe("sent");
  });
});
