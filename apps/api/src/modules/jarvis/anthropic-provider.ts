/**
 * Claude Haiku 5.5 through Anthropic's official Messages API (the official SDK, never a proxy or OpenRouter).
 * Translates the gateway's OpenAI-shaped requests to Messages and back. The gateway owns retries and fallback, so the
 * SDK never retries on its own; tools still run only through the Jobs runner's validation, permissions and queue.
 *
 * Thinking: adaptive (the model's default) with its text omitted, so no reasoning reaches the UI or logs. A thinking
 * block that precedes a tool call is carried on that call (extra_content.anthropic) and sent back unmodified, as the
 * API asks; drop_block makes the API discard it, instead of failing, if anything earlier in the conversation changed.
 */
import Anthropic from "@anthropic-ai/sdk";
import { AttemptFailure, nonEmpty, retryAtFrom, type CompletionRequest, type ModelMessage, type ProviderAdapter, type ProviderAnswer, type ToolCall } from "./gateway.js";

/** The only Anthropic model Jarvis may use (owner's rule); config refuses any other anthropic route. */
export const ANTHROPIC_MODEL = "claude-haiku-5-5";
const BINDING_BETA = "thinking-binding-controls-2026-08-01";
// thinking counts toward max_tokens; this headroom keeps a reply from being cut off by it
const THINKING_HEADROOM = 2048;

type Block = Anthropic.Beta.BetaContentBlockParam;
type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null };

/**
 * Estimated cost in USD from Haiku 5.5's published per-token prices (claude-api skill table, cached 2026-11-03):
 * $0.10 / $0.50 per million input / output tokens for a prompt up to 100K tokens, $0.50 / $2.50 above;
 * cache reads 0.1x input, 5-minute cache writes 1.25x, 1-hour writes 2x. An estimate, not Anthropic's bill.
 */
export function haikuCostUsd(u: Usage): number {
  const read = u.cache_read_input_tokens ?? 0;
  const write5m = u.cache_creation?.ephemeral_5m_input_tokens ?? u.cache_creation_input_tokens ?? 0;
  const write1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  const prompt = u.input_tokens + read + write5m + write1h;
  const [inRate, outRate] = prompt > 100_000 ? [0.5, 2.5] : [0.1, 0.5];
  return (u.input_tokens * inRate + read * inRate * 0.1 + write5m * inRate * 1.25 + write1h * inRate * 2 + u.output_tokens * outRate) / 1_000_000;
}

// Anthropic tool ids allow [A-Za-z0-9_-]; ids from another provider (after a fallback) are mapped the same way both times
const toolId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 128) || "call";

function imageBlock(url: string): Block {
  const data = /^data:(image\/(?:png|jpeg|gif|webp));base64,(.+)$/s.exec(url);
  if (data) return { type: "image", source: { type: "base64", media_type: data[1] as "image/png", data: data[2]! } };
  if (url.startsWith("https://")) return { type: "image", source: { type: "url", url } };
  throw new AttemptFailure("image is neither a base64 data URL (png, jpeg, gif, webp) nor an https URL", false, "rejected");
}

function parseArgs(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {}; // the Jobs runner validates arguments itself; a broken one from another model is shown as empty
  }
}

export function toMessagesRequest(model: string, req: CompletionRequest, effort: "low" | "medium" | "high"): Anthropic.Beta.MessageCreateParamsNonStreaming {
  const system = req.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  const push = (role: "user" | "assistant", blocks: Block[]) => {
    const last = messages.at(-1);
    if (last?.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };
  for (const m of req.messages as ModelMessage[]) {
    if (m.role === "system") continue;
    if (messages.length === 0 && m.role !== "user") continue; // history may start mid-exchange; the API needs a user turn first
    if (m.role === "user") {
      push("user", typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content.map((p) => (p.type === "text" ? { type: "text" as const, text: p.text } : imageBlock(p.image_url.url))));
    } else if (m.role === "assistant") {
      const blocks: Block[] = [];
      for (const t of m.tool_calls?.[0]?.extra_content?.anthropic?.thinking ?? []) blocks.push(t as Block);
      if (m.content?.trim()) blocks.push({ type: "text", text: m.content });
      for (const c of m.tool_calls ?? []) blocks.push({ type: "tool_use", id: toolId(c.id), name: c.function.name, input: parseArgs(c.function.arguments) });
      if (blocks.length) push("assistant", blocks);
    } else {
      push("user", [{ type: "tool_result", tool_use_id: toolId(m.tool_call_id), content: m.content }]);
    }
  }
  if (messages.at(-1)?.role !== "user") throw new AttemptFailure("the conversation must end with a user turn (Haiku 5.5 does not take a prefill)", false, "rejected");
  return {
    model,
    max_tokens: req.maxTokens + THINKING_HEADROOM,
    ...(system ? { system } : {}),
    messages,
    ...(req.tools?.length ? { tools: req.tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters as Anthropic.Beta.BetaTool.InputSchema })) } : {}),
    // no temperature: Haiku 5.5 rejects sampling parameters
    thinking: { type: "adaptive", display: "omitted", block_binding: { prefix_mismatch_behavior: "drop_block" } },
    output_config: { effort: req.effort ?? effort, ...(req.jsonSchema ? { format: { type: "json_schema", schema: req.jsonSchema.schema } } : {}) },
    betas: [BINDING_BETA]
  } as Anthropic.Beta.MessageCreateParamsNonStreaming;
}

