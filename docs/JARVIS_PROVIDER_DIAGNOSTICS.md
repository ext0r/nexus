# Jarvis provider diagnostics

Evidence for model routing, collected on 2026-12-08. No API key, header value or request body with a secret is recorded here.

## AgentRouter (GPT-6.2-sol)

**Configuration.** Route `agentrouter:gpt-6.2-sol` through `ResponsesProvider` (`modules/jarvis/gateway.ts`). It sends `POST https://agentrouter.org/v1/responses` with `Authorization: Bearer <AGENTROUTER_API_KEY>`, `User-Agent: Nexus-Jarvis/1.0`, and a Responses body (`model`, `instructions`, `input`, `max_output_tokens`, `store: false`). The key comes from the owner's key file: 51 characters, prefix `sk-`. The production `.env` has no `AGENTROUTER_API_KEY` yet. GPT is never routed through OpenRouter; `loadConfig` refuses that at startup.

**Probes.** Run with `apps/api/scripts/jarvis-agentrouter-diag.mjs` from the owner's PC and from the VPS. Each probe is our gateway request plus controls: no key, a fake key, `GET /v1/models`, `/v1/chat/completions`, and the site root.

| | Owner's PC (home connection) | VPS (AWS, AS16509) |
|---|---|---|
| DNS | `agentrouter.org` → 8.214.160.125, 8.214.161.192 (Alibaba Cloud) | same |
| TLS | verifies; HTTP/1.1 | verifies |
| Proxy / redirects | none / none | none / none |
| `POST /v1/responses`, real key | **401** JSON `unauthorized_client_error`: "unauthorized client detected, contact support" | **200** HTML, 16 KB, `<meta name="aliyun_waf_aa">` JavaScript challenge |
| same, no `Authorization` | 401, identical body | 200, identical WAF page |
| same, fake key | 401, identical body | 200, identical WAF page |
| `GET /v1/models`, `/v1/chat/completions` | 401, identical body | 200, WAF page |
| `GET /` (site root) | 200, "Agent Router" console page | 200, WAF page |
| Headers | `x-oneapi-request-id`, cookie `acw_tc` | cookie `acw_tc`, `x-oneapi-request-id` on HEAD |

**Cause.** There are two separate layers, and both are provider-side.

1. **Alibaba Cloud WAF bot management** sits in front of agentrouter.org. That is what the `acw_tc` cookie and the `aliyun_waf_aa/bb` page markers show. It serves a JavaScript challenge to the VPS address on every path, including the public home page. Neither our code nor the VPS network causes it: it happens with no key at all, curl from the host gets the same page, and DNS and TLS are the same as from the PC. Only a browser that runs the script can pass it. We do not try to, because that would mean evading a firewall.
2. **AgentRouter's gateway** (one-api/new-api; `x-oneapi-request-id`) answers every request that gets past the WAF with `401 unauthorized_client_error`. Real, fake and missing keys get the same body, and it comes back before any key check. So the refusal is about the client, not the key. **Whether our key is valid is still unknown**, because no request has reached key validation.

**Request format.** The body follows OpenAI's published Responses schema, and unit tests cover the mapping (text, images, tools, tool results, `json_schema`). Compatibility with AgentRouter's own Responses implementation **can not be verified** until AgentRouter accepts the client.

**What to ask AgentRouter support** (their Discord, linked in the 401 body):
- Is a server-side integration from a fixed address allowed to call `/v1/responses` with an account key? If so, what does it need to send to be recognised as an authorised client: an allowlisted IP, a header or a token?
- Their WAF serves a JavaScript challenge to the VPS address (AWS). Can they allowlist that address?
- Give them two request ids: `2026120902200987168893696jgwgR2qZeaU` (the PC getting a 401) and `2026120902203455608396096jgwY5b6zGoH` (the VPS getting the WAF page).

