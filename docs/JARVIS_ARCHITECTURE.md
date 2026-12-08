# Jarvis architecture

Jarvis is a persistent agent runtime inside the Nexus backend. Nexus clients (web console, desktop, iPhone) are its interfaces; they talk to it only through `/api/v1/jarvis`. See [the audit](JARVIS_INFRASTRUCTURE_AUDIT.md) for the system it is built on and [the security model](JARVIS_SECURITY_MODEL.md) for what it may do.

## Service layout

```
clients ──HTTPS──> caddy ──> nexus-api ──────────────┐
                              │  /api/v1/jarvis       │ RealtimeHub (WebSocket)
                              │  model gateway        │        ^
                              │  enqueue tasks        │        │ Redis pub/sub "jarvis:events"
                              v                       │        │
                    PostgreSQL + pgvector <──── jarvis-worker ─┘
                    Redis (BullMQ)        <────  orchestrator, memory dreaming, tools
```

- **No separate `jarvis-api` container.** WebSocket sockets and their tickets live in `nexus-api` memory, and auth is a library there. A second API container would need its own copy of both. Jarvis routes are a module in `nexus-api`.
- **`jarvis-worker`** (from Milestone 2): same `nexus-backend` image, its own entrypoint `dist/jarvis-worker.js`, so long agent runs never delay mail sync or reminders in `nexus-worker`. It publishes events to Redis; `nexus-api` relays them to the owner's sockets.
- **Later, only when needed:** `jarvis-browser` (Playwright, memory-limited). No desktop gateway service: the existing Nexus Windows app (`apps/windows-tray`, .NET 10 WPF) is the desktop companion and connects outbound to `nexus-api`. See [the desktop companion doc](JARVIS_DESKTOP_COMPANION.md).

## Subsystems

