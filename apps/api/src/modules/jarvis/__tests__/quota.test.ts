import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../config/env.js";
import { InMemoryQuotaStore } from "../../../test/in-memory-jarvis-quota.js";
import { createJarvisGateway, parseRoutes, type CompletionRequest } from "../gateway.js";
import { nextPacificMidnight, pacificDay, type QuotaLimits } from "../quota.js";

const HYDROGEN = "google:gemini-4-hydrogen";
const limits: QuotaLimits = { perDay: 15, perMinute: 1000, tokensPerMinute: 10_000_000, interactiveReserve: 0.2 };
const ok = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const googleError = (status: number, quotaId: string, retryDelay?: string) =>
  new Response(
    JSON.stringify([{ error: { code: status, message: status === 429 ? "You exceeded your current quota" : "high demand", status: "X", details: [{ "@type": "QuotaFailure", violations: [{ quotaId }] }, ...(retryDelay ? [{ "@type": "RetryInfo", retryDelay }] : [])] } }]),
    { status }
  );

function setup(googleReplies: () => Response, lim: QuotaLimits = limits) {
  const store = new InMemoryQuotaStore();
  const sent: string[] = [];
  let clock = Date.parse("2026-12-08T20:00:00Z"); // 12:00 PST
  const fetchImpl = (async (url: string) => {
    const google = url.includes("gg.test");
    sent.push(google ? "google" : "openrouter");
    return google ? googleReplies() : ok("Qwen here.");
  }) as unknown as typeof fetch;
  const gw = createJarvisGateway(
    {
      JARVIS_MODEL_ROUTES: parseRoutes(`${HYDROGEN},openrouter:qwen/qwen4-35b-a3b`), JARVIS_VISION_ROUTES: [], JARVIS_LLM_TIMEOUT_MS: 1000,
      OPENROUTER_BASE_URL: "https://or.test/v1", OPENROUTER_API_KEY: "or", AGENTROUTER_BASE_URL: "https://ar.test/v1", AGENTROUTER_API_KEY: "",
      GOOGLE_AI_BASE_URL: "https://gg.test", GOOGLE_AI_API_KEY: "gg", ANTHROPIC_API_KEY: ""
    },
    fetchImpl,
    { store, limits: { [HYDROGEN]: lim } }
  );
  (gw as unknown as { opts: { now: () => number; sleep: () => Promise<void> } }).opts.now = () => clock;
  (gw as unknown as { opts: { sleep: () => Promise<void> } }).opts.sleep = async () => {};
  return { gw, store, sent, advance: (ms: number) => (clock += ms), at: () => new Date(clock) };
}
const ask = (priority?: "background"): CompletionRequest => ({ messages: [{ role: "user", content: "hi" }], maxTokens: 50, ...(priority ? { priority } : {}) });

