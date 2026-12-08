/**
 * REAL Claude Haiku 5.5 vision (costs money: a few thousand tokens per image at Haiku 5.5's prices).
 * Skipped unless NEXUS_LIVE_ANTHROPIC=1, ANTHROPIC_API_KEY and NEXUS_LIVE_IMAGES (a folder with notepad.png,
 * error.png and unclear.png: drawn test screens with known content; unclear.png is notepad.png shrunk to 64x40 and
 * scaled back up, so its text exists but can not be read) are set. The image goes to Anthropic only.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ANTHROPIC_MODEL } from "../anthropic-provider.js";
import { createJarvisGateway, type ModelAttempt } from "../gateway.js";
import { analyseScreenshot, inspectImage, type ImageInfo } from "../screenshot.js";

const KEY = process.env.ANTHROPIC_API_KEY ?? "";
const DIR = process.env.NEXUS_LIVE_IMAGES ?? "";
const live = process.env.NEXUS_LIVE_ANTHROPIC === "1" && KEY.length > 0 && DIR.length > 0;
const spent: ModelAttempt[] = [];

type Observation = {
  summary: string;
  active_window: { app: string | null; title: string | null };
  applications: string[];
  important_text: string[];
  dialogs: Array<{ title: string | null; message: string; buttons: string[] }>;
  errors: Array<{ source: string | null; message: string; likely_meaning: string }>;
  seen: string[];
  inferred: string[];
  cannot_determine: string[];
  confidence: "high" | "medium" | "low";
};

async function look(file: string): Promise<{ ok: boolean; result?: { analysedBy: string; observation: Observation }; error?: string }> {
  const buf = readFileSync(join(DIR, file));
  const info = inspectImage(buf) as ImageInfo;
  expect(info).toMatchObject({ format: "png" });
  const hosts: string[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    hosts.push(new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).host);
    return fetch(input, init);
  }) as typeof fetch;
  // the same analyser the API builds: its one vision route is Claude Haiku 5.5
  const vision = createJarvisGateway(
    { JARVIS_MODEL_ROUTES: [], JARVIS_VISION_ROUTES: [{ provider: "anthropic", model: ANTHROPIC_MODEL }], JARVIS_LLM_TIMEOUT_MS: 60_000, OPENROUTER_BASE_URL: "https://x.invalid", OPENROUTER_API_KEY: "",
      AGENTROUTER_BASE_URL: "https://x.invalid", AGENTROUTER_API_KEY: "", GOOGLE_AI_BASE_URL: "https://x.invalid", GOOGLE_AI_API_KEY: "", ANTHROPIC_API_KEY: KEY },
    fetchImpl
  );
  let outcome: { ok: boolean; result?: unknown; error?: string } | undefined;
  const service = { result: async (_d: string, _id: string, o: typeof outcome) => { outcome = o; return {}; } };
  await analyseScreenshot(
    { service: service as never, vision, modelLog: { recordModelCalls: async (_u, _c, _p, a) => { spent.push(...a); } } },
    { deviceId: "d", commandId: "c", userId: "u", conversationId: null },
    { base64: buf.toString("base64"), info, screen: 0 }
  );
  expect(new Set(hosts)).toEqual(new Set(["api.anthropic.com"]));
  return outcome as never;
}

const lower = (o: Observation) => JSON.stringify(o).toLowerCase();

describe.skipIf(!live)("D4 vision LIVE (real Claude Haiku 5.5)", () => {
  it("14, 15, 16: a real request reads a Notepad screen: the app, the window title and the text", async () => {
    const r = await look("notepad.png");
    expect(r.ok, r.error).toBe(true);
    expect(r.result!.analysedBy).toBe("anthropic:claude-haiku-5-5");
    const o = r.result!.observation;
    console.log("[live notepad]", JSON.stringify({ active_window: o.active_window, important_text: o.important_text, confidence: o.confidence }));
    expect(`${o.active_window.app} ${o.active_window.title}`.toLowerCase()).toContain("notepad");
    expect(lower(o)).toContain("groceries.txt");
    expect(lower(o)).toContain("oat milk");
    expect(lower(o)).toContain("eggs");
  }, 90_000);

  it("16, 17: reads an error dialog, its buttons, and interprets the error cautiously", async () => {
    const r = await look("error.png");
    expect(r.ok, r.error).toBe(true);
    const o = r.result!.observation;
    console.log("[live error]", JSON.stringify({ dialogs: o.dialogs, errors: o.errors }));
    expect(o.dialogs.length).toBeGreaterThan(0);
    expect(o.dialogs.flatMap((d) => d.buttons).map((b) => b.toLowerCase())).toEqual(expect.arrayContaining(["retry", "cancel"]));
    expect(o.errors.length).toBeGreaterThan(0);
    expect(lower(o)).toContain("0x80070070");
    expect(o.errors.map((e) => e.likely_meaning).join(" ").toLowerCase()).toMatch(/space|full|disk/);
  }, 90_000);

  it("18: a screen whose text can not be read yields uncertainty, not invented content", async () => {
    const r = await look("unclear.png");
    expect(r.ok, r.error).toBe(true);
    const o = r.result!.observation;
    console.log("[live unclear]", JSON.stringify({ summary: o.summary, applications: o.applications, confidence: o.confidence, cannot_determine: o.cannot_determine }));
    expect(o.confidence).not.toBe("high");
    expect(o.cannot_determine.length).toBeGreaterThan(0);
    // the words are there but unreadable: none of them may appear
    for (const hidden of ["groceries", "oat milk", "eggs", "basmati", "dry cleaning"]) expect(lower(o)).not.toContain(hidden);
  }, 90_000);

  it("reports what this run spent (estimate from published prices)", () => {
    const total = spent.reduce((n, a) => n + (a.costUsd ?? 0), 0);
    const tokens = spent.reduce((n, a) => n + (a.promptTokens ?? 0) + (a.completionTokens ?? 0), 0);
    console.log(`[live] vision calls: ${spent.length}, tokens: ${tokens}, estimated cost: $${total.toFixed(6)}`);
    expect(spent.every((a) => a.model === "anthropic:claude-haiku-5-5" && a.imageInput)).toBe(true);
    expect(total).toBeLessThan(0.05);
  });
});
