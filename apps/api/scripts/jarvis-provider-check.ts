/**
 * Live provider verification through the real gateway code. Proves which provider and model answered each request.
 * Usage (keys come from the environment, never from arguments, and are never written out):
 *   AGENTROUTER_API_KEY=... OPENROUTER_API_KEY=... npx tsx scripts/jarvis-provider-check.ts <test-image.png> <report.json>
 * The test image must show: a yellow circle on the left, a red square on the right, the code K7Q-3958 at the bottom.
 * No retries (free models have a daily allowance): about 17 requests per run.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  ChatCompletionsProvider,
  ModelGatewayError,
  ResponsesProvider,
  RoutedGateway,
  type CompletionRequest,
  type ModelAttempt,
  type ModelRoute
} from "../src/modules/jarvis/gateway.js";

const [imagePath, reportPath] = process.argv.slice(2);
if (!imagePath || !reportPath) throw new Error("usage: jarvis-provider-check.ts <image> <report.json>");
const image = `data:image/png;base64,${readFileSync(imagePath).toString("base64")}`;

const providers = {
  agentrouter: new ResponsesProvider({ baseUrl: "https://agentrouter.org/v1", apiKey: process.env.AGENTROUTER_API_KEY ?? "", timeoutMs: 60_000 }),
  openrouter: new ChatCompletionsProvider({ baseUrl: "https://openrouter.ai/api/v1", apiKey: process.env.OPENROUTER_API_KEY ?? "", timeoutMs: 90_000 })
};
const route = (r: string): ModelRoute => ({ provider: r.slice(0, r.indexOf(":")), model: r.slice(r.indexOf(":") + 1) });
const TEXT = ["agentrouter:gpt-6.2-sol", "openrouter:google/gemini-4-hydrogen", "openrouter:qwen/qwen4-35b-a3b"];
const VISION = [
  "openrouter:nvidia/nemotron-3.5-super-vl:free",
  "openrouter:google/gemma-4-26b-a4b-it:free",
  "openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "openrouter:openrouter/free"
];
const gateway = (text: string[], vision: string[] = []) => new RoutedGateway({ routes: text.map(route), visionRoutes: vision.map(route), providers, retries: 0 });

// which model ids OpenRouter lists with image input, to check what openrouter/free picked
const listing = (await (await fetch("https://openrouter.ai/api/v1/models")).json()) as { data: Array<{ id: string; architecture?: { input_modalities?: string[] } }> };
const seesImages = (id?: string) => !!id && listing.data.some((m) => (m.id === id || m.id === `${id}:free` || id.startsWith(`${m.id}-`)) && m.architecture?.input_modalities?.includes("image"));

const imageAsk: CompletionRequest = {
  messages: [
    { role: "user", content: [{ type: "text", text: "Look at the picture. Reply in one line: the code written at the bottom, then the colour and shape on the left, then the colour and shape on the right." }, { type: "image_url", image_url: { url: image } }] }
  ],
  maxTokens: 1500
};
const toolAsk: CompletionRequest = {
  messages: [{ role: "user", content: "Check my open reminders." }],
  tools: [{ type: "function", function: { name: "list_reminders", description: "List the owner's open reminders.", parameters: { type: "object", properties: {}, required: [] } } }],
  maxTokens: 1500
};
const jsonAsk: CompletionRequest = {
  messages: [{ role: "user", content: "How many sides does a square have? Answer in the requested JSON." }],
  jsonSchema: { name: "sides", schema: { type: "object", properties: { shape: { type: "string" }, sides: { type: "integer" } }, required: ["shape", "sides"], additionalProperties: false } },
  maxTokens: 1500
};

/** The image is read only if the answer names its specific details, not just "an image". */
function scoreImage(text: string) {
  const t = text.toLowerCase();
  const checks = {
    code: /k7q[\s-]?3958/.test(t.replace(/[“”"']/g, "")),
    yellowCircle: /yellow/.test(t) && /circle|disc|round/.test(t),
    redSquare: /red/.test(t) && /square|rectangle/.test(t),
    leftRight: t.indexOf("yellow") > -1 && t.indexOf("red") > t.indexOf("yellow")
  };
  return { ...checks, passed: checks.code && checks.yellowCircle && checks.redSquare };
}

type Row = {
  test: string;
  requestedRoute: string;
  answeredRoute: string | null;
  returnedModel: string | null;
  httpStatus: number | null;
  ok: boolean;
  latencyMs: number;
  imageInput: boolean;
  usableOutput: boolean;
  detail: string;
  attempts: Array<Pick<ModelAttempt, "model" | "ok" | "errorKind" | "httpStatus" | "latencyMs" | "returnedModel" | "upstream" | "error">>;
};
const rows: Row[] = [];

async function run(test: string, gw: RoutedGateway, req: CompletionRequest, judge: (content: string, tools: string[]) => { usable: boolean; detail: string }) {
  const requested = (req.messages.some((m) => Array.isArray(m.content)) ? gw["opts"].visionRoutes : gw["opts"].routes)?.map((r: ModelRoute) => `${r.provider}:${r.model}`).join(" > ") ?? "";
  const started = Date.now();
  let row: Row;
  try {
    const res = await gw.complete(req);
    const last = res.attempts.at(-1)!;
    const verdict = judge(res.message.content ?? "", (res.message.tool_calls ?? []).map((c) => c.function.name));
    row = {
      test, requestedRoute: requested, answeredRoute: res.model, returnedModel: res.returnedModel ?? null, httpStatus: last.httpStatus ?? null, ok: true,
      latencyMs: Date.now() - started, imageInput: !!last.imageInput, usableOutput: verdict.usable, detail: verdict.detail, attempts: res.attempts.map(slim)
    };
  } catch (err) {
    const attempts = err instanceof ModelGatewayError ? err.attempts : [];
    row = {
      test, requestedRoute: requested, answeredRoute: null, returnedModel: null, httpStatus: attempts.at(-1)?.httpStatus ?? null, ok: false,
      latencyMs: Date.now() - started, imageInput: false, usableOutput: false, detail: (err as Error).message.slice(0, 400), attempts: attempts.map(slim)
    };
  }
  rows.push(row);
  console.log(`${row.ok && row.usableOutput ? "PASS" : "FAIL"} ${test} -> ${row.answeredRoute ?? "none"} (${row.returnedModel ?? "-"}) ${row.latencyMs} ms | ${row.detail.slice(0, 160)}`);
}
const slim = (a: ModelAttempt) => ({
  model: a.model, ok: a.ok, latencyMs: a.latencyMs,
  ...(a.errorKind ? { errorKind: a.errorKind } : {}), ...(a.httpStatus ? { httpStatus: a.httpStatus } : {}), ...(a.returnedModel ? { returnedModel: a.returnedModel } : {}),
  ...(a.upstream ? { upstream: a.upstream } : {}), ...(a.error ? { error: a.error.slice(0, 200) } : {})
});

const imageJudge = (c: string) => {
  const s = scoreImage(c);
  return { usable: s.passed, detail: `${JSON.stringify(s)} "${c.replace(/\s+/g, " ").slice(0, 200)}"` };
};
const toolJudge = (_c: string, tools: string[]) => ({ usable: tools.includes("list_reminders"), detail: tools.length ? `tool calls: ${tools.join(",")}` : "answered without calling the tool" });
const jsonJudge = (c: string) => {
  try {
    const v = JSON.parse(c.replace(/^```(json)?|```$/g, "").trim()) as { sides?: unknown };
    return { usable: v.sides === 4, detail: `json: ${JSON.stringify(v)}` };
  } catch {
    return { usable: false, detail: `not JSON: "${c.slice(0, 120)}"` };
  }
};

// 1-2: GPT through AgentRouter only (no fallback, so a failure stays an AgentRouter failure)
await run("agentrouter gpt-6.2-sol text", gateway(["agentrouter:gpt-6.2-sol"]), { messages: [{ role: "user", content: "Reply with the single word: ready." }], maxTokens: 64 }, (c) => ({ usable: /ready/i.test(c), detail: c.slice(0, 80) }));
// 3: free text
await run("openrouter/free text", gateway(["openrouter:openrouter/free"]), { messages: [{ role: "user", content: "Reply with the single word: ready." }], maxTokens: 800 }, (c) => ({ usable: /ready/i.test(c), detail: c.slice(0, 80) }));
// 5 + 9: every vision candidate alone: image, tools, structured output
for (const v of VISION) {
  await run(`${v} image`, gateway([], [v]), imageAsk, imageJudge);
  await run(`${v} tools`, gateway([v]), toolAsk, toolJudge);
  await run(`${v} json_schema`, gateway([v]), jsonAsk, jsonJudge);
}
// 4 + 10: the full chains as configured
await run("vision chain image", gateway([], VISION), imageAsk, imageJudge);
await run("text chain (attribution)", gateway(TEXT), { messages: [{ role: "user", content: "Reply with the single word: ready." }], maxTokens: 800 }, (c) => ({ usable: /ready/i.test(c), detail: c.slice(0, 80) }));

for (const r of rows.filter((r) => r.test.startsWith("openrouter:openrouter/free image") || r.test === "vision chain image")) {
  console.log(`  ${r.test}: returned ${r.returnedModel ?? "-"} lists image input: ${seesImages(r.returnedModel ?? undefined)}`);
}
writeFileSync(reportPath, JSON.stringify({ ranAt: new Date().toISOString(), from: process.env.CHECK_FROM ?? "unknown", rows }, null, 2));
