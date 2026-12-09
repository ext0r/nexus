# Jarvis implementation plan

Milestones are deployable on their own. A milestone is done when its acceptance tests pass, it is pushed to `server`, and it is deployed after the owner confirms.

| # | Milestone | Contents |
|---|---|---|
| 0 | Audit | This file, the [architecture](JARVIS_ARCHITECTURE.md), the [audit](JARVIS_INFRASTRUCTURE_AUDIT.md) and the [security model](JARVIS_SECURITY_MODEL.md). |
| 1 | Foundation | Model gateway with fallback and per-attempt logging; server-side conversations; `/api/v1/jarvis/chat` and `/conversations`. No tools yet. |
| 2 | Agency | LangGraph spike, then the orchestrator, tasks and steps, the tool registry (existing assistant tools first), the permission engine, approvals, audit, `jarvis-worker`, Redis → WebSocket events, streaming, `/tasks`, `/activity`, `/integrations`. |
| 3 | Memory | pgvector, `jarvis_memories`, extraction after each conversation, hybrid retrieval, `/memory` CRUD with provenance and status. |
| 4 | Dreaming | Consolidation job, duplicate merging, proposals for uncertain or destructive changes. **Built 2026-12-08**, see the development log. |
| 5 | Skills | Skill files + registry, versions and rollback, tests, "turn this into a skill", stacks. |
| 6 | Workspace | Jarvis workspace in the web console (chat, tasks, memory, skills, integrations, activity, voice, settings), responsive; then desktop and iPhone parity. **Web console built 2026-12-08** (no voice or integrations page yet); see the development log. |
| 7 | Desktop companion | The existing `Nexus.Tray` app extended (not a new app): Jarvis chat and approvals on its Ask page (with M2/M6), enrollment token, master switch and emergency stop, WebSocket, then keyboard/mouse and (if approved) shell. Plan and audit: [JARVIS_DESKTOP_COMPANION.md](JARVIS_DESKTOP_COMPANION.md), awaiting approval. |

## Acceptance checklist

| # | Test | Milestone | Status |
|---|---|---|---|
| 1 | A conversation survives a restart | 1 | Passed against a throwaway PG16: written, DB container restarted, read back intact. Production check after deploy. |
| 2 | Memory survives a model switch | 3 | Passed (unit: written under one model, recalled under two others in a Job and in chat). Live: memories written via Qwen were used in chat after an app and DB restart. |
| 3 | Recall from a previous conversation | 3 | Passed (unit): `search_history` finds an earlier conversation's message; other users get nothing. Live: semantic recall found both memories and returned nothing for an unrelated question. |
| 4 | Uncertain memories are marked | 3 | Passed (unit + live): Jarvis-written memories are `inferred` with confidence at most 0.9; only the owner's API makes `confirmed`; chat said which was which. |
| 5 | A demonstrated workflow becomes a skill | 5 | Passed (unit + live): completed Job → draft → dry-run test (side effects stubbed) → tested → approved. |
| 6 | A skill is reused in another conversation | 5 | Passed (unit + live after restart): runs with only its tools; its changes still wait for approval. |
| 7 | A stack runs several skills | 5 | Passed (unit): pinned skills run in order with combined tools; loops, unapproved pins, missing inputs and unknown tools refused. |
| 8 | Failed tools give truthful errors | 1 (model), 2 (tools) | Passed (unit): a tool's error goes to the model and the step is marked failed; no model answering fails the Job with the real cause. |
| 9 | Interrupted tasks resume safely | 2 | Passed (unit): an interrupted read re-runs; an interrupted change becomes `uncertain` and waits for the owner. Production check after deploy. |
| 10 | Duplicate actions are prevented | 2 | Passed (unit + migration): unique `jobId:seq` key; a change is never replayed; approving twice is refused. |
| 11 | Approval-required actions pause | 2 | Passed (unit + API): the Job waits; a stale input digest is refused (409); expiry after 15 minutes tells the model it did not run. |
| 12 | Revoked permissions apply at once | 2 | Passed (unit + API): level read from Postgres before every call, including after approval. |
| 13 | Every tool call is audited | 2 | Passed (unit + API): a decision row and an execution row per call, in `/activity`. |
| 14 | Nexus shows live task progress | 2 + 6 | Web console: the Jarvis view refreshes on `jarvis.*` socket events, and polls an open Job every 4 s while the socket is down. Headless browser check passed (Job → approval → completed and verified). The tray shows Jobs through its own Jarvis page. |
| 15 | Mobile reaches the same Jarvis | 6 | Server side ready: conversations are stored per user, not per device. |
| 16 | Completion requires verification | 2 | Passed (unit): every change is read back; one that can not be confirmed fails the Job. |

