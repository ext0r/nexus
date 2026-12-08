/**
 * REAL Claude Haiku 5.5 requests (they cost money: a run is a few thousand tokens, well under $0.01 at Haiku 5.5's prices).
 * Skipped unless NEXUS_LIVE_ANTHROPIC=1 and ANTHROPIC_API_KEY are set; a normal `vitest run` never reaches Anthropic.
 * Only Anthropic is real here: the fallback route is a local fake, so no other provider is called.
 */
import { describe, expect, it } from "vitest";
import { InMemoryJarvisRepository } from "../../../test/in-memory-jarvis-repository.js";
import { InMemoryJobRepository, InMemoryPermissionStore } from "../../../test/in-memory-jarvis-jobs.js";
import { JarvisChat } from "../conversations.js";
import { createJarvisGateway, parseRoutes, type ModelAttempt } from "../gateway.js";
import { JobRunner } from "../jobs.js";
import { PermissionEngine } from "../permissions.js";
import { ToolRegistry, type JarvisTool } from "../tools.js";

const KEY = process.env.ANTHROPIC_API_KEY ?? "";
const live = process.env.NEXUS_LIVE_ANTHROPIC === "1" && KEY.length > 0;
const spent: ModelAttempt[] = [];

function gateway(key = KEY) {
  const fakeFallback = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://api.anthropic.com/")) return fetch(input, init); // the only real network call
    return new Response(JSON.stringify({ model: "fake-fallback", choices: [{ message: { content: "Fallback here." }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return createJarvisGateway(
    {
      JARVIS_MODEL_ROUTES: parseRoutes("anthropic:claude-haiku-5-5,openrouter:fake-fallback"),
      JARVIS_VISION_ROUTES: [],
      JARVIS_LLM_TIMEOUT_MS: 60_000,
      OPENROUTER_BASE_URL: "https://fallback.invalid/v1",
      OPENROUTER_API_KEY: "local-fake",
      AGENTROUTER_BASE_URL: "https://ar.invalid/v1",
      AGENTROUTER_API_KEY: "",
      GOOGLE_AI_BASE_URL: "https://gg.invalid",
      GOOGLE_AI_API_KEY: "",
      ANTHROPIC_API_KEY: key
    },
    fakeFallback
  );
}

describe.skipIf(!live)("Claude Haiku 5.5 LIVE (real Anthropic API)", () => {
  it("authenticates and answers a real chat turn through Ask Nexus, logging tokens, model and estimated cost", async () => {
    const repo = new InMemoryJarvisRepository();
    const chat = new JarvisChat(repo, gateway());
    const res = await chat.send("owner", { message: "Reply with exactly the word: ready" });
    expect(res?.model).toBe("anthropic:claude-haiku-5-5");
    expect(res?.message.content.toLowerCase()).toContain("ready");
    const call = repo.modelCalls[0]!;
    expect(call).toMatchObject({ model: "anthropic:claude-haiku-5-5", ok: true, returnedModel: "claude-haiku-5-5", purpose: "chat" });
    expect(call.promptTokens).toBeGreaterThan(0);
    expect(call.costUsd).toBeGreaterThan(0);
    spent.push(...repo.modelCalls);
  }, 90_000);

  it("returns schema-valid structured output", async () => {
    const res = await gateway().complete({
      messages: [{ role: "user", content: "The Eiffel Tower is in which city and country?" }],
      maxTokens: 300,
      jsonSchema: { name: "place", schema: { type: "object", properties: { city: { type: "string" }, country: { type: "string" } }, required: ["city", "country"], additionalProperties: false } }
    });
    spent.push(...res.attempts);
    expect(res.model).toBe("anthropic:claude-haiku-5-5");
    const parsed = JSON.parse(res.message.content ?? "") as { city: string; country: string };
    expect(parsed.city).toMatch(/paris/i);
    expect(parsed.country).toMatch(/france/i);
  }, 90_000);

  it("runs a multi-step Job: reads with a tool, asks approval for a change, runs it only after approval, verifies it, and reports truthfully", async () => {
    const notes: string[] = ["call the bank"];
    const runs: Record<string, number> = {};
    const tools: JarvisTool[] = [
      { id: "read_notes", description: "Read the owner's notes", parameters: { type: "object", properties: {}, additionalProperties: false }, scope: "mail:read", sideEffect: false, timeoutMs: 2000,
        async run() { runs.read_notes = (runs.read_notes ?? 0) + 1; return { notes: [...notes] }; } },
      { id: "add_note", description: "Add one note for the owner", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false }, scope: "reminders:write", sideEffect: true, timeoutMs: 2000,
        async run(_u, args) { runs.add_note = (runs.add_note ?? 0) + 1; notes.push(String(args.text)); return { ok: true }; },
        async verify(_u, args) { const ok = notes.includes(String(args.text)); return { ok, evidence: ok ? "The note is in the list." : "The note is missing." }; } }
    ];
    const repo = new InMemoryJobRepository();
    const modelLog = new InMemoryJarvisRepository();
    const runner = new JobRunner({ repo, gateway: gateway(), tools: new ToolRegistry(tools), permissions: new PermissionEngine(new InMemoryPermissionStore()), modelLog, publish: () => undefined });
    const objective = "Read my notes. If there is no note saying 'buy milk', add exactly one note with the text 'buy milk'. Then tell me what my notes are.";
    const job = await repo.createJob({ userId: "owner", objective, conversationId: null, transcript: [{ role: "user", content: objective }] });

    // the runner advances until the change needs the owner (the model may read first, or plan both at once)
    for (let i = 0; i < 4 && (await repo.getJob(job.id))!.state !== "AWAITING_APPROVAL"; i++) await runner.advance(job.id);
    expect((await repo.getJob(job.id))!.state).toBe("AWAITING_APPROVAL");
    expect(runs.read_notes).toBeGreaterThanOrEqual(1);
    expect(runs.add_note).toBeUndefined(); // the model asked for the change; nothing ran without approval
    const pending = (await repo.listSteps(job.id)).find((s) => s.status === "awaiting_approval")!;
    expect(pending).toMatchObject({ toolId: "add_note", input: { text: "buy milk" } });

    await repo.updateStep(pending.id, { status: "approved" });
    await repo.updateJob(job.id, { state: "EXECUTING" });
    for (let i = 0; i < 4 && !["COMPLETED", "FAILED"].includes((await repo.getJob(job.id))!.state); i++) await runner.advance(job.id);

    const done = (await repo.getJob(job.id))!;
    expect(done).toMatchObject({ state: "COMPLETED", model: "anthropic:claude-haiku-5-5" });
    expect(runs.add_note).toBe(1);
    expect(notes).toEqual(["call the bank", "buy milk"]);
    expect((await repo.listSteps(job.id)).find((s) => s.toolId === "add_note")).toMatchObject({ status: "succeeded", verified: true });
    expect(done.outcome?.toLowerCase()).toContain("milk");
    expect(done.outcome?.toLowerCase()).toContain("bank");
    // every model call of the Job was Haiku 5.5 and is logged with its cost
    expect(modelLog.modelCalls.every((c) => c.model === "anthropic:claude-haiku-5-5" && c.ok && (c.costUsd ?? 0) > 0)).toBe(true);
    // a thinking block, if Haiku sent one, carries a signature but no reasoning text
    const thinking = done.transcript.flatMap((m) => (m.role === "assistant" ? (m.tool_calls?.[0]?.extra_content?.anthropic?.thinking ?? []) : [])) as Array<{ thinking?: string }>;
    expect(thinking.every((t) => !t.thinking)).toBe(true);
    spent.push(...modelLog.modelCalls);
  }, 240_000);

  it("falls back on a real authentication failure and records why (a bad key costs nothing)", async () => {
    const res = await gateway("sk-ant-invalid-key-for-test").complete({ messages: [{ role: "user", content: "Hi" }], maxTokens: 50 });
    expect(res.model).toBe("openrouter:fake-fallback");
    expect(res.attempts[0]).toMatchObject({ model: "anthropic:claude-haiku-5-5", ok: false, errorKind: "auth", httpStatus: 401 });
    expect(JSON.stringify(res.attempts)).not.toContain("sk-ant-invalid-key-for-test");
  }, 60_000);

  it("reports what this run spent (estimate from published prices)", () => {
    const total = spent.reduce((n, a) => n + (a.costUsd ?? 0), 0);
    const tokens = spent.reduce((n, a) => n + (a.promptTokens ?? 0) + (a.completionTokens ?? 0), 0);
    console.log(`[live] Haiku 5.5 calls: ${spent.length}, tokens: ${tokens}, estimated cost: $${total.toFixed(6)}`);
    expect(total).toBeLessThan(0.05);
  });
});
