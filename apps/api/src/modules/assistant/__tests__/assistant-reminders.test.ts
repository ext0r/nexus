import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import { InMemoryReminderRepository } from "../../../test/in-memory-reminder-repository.js";
import { Assistant, nowLine } from "../assistant.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  JWT_ACCESS_SECRET: "a".repeat(32),
  JWT_REFRESH_SECRET: "b".repeat(32),
  NEXUS_ENCRYPTION_KEY: "c".repeat(64),
  OPENROUTER_API_KEY: "test-key",
  OPENROUTER_MODELS: "qwen/test"
});

function scripted(replies: unknown[]) {
  const sent: Array<{ messages: Array<{ role: string; content: string | null }>; tools?: Array<{ function: { name: string } }> }> = [];
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(replies.shift()), { status: 200 });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

const call = (name: string, args: unknown) => ({
  model: "qwen/test",
  choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] } }]
});
const say = (text: string) => ({ model: "qwen/test", choices: [{ message: { content: text } }] });

describe("assistant reminders", () => {
  const now = new Date("2026-12-05T15:00:00Z");

  it("adds a reminder the owner asked for and tells the model the owner's local time", async () => {
    const reminderRepo = new InMemoryReminderRepository();
    const { sent, fetchImpl } = scripted([call("add_reminder", { title: "Call the bank", dueAt: "2026-12-05T17:00:00-05:00" }), say("Done.")]);
    const out = await new Assistant({ config, reminderRepo, fetchImpl, now: () => now })
      .run("u1", [{ role: "user", content: "remind me at 5 to call the bank" }], { timeZone: "America/New_York" });

    expect(out.actions).toEqual([{ tool: "add_reminder", summary: "Reminder: Call the bank" }]);
    const [r] = await reminderRepo.list("u1", false);
    expect(r?.dueAt.toISOString()).toBe("2026-12-05T22:00:00.000Z");
    expect(sent[0]?.messages[0]?.content).toContain("10:00 AM");
  });

  it("refuses times in the past and keeps add_reminder out of read-only runs", async () => {
    const reminderRepo = new InMemoryReminderRepository();
    const { sent, fetchImpl } = scripted([call("add_reminder", { title: "x", dueAt: "2026-12-01T09:00:00Z" }), say("Can't.")]);
    await new Assistant({ config, reminderRepo, fetchImpl, now: () => now }).run("u1", [{ role: "user", content: "remind me" }]);
    expect(await reminderRepo.list("u1", false)).toHaveLength(0);
    expect(JSON.stringify(sent[1]?.messages.at(-1))).toContain("in the past");

    const ro = scripted([say("Briefing.")]);
    await new Assistant({ config, reminderRepo, fetchImpl: ro.fetchImpl, now: () => now }).run("u1", [{ role: "user", content: "brief" }], { readOnly: true });
    const names = ro.sent[0]?.tools?.map((t) => t.function.name) ?? [];
    expect(names).toContain("list_reminders");
    expect(names).not.toContain("add_reminder");
  });

  it("falls back to UTC for an unknown zone", () => {
    expect(nowLine(now, "Not/AZone")).toBe(now.toISOString());
  });
});
