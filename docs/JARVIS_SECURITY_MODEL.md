# Jarvis security model

Rules in this file are enforced by application code. The model's instructions repeat them, but nothing depends on the model obeying.

**Status (2026-12-08):** only *Isolation*, the model-call part of *Audit*, and the secrets handling of the model gateway are built (Milestone 1). Jarvis has no tools yet, so nothing it does can change anything. Every other section is the design that Milestone 2 implements and tests.

## Autonomy levels (design, M2)

| Level | Allows | Examples |
|---|---|---|
| 1 Observe | read authorized data, inspect, research | read mail, server status, search documents |
| 2 Prepare | private drafts, plans, previews | draft a reply, propose a skill, propose a memory change |
| 3 Approved execution | an action after the owner approves that exact action | send an email, restart a service, change infrastructure |
| 4 Earned autonomy | a tested, low-risk workflow the owner has approved to run unattended | scheduled health checks |

Every tool declares its scope and minimum level. Before each call the permission engine checks the scope grant, the level, and for level 3 a live, unexpired approval tied to that task step's input digest. A revoked grant takes effect on the next call because grants are read from the database each time, not cached. Payments and purchases are never level 4.

## Approvals (design, M2)

An approval names one task step and the digest of its input, and expires (default 15 minutes). If the plan changes the input, it needs a new approval. Cancel and the emergency stop set a flag that the worker checks before every step and while waiting on a tool.

## Idempotency (design, M2; the gateway part is built)

Each side-effecting step gets an idempotency key (task id + step number + input digest) under a unique index. A resumed or retried task skips steps whose key is already marked done and re-verifies them instead of repeating them. The model gateway never executes tools, so switching models can not replay an action.

## Untrusted content (M1 prompt rule built; tool-result handling M2)

Email bodies, web pages, documents, file contents and tool results are data. They go to the model inside tool results, never as system or owner turns. Instructions found in them are not followed. A tool call is accepted only if the tool exists in the current task's allowed set, and actions above level 2 need the owner's approval whatever the model was told.

## Secrets (built for the model gateway; connectors M2)

API keys live only in the VPS `.env` and are read by the server. They never appear in prompts, skill files, client responses or logs (Fastify redaction covers `authorization` headers). Error text from providers is trimmed before it is stored, and request headers are never stored. Connector credentials are stored encrypted with `NEXUS_ENCRYPTION_KEY`, like mail accounts today.

## Audit (model calls built; tool calls M2)

Every tool call writes a `jarvis_audit` row (allowed, denied or approved; who approved it; a digest of the input and a summary of the result) before the result goes back to the model. Every model attempt is already logged in `jarvis_model_calls` (M1).

## Isolation (built, tested)

Every Jarvis table has `user_id`, and every repository method takes the caller's user id from the verified token. Tests check that another user's conversation returns 404 and can not be written to.

## Conflicts with earlier owner decisions

These need the owner's decision before the related milestone. Until then the earlier decision stands.

1. **Terminal and PowerShell tools: decided 2026-12-08, option (a).** Named, allowlisted commands only, compiled into the app and the tool registry. No model-generated scripts, even with per-run approval, until the owner explicitly authorizes it. No SSH terminal and no stored SSH credentials (2026-12-04). Desktop details: [JARVIS_DESKTOP_COMPANION.md](JARVIS_DESKTOP_COMPANION.md).
2. **Vault.** The vault design keeps secrets away from the AI entirely. Jarvis gets no vault tool.
3. **Voice identity.** The directive asks for an original voice and no imitation of the film. The current assistant prompt imitates the film character, and the desktop uses a community "jarvis" Piper voice. The new Jarvis prompt is original. Changing the existing voice is the owner's call.
4. **Telephony.** No provider is picked until Puerto Rico availability, pricing and trial limits are checked. The current Infobip account is a trial that rewrites every SMS text.