### 2026-12-08: providers, free vision, memory and skills

- **Providers:** the AgentRouter cause and the live test results are in [JARVIS_PROVIDER_DIAGNOSTICS.md](JARVIS_PROVIDER_DIAGNOSTICS.md). Image requests use only `JARVIS_VISION_ROUTES`. Failures carry an error kind. A 429 rests the route instead of being retried. Attempts record the returned model, the upstream provider and image input. `overview` now needs every read scope whose data it returns.
- **Memory:** `modules/jarvis/memory.ts`, `memory-tools.ts`, `memory.routes.ts`. Hybrid recall fuses Postgres full-text and pgvector results, using free `nemotron-3.5-embed-1b` embeddings with a cut-off measured at 0.88. Corrections are versioned. Jobs start with a recall step, and chat recalls on every turn.
- **Skills:** `modules/jarvis/skills.ts`, `skills.routes.ts`. Versions never change once saved. They move from draft through a dry-run test to tested, then to approved by the owner, with rollback. Stacks pin versions. A draft can be made from a Job. `POST /jobs` takes `{ skill, inputs, dryRun }`.
- **Commits (`server`):** `257f283` providers, `abcaa43` memory, `4dbce47` skills, `67e8ecd` the vector cut-off.
- **Tested:** `tsc` is clean. Vitest: 38 files, 162 tests pass. Live provider check from the PC and the VPS (diagnostics doc). End-to-end on the VPS in throwaway containers, removed afterwards by name with no prune: migrations 0000–0014 applied at start, the vector extension installed, memory and skills through the real API with real models, and everything still there after the app and database were restarted.
- **Not done:** nothing is deployed. No endpoint accepts images yet (desktop step 6). Automatic memory extraction after each conversation (M4, "dreaming") is not built; today memories come from the owner or from the `remember` tool.

