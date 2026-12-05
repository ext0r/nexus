import { describe, expect, it, vi } from "vitest";
import { createThreadSummarizer, summaryInput, tidySummary } from "../summary.js";

const msg = (body: string) => ({ fromAddr: "Ana <ana@example.com>", receivedAt: new Date("2026-12-04T10:00:00Z"), bodyText: body });

describe("thread summary", () => {
  it("is off without an API key", () => {
    expect(createThreadSummarizer({ OPENROUTER_API_KEY: "", OPENROUTER_MODELS: ["m"] })).toBeUndefined();
  });

  it("sends only the newest six messages, bodies cut, with no tools", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "**Ana** asks for\n- the invoice" } }] })));
    const summarize = createThreadSummarizer({ OPENROUTER_API_KEY: "k", OPENROUTER_MODELS: ["m"] }, fetchImpl as unknown as typeof fetch)!;
    const messages = Array.from({ length: 8 }, (_, i) => msg(`body ${i} ` + "x".repeat(3000)));
    expect(await summarize("Invoice", messages)).toBe("Ana asks for the invoice");
    const sent = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(sent.tools).toBeUndefined();
    const input = JSON.parse(sent.messages[1].content);
    expect(input.messages).toHaveLength(6);
    expect(input.messages[0].body.startsWith("body 2")).toBe(true);
    expect(input.messages[0].body.length).toBe(2000);
  });

  it("returns null when the model fails", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 500 }));
    const summarize = createThreadSummarizer({ OPENROUTER_API_KEY: "k", OPENROUTER_MODELS: ["m"] }, fetchImpl as unknown as typeof fetch)!;
    expect(await summarize("x", [msg("hi")])).toBeNull();
  });

  it("flattens markdown to one paragraph", () => {
    expect(tidySummary("# Title\n\n* one\n* two")).toBe("Title one two");
    expect(summaryInput("s", [msg("b")])).toContain("2026-12-04T10:00:00.000Z");
  });
});
