import { describe, expect, it } from "vitest";
import {
  ChatCompletionsProvider,
  createJarvisGateway,
  ModelGatewayError,
  parseRoutes,
  ResponsesProvider,
  RoutedGateway,
  type CompletionRequest
} from "../gateway.js";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const chatOk = (content: string) => json(200, { choices: [{ message: { content } }], usage: { prompt_tokens: 12, completion_tokens: 3 } });
const hi: CompletionRequest = { messages: [{ role: "user", content: "hi" }], maxTokens: 50 };

// AgentRouter's real refusal body, observed 2026-12-08 for every non-CLI client
const AGENTROUTER_REFUSAL = {
  error: { message: "unauthorized client detected, contact support for assistance at https://discord.gg/x" },
  message: "UNAUTHENTICATED",
  success: false,
  type: "unauthorized_client_error"
};

function recorder(responses: Array<Response | Error>) {
  const sent: Array<{ url: string; body: Record<string, unknown>; auth: string }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown>, auth: (init.headers as Record<string, string>).Authorization! });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { sent, fetchImpl };
}

function openRouterOnly(responses: Array<Response | Error>, models = ["primary", "fallback-1", "fallback-2"]) {
  const { sent, fetchImpl } = recorder(responses);
  const gw = new RoutedGateway({
    routes: models.map((model) => ({ provider: "openrouter", model })),
    providers: { openrouter: new ChatCompletionsProvider({ baseUrl: "https://or.test/v1", apiKey: "or-key", timeoutMs: 1000, fetchImpl }) },
    retries: 1,
    sleep: async () => {}
  });
  return { gw, sent };
}