describe("Gemini quota", () => {
  it("stops at the daily cap, falls back to the next provider and says so", async () => {
    const t = setup(() => ok("Hydrogen here."));
    for (let i = 0; i < 15; i++) expect((await t.gw.complete(ask())).model).toBe(HYDROGEN);
    const over = await t.gw.complete(ask());
    expect(over.model).toBe("openrouter:qwen/qwen4-35b-a3b");
    expect(over.attempts[0]).toMatchObject({ model: HYDROGEN, ok: false, errorKind: "quota_cap", latencyMs: 0, error: expect.stringContaining("daily cap of 15 reached") });
    expect(t.sent.filter((s) => s === "google")).toHaveLength(15); // nothing sent past the cap
    t.advance(12 * 3_600_000); // 00:00 PST next day
    expect((await t.gw.complete(ask())).model).toBe(HYDROGEN);
  });

  it("keeps 20% for the owner's own requests: background work stops at 12 of 15", async () => {
    const t = setup(() => ok("Hydrogen here."));
    for (let i = 0; i < 12; i++) expect((await t.gw.complete(ask("background"))).model).toBe(HYDROGEN);
    const bg = await t.gw.complete(ask("background"));
    expect(bg.attempts[0]!.error).toContain("kept for interactive requests");
    for (let i = 0; i < 3; i++) expect((await t.gw.complete(ask())).model).toBe(HYDROGEN);
    expect((await t.gw.complete(ask())).attempts[0]!.errorKind).toBe("quota_cap");
  });

  it("never retries Hydrogen: a 503 costs one counted attempt and the next provider answers", async () => {
    const t = setup(() => googleError(503, ""));
    const r = await t.gw.complete(ask());
    expect(t.sent).toEqual(["google", "openrouter"]);
    expect(t.store.events).toMatchObject([{ route: HYDROGEN, outcome: "unavailable" }]);
    expect(r.attempts.map((a) => [a.model, a.ok, a.errorKind])).toEqual([[HYDROGEN, false, "unavailable"], ["openrouter:qwen/qwen4-35b-a3b", true, undefined]]);
  });

  it("Google's per-day 429 blocks Hydrogen until midnight Pacific for every process; a per-minute one for Google's delay", async () => {
    const t = setup(() => googleError(429, "GenerateRequestsPerDayPerProjectPerModel-FreeTier"));
    const first = await t.gw.complete(ask());
    expect(first.attempts[0]).toMatchObject({ errorKind: "rate_limited", error: expect.stringContaining("PerDay") });
    expect(t.store.blocks.get(HYDROGEN)!.toISOString()).toBe("2026-12-09T08:00:00.000Z");
    const shared = setup(() => ok("never")); // another process with the same store
    (shared as { store: InMemoryQuotaStore }).store.blocks = t.store.blocks;
    // the other process has no cooldown of its own: only the shared block stops it
    expect((await shared.gw.complete(ask())).attempts[0]!.error).toContain("blocked by the provider until 2026-12-09T08:00");
    expect(t.sent.filter((s) => s === "google")).toHaveLength(1);
    expect(shared.sent.filter((s) => s === "google")).toHaveLength(0);

    const m = setup(() => googleError(429, "GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "27s"));
    await m.gw.complete(ask());
    const until = m.store.blocks.get(HYDROGEN)!.getTime();
    expect(until - Date.now()).toBeGreaterThan(20_000);
    expect(until - Date.now()).toBeLessThan(30_000);
  });

  it("applies the per-minute and tokens-per-minute caps", async () => {
    const t = setup(() => ok("h"), { ...limits, perMinute: 2, tokensPerMinute: 1_000_000 });
    await t.gw.complete(ask());
    await t.gw.complete(ask());
    expect((await t.gw.complete(ask())).attempts[0]!.error).toContain("per-minute cap of 2");
    t.advance(61_000);
    expect((await t.gw.complete(ask())).model).toBe(HYDROGEN);
    const big = setup(() => ok("h"), { ...limits, tokensPerMinute: 100 });
    const r = await big.gw.complete({ messages: [{ role: "user", content: "x".repeat(2000) }], maxTokens: 10 });
    expect(r.attempts[0]!.error).toContain("input-tokens-per-minute");
  });

  it("fails closed: with the quota store down nothing is sent to Hydrogen", async () => {
    const t = setup(() => ok("h"));
    t.store.down = true;
    const r = await t.gw.complete(ask());
    expect(t.sent).toEqual(["openrouter"]);
    expect(r.attempts[0]!.error).toContain("fail closed");
  });

  it("counts days in Pacific time, across both DST changes", () => {
    expect(pacificDay(new Date("2026-12-09T07:59:59Z"))).toBe("2026-12-08");
    expect(pacificDay(new Date("2026-12-09T08:00:00Z"))).toBe("2026-12-09");
    expect(nextPacificMidnight(new Date("2026-12-08T20:00:00Z")).toISOString()).toBe("2026-12-09T08:00:00.000Z");
    expect(nextPacificMidnight(new Date("2026-03-08T12:00:00Z")).toISOString()).toBe("2026-03-09T07:00:00.000Z"); // PDT starts
    expect(nextPacificMidnight(new Date("2026-11-01T12:00:00Z")).toISOString()).toBe("2026-11-02T08:00:00.000Z"); // PST again
    expect(nextPacificMidnight(new Date("2026-07-01T06:59:00Z")).toISOString()).toBe("2026-07-01T07:00:00.000Z");
  });

  it("has a provisional 15/day default and a switch that keeps everything away from Google's free tier", () => {
    const base = {
      NODE_ENV: "test", DATABASE_URL: "postgresql://x", REDIS_URL: "redis://x", JWT_ACCESS_SECRET: "a".repeat(40), JWT_REFRESH_SECRET: "b".repeat(40),
      NEXUS_ENCRYPTION_KEY: "0".repeat(64), API_PUBLIC_URL: "https://nexus.example.com"
    };
    expect(loadConfig(base)).toMatchObject({ JARVIS_QUOTA_ROUTE: HYDROGEN, JARVIS_QUOTA_RPD: 15, JARVIS_QUOTA_INTERACTIVE_RESERVE: 0.2 });
    const off = loadConfig({ ...base, JARVIS_GOOGLE_FREE_TIER: "false" });
    expect([...off.JARVIS_MODEL_ROUTES, ...off.JARVIS_VISION_ROUTES].some((r) => r.provider === "google")).toBe(false);
  });
});
