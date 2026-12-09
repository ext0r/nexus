import { describe, expect, it } from "vitest";
import { haikuCostUsd } from "../anthropic-provider.js";
import { createJarvisGateway, parseRoutes, quotaFromConfig, type CompletionRequest, type ModelGatewayError } from "../gateway.js";
import { InMemoryQuotaStore } from "../../../test/in-memory-jarvis-quota.js";

// Mocked HTTP: these tests never reach Anthropic. Live checks are in anthropic.live.test.ts.
type Sent = { host: string; body: Record<string, unknown>; headers: Headers };
const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const message = (content: unknown[], extra: Record<string, unknown> = {}) =>
  reply(200, { id: "msg_1", type: "message", role: "assistant", model: "claude-haiku-5-5", content, stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, ...extra });
const chatOk = (text: string) => reply(200, { model: "qwen/qwen4-35b-a3b", choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2 } });

function harness(anthropicReplies: Array<Response | "HANG">, opts: { routes?: string; key?: string; capped?: boolean; timeoutMs?: number } = {}) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    sent.push({ host: url.host, body, headers: new Headers(init?.headers as HeadersInit) });
    if (url.host !== "api.anthropic.com") return chatOk("Qwen here.");
    const next = anthropicReplies.shift() ?? reply(500, { type: "error", error: { type: "api_error", message: "script ran out" } });
    if (next === "HANG") {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    return next;
  }) as typeof fetch;
  const config = {
    JARVIS_MODEL_ROUTES: parseRoutes(opts.routes ?? "anthropic:claude-haiku-5-5,openrouter:qwen/qwen4-35b-a3b"),
    JARVIS_VISION_ROUTES: parseRoutes("anthropic:claude-haiku-5-5"),
    JARVIS_LLM_TIMEOUT_MS: opts.timeoutMs ?? 5000,
    OPENROUTER_BASE_URL: "https://or.test/v1",
    OPENROUTER_API_KEY: "or-key",
    AGENTROUTER_BASE_URL: "https://ar.test/v1",
    AGENTROUTER_API_KEY: "",
    GOOGLE_AI_BASE_URL: "https://gg.test",
    GOOGLE_AI_API_KEY: "",
    ANTHROPIC_API_KEY: opts.key ?? "test-anthropic-key"
  };
  const store = new InMemoryQuotaStore();
  const quota = opts.capped
    ? quotaFromConfig({ JARVIS_QUOTA_ROUTE: "", JARVIS_QUOTA_RPD: 0, JARVIS_QUOTA_RPM: 0, JARVIS_QUOTA_TPM: 0, JARVIS_QUOTA_INTERACTIVE_RESERVE: 0.2, JARVIS_ANTHROPIC_RPD: 2, JARVIS_ANTHROPIC_RPM: 10, JARVIS_ANTHROPIC_TPM: 100_000 }, store)
    : undefined;
  const gw = createJarvisGateway(config, fetchImpl, quota);
  return { gw, sent, toAnthropic: () => sent.filter((s) => s.host === "api.anthropic.com") };
}

const ask: CompletionRequest = { messages: [{ role: "system", content: "You are Jarvis." }, { role: "user", content: "Hello" }], maxTokens: 500, temperature: 0.3 };

