/**
 * The one door every Jarvis model request goes through. The runtime only sees ModelGateway.
 * Routing is an ordered list of provider:model pairs (JARVIS_MODEL_ROUTES); each provider is an adapter
 * for its own wire format, so models and providers change by configuration, not by code.
 *
 * Retrying or falling back re-sends a prompt, never a tool action: a completion has no side effects,
 * and tools run outside the gateway, so a model switch can not replay something that already happened.
 */
import { AnthropicProvider, ANTHROPIC_MODEL } from "./anthropic-provider.js";
import { estimateTokens, nextPacificMidnight, type QuotaLimits, type QuotaPriority, type QuotaStore } from "./quota.js";

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
  /** Gemini's thought signature; Google rejects the next turn if it is not sent back */
  extra_content?: { google?: { thought_signature?: string }; anthropic?: { thinking?: unknown[] } };
}

// Google's documented stand-in for a tool call Gemini did not make (Jarvis's recall step, a fallback model's call)
const PLACEHOLDER_SIGNATURE = "skip_thought_signature_validator";

/** A user turn may carry images (data: or https: URLs); such a request only goes to vision routes. */
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ModelMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface CompletionRequest {
  messages: ModelMessage[];
  tools?: ToolSpec[];
  maxTokens: number;
  /** JSON-schema structured output; models that reject it are skipped like any other refusal. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  temperature?: number;
  /** how hard Claude thinks; low for talk and reading, medium where it plans actions. Other providers ignore it. */
  effort?: "low" | "medium";
  /** background work (skill tests, upkeep) may not use the share of a capped route kept for the owner's own requests */
  priority?: QuotaPriority;
  /** private context ("provider:model" names): only these routes may see the request; none left fails without sending */
  onlyRoutes?: string[];
}

/** Why an attempt failed, so a provider problem is never mistaken for a model answer. */
export type FailureKind =
  | "no_key"
  | "firewall_challenge" // an HTML bot check (e.g. Alibaba Cloud WAF) instead of the API
  | "unauthorized_client" // the provider refuses this client before checking the key
  | "auth"
  | "payment_required"
  | "rate_limited"
  | "unavailable" // 5xx, overloaded, no capacity
  | "rejected" // 4xx: the model can not take this request (images, tools, schema)
  | "timeout"
  | "network"
  | "empty_answer"
  | "bad_response"
  | "quota_cap" // our own cap for the route (Gemini free tier, Haiku) was reached; nothing was sent
  | "refused"; // the provider's safety classifier declined; no other model is asked instead

export interface ModelAttempt {
  /** the route tried, provider:model, e.g. "agentrouter:gpt-6.2-sol" */
  model: string;
  ok: boolean;
  error?: string;
  errorKind?: FailureKind;
  httpStatus?: number;
  /** the model id the provider says answered (openrouter/free resolves to a concrete model) */
  returnedModel?: string;
  /** the upstream host OpenRouter used, when it says */
  upstream?: string;
  imageInput?: boolean;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  /** estimated from the provider's published prices (Anthropic only); never a balance */
  costUsd?: number;
}

export interface CompletionResult {
  /** the route that answered, provider:model; never the route that was merely preferred */
  model: string;
  returnedModel?: string;
  message: { content: string | null; tool_calls?: ToolCall[] };
  attempts: ModelAttempt[];
}

export interface ModelGateway {
  readonly configured: boolean;
  complete(req: CompletionRequest): Promise<CompletionResult>;
}

export class ModelGatewayError extends Error {
  constructor(
    message: string,
    readonly attempts: ModelAttempt[],
    /** vision_unavailable: the request had an image and no vision model read it */
    readonly kind: "no_model" | "vision_unavailable" | "private_unavailable" = "no_model"
  ) {
    super(message);
  }
}

/** One failed try. retryable = worth another try on the same route (rate limit, 5xx, timeout). */
export class AttemptFailure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly kind: FailureKind = retryable ? "unavailable" : "rejected",
    readonly httpStatus?: number,
    /** for rate limits: when the route may be tried again (ms epoch) */
    readonly retryAt?: number
  ) {
    super(message);
  }
}

export interface ProviderAnswer {
  message: { content: string | null; tool_calls?: ToolCall[] };
  usage: { promptTokens?: number; completionTokens?: number; costUsd?: number };
  returnedModel?: string;
  upstream?: string;
}

export interface ProviderAdapter {
  readonly configured: boolean;
  /** throws AttemptFailure */
  once(model: string, req: CompletionRequest): Promise<ProviderAnswer>;
}