**Behaviour in Nexus until then.** Every AgentRouter attempt is logged as an AgentRouter failure: `errorKind` is `firewall_challenge` from the VPS, or `unauthorized_client` from elsewhere. It is not retried. The request falls back to the next text route, and the answer is credited to the route that actually answered (for example `openrouter:qwen/qwen4-35b-a3b`), never to GPT.

## Free vision models (OpenRouter)

The listing (`/api/v1/models`, 2026-12-08) shows all four candidates at $0 with image input. Their listed parameters:

| Model | Input | `tools` | `structured_outputs` | `response_format` |
|---|---|---|---|---|
| `nvidia/nemotron-3.5-super-vl:free` | text, image, video | yes | yes | yes |
| `google/gemma-4-26b-a4b-it:free` | image, text, video | yes | no | yes |
| `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | text, audio, image, video | yes | no | no |
| `openrouter/free` (router) | text, image | yes | yes | yes |

The current text fallback `qwen/qwen4-35b-a3b` is **not** free ($0.06 / $0.36 per million tokens). It answers while the account still has a small balance. `google/gemini-4-hydrogen` is paid and fails with 402.

**Live tests.** `apps/api/scripts/jarvis-provider-check.ts` drives the real gateway code with no retries. The test image is 640×360: a yellow circle on the left, a red square on the right, and the code `K7Q-3958`. An image test passes only if the answer reads the code and names both coloured shapes. Tool test: the model must call `list_reminders`. Structured output: `json_schema`, and the answer must parse with `sides: 4`.

### dev PC (2026-12-08T18:25:01.021Z)

| Test | Answered by (route) | Model returned | HTTP | Result | Latency | Image read | Detail |
|---|---|---|---|---|---|---|---|
| agentrouter gpt-6.2-sol text | none | - | 401 | fail unauthorized_client | 1343 ms | n/a | HTTP 401 unauthorized_client_error: unauthorized client detected, contact support for assistance at https://di |
| openrouter/free text | openrouter:openrouter/free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 845 ms | n/a | ready |
| openrouter:nvidia/nemotron-3.5-super-vl:free image | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 1754 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958, yellow circle, red square |
| openrouter:nvidia/nemotron-3.5-super-vl:free tools | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 804 ms | n/a | tool calls: list_reminders |
| openrouter:nvidia/nemotron-3.5-super-vl:free json_schema | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 1627 ms | n/a | json: {shape:square,sides:4} |
| openrouter:google/gemma-4-26b-a4b-it:free image | none | - | 429 | fail rate_limited | 179 ms | no | HTTP 429: Provider returned error |
| openrouter:google/gemma-4-26b-a4b-it:free tools | none | - | 429 | fail rate_limited | 286 ms | n/a | HTTP 429: Provider returned error |
| openrouter:google/gemma-4-26b-a4b-it:free json_schema | none | - | 429 | fail rate_limited | 160 ms | n/a | HTTP 429: Provider returned error |
| openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free image | openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 4137 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958 yellow circle red square |
| openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free tools | openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 1255 ms | n/a | tool calls: list_reminders |
| openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free json_schema | openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 2036 ms | n/a | json: {shape:square,sides:4} |
| openrouter:openrouter/free image | openrouter:openrouter/free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 1363 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958, yellow circle, red square |
| openrouter:openrouter/free tools | openrouter:openrouter/free | recursive/flint-v1.1:free | 200 | pass | 3580 ms | n/a | tool calls: list_reminders |
| openrouter:openrouter/free json_schema | openrouter:openrouter/free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 1364 ms | n/a | json: {shape:square,sides:4} |
| vision chain image | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 8737 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958, yellow circle, red square |
| text chain (attribution) | openrouter:qwen/qwen4-35b-a3b | qwen/qwen4-35b-a3b | 200 | pass | 1703 ms | n/a | ready |

### VPS (2026-12-08T18:25:59.078Z)

| Test | Answered by (route) | Model returned | HTTP | Result | Latency | Image read | Detail |
|---|---|---|---|---|---|---|---|
| agentrouter gpt-6.2-sol text | none | - | 200 | fail firewall_challenge | 1250 ms | n/a | HTTP 200: not a JSON API response (Alibaba Cloud WAF bot challenge) |
| openrouter/free text | openrouter:openrouter/free | recursive/flint-v1.1:free | 200 | pass | 4570 ms | n/a | ready |
| openrouter:nvidia/nemotron-3.5-super-vl:free image | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 1770 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958, yellow circle, red square |
| openrouter:nvidia/nemotron-3.5-super-vl:free tools | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 5868 ms | n/a | tool calls: list_reminders |
| openrouter:nvidia/nemotron-3.5-super-vl:free json_schema | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 2106 ms | n/a | json: {shape:square,sides:4} |
| openrouter:google/gemma-4-26b-a4b-it:free image | none | - | 429 | fail rate_limited | 138 ms | no | HTTP 429: Provider returned error |
| openrouter:google/gemma-4-26b-a4b-it:free tools | none | - | 429 | fail rate_limited | 105 ms | n/a | HTTP 429: Provider returned error |
| openrouter:google/gemma-4-26b-a4b-it:free json_schema | none | - | 429 | fail rate_limited | 98 ms | n/a | HTTP 429: Provider returned error |
| openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free image | openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 3062 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958 yellow circle red square |
| openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free tools | openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 1239 ms | n/a | tool calls: list_reminders |
| openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free json_schema | openrouter:nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 1936 ms | n/a | json: {shape:square,sides:4} |
| openrouter:openrouter/free image | openrouter:openrouter/free | nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free | 200 | pass | 3290 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958 yellow circle red square |
| openrouter:openrouter/free tools | openrouter:openrouter/free | nvidia/nemotron-3.5-lightning:free | 200 | pass | 849 ms | n/a | tool calls: list_reminders |
| openrouter:openrouter/free json_schema | openrouter:openrouter/free | nvidia/nemotron-3.5-lightning:free | 200 | pass | 6100 ms | n/a | json: {shape:square,sides:4} |
| vision chain image | openrouter:nvidia/nemotron-3.5-super-vl:free | nvidia/nemotron-3.5-super-vl:free | 200 | pass | 1339 ms | yes | {code:true,yellowCircle:true,redSquare:true,leftRight:true,passed:true} K7Q-3958, yellow circle, red square |
| text chain (attribution) | openrouter:qwen/qwen4-35b-a3b | qwen/qwen4-35b-a3b | 200 | pass | 1832 ms | n/a | ready |

**Findings**
- **Nemotron 3.5 Super VL** passed image, tool calling and structured output from both places, in 1.3–5.9 s.
- **Nemotron 3 Nano Omni (reasoning)** passed all three, in 1.2–4.1 s. It produced structured JSON even though the listing does not advertise `structured_outputs`.
- **openrouter/free** passed all three. For images it picked Nemotron Super VL or Nano Omni. For text it picked whatever was free, such as `recursive/flint-v1.1:free` or `nvidia/nemotron-3.5-lightning:free`.
- **Gemma 4 26B** failed every request from both places with `429 Provider returned error`. OpenRouter's detail: *"temporarily rate-limited upstream"*, provider *Google AI Studio*, `limit_source: upstream_provider_shared_pool`. That is the shared free pool's capacity, not our allowance (the key is on the free tier, with $0.00026 used). Its image support is **unverified** until it answers once. It stays in the chain, where a 429 costs one fast call (100–300 ms) followed by a cooldown.

## Routing now

| Request | Routes, in order | Rules |
|---|---|---|
| Text and Jobs (`JARVIS_MODEL_ROUTES`) | `agentrouter:gpt-6.2-sol` → `openrouter:google/gemini-4-hydrogen` → `openrouter:qwen/qwen4-35b-a3b` | GPT only on AgentRouter (refused at startup otherwise). Never sent to a vision route. |
| Images (`JARVIS_VISION_ROUTES`) | `nvidia/nemotron-3.5-super-vl:free` → `google/gemma-4-26b-a4b-it:free` → `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` → `openrouter/free` | Only these routes ever get an image. An `openrouter/free` answer counts only if it came from one of the configured vision models. If all fail, the error says "The image could not be analysed" (`kind: vision_unavailable`). No text model is asked. |

These rules apply to both lists:
- A 429 is never retried on the same route. The route rests until `Retry-After` or `X-RateLimit-Reset`, otherwise for 60 s.
- 5xx, timeouts and network errors get one retry.
- A firewall page, 401, 402 or 4xx is not retried.
- Every attempt is stored in `jarvis_model_calls` with `error_kind`, `http_status`, `returned_model`, `upstream` and `image_input` (migration 0012).

## Re-running

```
AGENTROUTER_API_KEY=… OPENROUTER_API_KEY=… npx tsx scripts/jarvis-provider-check.ts <image.png> <report.json>
```

It makes about 17 requests per run and needs no credit for the `:free` routes. The report names routes, models, statuses, latencies and verdicts, never keys.

## Google AI Studio key (checked 2026-12-08)

The owner's Google AI Pro subscription is a consumer plan; the API key runs on the Gemini API's own **free tier**. One test call per model:

| Model | Free tier | Notes |
|---|---|---|
| `gemini-4-hydrogen` | **works** | Text, tool calls (multi-turn) and `json_schema` pass. Image untested: 3 × HTTP 503 "high demand". Frequent 503s. |
| `gemini-flash-latest` (→ `gemini-3.8-flash`) | works | One answer took 65 s; 503 at other times. |
| `gemma-4-31b-it` | works | Slow (30 s); prints its reasoning. |
| `gemini-3.8-flash`, `3.7-flash`, `3.5-flash` | unknown | 503 "high demand" at test time. |
| `gemini-4-carbon`, `gemini-4-neon`, `gemini-3.1-pro-preview`, `gemini-pro-latest` | **no** | 429 with free-tier `limit: 0`: needs a billed project. |
| `gemini-4-argon`, `gemini-2.5-pro` | no | 404 "no longer available to new users". |

Jarvis now uses `google:gemini-4-hydrogen` first, through `https://generativelanguage.googleapis.com/v1beta/openai` with `GOOGLE_AI_API_KEY`.