| Migration | What it does | Rollback |
|---|---|---|
| `0012_jarvis_model_attribution` | adds 5 nullable or defaulted columns to `jarvis_model_calls` | `ALTER TABLE jarvis_model_calls DROP COLUMN error_kind, DROP COLUMN http_status, DROP COLUMN returned_model, DROP COLUMN upstream, DROP COLUMN image_input;` |
| `0013_jarvis_memory` | `CREATE EXTENSION vector`, `jarvis_memories`, full-text indexes on memories and `jarvis_messages` | `DROP TABLE jarvis_memories; DROP INDEX jarvis_messages_fts_idx; DROP EXTENSION vector;` |
| `0014_jarvis_skills` | `jarvis_skills`, `jarvis_skill_versions`, 3 columns on `jarvis_jobs` | `DROP TABLE jarvis_skill_versions, jarvis_skills; ALTER TABLE jarvis_jobs DROP COLUMN skill_version_id, DROP COLUMN skill_inputs, DROP COLUMN dry_run;` |
| `0015_jarvis_quota` | `jarvis_quota_events`, `jarvis_quota_blocks` (Gemini request count shared by all processes) | `DROP TABLE jarvis_quota_events, jarvis_quota_blocks;` |
| `0016_jarvis_job_pause` | `jarvis_jobs.pause_requested` (boolean, default false) | `ALTER TABLE jarvis_jobs DROP COLUMN pause_requested;` |
| `0017_companion_credentials` | `devices.token_expires_at`, `previous_token_hash`, `previous_token_expires_at` (all nullable) + index | `DROP INDEX devices_previous_token_idx; ALTER TABLE devices DROP COLUMN token_expires_at, DROP COLUMN previous_token_hash, DROP COLUMN previous_token_expires_at;` (revoke companion devices first: `UPDATE devices SET revoked_at = now() WHERE platform = 'windows_companion';`) |
| `0018_jarvis_device_commands` | table `jarvis_device_commands` (one row per device step; key unique) | Cancel `AWAITING_DEVICE` Jobs first (see the companion doc), then `DROP TABLE jarvis_device_commands;` |
| `0019_companion_identity_switch` | `devices.public_key` (nullable text: the companion's machine key) and `users.companion_disabled` (boolean, default false: the owner's runtime switch) | `ALTER TABLE devices DROP COLUMN public_key; ALTER TABLE users DROP COLUMN companion_disabled;` The D2 image ignores both columns, so rolling back the code alone is enough. |
| `0020_model_call_cost` | `jarvis_model_calls.cost_usd` (nullable numeric(12,8): estimated cost of a Haiku 5.5 call from published prices) | `ALTER TABLE jarvis_model_calls DROP COLUMN cost_usd;` Older images do not read the column. |
| `0021_jarvis_input_sessions` | table `jarvis_input_sessions` (D6: one row per approved keyboard/mouse session; `step_id` unique) | End open sessions first (`UPDATE jarvis_input_sessions SET state='ended', end_reason='error', ended_at=now() WHERE state <> 'ended';`), then `DROP TABLE jarvis_input_sessions;` |
| `0022_jarvis_dreaming` | tables `jarvis_dream_state` (per owner switch, watermark, daily count, claim) and `jarvis_memory_proposals` | `DROP TABLE jarvis_memory_proposals, jarvis_dream_state;` Memories dreaming already saved stay (they are ordinary `inferred` rows). |
| `0023_calendar` | tables `calendar_accounts` (one Google sign-in per owner, encrypted tokens, sync token, sync lease) and `calendar_events` (Nexus's own copy: the source of truth) | `DROP TABLE calendar_events, calendar_accounts;` This deletes the owner's Nexus copy of the calendar; Google keeps its own. |
| `0024_claude_desktop` | tables `desktop_tasks` (Claude's desktop tasks, their state, cost and the question waiting for the owner) and `desktop_task_steps` (each action with its screenshot, kept 7 days) | `DROP TABLE desktop_task_steps, desktop_tasks;` Only Claude's desktop history is lost. |


All of them only add, so the previous image runs against the new schema. Roll back the code by retagging the image. Run the SQL above only to remove the schema, newest first, and delete the matching rows from `drizzle.__drizzle_migrations`. Production is at 10 migrations (0000–0009), so a deploy applies 0010–0022 together. 0010–0022 contain no DROP, RENAME, type change or new NOT NULL without a default (checked 2026-12-08), and all 23 applied cleanly to a fresh throwaway Postgres (`scripts/jarvis-db-check.ts`, 63 checks).

### 2026-12-08: Milestone 2, step 1 (Jobs, tools, permissions, audit)

- **Implemented:** `modules/jarvis/jobs.ts` (`JobRunner`, approvals, uncertain-step handling, Postgres repositories), `tools.ts` (registry over the existing assistant tools: 7 reads, 3 changes with read-back checks; PC control left out until the companion), `permissions.ts` (levels 0–4, read on every call), `jobs.routes.ts`, `jarvis-worker.ts` (BullMQ queue `jarvis-jobs`, concurrency 1, resumes active Jobs at start, expires approvals every 30 s), Redis channel `jarvis:events` relayed by `nexus-api` to the owner's sockets, a `jarvis-worker` service in `infra/docker-compose.yml`. `Assistant.runTool` is now public so both share one tool implementation.
- **Endpoints:** `POST/GET /jobs`, `GET /jobs/:id`, `POST /jobs/:id/approve` (needs the step's input digest), `POST /jobs/:id/resolve` (owner says whether an uncertain change happened), `POST /jobs/:id/cancel`, `POST /stop` (emergency stop), `GET /activity`, `GET /permissions`, `PUT /permissions/:scope`.
- **Rules in code:** the registry refuses any tool with a free-form `command`/`script`/`shell` string and any change without a verify step. Defaults: reads level 1, changes level 3 (approval each time); level 4 only when the owner sets it.
- **Migration:** `0011_jarvis_jobs` adds `jarvis_jobs`, `jarvis_job_steps` (unique `idempotency_key`), `jarvis_audit`, `jarvis_permissions`. It only adds tables. Checked: 0000–0011 applied in order on a throwaway `timescale/timescaledb:latest-pg16` container on the VPS, then removed. Rollback: old code ignores the new tables; to remove them, `DROP TABLE jarvis_job_steps, jarvis_audit, jarvis_permissions, jarvis_jobs;` and delete the 0011 row from `drizzle.__drizzle_migrations`.
- **Tested:** `tsc` clean; vitest 35 files, 133 tests pass (22 new, including the three write tools through the real `Assistant`). End-to-end on the VPS in throwaway containers (own image tag, network, Postgres and Redis; removed afterwards): a read Job completed, and a change Job paused for approval, ran after approval, was read back and completed. Each planning call tried AgentRouter (firewall HTML page), then Gemini (402), and was answered by Qwen. 13 `jarvis.*` events reached Redis; delivery to a live socket was not observed. `docker compose config` validates with `jarvis-worker`.
- **Not done:** not deployed; no client shows Jobs yet (desktop is step 3); Jobs run on Gemini/Qwen while AgentRouter refuses the client.

### 2026-12-08: provider routing correction

- **Owner's correction:** GPT-6.2-sol through AgentRouter's Responses API only; Gemini and Qwen through OpenRouter; never fall back to GPT via OpenRouter.
- **Implemented:** `RoutedGateway` with `provider:model` routes, `ResponsesProvider` (AgentRouter) and `ChatCompletionsProvider` (OpenRouter), per-provider keys, a startup guard against GPT on OpenRouter, and firewall-page detection.
- **Tested:** 111 unit tests pass. Live run of the real chain: AgentRouter `401 unauthorized_client_error` (logged, not retried), then Gemini `402` (no credit), then Qwen answered the plain, tool-call and JSON-schema requests.
- **Blockers:** (1) AgentRouter refuses non-CLI clients; the owner must get a sanctioned path from AgentRouter support, or decide otherwise. (2) OpenRouter has $0 credit; Gemini fails at normal budgets until credit is added.

### 2026-12-08: desktop decisions

- Owner approved the companion architecture: shell option (a), Jarvis tasks are called **Jobs**, master switch off by default, approval for every keyboard/mouse session, mandatory emergency stop, memory and skills before broad desktop autonomy.
- Vision checked live: Gemini and Qwen read images; GPT-6.2-sol answers 402 for image input on the free-tier key.
- Implementation breakdown written in JARVIS_DESKTOP_COMPANION.md, waiting for review.

### 2026-12-08: desktop app audit

- **Inspected:** `apps/windows-tray` on `main` at `c717d8b` (structure, theme, API client, auth and DPAPI session, remote control, voice, tests), `agents/windows-agent`, `apps/scrapped-react-app` (legacy, unused).
- **Tested:** `dotnet test`: 63 tray tests pass.
- **Written:** JARVIS_DESKTOP_COMPANION.md. No desktop code changed; waiting for the owner's approval.

## Known gaps in Milestone 1

- No streaming, no tools, no `jarvis-worker`, no LangGraph decision: all Milestone 2.
- If the first turn of a new conversation fails, the 502 carries no conversation id, so the saved message has no visible home and a retry starts a new conversation. Fix in M2 by returning the id with the error.

## Risks

| Risk | Mitigation |
|---|---|
| AgentRouter can not be used | GPT is never moved to OpenRouter (owner's rule); Jobs run on Gemini, then Qwen, until AgentRouter grants a sanctioned path. |
| Cost from long agent loops | Per-task step and token caps, logged per attempt; the owner sees spend in Activity. |
| Prompt injection through mail or web content | Untrusted-data handling plus code-enforced approvals (security model). |
| 2 vCPU, no swap | Separate worker with resource limits; swap before the browser service. |
| Stale worker image | Recreate both containers on every deploy; keep a rollback tag. |
| LangGraph not fitting the stack | Decided: a plain Postgres state machine (`JobRunner`). Every step is a row, so resume and replay rules live in one place; LangGraph would add a second state store. |

## Deploy procedure (each milestone)

1. On the VPS: `docker image tag nexus-backend:latest nexus-backend:rollback-$(date +%Y%m%d)`.
2. Back up: `pg_dump -Fc` of the database to `/var/backups/nexus`.
3. Copy the `server` branch to `/opt/nexus` with `git archive | tar`, keeping `.env`.
4. `docker compose -f infra/docker-compose.yml --env-file .env build nexus-api`, then `up -d nexus-api nexus-worker` (and `jarvis-worker` from M2). The API applies migrations at start.
5. Rollback: retag the rollback image as `latest` and recreate the containers. Migrations only add tables, so the old code runs against the new schema.

## Development log

### 2026-12-08: Milestones 0 and 1

- **Inspected:** repo structure, API conventions, auth, migrations, worker, realtime hub, assistant; VPS resources, containers, images, Postgres extensions, reboot history; OpenRouter model capabilities and embeddings.
- **Implemented:** `modules/jarvis/gateway.ts`, `modules/jarvis/conversations.ts`, `modules/jarvis/routes.ts`, migration `0010_jarvis_foundation`, `JARVIS_LLM_*` settings, these four documents.
- **Tested:** `tsc` clean. Vitest: 33 files, 105 tests pass (10 new: fallback order and retries, empty answers, truthful failure, history replay, user isolation, auth, key fallback). Migrations 0000–0010 on a fresh PG16 + Timescale, re-run as a no-op, data intact after a DB restart. Live calls from the VPS through the gateway: GPT-6.2-sol and Qwen passed plain, tool and JSON-schema requests.
- **Failed:** Gemini returned empty answers at small token limits (reasoning used the budget). Fixed: an empty answer now counts as a failed attempt, so the next model answers.
- **Commits:** `2220f57` (docs), `197de78` (foundation), plus the follow-up that adds the empty-answer fix and these corrections.
- **Remains:** deploy of M1 (waiting for the owner's go-ahead), then Milestone 2.

### 2026-12-08: Haiku 5.5, D4 vision, D5 named PC commands

- **Haiku 5.5:**
  - `anthropic:claude-haiku-5-5` is the first route.
  - Migration 0020 adds `jarvis_model_calls.cost_usd`. Rollback: `ALTER TABLE jarvis_model_calls DROP COLUMN cost_usd`.
- **D4:** approved screenshots, analysed by Haiku only. See JARVIS_DESKTOP_COMPANION.md.
- **Privacy boundary:**
  - Jobs that hold screenshot text are planned by Haiku only and never fall back; they pause instead.
  - Their memory is off. Commit `1353c82`.
- **D5:**
  - 15 named PC tools.
  - New scopes `pc:apps:manage` and `pc:media:control`. These and `pc:read` are off by default.
  - Closing an app always asks.
  - Server `8a3dbfb`; tray `b0eeaef`, `cf41870`.
  - No migration. Rollback: revert those commits.
  - Deploy server and tray together: an older tray declines the new kinds.
- **Remains:** deploy (owner's go-ahead), D6 (separate approval).

### 2026-12-08: D5.1 approval verification

- **Approval card:** it now shows the target PC, why the action needs approval, the minutes left and a control-off warning, and wraps at narrow widths. The warning appears only when the step targets this PC. An offscreen render test covers 8 states. Tray `573c134`, plus the follow-up.
- **Server:**
  - An approved step runs only with the input it was approved with.
  - 12 approval security checks in `approvals.test.ts`.
  - Server `966600d`.
- **Flaky credential test:** two identical signed requests in the same millisecond are, correctly, a replay. Fixed in the test signer, `b3e4014`. No change to server authentication.
- **No migration.** Rollback: revert those commits.
- **Remains:** deploy (owner's go-ahead), D6 (separate approval).

### 2026-12-08: D6 keyboard and mouse, M4 dreaming

- **D6 (server `ab21887`, tray `85f3a81`).** Details are in [JARVIS_DESKTOP_COMPANION.md](JARVIS_DESKTOP_COMPANION.md).
- **M4 dreaming** (`modules/jarvis/dreaming.ts`, `dreaming.routes.ts`, migration 0022):
  - **Off by default.** The owner switches it on with `PUT /api/v1/jarvis/dreaming {enabled}`. Switching on sets the watermark to now, so older chats are never mined.
  - **What it reads.** Only the owner's own chat messages (`jarvis_messages`, role `user`) newer than the watermark, at most 60 per run. It never reads Job transcripts, so nothing seen on the PC (screenshots, window titles, files) and no tool output can become memory. Assistant replies are not read either. A message that looks like a secret is withheld from the model. A fact that looks like one is never saved.
  - **The model call.** One call per run through the normal gateway (Haiku 5.5 first), with structured JSON output and `priority: "background"`. It is logged as purpose `dream`. At most 3 runs per owner per UTC day, counting failed runs. A failed run leaves the watermark in place.
  - **What it saves.** Plain facts the owner stated are saved as `inferred`, confidence at most 0.7, with the conversation as source.
  - **What it proposes instead.**
    - instructions for Jarvis;
    - facts it is unsure of;
    - corrections of a memory;
    - merges of duplicates.
    - The owner accepts or rejects these (`GET /api/v1/jarvis/memory/proposals`, `POST …/:id/accept|reject`). Accepting applies it as the owner's word (`confirmed`).
    - A proposal about a memory that changed since it was made becomes `stale`, not applied.
  - **Merges.** The other memories become history of the merged one. History and "forget" now walk every branch.
  - **Never automatic.** Nothing confirmed changes, nothing is deleted.
  - **Running it.** `POST /api/v1/jarvis/dreaming/run` runs it now. The worker runs it hourly for owners with something new. A claim stops two workers dreaming for the same owner at once.
  - **Audit events:** `memory_dreamed`, `memory_dream_failed`, `memory_proposal_accepted`, `memory_proposal_rejected`, `memory_proposal_stale`.
- **Tested.**
  - Unit: 9 tests with a scripted gateway and no live model, covering:
    - off by default;
    - what is and isn't sent;
    - secrets;
    - provenance and the confidence cap;
    - no re-reading;
    - the daily cap;
    - proposals versus confirmed memories;
    - accept, reject and stale;
    - one run at a time;
    - routes.
  - Real Postgres: `scripts/jarvis-db-check.ts` on a fresh throwaway database checks claims and decisions racing from two pools, the cap, the watermark, and merge history and deletion. This check found a real bug, now fixed: Postgres stores microseconds and JS Dates milliseconds, so the watermark sat just before the last message and that message would have been re-read on every run. Comparisons now truncate to milliseconds.
- **Not done.** No client shows proposals or the switch yet (M6).

### 2026-12-08: M6 web workspace

- **Where.** `modules/web/jarvis.ts` adds a Jarvis entry to the console rail and a view with six tabs, plus Emergency stop:
  - **Chat:** Ask uses `/jarvis/chat` and keeps the conversation. Do it starts a Job.
  - **Jobs:** steps, each with input, reason and undo note. Approve or deny, or say whether an uncertain step happened. Pause, resume, cancel. Turn into a skill.
  - **Memory:** search, add, edit, forget, history. The dreaming switch, Dream now, and proposals to accept or reject.
  - **Skills:** versions; dry-run test, approve, make active (rollback).
  - **Activity:** the audit trail.
  - **Permissions:** levels 0–4 per scope.
- **Safety.** All server data goes into the page as text, never as HTML.
- **No Jarvis on the server.** On a server without Jarvis (production today), the view says "Jarvis isn't available on this server" and the rest of the console is unaffected.
- **Live updates.** `jarvis.*` socket events refresh the view (coalesced) and the rail badge (waiting approvals plus proposals). An open Job is polled every 4 s while it runs. Badge counts refresh at most every 10 s. This keeps the console well under the API's 120 requests a minute.
- **Tested.**
  - `web.routes.test.ts` checks the view, rail entry, script and styles.
  - Headless Chromium against a local in-memory API (no database, scripted model), at 1280 px and 420 px: 22 checks pass. They cover:
    - chat;
    - a Job that asks, is approved, completes and is verified;
    - memory add;
    - dreaming proposing an instruction that the owner then accepts;
    - activity;
    - a permission change;
    - no horizontal overflow;
    - no page errors;
    - the no-Jarvis server.
  - The check found and fixed a gap: with the socket down, the Jobs view never refreshed.
- **Not done:** voice, an integrations page, and iPhone (see the iOS note).


### 2026-12-08: tray parity, effort, the phone line, and the 0.6.0 test build

- **Tray M6 parity** (nexus-main `d7d2e63`). Ask in Jarvis mode has Chat, Jobs, Memory (with dreaming and proposals), Skills and Activity.
  - On a server without Jarvis (404), Ask says so once and uses the classic assistant.
  - Tested by offscreen renders at 720 and 420 px, and by the 404 fallback with faked HTTP.
- **D6 is off in builds** (nexus-main `649d6f3`). Without `NEXUS_ENABLE_INPUT_CONTROL=1`, the tray has no input session manager and refuses every keyboard and mouse command. It stays off until the real-desktop safety run passes.
- **Dreaming schema fix** (`5e6a454`). Structured outputs reject `maxItems`, `maxLength`, `minimum` and similar keywords, so every dream run would have been refused by Haiku and fallen back. The parser already enforces those limits.
- **Effort per task** (`cd52640`).
  - Low: chat, dreaming, screenshot reading and skill dry runs.
  - Medium: a real Job's planning.
- **Phone line** (`d0052d6`, `modules/phone`). Jarvis on a Dial phone number in self-hosted audio mode.
  - **Connection:** signed WebSocket, μ-law 8 kHz.
  - **Pipeline:** voice detection with barge-in → ElevenLabs Scribe → Haiku at low effort with a spoken-answer prompt → ElevenLabs μ-law back.
  - **Who:** owner number only. Calls in need `PHONE_PIN`, then `#`. Calls out go to the owner only.
  - **What:** chat only; nothing is logged but ids and counts.
  - **Tests:** 14, with Dial, ElevenLabs and the model faked, including a real loopback socket.
  - **Not live:** it needs a deploy and Dial credentials. It has never run against real Dial, ElevenLabs μ-law or Haiku.
- **iOS: blocked here.** There is no Swift toolchain on this machine. The iOS app (branch `ios`) uses the classic `/ai/chat` and none of `/jarvis/*`, so nothing on iOS changes until it can be built on a Mac.
- **Test build.** `E:\Nexus\releases\0.6.0\` holds a self-contained win-x64 single file, `0.6.0+649d6f3`. It runs isolated through `Run-Isolated.cmd`. It was built and its release tests passed (126), but it has not been launched.

### 2026-12-08 (later): faster robotic voice, automatic urgent calls, calendars

- **Voice** (`cf35325`). Jarvis speaks at `JARVIS_VOICE_SPEED` (default 1.15) and keeps the voice's other saved settings. A light robotic effect (comb filter plus ring modulation) is added on the server to phone audio and to the app's WAV. The tray needs a new build (0.6.1) to ask for WAV; older trays get plain MP3.
- **Automatic calls** (`1c3a2b4`). Once a day at `PHONE_CALL_TIME` in `PHONE_CALL_TZ` (default 12:00, `Etc/GMT+4`), Jarvis calls the owner only for super-urgent items: a delivery exception, or a payment declined, failed, overdue, past due, suspended, in collections, disconnected, returned or short of funds.
  - Items count as handled before dialing, so a failed call is never retried.
  - At most one call every 20 hours, and no catch-up run if the worker was down.
  - The worker dials; the API answers. The call's greeting is shared through Redis, and each call id is taken once.
  - `node dist/modules/phone/test-call.js` in the worker places one test call along the same path.
- **Calendar** (`modules/calendar`, migration 0023). Google Calendar's primary calendar, with Nexus's own copy in Postgres as the source of truth.
  - Every change is saved in Nexus first and pushed to Google on the next sync: right away, then every 10 minutes from the worker.
  - Google's changes come in through its sync token. A 410 starts a full resync.
  - An unpushed Nexus change is never overwritten. An event edited in Nexus but deleted in Google is put back.
  - All-day events are stored as dates, never as UTC midnights.
  - Disconnecting keeps every event as Nexus-only.
  - Google sign-in reuses `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET`. Scope is `calendar.events` only. Callback: `/api/v1/calendar/google/callback`.
  - Web console: an agenda of the next 30 days, add, delete, sync, connect and disconnect. Not in the tray or iOS yet.
  - Tests: 11 against a fake Google, plus `scripts/calendar-db-check.ts` (14 checks) on a throwaway Postgres with all 24 migrations. Real Google sign-in and sync have not run.

### Next deploy of `server` (not done: needs the owner's approval)

- **Images:** api and worker from `server` HEAD. `jarvis-worker` is still not running.
- **Migration:** 0023 only, additive.
- **Environment, optional with defaults:** `JARVIS_VOICE_SPEED`, `PHONE_AUTO_CALL`, `PHONE_CALL_TIME`, `PHONE_CALL_TZ`.
- **Caddy:** the Caddyfile is a single-file bind mount, so it keeps the old file after an update. Recreate Caddy, or mount its directory.
- **Google Cloud, done by the owner:** enable the Calendar API; add the `calendar.events` scope to the consent screen; add `<API_PUBLIC_URL>/api/v1/calendar/google/callback` as a redirect URI. While the consent screen is in Testing mode, Google expires the refresh token after 7 days.
- **One test call,** placed only with the owner's go-ahead.

### What the 2026-12-08 deploy of `server` contained (deployed as `5022f76`)

- **Images:** the api and worker built from `server` HEAD, and the `jarvis-worker` (Jobs, hourly dreaming tick).
- **Migrations:** 0010–0022, all additive. Rollback SQL is above.
- **Caddy:** `/api/v1/phone/dial/*` joins the unbuffered realtime group.
- **Environment.** Names missing from production's `.env` (compared 2026-12-08, names only):
  - **Needed for Haiku:** `ANTHROPIC_API_KEY`.
  - **For the phone:** `DIAL_AUDIO_SECRET`, `DIAL_API_KEY`, `DIAL_FROM_NUMBER`, `PHONE_PIN`.
  - **Optional, with defaults:**
    - `AGENTROUTER_API_KEY`, `AGENTROUTER_BASE_URL`;
    - `JARVIS_ANTHROPIC_RPD`, `JARVIS_ANTHROPIC_RPM`, `JARVIS_ANTHROPIC_TPM`;
    - `JARVIS_COMPANION_ENABLED` (default false);
    - `JARVIS_EMBEDDING_MODEL`, `JARVIS_GOOGLE_FREE_TIER`, `JARVIS_LLM_TIMEOUT_MS`;
    - `JARVIS_MODELS`, `JARVIS_MODEL_ROUTES`, `JARVIS_VISION_ROUTES`;
    - `JARVIS_QUOTA_ROUTE`, `JARVIS_QUOTA_RPD`, `JARVIS_QUOTA_RPM`, `JARVIS_QUOTA_TPM`, `JARVIS_QUOTA_INTERACTIVE_RESERVE`.

### 2026-12-09: Claude's desktop

- **What:** a sandboxed Linux desktop (`infra/desktop`, service `claude-desktop`: Xvfb 1280x800, XFCE, Firefox, noVNC) that Haiku 5.5 drives with the `computer_toolset_20260801` computer-use toolset. Tasks come from the console view "Claude's desktop" and run one at a time in jarvis-worker (queue `desktop-tasks`, `modules/desktop/runner.ts`).
- **Guardrails:** `ask_owner` before paying, sending, posting, signing up or agreeing to terms (the console shows Yes/No; 30 minutes, then no). It never types passwords: the owner signs in from the live view. It stops at `DESKTOP_MAX_STEPS` (40) model turns or the `DESKTOP_DAILY_CENTS` cap (100), and on the emergency stop. Calls go through the shared Anthropic quota as background requests, so a running task competes with phone calls for the per-minute budget.
- **Isolation:** the container gets no `.env`, only its agent token. It is only on the `nexus_desktop` network (Caddy and jarvis-worker), with no Postgres or Redis, 2 GB and 1 CPU, all capabilities dropped. The agent (port 8000) and noVNC (6080) are not published. The live view is `/claude-desktop/` behind Caddy `forward_auth`, using a one-minute ticket that turns into a 2-hour HttpOnly cookie.
- **Migration:** 0024, additive.