export interface ProviderOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

const USER_AGENT = "Nexus-Jarvis/1.0"; // honest identity; never impersonate another client

interface Posted {
  status: number;
  ok: boolean;
  json: Record<string, unknown> | null;
  retryAt?: number;
}

/** When a rate-limited route may be tried again: Retry-After, else OpenRouter's X-RateLimit-Reset, else in a minute. */
export function retryAtFrom(headers: Headers, now = Date.now()): number {
  const after = Number(headers.get("retry-after"));
  if (after > 0) return now + Math.min(after, 86_400) * 1000;
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (reset > now && reset < now + 86_400_000) return reset;
  return now + 60_000;
}

async function post(opts: ProviderOptions, path: string, body: unknown): Promise<Posted> {
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${opts.baseUrl}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json", "User-Agent": USER_AGENT, "X-Title": "Nexus Jarvis" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs)
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new AttemptFailure(errorText(err), true, timedOut ? "timeout" : "network"); // retry once
  }
  const text = await res.text().catch(() => "");
  try {
    return { status: res.status, ok: res.ok, json: JSON.parse(text) as Record<string, unknown>, ...(res.status === 429 ? { retryAt: retryAtFrom(res.headers) } : {}) };
  } catch {
    // a firewall challenge or proxy page instead of the API: a retry from the same address gets the same page
    const html = text.trimStart().startsWith("<");
    const waf = /aliyun_waf/i.test(text) ? "Alibaba Cloud WAF bot challenge" : /cf-chl|challenge-platform|cloudflare/i.test(text) ? "Cloudflare challenge" : "HTML page, likely a firewall challenge";
    throw new AttemptFailure(
      `HTTP ${res.status}: not a JSON API response (${html ? waf : "unreadable body"})`,
      !html && res.status >= 500,
      html ? "firewall_challenge" : "bad_response",
      res.status
    );
  }
}

function failureFrom(posted: Posted): AttemptFailure {
  const { status } = posted;
  // Google's OpenAI-compatible endpoint wraps its error in an array
  const json = (Array.isArray(posted.json) ? posted.json[0] : posted.json) as Record<string, unknown> | undefined;
  const err = (json?.error ?? {}) as { message?: string; type?: string; code?: string | number; metadata?: { raw?: unknown; provider_name?: string } };
  const category = err.type ?? (typeof err.code === "string" ? err.code : undefined) ?? (typeof json?.type === "string" ? json.type : undefined);
  // OpenRouter puts the upstream's own reason in metadata ("temporarily rate-limited upstream", "Google AI Studio")
  const raw = typeof err.metadata?.raw === "string" ? err.metadata.raw : "";
  // Google lists which quota ran out (…PerDay… or …PerMinute…) and how long to wait ("27s")
  const details = Array.isArray((err as { details?: unknown }).details) ? ((err as { details: Array<Record<string, unknown>> }).details) : [];
  const quotaIds = details.flatMap((d) => (Array.isArray(d.violations) ? (d.violations as Array<{ quotaId?: string }>).map((v) => v.quotaId) : [])).filter(Boolean);
  const delay = details.map((d) => (typeof d.retryDelay === "string" ? Number.parseFloat(d.retryDelay) : NaN)).find((n) => Number.isFinite(n));
  const retryAt = delay !== undefined ? Date.now() + delay * 1000 : posted.retryAt;
  const upstream = err.metadata?.provider_name ? ` [${err.metadata.provider_name}]` : "";
  const quota = quotaIds.length ? ` [quota: ${[...new Set(quotaIds)].join(", ")}]` : "";
  const text = `HTTP ${status}${category ? ` ${category}` : ""}: ${(err.message ?? "request failed").slice(0, 200)}${raw ? ` (${raw.slice(0, 160)})` : ""}${upstream}${quota}`.slice(0, 500);
  const kind: FailureKind =
    category === "unauthorized_client_error" ? "unauthorized_client"
    : status === 401 || status === 403 ? "auth"
    : status === 402 ? "payment_required"
    : status === 429 ? "rate_limited"
    : status >= 500 ? "unavailable"
    : "rejected";
  // 429 is not retried on the same route: free models have a daily allowance and a retry only spends it
  return new AttemptFailure(text, status >= 500, kind, status, retryAt);
}

