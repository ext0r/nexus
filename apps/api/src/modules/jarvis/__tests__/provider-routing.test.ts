import { describe, expect, it } from "vitest";
import { ChatCompletionsProvider, ModelGatewayError, ResponsesProvider, RoutedGateway, type CompletionRequest } from "../gateway.js";

// Provider verification with recorded wire traffic: which route answered, what it said it was, and why others failed.
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const chat = (content: string, model: string, provider?: string) => json(200, { model, ...(provider ? { provider } : {}), choices: [{ message: { content } }] });
// first bytes of the page the VPS gets from agentrouter.org (2026-12-08)
const ALIYUN_WAF = '<!doctype html><meta charset="UTF-8"><meta name="aliyun_waf_aa" content="x"><title></title><script>/* v2.0.1 */</script>';
const IMAGE = "data:image/png;base64,iVBORw0KGgo=";
const text: CompletionRequest = { messages: [{ role: "user", content: "hi" }], maxTokens: 50 };
const image: CompletionRequest = {
  messages: [{ role: "user", content: [{ type: "text", text: "What is in this picture?" }, { type: "image_url", image_url: { url: IMAGE } }] }],
  maxTokens: 200
};

function harness(responses: Array<Response | Error>, opts: { vision?: string[]; text?: string[]; now?: () => number } = {}) {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const next = responses.shift();
    if (!next) throw new Error("unexpected extra request");
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  const route = (r: string) => ({ provider: r.slice(0, r.indexOf(":")), model: r.slice(r.indexOf(":") + 1) });
  const gw = new RoutedGateway({
    routes: (opts.text ?? ["agentrouter:gpt-6.2-sol", "openrouter:qwen/qwen4-35b-a3b"]).map(route),
    visionRoutes: (opts.vision ?? ["openrouter:nvidia/nemotron-3.5-super-vl:free", "openrouter:google/gemma-4-26b-a4b-it:free", "openrouter:openrouter/free"]).map(route),
    providers: {
      agentrouter: new ResponsesProvider({ baseUrl: "https://ar.test/v1", apiKey: "ar", timeoutMs: 1000, fetchImpl }),
      openrouter: new ChatCompletionsProvider({ baseUrl: "https://or.test/v1", apiKey: "or", timeoutMs: 1000, fetchImpl })
    },
    sleep: async () => {},
    ...(opts.now ? { now: opts.now } : {})
  });
  return { gw, sent };
}