describe("routed model gateway", () => {
  it("answers from the first route and records usage", async () => {
    const { gw, sent } = openRouterOnly([chatOk("Good evening.")]);
    const res = await gw.complete(hi);
    expect(res.model).toBe("openrouter:primary");
    expect(res.message.content).toBe("Good evening.");
    expect(res.attempts).toEqual([expect.objectContaining({ model: "openrouter:primary", ok: true, promptTokens: 12, completionTokens: 3 })]);
    expect(sent[0]!.body).not.toHaveProperty("tools");
  });

  it("moves on after a rate limit, retries a 503 once, skips a route that refuses, and reports which route answered", async () => {
    const { gw, sent } = openRouterOnly([
      json(429, { error: { message: "rate limited" } }),
      json(503, { error: { message: "overloaded" } }),
      json(400, { error: { message: "tools not supported" } }),
      chatOk("From the second fallback.")
    ]);
    const res = await gw.complete(hi);
    expect(sent.map((s) => s.body.model)).toEqual(["primary", "fallback-1", "fallback-1", "fallback-2"]);
    expect(res.model).toBe("openrouter:fallback-2");
    expect(res.attempts.map((a) => [a.model, a.ok, a.errorKind])).toEqual([
      ["openrouter:primary", false, "rate_limited"],
      ["openrouter:fallback-1", false, "unavailable"],
      ["openrouter:fallback-1", false, "rejected"],
      ["openrouter:fallback-2", true, undefined]
    ]);
    expect(res.attempts[2]!.error).toBe("HTTP 400: tools not supported");
  });

  it("treats an empty answer as a failure and falls back", async () => {
    const { gw } = openRouterOnly([json(200, { choices: [{ finish_reason: "length", message: { content: null } }] }), chatOk("From Qwen.")]);
    const res = await gw.complete(hi);
    expect(res.model).toBe("openrouter:fallback-1");
    expect(res.attempts[0]).toMatchObject({ ok: false, error: "empty answer (finish_reason: length)" });
  });

  it("fails truthfully with every attempt when no route answers", async () => {
    const { gw } = openRouterOnly([new Error("socket hang up"), new Error("socket hang up"), json(401, { error: { message: "bad key" } })], ["primary", "fallback-1"]);
    const err = await gw.complete(hi).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelGatewayError);
    expect((err as ModelGatewayError).attempts.map((a) => a.ok)).toEqual([false, false, false]);
    expect((err as Error).message).toContain("bad key");
  });

  it("sends Gemini to Google with the Google key, keeps real thought signatures, fills the placeholder, and keeps them away from OpenRouter", async () => {
    const quota = [{ error: { code: 429, message: "You exceeded your current quota ... limit: 0", status: "RESOURCE_EXHAUSTED" } }];
    const { sent, fetchImpl } = recorder([json(429, quota), chatOk("Qwen here.")]);
    const gw = createJarvisGateway(
      {
        JARVIS_MODEL_ROUTES: parseRoutes("google:gemini-4-hydrogen,openrouter:qwen/qwen4-35b-a3b"),
        JARVIS_VISION_ROUTES: [],
        ANTHROPIC_API_KEY: "",
        JARVIS_LLM_TIMEOUT_MS: 1000,
        OPENROUTER_BASE_URL: "https://or.test/v1",
        OPENROUTER_API_KEY: "or-key",
        AGENTROUTER_BASE_URL: "https://ar.test/v1",
        AGENTROUTER_API_KEY: "ar-key",
        GOOGLE_AI_BASE_URL: "https://gg.test/v1beta/openai",
        GOOGLE_AI_API_KEY: "gg-key"
      },
      fetchImpl
    );
    const signed = { id: "a", type: "function" as const, function: { name: "x", arguments: "{}" }, extra_content: { google: { thought_signature: "REAL" } } };
    const unsigned = { id: "b", type: "function" as const, function: { name: "y", arguments: "{}" } };
    const res = await gw.complete({
      maxTokens: 50,
      messages: [{ role: "user", content: "hi" }, { role: "assistant", content: null, tool_calls: [signed, unsigned] }, { role: "tool", tool_call_id: "a", content: "1" }, { role: "tool", tool_call_id: "b", content: "2" }]
    });
    expect(sent[0]).toMatchObject({ url: "https://gg.test/v1beta/openai/chat/completions", auth: "Bearer gg-key", body: { model: "gemini-4-hydrogen" } });
    const googleCalls = (sent[0]!.body.messages as Array<{ tool_calls?: unknown[] }>)[1]!.tool_calls;
    expect(googleCalls).toEqual([signed, { ...unsigned, extra_content: { google: { thought_signature: "skip_thought_signature_validator" } } }]);
    expect(res.attempts[0]).toMatchObject({ model: "google:gemini-4-hydrogen", ok: false, errorKind: "rate_limited", httpStatus: 429, error: expect.stringContaining("limit: 0") });
    expect(sent[1]).toMatchObject({ url: "https://or.test/v1/chat/completions", auth: "Bearer or-key" });
    expect((sent[1]!.body.messages as Array<{ tool_calls?: unknown[] }>)[1]!.tool_calls).toEqual([{ id: "a", type: "function", function: { name: "x", arguments: "{}" } }, unsigned]);
    expect(res.model).toBe("openrouter:qwen/qwen4-35b-a3b");
  });

  it("routes GPT to AgentRouter's Responses API with the AgentRouter key, and falls back to OpenRouter on its refusal", async () => {
    const { sent, fetchImpl } = recorder([json(401, AGENTROUTER_REFUSAL), chatOk("Gemini here.")]);
    const gw = createJarvisGateway(
      {
        JARVIS_MODEL_ROUTES: parseRoutes("agentrouter:gpt-6.2-sol,openrouter:google/gemini-4-hydrogen"),
        JARVIS_VISION_ROUTES: [],
        ANTHROPIC_API_KEY: "",
        JARVIS_LLM_TIMEOUT_MS: 1000,
        OPENROUTER_BASE_URL: "https://or.test/v1",
        OPENROUTER_API_KEY: "or-key",
        AGENTROUTER_BASE_URL: "https://ar.test/v1",
        GOOGLE_AI_BASE_URL: "https://gg.test/v1beta/openai",
        GOOGLE_AI_API_KEY: "gg-key",
        AGENTROUTER_API_KEY: "ar-key"
      },
      fetchImpl
    );
    const res = await gw.complete(hi);
    expect(sent.map((s) => [s.url, s.auth, s.body.model])).toEqual([
      ["https://ar.test/v1/responses", "Bearer ar-key", "gpt-6.2-sol"],
      ["https://or.test/v1/chat/completions", "Bearer or-key", "google/gemini-4-hydrogen"]
    ]);
    // a client refusal is not retried, and its category is kept for the activity log
    expect(res.attempts[0]).toMatchObject({ model: "agentrouter:gpt-6.2-sol", ok: false, error: expect.stringContaining("HTTP 401 unauthorized_client_error") });
    expect(res.model).toBe("openrouter:google/gemini-4-hydrogen");
  });

  it("reports a firewall challenge page as a non-JSON response without retrying", async () => {
    const { fetchImpl } = recorder([new Response("<!doctype html><title></title>", { status: 200 })]);
    const gw = new RoutedGateway({
      routes: [{ provider: "agentrouter", model: "gpt-6.2-sol" }],
      providers: { agentrouter: new ResponsesProvider({ baseUrl: "https://ar.test/v1", apiKey: "k", timeoutMs: 1000, fetchImpl }) },
      sleep: async () => {}
    });
    const err = (await gw.complete(hi).catch((e: unknown) => e)) as ModelGatewayError;
    expect(err.attempts).toEqual([expect.objectContaining({ ok: false, errorKind: "firewall_challenge", httpStatus: 200, error: "HTTP 200: not a JSON API response (HTML page, likely a firewall challenge)" })]);
  });

  it("records a route whose provider has no key instead of skipping it silently", async () => {
    const { fetchImpl } = recorder([chatOk("ok")]);
    const gw2 = new RoutedGateway({
      routes: [{ provider: "agentrouter", model: "gpt-6.2-sol" }, { provider: "openrouter", model: "q" }],
      providers: {
        agentrouter: new ResponsesProvider({ baseUrl: "x", apiKey: "", timeoutMs: 1000 }),
        openrouter: new ChatCompletionsProvider({ baseUrl: "https://or.test/v1", apiKey: "or-key", timeoutMs: 1000, fetchImpl })
      }
    });
    const res = await gw2.complete(hi);
    expect(res.attempts[0]).toEqual({ model: "agentrouter:gpt-6.2-sol", ok: false, error: "provider has no API key", errorKind: "no_key", latencyMs: 0 });
    expect(gw2.configured).toBe(true);
    expect(new RoutedGateway({ routes: [{ provider: "agentrouter", model: "m" }], providers: { agentrouter: new ResponsesProvider({ baseUrl: "x", apiKey: "", timeoutMs: 1 }) } }).configured).toBe(false);
  });
});

