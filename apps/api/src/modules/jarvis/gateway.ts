/**
 * The one door every Jarvis model request goes through. Provider-neutral: the runtime only sees
 * ModelGateway, so swapping OpenRouter for another OpenAI-compatible endpoint is a config change.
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

export interface OpenAICompatibleOptions {
  baseUrl: string;
  apiKey: string;
  models: string[];
  timeoutMs: number;
  /** extra tries on the same model for rate limits, 5xx and timeouts */
  retries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

class AttemptFailure extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
  }
}

export class OpenAICompatibleGateway implements ModelGateway {
  constructor(private readonly opts: OpenAICompatibleOptions) {}

  get configured(): boolean {
    return this.opts.apiKey.length > 0 && this.opts.models.length > 0;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const attempts: ModelAttempt[] = [];
    const retries = this.opts.retries ?? 1;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (const model of this.opts.models) {
      for (let tryNo = 0; tryNo <= retries; tryNo++) {
        const started = Date.now();
        try {
          const { message, usage } = await this.once(model, req);
          attempts.push({ model, ok: true, latencyMs: Date.now() - started, ...usage });
          return { model, message, attempts };
        } catch (err) {
          const failure = err instanceof AttemptFailure ? err : new AttemptFailure(errorText(err), true);
          attempts.push({ model, ok: false, error: failure.message, latencyMs: Date.now() - started });
          if (!failure.retryable) break; // this model refuses the request: go to the next one
          if (tryNo < retries) await sleep(500 * 2 ** tryNo);
        }
      }
    }
    throw new ModelGatewayError(
      `No model answered (${attempts.map((a) => `${a.model}: ${a.error}`).join("; ")}).`,
      attempts
    );
  }

  private async once(model: string, req: CompletionRequest) {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await fetchImpl(`${this.opts.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.opts.apiKey}`, "Content-Type": "application/json", "X-Title": "Nexus Jarvis" },
        body: JSON.stringify({
          model,
          messages: req.messages,
          ...(req.tools?.length ? { tools: req.tools, tool_choice: "auto" } : {}),
          ...(req.jsonSchema ? { response_format: { type: "json_schema", json_schema: { ...req.jsonSchema, strict: true } } } : {}),
          max_tokens: req.maxTokens,
          temperature: req.temperature ?? 0.3
        }),
        signal: AbortSignal.timeout(this.opts.timeoutMs)
      });
    } catch (err) {
      throw new AttemptFailure(errorText(err), true); // network error or timeout
    }
    const body = (await res.json().catch(() => ({}))) as {
      choices?: Array<{ finish_reason?: string; message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string };
    };
    const message = body.choices?.[0]?.message;
    if (!res.ok || !message) {
      const text = body.error?.message ?? `HTTP ${res.status}`;
      throw new AttemptFailure(text.slice(0, 300), res.status === 429 || res.status >= 500 || res.ok);
    }
    // reasoning models can spend the whole token budget thinking and return nothing: that is a failure, not an answer
    if (!message.content?.trim() && !message.tool_calls?.length) {
      throw new AttemptFailure(`empty answer (finish_reason: ${body.choices?.[0]?.finish_reason ?? "unknown"})`, false);
    }
    return {
      message: { content: message.content ?? null, ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) },
      usage: {
        ...(body.usage?.prompt_tokens !== undefined ? { promptTokens: body.usage.prompt_tokens } : {}),
        ...(body.usage?.completion_tokens !== undefined ? { completionTokens: body.usage.completion_tokens } : {})
      }
    };
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.name === "TimeoutError" ? "timed out" : err.message.slice(0, 300);
  return "request failed";
}