export function fromMessage(msg: Anthropic.Beta.BetaMessage): ProviderAnswer {
  if (msg.stop_reason === "refusal") {
    const category = (msg as { stop_details?: { category?: string | null } | null }).stop_details?.category;
    throw new AttemptFailure(`declined by Anthropic's safety classifier${category ? ` (${category})` : ""}`, false, "refused", 200);
  }
  // never a silent downgrade: an answer from any other model does not count
  if (msg.model !== ANTHROPIC_MODEL) throw new AttemptFailure(`answered by ${msg.model}, not ${ANTHROPIC_MODEL}`, false, "rejected", 200);
  const thinking = msg.content.filter((b) => b.type === "thinking" || b.type === "redacted_thinking");
  const calls: ToolCall[] = msg.content
    .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
    .map((b, i) => ({
      id: b.id,
      type: "function" as const,
      function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
      ...(i === 0 && thinking.length ? { extra_content: { anthropic: { thinking } } } : {})
    }));
  const text = msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("");
  const u = msg.usage as unknown as Usage;
  return nonEmpty(
    {
      message: { content: text || null, ...(calls.length ? { tool_calls: calls } : {}) },
      returnedModel: msg.model,
      usage: {
        promptTokens: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        completionTokens: u.output_tokens,
        costUsd: haikuCostUsd(u)
      }
    },
    msg.stop_reason ?? undefined
  );
}

export function failureFromError(err: unknown): AttemptFailure {
  if (err instanceof AttemptFailure) return err;
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new AttemptFailure("timed out", true, "timeout");
  if (err instanceof Anthropic.APIConnectionError) return new AttemptFailure("network error reaching Anthropic", true, "network");
  if (err instanceof Anthropic.APIError && typeof err.status === "number") {
    const s = err.status;
    const type = (err.error as { error?: { type?: string } } | undefined)?.error?.type;
    const text = `HTTP ${s}${type ? ` ${type}` : ""}: ${(err.message ?? "").slice(0, 200)}`;
    if (s === 401 || s === 403) return new AttemptFailure(text, false, "auth", s);
    if (s === 402 || /credit balance/i.test(err.message)) return new AttemptFailure(text, false, "payment_required", s);
    if (s === 429) return new AttemptFailure(text, false, "rate_limited", s, err.headers ? retryAtFrom(err.headers) : undefined);
    if (s >= 500) return new AttemptFailure(text, true, "unavailable", s); // 529 overloaded included
    return new AttemptFailure(text, false, "rejected", s);
  }
  return new AttemptFailure(err instanceof Error ? err.message.slice(0, 300) : "request failed", true, "network");
}

export class AnthropicProvider implements ProviderAdapter {
  private readonly client: Anthropic | null;

  constructor(opts: { apiKey: string; timeoutMs: number; fetchImpl?: typeof fetch; effort?: "low" | "medium" | "high" }) {
    // no key, no client: the SDK's own credential chain (profiles, other env vars) is never used
    this.client = opts.apiKey ? new Anthropic({ apiKey: opts.apiKey, maxRetries: 0, timeout: opts.timeoutMs, ...(opts.fetchImpl ? { fetch: opts.fetchImpl } : {}) }) : null;
    this.effort = opts.effort ?? "medium";
  }

  private readonly effort: "low" | "medium" | "high";

  get configured(): boolean {
    return this.client !== null;
  }

  async once(model: string, req: CompletionRequest): Promise<ProviderAnswer> {
    if (!this.client) throw new AttemptFailure("provider has no API key", false, "no_key");
    try {
      return fromMessage(await this.client.beta.messages.create(toMessagesRequest(model, req, this.effort)));
    } catch (err) {
      throw failureFromError(err);
    }
  }
}