describe("Claude Haiku 5.5 adapter (mocked HTTP)", () => {
  it("translates to the Messages API: system on top, no sampling parameters, adaptive thinking with drop_block, effort, and the key only in the auth header", async () => {
    const t = harness([message([{ type: "text", text: "Good evening, sir." }])]);
    const res = await t.gw.complete(ask);
    expect(res).toMatchObject({ model: "anthropic:claude-haiku-5-5", returnedModel: "claude-haiku-5-5", message: { content: "Good evening, sir." } });
    const [req] = t.toAnthropic();
    expect(req!.body).toMatchObject({
      model: "claude-haiku-5-5",
      system: "You are Jarvis.",
      max_tokens: 500 + 2048,
      messages: [{ role: "user", content: [{ type: "text", text: "Hello" }] }],
      thinking: { type: "adaptive", display: "omitted", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      output_config: { effort: "medium" }
    });
    expect(req!.body).not.toHaveProperty("temperature");
    expect(req!.body).not.toHaveProperty("fallbacks");
    expect(req!.headers.get("authorization") ?? req!.headers.get("x-api-key")).toContain("test-anthropic-key");
    expect(JSON.stringify(req!.body)).not.toContain("test-anthropic-key");
    expect(req!.headers.get("anthropic-beta")).toContain("thinking-binding-controls-2026-08-01");
    // every attempt is logged with tokens and an estimated cost
    expect(res.attempts).toEqual([expect.objectContaining({ model: "anthropic:claude-haiku-5-5", ok: true, promptTokens: 1000, completionTokens: 200, costUsd: (1000 * 0.1 + 200 * 0.5) / 1e6 })]);
  });

  it("turns tool calls and results into tool_use / tool_result blocks, merges parallel results, maps foreign ids, and replays Haiku's thinking block unmodified", async () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig-abc" };
    const t = harness([
      message([thinking, { type: "tool_use", id: "toolu_1", name: "read_notes", input: {} }, { type: "tool_use", id: "toolu_2", name: "add_note", input: { text: "milk" } }], { stop_reason: "tool_use" }),
      message([{ type: "text", text: "Done." }])
    ]);
    const first = await t.gw.complete({ ...ask, tools: [{ type: "function", function: { name: "read_notes", description: "Read", parameters: { type: "object", properties: {} } } }] });
    const calls = first.message.tool_calls!;
    expect(calls.map((c) => [c.id, c.function.name, c.function.arguments])).toEqual([["toolu_1", "read_notes", "{}"], ["toolu_2", "add_note", '{"text":"milk"}']]);
    // the thinking block rides on the first call (signature only, no reasoning text)
    expect(calls[0]!.extra_content).toEqual({ anthropic: { thinking: [thinking] } });
    expect(calls[1]!.extra_content).toBeUndefined();

    await t.gw.complete({
      ...ask,
      messages: [
        ...ask.messages,
        { role: "assistant", content: null, tool_calls: calls },
        { role: "tool", tool_call_id: "toolu_1", content: '{"notes":[]}' },
        { role: "tool", tool_call_id: "toolu_2", content: '{"ok":true}' },
        // a call made by another model after a fallback: its id is not in Anthropic's alphabet
        { role: "assistant", content: "Checking.", tool_calls: [{ id: "call:9/x", type: "function", function: { name: "read_notes", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call:9/x", content: "{}" }
      ]
    });
    const second = t.toAnthropic()[1]!.body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(second[1]!.content).toEqual([thinking, { type: "tool_use", id: "toolu_1", name: "read_notes", input: {} }, { type: "tool_use", id: "toolu_2", name: "add_note", input: { text: "milk" } }]);
    expect(second[2]!.content.map((b) => b.tool_use_id)).toEqual(["toolu_1", "toolu_2"]);
    expect(second[3]!.content.at(-1)).toMatchObject({ type: "tool_use", id: "call_9_x" });
    expect(second[4]!.content[0]).toMatchObject({ type: "tool_result", tool_use_id: "call_9_x" });
  });

  it("sends structured output as output_config.format and images as base64 blocks", async () => {
    const t = harness([message([{ type: "text", text: '{"city":"Paris"}' }])]);
    const schema = { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: false };
    await t.gw.complete({ messages: [{ role: "user", content: [{ type: "text", text: "Where?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] }], maxTokens: 300, jsonSchema: { name: "place", schema } });
    const body = t.toAnthropic()[0]!.body;
    expect(body.output_config).toEqual({ effort: "medium", format: { type: "json_schema", schema } });
    expect((body.messages as Array<{ content: unknown[] }>)[0]!.content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } });
  });

  it("sends the effort a request asks for, and medium when it asks for none", async () => {
    const t = harness([message([{ type: "text", text: "hi" }]), message([{ type: "text", text: "hi" }])]);
    await t.gw.complete({ messages: [{ role: "user", content: "hello" }], maxTokens: 100, effort: "low" });
    await t.gw.complete({ messages: [{ role: "user", content: "plan" }], maxTokens: 100 });
    expect(t.toAnthropic().map((c) => (c.body.output_config as { effort: string }).effort)).toEqual(["low", "medium"]);
  });

  it("drops a history that starts mid-exchange and refuses a request ending on an assistant turn (no prefill) without sending it", async () => {
    const t = harness([message([{ type: "text", text: "Yes." }])]);
    await t.gw.complete({ messages: [{ role: "assistant", content: "Earlier answer." }, { role: "user", content: "And now?" }], maxTokens: 100 });
    expect((t.toAnthropic()[0]!.body.messages as unknown[]).length).toBe(1);
    const res = await t.gw.complete({ messages: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Partial" }], maxTokens: 100 });
    expect(res.attempts[0]).toMatchObject({ ok: false, errorKind: "rejected", error: expect.stringContaining("prefill") });
    expect(t.toAnthropic()).toHaveLength(1);
  });

  it("never accepts a downgraded model: an answer from Haiku 4.5 does not count and the next route answers", async () => {
    const t = harness([message([{ type: "text", text: "Hi" }], { model: "claude-haiku-4-5" })]);
    const res = await t.gw.complete(ask);
    expect(res.model).toBe("openrouter:qwen/qwen4-35b-a3b");
    expect(res.attempts[0]).toMatchObject({ ok: false, errorKind: "rejected", error: "answered by claude-haiku-4-5, not claude-haiku-5-5" });
  });

  it("treats a safety refusal as final: no other model is asked", async () => {
    const t = harness([message([], { stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber", explanation: "x" } })]);
    const err = (await t.gw.complete(ask).catch((e: unknown) => e)) as ModelGatewayError;
    expect(err.attempts).toEqual([expect.objectContaining({ ok: false, errorKind: "refused", error: "declined by Anthropic's safety classifier (cyber)" })]);
    expect(t.sent.filter((s) => s.host !== "api.anthropic.com")).toHaveLength(0);
  });

  it("maps auth, rate-limit, overloaded and timeout failures, records the reason, and falls back to the next route", async () => {
    const cases: Array<[Response | "HANG", string, number | undefined]> = [
      [reply(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), "auth", 401],
      [reply(429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } }, { "retry-after": "30" }), "rate_limited", 429],
      [reply(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), "unavailable", 529],
      [reply(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low" } }), "payment_required", 400],
      ["HANG", "timeout", undefined]
    ];
    for (const [response, kind, status] of cases) {
      // 529 is retryable: the uncapped route gets exactly one more try (also overloaded here)
      const extra = kind === "unavailable" ? [reply(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } })] : kind === "timeout" ? ["HANG" as const] : [];
      const t = harness([response, ...extra], { timeoutMs: 100 });
      const res = await t.gw.complete(ask);
      expect(res.model).toBe("openrouter:qwen/qwen4-35b-a3b");
      expect(res.attempts[0]).toMatchObject({ model: "anthropic:claude-haiku-5-5", ok: false, errorKind: kind, ...(status ? { httpStatus: status } : {}) });
      expect(JSON.stringify(res.attempts)).not.toContain("test-anthropic-key");
    }
  });

  it("caps the paid route: reserved before sending, never retried, and refused once the daily cap is used", async () => {
    const overloaded = () => reply(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } });
    const t = harness([overloaded(), overloaded(), overloaded()], { capped: true });
    await t.gw.complete(ask); // 529: capped routes are not retried
    expect(t.toAnthropic()).toHaveLength(1);
    await t.gw.complete(ask);
    const third = await t.gw.complete(ask); // cap of 2 per day reached: nothing is sent
    expect(t.toAnthropic()).toHaveLength(2);
    expect(third.attempts[0]).toMatchObject({ errorKind: "quota_cap", error: expect.stringContaining("daily cap of 2") });
  });

  it("without a key the route is skipped and nothing is sent", async () => {
    const t = harness([], { key: "" });
    const res = await t.gw.complete(ask);
    expect(res.attempts[0]).toMatchObject({ model: "anthropic:claude-haiku-5-5", errorKind: "no_key" });
    expect(t.toAnthropic()).toHaveLength(0);
  });

  it("estimates cost from the published rate cards", () => {
    expect(haikuCostUsd({ input_tokens: 50_000, output_tokens: 1_000_000 })).toBeCloseTo(0.505); // up to 100K: $0.10 / $0.50
    expect(haikuCostUsd({ input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(3); // the whole request at $0.50 / $2.50
    expect(haikuCostUsd({ input_tokens: 200_000, output_tokens: 0 })).toBeCloseTo(0.1); // over 100K: $0.50 / MTok
    expect(haikuCostUsd({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 50_000 })).toBeCloseTo(0.0005, 7); // cache reads at 0.1x
  });
});