**Thought signatures.** Gemini returns `extra_content.google.thought_signature` on each tool call. Google rejects the next turn with HTTP 400 if it is missing (tested live). The adapter keeps real signatures. Tool calls Gemini did not make (the Job's `recall_at_start` step, or a fallback model's calls) get Google's documented placeholder `skip_thought_signature_validator`, which was accepted live. Other providers never see the field.

## Gemini quota manager (2026-12-08)

**The real quota is not verified.** An API key can't read the AI Studio rate-limit page; it needs the owner's Google sign-in. The caps below are **provisional** and configurable:

| Setting | Default | Meaning |
|---|---|---|
| `JARVIS_QUOTA_RPD` | 15 | requests per Pacific day; assumes the reported 20/day applies |
| `JARVIS_QUOTA_RPM` | 5 | requests in any rolling 60 s |
| `JARVIS_QUOTA_TPM` | 250000 | estimated input tokens in any rolling 60 s (about 4 characters per token, 1,000 per image) |
| `JARVIS_QUOTA_INTERACTIVE_RESERVE` | 0.2 | background work (skill dry-run tests) stops at 80% of the daily cap |

How it works (`modules/jarvis/quota.ts`, tables `jarvis_quota_events` and `jarvis_quota_blocks`, migration 0015):

- **Reserve before sending.** Every attempt to the capped route first reserves a slot in Postgres, inside one transaction under a per-route advisory lock. The API and every worker share the count, and a restart keeps it.
- **Every attempt counts,** failures included. The outcome is recorded on the row.
- **No retries.** The capped route is never retried, not even on a 503. The next provider answers instead, and the attempt list records which one.
- **Google's own 429s.** The `quotaId` is read from Google's error body:
  - `…PerDay…` blocks the route for every process until midnight Pacific. This uses `America/Los_Angeles`, so daylight-saving changes are handled (tested).
  - A per-minute 429 blocks for Google's `retryDelay`.
