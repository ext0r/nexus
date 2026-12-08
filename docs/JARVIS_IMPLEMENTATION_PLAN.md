# Jarvis implementation plan

Milestones are deployable on their own. A milestone is done when its acceptance tests pass, it is pushed to `server`, and it is deployed after the owner confirms.

| # | Milestone | Contents |
|---|---|---|
| 0 | Audit | This file, the [architecture](JARVIS_ARCHITECTURE.md), the [audit](JARVIS_INFRASTRUCTURE_AUDIT.md) and the [security model](JARVIS_SECURITY_MODEL.md). |
| 1 | Foundation | Model gateway with fallback and per-attempt logging; server-side conversations; `/api/v1/jarvis/chat` and `/conversations`. No tools yet. |
| 2 | Agency | LangGraph spike, then the orchestrator, tasks and steps, the tool registry (existing assistant tools first), the permission engine, approvals, audit, `jarvis-worker`, Redis → WebSocket events, streaming, `/tasks`, `/activity`, `/integrations`. |
| 3 | Memory | pgvector, `jarvis_memories`, extraction after each conversation, hybrid retrieval, `/memory` CRUD with provenance and status. |
| 4 | Dreaming | Consolidation job, duplicate merging, proposals for uncertain or destructive changes. |
| 5 | Skills | Skill files + registry, versions and rollback, tests, "turn this into a skill", stacks. |
| 6 | Workspace | Jarvis workspace in the web console (chat, tasks, memory, skills, integrations, activity, voice, settings), responsive; then desktop and iPhone parity. |
| 7 | Desktop companion | Jarvis tools on the existing outbound WPF agent, with scopes, a status indicator and an emergency disconnect. |

## Acceptance checklist

| # | Test | Milestone | Status |
|---|---|---|---|
| 1 | A conversation survives a restart | 1 | Passed against a throwaway PG16: written, DB container restarted, read back intact. Production check after deploy. |
| 2 | Memory survives a model switch | 3 | |
| 3 | Recall from a previous conversation | 3 | |
| 4 | Uncertain memories are marked | 3 | |
| 5 | A demonstrated workflow becomes a skill | 5 | |
| 6 | A skill is reused in another conversation | 5 | |
| 7 | A stack runs several skills | 5 | |
| 8 | Failed tools give truthful errors | 1 (model), 2 (tools) | Model part passed: owner's message kept, no invented reply, failed attempt logged. |
| 9 | Interrupted tasks resume safely | 2 | |
| 10 | Duplicate actions are prevented | 2 | |
| 11 | Approval-required actions pause | 2 | |
| 12 | Revoked permissions apply at once | 2 | |
| 13 | Every tool call is audited | 2 | |
| 14 | Nexus shows live task progress | 2 + 6 | |
| 15 | Mobile reaches the same Jarvis | 6 | Server side ready: conversations are stored per user, not per device. |
| 16 | Completion requires verification | 2 | |

## Risks

| Risk | Mitigation |
|---|---|
| AgentRouter can not be used | OpenRouter serves the same model family; the gateway takes any OpenAI-compatible endpoint if an approved route appears. |
| Cost from long agent loops | Per-task step and token caps, logged per attempt; the owner sees spend in Activity. |
| Prompt injection through mail or web content | Untrusted-data handling plus code-enforced approvals (security model). |
| 2 vCPU, no swap | Separate worker with resource limits; swap before the browser service. |
| Stale worker image | Recreate both containers on every deploy; keep a rollback tag. |
| LangGraph not fitting the stack | Decided by a spike, with a plain Postgres state machine as the fallback. |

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
- **Tested:** `tsc` clean. Vitest: 33 files, 103 tests pass (2 new files, 8 new tests: fallback order and retries, truthful failure, history replay, user isolation, auth). Migrations 0000–0010 on a fresh PG16 + Timescale, re-run as a no-op, data intact after a DB restart.
- **Failed:** nothing.
- **Remains:** deploy of M1 (waiting for the owner's go-ahead), then Milestone 2.