describe("provider verification", () => {
  it("1. GPT-6.2-sol answers through AgentRouter's Responses API and is attributed to it", async () => {
    const { gw, sent } = harness([json(200, { model: "gpt-6.2-sol-2026-11", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Good evening." }] }] })]);
    const res = await gw.complete(text);
    expect(sent.map((s) => s.url)).toEqual(["https://ar.test/v1/responses"]);
    expect(res).toMatchObject({ model: "agentrouter:gpt-6.2-sol", returnedModel: "gpt-6.2-sol-2026-11", message: { content: "Good evening." } });
    expect(res.attempts).toEqual([expect.objectContaining({ ok: true, httpStatus: 200, returnedModel: "gpt-6.2-sol-2026-11" })]);
  });

  it("2. an AgentRouter firewall page is an AgentRouter failure; the fallback is reported as the fallback, never as GPT", async () => {
    const { gw, sent } = harness([new Response(ALIYUN_WAF, { status: 200, headers: { "content-type": "text/html" } }), chat("Hello.", "qwen/qwen4-35b-a3b", "Alibaba")]);
    const res = await gw.complete(text);
    expect(sent.map((s) => s.url)).toEqual(["https://ar.test/v1/responses", "https://or.test/v1/chat/completions"]); // not retried
    expect(sent[1]!.body.model).toBe("qwen/qwen4-35b-a3b");
    expect(res.attempts[0]).toMatchObject({ model: "agentrouter:gpt-6.2-sol", ok: false, errorKind: "firewall_challenge", httpStatus: 200, error: expect.stringContaining("Alibaba Cloud WAF") });
    expect(res).toMatchObject({ model: "openrouter:qwen/qwen4-35b-a3b", returnedModel: "qwen/qwen4-35b-a3b" });
    expect(res.attempts[1]).toMatchObject({ ok: true, upstream: "Alibaba" });
  });

  it("2b. AgentRouter's client refusal is classified as unauthorized_client, not as a bad key", async () => {
    const { gw } = harness([json(401, { error: { message: "unauthorized client detected" }, type: "unauthorized_client_error" }), chat("ok", "qwen/qwen4-35b-a3b")]);
    const res = await gw.complete(text);
    expect(res.attempts[0]).toMatchObject({ errorKind: "unauthorized_client", httpStatus: 401 });
  });

  it("3. a free text route reports the concrete model openrouter/free chose", async () => {
    const { gw } = harness([chat("Hi.", "google/gemma-4-31b-it:free")], { text: ["openrouter:openrouter/free"] });
    expect(await gw.complete(text)).toMatchObject({ model: "openrouter:openrouter/free", returnedModel: "google/gemma-4-31b-it:free" });
  });

  it("4/5. an image request goes only to vision routes, with the image attached, and is marked as image input", async () => {
    const { gw, sent } = harness([chat("A yellow circle.", "nvidia/nemotron-3.5-super-vl")]);
    const res = await gw.complete(image);
    expect(sent.map((s) => [s.url, s.body.model])).toEqual([["https://or.test/v1/chat/completions", "nvidia/nemotron-3.5-super-vl:free"]]);
    expect(JSON.stringify(sent[0]!.body.messages)).toContain(IMAGE);
    expect(res.attempts[0]).toMatchObject({ ok: true, imageInput: true });
  });

  it("4/5b. a text request never goes to a vision route", async () => {
    const { gw, sent } = harness([json(401, { type: "unauthorized_client_error", error: { message: "no" } }), chat("ok", "qwen/qwen4-35b-a3b")]);
    await gw.complete(text);
    expect(sent.map((s) => s.body.model)).toEqual(["gpt-6.2-sol", "qwen/qwen4-35b-a3b"]);
  });

  it("6. an unavailable vision model falls through to the next one", async () => {
    const { gw } = harness([json(503, { error: { message: "no capacity" } }), json(503, { error: { message: "no capacity" } }), chat("A red square.", "google/gemma-4-26b-a4b-it")]);
    const res = await gw.complete(image);
    expect(res.model).toBe("openrouter:google/gemma-4-26b-a4b-it:free");
    expect(res.attempts.map((a) => a.errorKind ?? "ok")).toEqual(["unavailable", "unavailable", "ok"]);
  });

  it("7. a free-tier rate limit is not retried, and the route rests until the reset time", async () => {
    let clock = 1_000_000;
    const reset = String(clock + 3_600_000);
    const { gw, sent } = harness(
      [
        json(429, { error: { message: "Rate limit exceeded: free-models-per-day", code: 429 } }, { "x-ratelimit-reset": reset }),
        chat("Gemma here.", "google/gemma-4-26b-a4b-it"),
        chat("Gemma again.", "google/gemma-4-26b-a4b-it")
      ],
      { now: () => clock }
    );
    await gw.complete(image);
    clock += 60_000;
    const second = await gw.complete(image);
    expect(sent.map((s) => s.body.model)).toEqual(["nvidia/nemotron-3.5-super-vl:free", "google/gemma-4-26b-a4b-it:free", "google/gemma-4-26b-a4b-it:free"]);
    expect(second.attempts[0]).toMatchObject({ ok: false, errorKind: "rate_limited", latencyMs: 0, error: expect.stringContaining("skipped: rate limited until") });
  });

  it("5c. openrouter/free only counts for an image when it picked a known vision model", async () => {
    const { gw } = harness([chat("Looks like a cat.", "some-lab/text-only-7b:free")], { vision: ["openrouter:openrouter/free"] });
    const err = (await gw.complete(image).catch((e: unknown) => e)) as ModelGatewayError;
    expect(err.kind).toBe("vision_unavailable");
    expect(err.attempts[0]).toMatchObject({ ok: false, errorKind: "rejected", error: "answered by some-lab/text-only-7b:free, which is not a known vision model" });
    const ok = harness([chat("K7Q-3958", "nvidia/nemotron-3.5-super-vl:free")], { vision: ["openrouter:nvidia/nemotron-3.5-super-vl:free", "openrouter:openrouter/free"] });
    ok.gw["cooldown"].set("openrouter:nvidia/nemotron-3.5-super-vl:free", Date.now() + 3_600_000);
    expect(await ok.gw.complete(image)).toMatchObject({ model: "openrouter:openrouter/free", returnedModel: "nvidia/nemotron-3.5-super-vl:free" });
  });

  it("7b. an upstream shared-pool 429 names the upstream and its reason", async () => {
    const { gw } = harness([json(429, { error: { message: "Provider returned error", code: 429, metadata: { raw: "google/gemma-4-26b-a4b-it:free is temporarily rate-limited upstream.", provider_name: "Google AI Studio" } } }), chat("ok", "google/gemma-4-26b-a4b-it:free")]);
    const res = await gw.complete(image);
    expect(res.attempts[0]!.error).toBe("HTTP 429: Provider returned error (google/gemma-4-26b-a4b-it:free is temporarily rate-limited upstream.) [Google AI Studio]");
  });

  it("8. when every vision model fails, the error says the image could not be analysed and no text model is asked", async () => {
    const { gw, sent } = harness([json(429, { error: { message: "limit" } }), json(402, { error: { message: "credits" } }), json(400, { error: { message: "image input not supported" } })]);
    const err = (await gw.complete(image).catch((e: unknown) => e)) as ModelGatewayError;
    expect(err).toBeInstanceOf(ModelGatewayError);
    expect(err.kind).toBe("vision_unavailable");
    expect(err.message).toMatch(/^The image could not be analysed/);
    expect(err.attempts.map((a) => a.errorKind)).toEqual(["rate_limited", "payment_required", "rejected"]);
    expect(sent.some((s) => s.url.includes("ar.test") || s.body.model === "qwen/qwen4-35b-a3b")).toBe(false);
  });

  it("8b. with no vision routes configured, an image request fails honestly", async () => {
    const { gw, sent } = harness([], { vision: [] });
    await expect(gw.complete(image)).rejects.toMatchObject({ kind: "vision_unavailable", message: "The image could not be analysed: no vision model is configured." });
    expect(sent).toEqual([]);
  });

  it("9. tool calls and structured output requests reach the provider in its own format", async () => {
    const { gw, sent } = harness([
      json(200, { model: "m", choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "list_reminders", arguments: "{}" } }] } }] })
    ], { text: ["openrouter:openrouter/free"] });
    const res = await gw.complete({
      ...text,
      tools: [{ type: "function", function: { name: "list_reminders", description: "d", parameters: { type: "object", properties: {} } } }],
      jsonSchema: { name: "a", schema: { type: "object" } }
    });
    expect(res.message.tool_calls?.[0]?.function.name).toBe("list_reminders");
    expect(sent[0]!.body).toMatchObject({ tool_choice: "auto", response_format: { type: "json_schema" } });
    const responses = ResponsesProvider.toRequestBody("gpt-6.2-sol", image);
    expect(responses.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "What is in this picture?" }, { type: "input_image", image_url: IMAGE }] }]);
  });

  it("10. an upstream error inside a 200 is a failure, not an answer", async () => {
    const upstream = () => json(200, { error: { message: "Provider returned error", code: 502 } });
    const { gw } = harness([upstream(), upstream(), chat("ok", "qwen/qwen4-35b-a3b")], { text: ["openrouter:a", "openrouter:qwen/qwen4-35b-a3b"] });
    const res = await gw.complete(text);
    expect(res.attempts[0]).toMatchObject({ ok: false, errorKind: "unavailable", httpStatus: 502 });
    expect(res.model).toBe("openrouter:qwen/qwen4-35b-a3b");
  });
});