- **Fail closed.** If the quota store can't be reached, or can't hand out a database connection within 5 s, Hydrogen is skipped and nothing is sent untracked.
- **Proof:** `scripts/jarvis-db-check.ts` against a throwaway Postgres raced two connection pools:
  - 24 concurrent reservations: exactly 15 granted.
  - 20 concurrent background reservations: exactly 12 granted.
  - A block written by one pool stops the other.

**What a 15-request cap means in practice:** every Job step is one request, so a cap of 15 covers about 3–5 Jobs, or 15 chat turns, a day. After that, Jarvis falls back to the next route (GPT via AgentRouter, which is currently blocked, then Qwen, which is paid).

**Privacy.** Google's free tier may use prompts to improve its products. Anything routed to Hydrogen goes there: the chat history window, recalled memories, and Job tool results, including mail text a Job reads. Scrubbing text would not make that safe, so the control is routing: `JARVIS_GOOGLE_FREE_TIER=false` removes every `google:` route. Embeddings and vision use OpenRouter free models, which carry the same caveat.

## Claude Haiku 5.5 (Anthropic official API), 2026-12-08

- Model `claude-haiku-5-5`, confirmed through the official Models API (`apps/api/scripts/anthropic-model-check.ts`, free): 1M input, 128K output, effort levels, image input, PDF input.
- Adapter: `apps/api/src/modules/jarvis/anthropic-provider.ts`, official `@anthropic-ai/sdk`, SDK retries off (the gateway owns retries and fallback). Default routes: `anthropic:claude-haiku-5-5,google:gemini-4-hydrogen,openrouter:qwen/qwen4-35b-a3b,agentrouter:gpt-6.2-sol`. Config refuses any other Anthropic model and any non-GPT AgentRouter route; an answer whose `model` is not `claude-haiku-5-5` does not count.
- Thinking: adaptive, text omitted. Measured live: a thinking block before a tool call must be replayed for the cheapest continuation (116 vs 337 output tokens); replaying it after the system prompt changed returns 400 "bound to a different conversation", so every request sends `block_binding.prefix_mismatch_behavior: "drop_block"` (beta `thinking-binding-controls-2026-08-01`), verified live. Continuing a tool call with no thinking block (made by a fallback model) works.
- No `temperature` (Haiku 5.5 rejects sampling parameters), no prefill (refused before sending), no `fallbacks` parameter. A safety refusal (`stop_reason: "refusal"`) ends the request: no other model is asked.
- Limits: the route is capped through the Postgres quota store (`JARVIS_ANTHROPIC_RPD/RPM/TPM`, defaults 300/day, 20/min, 400K input tokens/min) and never retried. Estimated cost per call in `jarvis_model_calls.cost_usd` (migration 0020), from published prices; it is not the account balance.
- Live acceptance (`NEXUS_LIVE_ANTHROPIC=1`, `anthropic.live.test.ts`): chat turn, structured output, a multi-step Job (read tool, approval, change after approval, verification, truthful report), fallback on a real 401. 5 calls, 3,223 tokens, estimated $0.000411.

### Screenshots (D4)

PC screenshots never use `JARVIS_VISION_ROUTES`. The API builds a separate gateway whose only route is `anthropic:claude-haiku-5-5`, sharing the Haiku cap. If Haiku fails, the screenshot is not analysed. Free routes (including Google's free tier) stay for images the owner sends in chat. Live check on 2026-12-08: 3 drawn screens read correctly, and an unreadable one was marked low confidence. A real desktop end to end cost about $0.0015 per screenshot (3,860 input and 2,280 output tokens, adaptive thinking included).
