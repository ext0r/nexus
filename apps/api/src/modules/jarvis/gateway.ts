/**
 * The one door every Jarvis model request goes through. The runtime only sees ModelGateway.
 * Routing is an ordered list of provider:model pairs (JARVIS_MODEL_ROUTES); each provider is an adapter
 * for its own wire format, so models and providers change by configuration, not by code.
 *
 * Retrying or falling back re-sends a prompt, never a tool action: a completion has no side effects,
 * and tools run outside the gateway, so a model switch can not replay something that already happened.
 */

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type ModelMessage =
  | { role: "system" | "user"; content: string }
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
}

export interface ModelAttempt {
  /** provider:model, e.g. "agentrouter:gpt-6.2-sol" */
  model: string;
  ok: boolean;
  error?: string;
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
}

export interface CompletionResult {
  model: string;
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
    readonly attempts: ModelAttempt[]
  ) {
    super(message);
  }
}

/** One failed try. retryable = worth another try on the same route (rate limit, 5xx, timeout). */
export class AttemptFailure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
  }
}

interface ProviderAnswer {
  message: { content: string | null; tool_calls?: ToolCall[] };
  usage: { promptTokens?: number; completionTokens?: number };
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

async function post(opts: ProviderOptions, path: string, body: unknown): Promise<{ status: number; ok: boolean; json: Record<string, unknown> | null }> {
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${opts.baseUrl}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${opts.apiKey}`, "Content-Type": "application/json", "User-Agent": USER_AGENT, "X-Title": "Nexus Jarvis" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs)
    });
  } catch (err) {
    throw new AttemptFailure(errorText(err), true); // network error or timeout
  }
  const text = await res.text().catch(() => "");
  try {
    return { status: res.status, ok: res.ok, json: JSON.parse(text) as Record<string, unknown> };
  } catch {
    // a firewall challenge or proxy page instead of the API: not something a retry fixes
    throw new AttemptFailure(`HTTP ${res.status}: not a JSON API response (${text.trimStart().startsWith("<") ? "HTML page, likely a firewall challenge" : "unreadable body"})`, res.status === 429 || res.status >= 500);
  }
}

function failureFrom(status: number, json: Record<string, unknown> | null): AttemptFailure {
  const err = (json?.error ?? {}) as { message?: string; type?: string; code?: string };
  const category = err.type ?? err.code ?? (typeof json?.type === "string" ? json.type : undefined);
  const text = `HTTP ${status}${category ? ` ${category}` : ""}: ${err.message ?? "request failed"}`;
  return new AttemptFailure(text.slice(0, 300), status === 429 || status >= 500);
}

function nonEmpty(answer: ProviderAnswer, finish: string | undefined): ProviderAnswer {
  // reasoning models can spend the whole token budget thinking and return nothing: that is a failure, not an answer
  if (!answer.message.content?.trim() && !answer.message.tool_calls?.length) {
    throw new AttemptFailure(`empty answer (finish_reason: ${finish ?? "unknown"})`, false);
  }
  return answer;
}

/** OpenAI Chat Completions wire format (OpenRouter). */
export class ChatCompletionsProvider implements ProviderAdapter {
  constructor(private readonly opts: ProviderOptions) {}

  get configured(): boolean {
    return this.opts.apiKey.length > 0;
  }

  async once(model: string, req: CompletionRequest): Promise<ProviderAnswer> {
    const { status, ok, json } = await post(this.opts, "/chat/completions", {
      model,
      messages: req.messages,
      ...(req.tools?.length ? { tools: req.tools, tool_choice: "auto" } : {}),
      ...(req.jsonSchema ? { response_format: { type: "json_schema", json_schema: { ...req.jsonSchema, strict: true } } } : {}),
      max_tokens: req.maxTokens,
      temperature: req.temperature ?? 0.3
    });
    const body = json as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const message = body.choices?.[0]?.message;
    if (!ok || !message) {
      const f = failureFrom(status, json);
      throw ok ? new AttemptFailure("HTTP 200 without a message", true) : f;
    }
    return nonEmpty(
      {
        message: { content: message.content ?? null, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) },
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
  | { role: "user" | "assistant"; content: string }
  | { type: "function_call"; call_id: string; name: string; arguments: string }
  | { type: "function_call_output"; call_id: string; output: string };

/**
 * OpenAI Responses wire format (AgentRouter). Built from OpenAI's published Responses schema: system turns go to
 * `instructions`, tool calls and results are their own input items, tools are flat function objects.
 * shortcut: not verified against a live AgentRouter answer (it refuses non-CLI clients); re-check once it accepts us.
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
      if (m.role === "user") input.push({ role: "user", content: m.content });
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
    const { status, ok, json } = await post(this.opts, "/responses", ResponsesProvider.toRequestBody(model, req));
    if (!ok || !json) throw failureFrom(status, json);
    const { finish, ...answer } = ResponsesProvider.fromResponseBody(json);
    return nonEmpty(answer, finish);
  }
}

export interface ModelRoute {
  provider: string;
  model: string;
}

export interface RoutedGatewayOptions {
  routes: ModelRoute[];
  providers: Record<string, ProviderAdapter>;
  /** extra tries on the same route for rate limits, 5xx and timeouts */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class RoutedGateway implements ModelGateway {
  constructor(private readonly opts: RoutedGatewayOptions) {}

  get configured(): boolean {
    return this.opts.routes.some((r) => this.opts.providers[r.provider]?.configured);
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const attempts: ModelAttempt[] = [];
    const retries = this.opts.retries ?? 1;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (const route of this.opts.routes) {
      const name = `${route.provider}:${route.model}`;
      const provider = this.opts.providers[route.provider];
      if (!provider?.configured) {
        attempts.push({ model: name, ok: false, error: provider ? "provider has no API key" : "unknown provider", latencyMs: 0 });
        continue;
      }
      for (let tryNo = 0; tryNo <= retries; tryNo++) {
        const started = Date.now();
        try {
          const { message, usage } = await provider.once(route.model, req);
          attempts.push({ model: name, ok: true, latencyMs: Date.now() - started, ...usage });
          return { model: name, message, attempts };
        } catch (err) {
          const failure = err instanceof AttemptFailure ? err : new AttemptFailure(errorText(err), true);
          attempts.push({ model: name, ok: false, error: failure.message, latencyMs: Date.now() - started });
          if (!failure.retryable) break; // this route refuses the request: go to the next one
          if (tryNo < retries) await sleep(500 * 2 ** tryNo);
        }
      }
    }
    throw new ModelGatewayError(`No model answered (${attempts.map((a) => `${a.model}: ${a.error}`).join("; ")}).`, attempts);
  }
}

/** The production gateway: each provider with its own key; the OpenRouter key is never handed to AgentRouter or vice versa. */
export function createJarvisGateway(
  config: {
    JARVIS_MODEL_ROUTES: ModelRoute[];
    JARVIS_LLM_TIMEOUT_MS: number;
    OPENROUTER_BASE_URL: string;
    OPENROUTER_API_KEY: string;
    AGENTROUTER_BASE_URL: string;
    AGENTROUTER_API_KEY: string;
  },
  fetchImpl?: typeof fetch
): RoutedGateway {
  const common = { timeoutMs: config.JARVIS_LLM_TIMEOUT_MS, ...(fetchImpl ? { fetchImpl } : {}) };
  return new RoutedGateway({
    routes: config.JARVIS_MODEL_ROUTES,
    providers: {
      openrouter: new ChatCompletionsProvider({ ...common, baseUrl: config.OPENROUTER_BASE_URL, apiKey: config.OPENROUTER_API_KEY }),
      agentrouter: new ResponsesProvider({ ...common, baseUrl: config.AGENTROUTER_BASE_URL, apiKey: config.AGENTROUTER_API_KEY })
    }
  });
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