export function nonEmpty(answer: ProviderAnswer, finish: string | undefined): ProviderAnswer {
  // reasoning models can spend the whole token budget thinking and return nothing: that is a failure, not an answer
  if (!answer.message.content?.trim() && !answer.message.tool_calls?.length) {
    throw new AttemptFailure(`empty answer (finish_reason: ${finish ?? "unknown"})`, false, "empty_answer");
  }
  return answer;
}

/** OpenAI Chat Completions wire format (OpenRouter). */
export class ChatCompletionsProvider implements ProviderAdapter {
  constructor(private readonly opts: ProviderOptions & { google?: boolean }) {}

  /** Gemini needs a signature on every earlier tool call; other providers get none of Google's field */
  private messages(messages: ModelMessage[]): ModelMessage[] {
    return messages.map((m) => {
      if (m.role !== "assistant" || !m.tool_calls?.length) return m;
      const tool_calls = m.tool_calls.map(({ extra_content, ...call }) =>
        this.opts.google ? { ...call, extra_content: extra_content?.google?.thought_signature ? extra_content : { google: { thought_signature: PLACEHOLDER_SIGNATURE } } } : call
      );
      return { ...m, tool_calls };
    });
  }

  get configured(): boolean {
    return this.opts.apiKey.length > 0;
  }

  async once(model: string, req: CompletionRequest): Promise<ProviderAnswer> {
    const posted = await post(this.opts, "/chat/completions", {
      model,
      messages: this.messages(req.messages),
      ...(req.tools?.length ? { tools: req.tools, tool_choice: "auto" } : {}),
      ...(req.jsonSchema ? { response_format: { type: "json_schema", json_schema: { ...req.jsonSchema, strict: true } } } : {}),
      max_tokens: req.maxTokens,
      temperature: req.temperature ?? 0.3
    });
    const body = (posted.json ?? {}) as {
      model?: string;
      provider?: string;
      error?: unknown;
      choices?: Array<{ finish_reason?: string; error?: { message?: string; code?: number }; message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const message = body.choices?.[0]?.message;
    if (!posted.ok || body.error) throw failureFrom(posted.ok ? { ...posted, status: Number((body.error as { code?: unknown }).code) || 502 } : posted);
    if (!message) {
      // OpenRouter reports an upstream failure mid-stream as a choice-level error
      const e = body.choices?.[0]?.error;
      throw new AttemptFailure(`HTTP 200 without a message${e?.message ? `: ${e.message}` : ""}`.slice(0, 300), true, "bad_response", 200);
    }
    return nonEmpty(
      {
        message: { content: message.content ?? null, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) },
        ...(body.model ? { returnedModel: body.model } : {}),
        ...(body.provider ? { upstream: body.provider } : {}),
        usage: {
          ...(body.usage?.prompt_tokens !== undefined ? { promptTokens: body.usage.prompt_tokens } : {}),
          ...(body.usage?.completion_tokens !== undefined ? { completionTokens: body.usage.completion_tokens } : {})
        }
      },
      body.choices?.[0]?.finish_reason
    );
  }
}

type ResponsesInputItem =
  | { role: "user" | "assistant"; content: string | Array<{ type: "input_text"; text: string } | { type: "input_image"; image_url: string }> }
  | { type: "function_call"; call_id: string; name: string; arguments: string }
  | { type: "function_call_output"; call_id: string; output: string };

/**
 * OpenAI Responses wire format (AgentRouter). Built from OpenAI's published Responses schema: system turns go to
 * `instructions`, tool calls and results are their own input items, images are input_image parts, tools are flat
 * function objects.
 * shortcut: not verified against a live AgentRouter answer (2026-12-08 its WAF and client check refuse every request
 * before the key is read, docs/JARVIS_PROVIDER_DIAGNOSTICS.md); re-check once AgentRouter accepts this client.
 */
export class ResponsesProvider implements ProviderAdapter {
  constructor(private readonly opts: ProviderOptions) {}

  get configured(): boolean {
    return this.opts.apiKey.length > 0;
  }