describe("Responses API adapter", () => {
  it("maps system, chat, tool calls, tool results, tools and JSON schema to the Responses shape", () => {
    const body = ResponsesProvider.toRequestBody("gpt-6.2-sol", {
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "Servers?" },
        { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "server_status", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call_1", content: '{"up":true}' }
      ],
      tools: [{ type: "function", function: { name: "server_status", description: "Servers", parameters: { type: "object", properties: {} } } }],
      jsonSchema: { name: "verdict", schema: { type: "object" } },
      maxTokens: 300
    });
    expect(body).toEqual({
      model: "gpt-6.2-sol",
      instructions: "Be brief.",
      input: [
        { role: "user", content: "Servers?" },
        { type: "function_call", call_id: "call_1", name: "server_status", arguments: "{}" },
        { type: "function_call_output", call_id: "call_1", output: '{"up":true}' }
      ],
      tools: [{ type: "function", name: "server_status", description: "Servers", parameters: { type: "object", properties: {} } }],
      tool_choice: "auto",
      text: { format: { type: "json_schema", name: "verdict", schema: { type: "object" }, strict: true } },
      max_output_tokens: 300,
      store: false
    });
  });

  it("reads text, function calls and usage from a Responses answer", () => {
    const parsed = ResponsesProvider.fromResponseBody({
      status: "completed",
      output: [
        { type: "reasoning", summary: [] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking." }] },
        { type: "function_call", id: "fc_1", call_id: "call_9", name: "server_status", arguments: "{}" }
      ],
      usage: { input_tokens: 40, output_tokens: 9 }
    });
    expect(parsed.message).toEqual({ content: "Checking.", tool_calls: [{ id: "call_9", type: "function", function: { name: "server_status", arguments: "{}" } }] });
    expect(parsed.usage).toEqual({ promptTokens: 40, completionTokens: 9 });
  });
});

describe("parseRoutes", () => {
  it("splits on the first colon only, so model ids may contain one", () => {
    expect(parseRoutes(" agentrouter:gpt-6.2-sol , openrouter:nvidia/x:free ")).toEqual([
      { provider: "agentrouter", model: "gpt-6.2-sol" },
      { provider: "openrouter", model: "nvidia/x:free" }
    ]);
    expect(() => parseRoutes("gpt-6.2-sol")).toThrow(/provider:model/);
  });
});
