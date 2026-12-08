import { describe, expect, it } from "vitest";
import { ModelGatewayError, OpenAICompatibleGateway } from "../gateway.js";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ok = (content: string) => reply(200, { choices: [{ message: { content } }], usage: { prompt_tokens: 12, completion_tokens: 3 } });

function gateway(responses: Array<Response | Error>, models = ["primary", "fallback-1", "fallback-2"]) {
  const sent: Array<{ model: string; tools?: unknown }> = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)) as { model: string });
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  const gw = new OpenAICompatibleGateway({ baseUrl: "https://llm.test/v1", apiKey: "k", models, timeoutMs: 1000, retries: 1, fetchImpl, sleep: async () => {} });
  return { gw, sent };
}

describe("model gateway", () => {
  it("answers from the primary model and records usage", async () => {
    const { gw, sent } = gateway([ok("Good evening.")]);
    const res = await gw.complete({ messages: [{ role: "user", content: "hi" }], maxTokens: 50 });
    expect(res.model).toBe("primary");
    expect(res.message.content).toBe("Good evening.");
    expect(res.attempts).toEqual([expect.objectContaining({ model: "primary", ok: true, promptTokens: 12, completionTokens: 3 })]);
    expect(sent[0]).not.toHaveProperty("tools");
  });

  it("retries a rate limit once, skips a model that refuses, and reports which model answered", async () => {
    const { gw, sent } = gateway([
      reply(429, { error: { message: "rate limited" } }),
      reply(503, { error: { message: "overloaded" } }),
      reply(400, { error: { message: "tools not supported" } }),
      ok("From the second fallback.")
    ]);
    const res = await gw.complete({ messages: [{ role: "user", content: "hi" }], maxTokens: 50 });
    expect(sent.map((s) => s.model)).toEqual(["primary", "primary", "fallback-1", "fallback-2"]);
    expect(res.model).toBe("fallback-2");
    expect(res.attempts.map((a) => [a.model, a.ok, a.error ?? null])).toEqual([
      ["primary", false, "rate limited"],
      ["primary", false, "overloaded"],
      ["fallback-1", false, "tools not supported"],
      ["fallback-2", true, null]
    ]);
  });

  it("fails truthfully with every attempt when no model answers", async () => {
    const { gw } = gateway([new Error("socket hang up"), new Error("socket hang up"), reply(401, { error: { message: "bad key" } })], ["primary", "fallback-1"]);
    const err = await gw.complete({ messages: [{ role: "user", content: "hi" }], maxTokens: 50 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelGatewayError);
    expect((err as ModelGatewayError).attempts.map((a) => a.ok)).toEqual([false, false, false]);
    expect((err as Error).message).toContain("bad key");
  });

  it("treats an empty answer as a failure and falls back", async () => {
    const { gw } = gateway([reply(200, { choices: [{ finish_reason: "length", message: { content: null } }] }), ok("From Qwen.")]);
    const res = await gw.complete({ messages: [{ role: "user", content: "hi" }], maxTokens: 20 });
    expect(res.model).toBe("fallback-1");
    expect(res.attempts[0]).toMatchObject({ model: "primary", ok: false, error: "empty answer (finish_reason: length)" });
  });

  it("is not configured without a key or models", () => {
    expect(new OpenAICompatibleGateway({ baseUrl: "x", apiKey: "", models: ["m"], timeoutMs: 1000 }).configured).toBe(false);
    expect(new OpenAICompatibleGateway({ baseUrl: "x", apiKey: "k", models: [], timeoutMs: 1000 }).configured).toBe(false);
  });
});