| Subsystem | Location | Notes |
|---|---|---|
| Model gateway | `modules/jarvis/gateway.ts` | `ModelGateway` interface; `RoutedGateway` walks `JARVIS_MODEL_ROUTES` (ordered `provider:model` pairs). Provider adapters: `ResponsesProvider` (AgentRouter, OpenAI Responses format) and `ChatCompletionsProvider` (OpenRouter). Each provider has its own key. It retries 429/5xx/timeouts, skips routes that refuse, treats empty answers as failures, and logs every attempt as `provider:model` in `jarvis_model_calls`. It never runs tools, so a fallback can not repeat an action. GPT models are refused on OpenRouter at startup (owner's rule). Requests carrying an image use only `JARVIS_VISION_ROUTES` (free vision models); a 429 rests the route instead of retrying; every attempt records error kind, HTTP status, returned model and upstream. Evidence: [JARVIS_PROVIDER_DIAGNOSTICS.md](JARVIS_PROVIDER_DIAGNOSTICS.md). |
| Conversations | `modules/jarvis/conversations.ts` | Stored server-side; the client sends only the new message. The last 40 messages go to the model; older context comes back through memory retrieval (M3). |
| Orchestrator (Jobs) | `modules/jarvis/jobs.ts`, `jarvis-worker.ts` | `JobRunner`: a Job state machine in Postgres (`QUEUED → PLANNING → AWAITING_APPROVAL → EXECUTING → OBSERVING → VERIFYING → COMPLETED`, plus `FAILED`, `PAUSED`, `CANCELLED`, `AWAITING_INPUT`). Each step is a row, written before and after it runs, so a restarted worker resumes from the last finished step. A Job completes only if every change was read back. Decided against LangGraph.js: it would add a second state store next to the step rows. Runs in `jarvis-worker` (BullMQ queue `jarvis-jobs`, concurrency 1). |
| Tool registry | `modules/jarvis/tools.ts` | Tool definitions in code: id, schema (taken from the assistant's `ASSISTANT_TOOLS`), scope, side effect, timeout, read-back check. 10 of the 17 assistant tools are in (7 reads, 3 changes); PC control waits for the desktop companion. Refuses free-form command parameters and changes without a check. MCP clients will register through the same interface. |
| Permission engine | `modules/jarvis/permissions.ts` | Checked in code before every tool call. See the security model. |
| Memory | M3 | `jarvis_memories` with category, status (`confirmed`, `observed`, `inferred`, `unverified`), confidence, source, entity, versions, and a `vector(1536)` embedding. Hybrid retrieval: pgvector cosine + `pg_trgm` keyword + recency. |
| Memory dreaming | M4 | BullMQ job in `jarvis-worker`: reviews recent conversations, proposes memories, merges duplicates; uncertain or destructive changes become proposals the owner approves. |
| Skills and stacks | M5 | Files in `jarvis/skills/<name>/` (SKILL.md, manifest.json, examples, tests) plus a `jarvis_skills` registry with version history. A new version stays a draft until its tests pass and the owner approves it. |
| Voice | existing + M6 | Reuses `/api/v1/voice/speak` and `/transcribe` through a `VoiceProvider` adapter. |
| Desktop companion | M2 (server side), M7 (input control) | The existing `Nexus.Tray` WPF app, extended: its Ask page becomes the Jarvis page; `RemoteControlAgent` becomes the executor for desktop tools; enrolled with a `companion:desktop` device token; outbound HTTPS/WSS only. Not a new app. The `Nexus.Agent` service stays telemetry only. Proposal awaiting approval: [JARVIS_DESKTOP_COMPANION.md](JARVIS_DESKTOP_COMPANION.md). |

## Database schema

Built in Milestone 1 (migration `0010_jarvis_foundation`):

| Table | Purpose |
|---|---|
| `jarvis_conversations` | id, user_id, title, created_at, updated_at |
| `jarvis_messages` | id, conversation_id, user_id, role, content, model (which model wrote it), created_at |
| `jarvis_model_calls` | one row per model attempt: model, ok, error, prompt/completion tokens, latency, purpose, conversation |

Built in M2 step 1 (migration `0011_jarvis_jobs`): `jarvis_jobs`, `jarvis_job_steps` (unique `idempotency_key`), `jarvis_audit`, `jarvis_permissions` (primary key user + scope, level 0–4). They replace the `jarvis_tasks` rows below; see `db/schema.ts`.

Planned (proposed, may change when built):

| Table | Milestone | Key columns |
|---|---|---|
| `jarvis_memories` | M3 | category, content, status, confidence, source (jsonb), entity, superseded_by, embedding vector(1536) |
| `jarvis_memory_proposals` | M4 | change kind, before/after, reason, status |
| `jarvis_skills`, `jarvis_skill_versions`, `jarvis_stacks` | M5 | name, version, manifest, status (draft/tested/approved), test results, dependencies |

All rows carry `user_id` and every query filters on it.

## Environment variables

New, all optional (defaults shown):

| Name | Default | Meaning |
|---|---|---|
| `JARVIS_MODEL_ROUTES` | `agentrouter:gpt-6.2-sol,openrouter:google/gemini-4-hydrogen,openrouter:qwen/qwen4-35b-a3b` | Primary first, then fallbacks. GPT on `openrouter` is refused at startup. |
| `AGENTROUTER_BASE_URL` | `https://agentrouter.org/v1` | Responses API at `/responses` |
| `AGENTROUTER_API_KEY` | empty | Server-side only. The owner's key lives outside the repo; it is not on the VPS yet (that is a production change). |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | |
| `JARVIS_LLM_TIMEOUT_MS` | `60000` | Per attempt |

Planned: `JARVIS_EMBEDDING_MODEL` (M3, default `openai/text-embedding-3-small`).

Reused: `DATABASE_URL`, `REDIS_URL`, JWT secrets, `ELEVENLABS_*`, `OPENROUTER_API_KEY`. Unchanged: `JARVIS_MODELS` (voice questions in the existing assistant).

## API

Implemented (M1): `POST /api/v1/jarvis/chat`, `GET /api/v1/jarvis/conversations`, `GET /api/v1/jarvis/conversations/:id`. All need a `client:full` token.

Implemented (M2 step 1): `POST/GET /jobs`, `GET /jobs/:id`, `POST /jobs/:id/approve`, `POST /jobs/:id/resolve`, `POST /jobs/:id/cancel`, `POST /stop`, `GET /activity`, `GET /permissions`, `PUT /permissions/:scope`. Socket events `jarvis.job`, `jarvis.step`, `jarvis.approval` go from `jarvis-worker` through Redis channel `jarvis:events` to `nexus-api`.

Planned: `jarvis.message.delta` streaming in M2; `/memory` in M3; `/skills` in M5; `/integrations`, `/activity` in M2; `/voice/session` in M6.
