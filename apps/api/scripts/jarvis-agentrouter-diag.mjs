// AgentRouter diagnostics (docs/JARVIS_PROVIDER_DIAGNOSTICS.md). Usage: node jarvis-agentrouter-diag.mjs <keyfile|->
// Reads the key from a file ("# Agent Router" header or AGENTROUTER_API_KEY=) and never prints it. Honest probes only.
import { readFileSync } from "node:fs";
import { lookup } from "node:dns/promises";

const src = process.argv[2] === "-" ? readFileSync(0, "utf8") : readFileSync(process.argv[2], "utf8");
const lines = src.split(/\r?\n/);
const key = (lines[lines.findIndex((l) => l.startsWith("# Agent Router")) + 1] ?? lines.find((l) => l.startsWith("AGENTROUTER_API_KEY="))?.split("=")[1] ?? "").trim();
const redact = (s) => (key ? s.split(key).join("<KEY>") : s);
console.log("key present:", key.length > 0, "length:", key.length, "prefix:", key.slice(0, 3));

const host = "agentrouter.org";
console.log("dns:", JSON.stringify(await lookup(host, { all: true })));

const body = { model: "gpt-6.2-sol", instructions: "Answer in one word.", input: [{ role: "user", content: "Say ok." }], max_output_tokens: 32, store: false };
const KEEP = /^(server|via|content-type|content-length|location|cf-ray|x-request-id|x-powered-by|eagleid|x-ca-|x-tengine|x-swift|x-cache|x-amz|x-ratelimit|retry-after|www-authenticate|x-oneapi|x-new-api|strict-transport)/i;

async function probe(label, url, init) {
  const t = Date.now();
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30000), ...init });
    const text = await res.text();
    const headers = Object.fromEntries([...res.headers].filter(([k]) => KEEP.test(k)));
    const cookies = res.headers.getSetCookie?.().map((c) => c.split("=")[0]) ?? [];
    console.log(`\n## ${label}\nstatus ${res.status} in ${Date.now() - t} ms\nheaders ${JSON.stringify(headers)}\nset-cookie names ${JSON.stringify(cookies)}`);
    console.log("body:", redact(text.replace(/\s+/g, " ").slice(0, 400)));
    const title = text.match(/<title>([^<]*)/i)?.[1];
    if (title) console.log("html title:", title);
  } catch (e) {
    console.log(`\n## ${label}\nerror ${e.name}: ${e.message} ${e.cause?.code ?? ""}`);
  }
}

const ua = { "User-Agent": "Nexus-Jarvis/1.0" };
const json = { "Content-Type": "application/json" };
await probe("A. gateway request (real key, Nexus UA)", `https://${host}/v1/responses`, { method: "POST", headers: { ...ua, ...json, Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
await probe("B. same, no Authorization", `https://${host}/v1/responses`, { method: "POST", headers: { ...ua, ...json }, body: JSON.stringify(body) });
await probe("C. same, fake key", `https://${host}/v1/responses`, { method: "POST", headers: { ...ua, ...json, Authorization: "Bearer sk-invalid000000000000" }, body: JSON.stringify(body) });
await probe("D. GET /v1/models (real key)", `https://${host}/v1/models`, { headers: { ...ua, Authorization: `Bearer ${key}` } });
await probe("E. chat/completions (real key)", `https://${host}/v1/chat/completions`, { method: "POST", headers: { ...ua, ...json, Authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "gpt-6.2-sol", messages: [{ role: "user", content: "Say ok." }], max_tokens: 16 }) });
await probe("F. GET / (site root)", `https://${host}/`, { headers: ua });