  static toRequestBody(model: string, req: CompletionRequest): Record<string, unknown> {
    const instructions = req.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const input: ResponsesInputItem[] = [];
    for (const m of req.messages) {
      if (m.role === "user") {
        input.push({
          role: "user",
          content: typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? { type: "input_text" as const, text: p.text } : { type: "input_image" as const, image_url: p.image_url.url }))
        });
      }
      else if (m.role === "assistant") {
        if (m.content) input.push({ role: "assistant", content: m.content });
        for (const c of m.tool_calls ?? []) input.push({ type: "function_call", call_id: c.id, name: c.function.name, arguments: c.function.arguments });
      } else if (m.role === "tool") input.push({ type: "function_call_output", call_id: m.tool_call_id, output: m.content });
    }
    return {
      model,
      ...(instructions ? { instructions } : {}),
      input,
      ...(req.tools?.length
        ? { tools: req.tools.map((t) => ({ type: "function", name: t.function.name, description: t.function.description, parameters: t.function.parameters })), tool_choice: "auto" }
        : {}),
      ...(req.jsonSchema ? { text: { format: { type: "json_schema", name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: true } } } : {}),
      max_output_tokens: req.maxTokens,
      store: false
    };
  }

  static fromResponseBody(body: Record<string, unknown>): ProviderAnswer & { finish?: string } {
    const output = (body.output ?? []) as Array<{
      type?: string;
      content?: Array<{ type?: string; text?: string }>;
      call_id?: string;
      id?: string;
      name?: string;
      arguments?: string;
    }>;
    const text = output
      .filter((o) => o.type === "message")
      .flatMap((o) => o.content ?? [])
      .filter((c) => c.type === "output_text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("");
    const calls: ToolCall[] = output
      .filter((o) => o.type === "function_call" && o.name)
      .map((o) => ({ id: o.call_id ?? o.id ?? "", type: "function", function: { name: o.name!, arguments: o.arguments ?? "{}" } }));
    const usage = (body.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
    const incomplete = (body.incomplete_details as { reason?: string } | undefined)?.reason;
    return {
      message: { content: text || null, ...(calls.length ? { tool_calls: calls } : {}) },
      usage: {
        ...(usage.input_tokens !== undefined ? { promptTokens: usage.input_tokens } : {}),
        ...(usage.output_tokens !== undefined ? { completionTokens: usage.output_tokens } : {})
      },
      ...(incomplete ? { finish: incomplete } : typeof body.status === "string" ? { finish: body.status } : {})
    };
  }

  async once(model: string, req: CompletionRequest): Promise<ProviderAnswer> {
    const posted = await post(this.opts, "/responses", ResponsesProvider.toRequestBody(model, req));
    if (!posted.ok || !posted.json) throw failureFrom(posted);
    const { finish, ...answer } = ResponsesProvider.fromResponseBody(posted.json);
    const returned = posted.json.model;
    return nonEmpty({ ...answer, ...(typeof returned === "string" ? { returnedModel: returned } : {}) }, finish);
  }
}

export interface ModelRoute {
  provider: string;
  model: string;
}

export interface RoutedGatewayOptions {
  /** text and agent requests */
  routes: ModelRoute[];
  /** requests that carry an image; never mixed with routes, so a text-only model can not claim to have seen one */
  visionRoutes?: ModelRoute[];
  providers: Record<string, ProviderAdapter>;
  /** extra tries on the same route for 5xx, timeouts and network errors (never for 429) */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** routes with a request quota ("google:gemini-4-hydrogen"): reserved in a shared store before every attempt, never retried */
  quota?: { store: QuotaStore; limits: Record<string, QuotaLimits> };
}

export const hasImage = (req: CompletionRequest): boolean =>
  req.messages.some((m) => m.role === "user" && Array.isArray(m.content) && m.content.some((p) => p.type === "image_url"));

export class RoutedGateway implements ModelGateway {
  /** route -> when it may be tried again after a 429 (in memory: a restart forgets it, which costs at most one call) */
  private readonly cooldown = new Map<string, number>();

  constructor(private readonly opts: RoutedGatewayOptions) {}

  get configured(): boolean {
    return this.opts.routes.some((r) => this.opts.providers[r.provider]?.configured);
  }

  /**
   * A dynamic router (openrouter/free) picks its own model. For an image request its answer only counts if the model
   * it picked is one of the configured vision models, so a text-only model can never claim it looked at the picture.
   * shortcut: the known set is the configured vision routes; list more vision models there to widen it.
   */
  private readsImages(routeModel: string, returned: string | undefined): boolean {
    const norm = (m: string) => m.toLowerCase().replace(/:free$/, "");
    if (!returned || norm(returned) === norm(routeModel)) return !!returned || !routeModel.endsWith("/free");
    return (this.opts.visionRoutes ?? []).some((r) => !r.model.endsWith("/free") && norm(returned).startsWith(norm(r.model)));
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const attempts: ModelAttempt[] = [];
    const retries = this.opts.retries ?? 1;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const now = this.opts.now ?? Date.now;
    const image = hasImage(req);
    const all = image ? (this.opts.visionRoutes ?? []) : this.opts.routes;
    const routes = req.onlyRoutes ? all.filter((r) => req.onlyRoutes!.includes(`${r.provider}:${r.model}`)) : all;
    const tag = image ? { imageInput: true } : {};
    routes: for (const route of routes) {
      const name = `${route.provider}:${route.model}`;
      const provider = this.opts.providers[route.provider];
      if (!provider?.configured) {
        attempts.push({ model: name, ok: false, error: provider ? "provider has no API key" : "unknown provider", errorKind: "no_key", latencyMs: 0, ...tag });
        continue;
      }
      const until = this.cooldown.get(name) ?? 0;
      if (until > now()) {
        attempts.push({ model: name, ok: false, error: `skipped: rate limited until ${new Date(until).toISOString()}`, errorKind: "rate_limited", latencyMs: 0, ...tag });
        continue;
      }
      const limits = this.opts.quota?.limits[name];
      // a capped route is never retried: a 503 may still count against the quota, and the next route can answer instead
      for (let tryNo = 0; tryNo <= (limits ? 0 : retries); tryNo++) {
        const started = now();
        let reservation: string | null = null;
        if (limits) {
          const reserved = await this.opts.quota!.store
            .reserve(name, { at: new Date(now()), tokens: estimateTokens(req), priority: req.priority ?? "interactive", limits })
            .catch(() => ({ ok: false as const, reason: "quota store unavailable, so nothing was sent (fail closed)" }));
          if (!reserved.ok) {
            attempts.push({ model: name, ok: false, error: `skipped: ${reserved.reason}`, errorKind: "quota_cap", latencyMs: 0, ...tag });
            break;
          }
          reservation = reserved.id;
        }
        try {
          const { message, usage, returnedModel, upstream } = await provider.once(route.model, req);
          if (image && !this.readsImages(route.model, returnedModel)) {
            throw new AttemptFailure(`answered by ${returnedModel ?? "an unnamed model"}, which is not a known vision model`, false, "rejected", 200);
          }
          attempts.push({ model: name, ok: true, httpStatus: 200, latencyMs: now() - started, ...usage, ...(returnedModel ? { returnedModel } : {}), ...(upstream ? { upstream } : {}), ...tag });
          if (reservation) await this.opts.quota!.store.settle(reservation, "ok").catch(() => undefined);
          return { model: name, ...(returnedModel ? { returnedModel } : {}), message, attempts };
        } catch (err) {
          const failure = err instanceof AttemptFailure ? err : new AttemptFailure(errorText(err), true, "network");
          attempts.push({
            model: name,
            ok: false,
            error: failure.message,
            errorKind: failure.kind,
            ...(failure.httpStatus !== undefined ? { httpStatus: failure.httpStatus } : {}),
            latencyMs: now() - started,
            ...tag
          });
          if (failure.kind === "rate_limited") this.cooldown.set(name, failure.retryAt ?? now() + 60_000);
          if (reservation) {
            await this.opts.quota!.store.settle(reservation, failure.kind).catch(() => undefined);
            if (failure.kind === "rate_limited") {
              // the daily quota is gone until midnight Pacific; a per-minute one for Google's stated delay
              const daily = /PerDay/i.test(failure.message);
              const until = daily ? nextPacificMidnight(new Date(now())) : new Date(failure.retryAt ?? now() + 60_000);
              await this.opts.quota!.store.block(name, until, failure.message.slice(0, 300)).catch(() => undefined);
            }
          }
          // a safety decline is final: asking another model instead would route around it
          if (failure.kind === "refused") break routes;
          if (!failure.retryable) break; // this route refuses the request: go to the next one
          if (tryNo < retries) await sleep(500 * 2 ** tryNo);
        }
      }
    }
    const tried = attempts.map((a) => `${a.model}: ${a.error}`).join("; ");
    if (req.onlyRoutes) {
      // a private request never falls through to the other routes
      throw new ModelGatewayError(
        routes.length ? `The private model did not answer (${tried}); no other model was asked.` : `No private model is configured (${req.onlyRoutes.join(", ")}); nothing was sent.`,
        attempts,
        "private_unavailable"
      );
    }
    if (image) {
      throw new ModelGatewayError(
        routes.length ? `The image could not be analysed: no vision model answered (${tried}).` : "The image could not be analysed: no vision model is configured.",
        attempts,
        "vision_unavailable"
      );
    }
    throw new ModelGatewayError(`No model answered (${tried}).`, attempts);
  }
}

/** The production gateway: each provider with its own key; the OpenRouter key is never handed to AgentRouter or vice versa. */
export function createJarvisGateway(
  config: {
    JARVIS_MODEL_ROUTES: ModelRoute[];
    JARVIS_VISION_ROUTES: ModelRoute[];
    JARVIS_LLM_TIMEOUT_MS: number;
    OPENROUTER_BASE_URL: string;
    OPENROUTER_API_KEY: string;
    AGENTROUTER_BASE_URL: string;
    AGENTROUTER_API_KEY: string;
    GOOGLE_AI_BASE_URL: string;
    GOOGLE_AI_API_KEY: string;
    ANTHROPIC_API_KEY: string;
  },
  fetchImpl?: typeof fetch,
  quota?: RoutedGatewayOptions["quota"]
): RoutedGateway {
  const common = { timeoutMs: config.JARVIS_LLM_TIMEOUT_MS, ...(fetchImpl ? { fetchImpl } : {}) };
  return new RoutedGateway({
    routes: config.JARVIS_MODEL_ROUTES,
    visionRoutes: config.JARVIS_VISION_ROUTES,
    ...(quota ? { quota } : {}),
    providers: {
      openrouter: new ChatCompletionsProvider({ ...common, baseUrl: config.OPENROUTER_BASE_URL, apiKey: config.OPENROUTER_API_KEY }),
      agentrouter: new ResponsesProvider({ ...common, baseUrl: config.AGENTROUTER_BASE_URL, apiKey: config.AGENTROUTER_API_KEY }),
      // the Gemini API's OpenAI-compatible endpoint, with the owner's Google AI Studio key (free tier)
      google: new ChatCompletionsProvider({ ...common, baseUrl: config.GOOGLE_AI_BASE_URL, apiKey: config.GOOGLE_AI_API_KEY, google: true }),
      // Claude Haiku 5.5 through Anthropic's official API and SDK
      anthropic: new AnthropicProvider({ apiKey: config.ANTHROPIC_API_KEY, timeoutMs: config.JARVIS_LLM_TIMEOUT_MS, ...(fetchImpl ? { fetchImpl } : {}) })
    }
  });
}

/**
 * Caps for the capped routes: the Gemini free tier and the paid Haiku route (bounded spend). A capped route reserves a
 * slot in Postgres before each attempt and is never retried, so a failure costs one request, not a burst.
 */
export function quotaFromConfig(
  config: {
    JARVIS_QUOTA_ROUTE: string;
    JARVIS_QUOTA_RPD: number;
    JARVIS_QUOTA_RPM: number;
    JARVIS_QUOTA_TPM: number;
    JARVIS_QUOTA_INTERACTIVE_RESERVE: number;
    JARVIS_ANTHROPIC_RPD: number;
    JARVIS_ANTHROPIC_RPM: number;
    JARVIS_ANTHROPIC_TPM: number;
  },
  store: QuotaStore | undefined
): RoutedGatewayOptions["quota"] {
  if (!store) return undefined;
  const reserve = config.JARVIS_QUOTA_INTERACTIVE_RESERVE;
  return {
    store,
    limits: {
      ...(config.JARVIS_QUOTA_ROUTE
        ? { [config.JARVIS_QUOTA_ROUTE]: { perDay: config.JARVIS_QUOTA_RPD, perMinute: config.JARVIS_QUOTA_RPM, tokensPerMinute: config.JARVIS_QUOTA_TPM, interactiveReserve: reserve } }
        : {}),
      [`anthropic:${ANTHROPIC_MODEL}`]: { perDay: config.JARVIS_ANTHROPIC_RPD, perMinute: config.JARVIS_ANTHROPIC_RPM, tokensPerMinute: config.JARVIS_ANTHROPIC_TPM, interactiveReserve: reserve }
    }
  };
}

/** "agentrouter:gpt-6.2-sol,openrouter:google/gemini-4-hydrogen" -> routes. Model ids may contain ":" (e.g. ":free"). */
export function parseRoutes(spec: string): ModelRoute[] {
  return spec
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf(":");
      if (i <= 0 || i === s.length - 1) throw new Error(`Bad model route "${s}": use provider:model.`);
      return { provider: s.slice(0, i).trim().toLowerCase(), model: s.slice(i + 1).trim() };
    });
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.name === "TimeoutError" ? "timed out" : err.message.slice(0, 300);
  return "request failed";
}
