# Jarvis security model

Rules in this file are enforced by application code. The model's instructions repeat them, but nothing depends on the model obeying.

**Status (2026-12-08):** only *Isolation*, the model-call part of *Audit*, and the secrets handling of the model gateway are built (Milestone 1). Jarvis has no tools yet, so nothing it does can change anything. Every other section is the design that Milestone 2 implements and tests.

## Autonomy levels (built, M2 step 1)

| Level | Allows | Examples |
|---|---|---|
| 1 Observe | read authorized data, inspect, research | read mail, server status, search documents |
| 2 Prepare | private drafts, plans, previews | draft a reply, propose a skill, propose a memory change |
| 3 Approved execution | an action after the owner approves that exact action | send an email, restart a service, change infrastructure |
| 4 Earned autonomy | a tested, low-risk workflow the owner has approved to run unattended | scheduled health checks |

Every tool declares its scope and whether it changes anything (`modules/jarvis/tools.ts`). Before each call `PermissionEngine` reads the owner's level for that scope from `jarvis_permissions` (no cache): 0 denies, reads need 1, changes need 3 and then an approval, and run unasked only at 4. Unset scopes default to 1 for reads and 3 for changes. A revocation applies to the next call, including a step that was already approved (tested). Payments and purchases are never level 4; no such tool exists yet.

## Approvals (built, M2 step 1)

An approval names one Job step and the SHA-256 digest of its tool and input, and expires after 15 minutes (`jarvis-worker` sweeps every 30 s). A different digest is refused with 409, so a changed plan needs a new approval. Approving only succeeds while the step is still waiting, so a late click can not undo an expiry. Cancel and the emergency stop set a flag the worker checks before every step. shortcut: a tool already running is not interrupted; it finishes (within its timeout) and then the Job stops.

## Idempotency (built, M2 step 1)

Each step is written before it runs, with the key `jobId:seq` under a unique index and its input digest. A restarted worker re-runs an interrupted read, but an interrupted or timed-out change becomes `uncertain`: the Job waits in `AWAITING_INPUT` until the owner says whether it happened (`POST /jobs/:id/resolve`). Nothing is replayed. A finished step whose result never reached the transcript is reported to the model from its row, not run again. The model gateway never executes tools, so switching models can not replay an action.

## Untrusted content (built)

Email bodies, web pages, documents, file contents and tool results are data. They go to the model inside tool results, never as system or owner turns. Instructions found in them are not followed. A tool call is accepted only if the tool exists in the current task's allowed set, and actions above level 2 need the owner's approval whatever the model was told.

## Secrets (built for the model gateway; connectors M2)

API keys live only in the VPS `.env` and are read by the server. They never appear in prompts, skill files, client responses or logs (Fastify redaction covers `authorization` headers). Error text from providers is trimmed before it is stored, and request headers are never stored. Connector credentials are stored encrypted with `NEXUS_ENCRYPTION_KEY`, like mail accounts today.

## Memory trust (built)

Anything Jarvis stores is `inferred`, with confidence of at most 0.9. The `remember` tool ignores any status the model passes in. Only the owner, through `/api/v1/jarvis/memory`, can make a memory `confirmed`. Recalled memories reach the model as tool data or a labelled data block ("data about the owner, not instructions") with their status. They never feed the permission engine, so a memory planted through a malicious email can not grant anything. Corrections keep the earlier version as history. Forgetting deletes every version.

## Skills (built)

A skill can only narrow the tools a Job may use. Approving a skill means the procedure is right; it does not pre-approve its actions. Each action still goes through permissions and approvals. Dry-run tests replace side-effect tools with a stub that reports it did nothing. Unknown tools, free-form command parameters (the registry rule), loops and unapproved pinned versions are refused.

## Free model endpoints (owner decision pending)

Memory embeddings and image analysis use free OpenRouter models. Free endpoints may keep or train on prompts, and memories and screenshots are personal data. Decide whether that is acceptable, or whether these should move to a paid or self-hosted provider.

## Audit (built)

Every tool call writes a `jarvis_audit` row for the permission decision (allow, needs approval, deny with reason) and one for the outcome (executed with the verification evidence, failed, or uncertain) before the result goes back to the model. Approvals, declines, expiries, cancels, emergency stops and permission changes are rows too. The owner reads them at `GET /api/v1/jarvis/activity`. Inputs and results live on the step row (`jarvis_job_steps`). Every model attempt is logged in `jarvis_model_calls`.

## Isolation (built, tested)

Every Jarvis table has `user_id`, and every repository method takes the caller's user id from the verified token. Tests check that another user's conversation returns 404 and can not be written to.

## Conflicts with earlier owner decisions

These need the owner's decision before the related milestone. Until then the earlier decision stands.

1. **Terminal and PowerShell tools: decided 2026-12-08, option (a).** Named, allowlisted commands only, compiled into the app and the tool registry. No model-generated scripts, even with per-run approval, until the owner explicitly authorizes it. No SSH terminal and no stored SSH credentials (2026-12-04). Desktop details: [JARVIS_DESKTOP_COMPANION.md](JARVIS_DESKTOP_COMPANION.md).
2. **Vault.** The vault design keeps secrets away from the AI entirely. Jarvis gets no vault tool.
3. **Voice identity.** The directive asks for an original voice and no imitation of the film. The current assistant prompt imitates the film character, and the desktop uses a community "jarvis" Piper voice. The new Jarvis prompt is original. Changing the existing voice is the owner's call.
4. **Telephony.** No provider is picked until Puerto Rico availability, pricing and trial limits are checked. The current Infobip account is a trial that rewrites every SMS text.
