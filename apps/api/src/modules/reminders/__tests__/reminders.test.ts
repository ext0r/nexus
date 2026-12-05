import { describe, expect, it } from "vitest";
import { fireDueReminders } from "../reminders.js";
import { InMemoryReminderRepository } from "../../../test/in-memory-reminder-repository.js";

describe("reminders", () => {
  it("fires each due reminder exactly once through the dispatcher", async () => {
    const repo = new InMemoryReminderRepository();
    const now = new Date("2026-12-05T12:00:00Z");
    await repo.create({ userId: "u", title: "Pay rent", notes: null, dueAt: new Date("2026-12-05T11:59:00Z"), threadId: "t1" });
    await repo.create({ userId: "u", title: "Later", notes: null, dueAt: new Date("2026-12-05T13:00:00Z"), threadId: null });
    const sent: Array<{ title: string; category: string; deepLink?: string }> = [];
    const dispatcher = { emit: async (input: { title: string; category: string; deepLink?: string }) => { sent.push(input); return {} as never; } };
    expect(await fireDueReminders(repo, dispatcher as never, now)).toBe(1);
    expect(await fireDueReminders(repo, dispatcher as never, now)).toBe(0);
    expect(sent).toEqual([expect.objectContaining({ title: "Pay rent", category: "reminder", deepLink: "nexus://mail/t1" })]);
    expect((await repo.list("u", false)).map((r) => r.status)).toEqual(["sent", "pending"]);
  });
});
