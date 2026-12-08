# Jarvis desktop companion

**Status (2026-12-08): D1 built and integration-tested; D2–D6 not started. Nothing is deployed.** The architecture was approved by the owner on 2026-12-08 with the decisions below. The first audit was on `main` at `c717d8b`.

## Progress

| Step | State | Where |
|---|---|---|
| Gemini quota (prerequisite) | Built. Shared Postgres cap: provisional 15/day, real quota unverified. | `server` `d4f91d7`, [provider diagnostics](JARVIS_PROVIDER_DIAGNOSTICS.md) |
| Server for D1 | Built: Job pause/resume (between steps); approval-card fields (reason, tool, scope, reversibility from code) | `server` `743c708`, migration 0016 |
| **D1 desktop** | Built: Ask → Jarvis chat on server history (voice stays Classic); Jobs view with live server state, Pause/Resume/Cancel/Stop all; approval cards; tray notifications; Settings switch back to Classic | `main` `10a1e65` |
| D2 enrollment, master switch, command protocol | Not started | |
| D3 WebSocket (polling today: 5 s while a Job is unfinished, 30 s otherwise) | Not started | |
| D4–D6 vision step, named commands, keyboard/mouse | Not started | |

**D1 limits, stated plainly:**
- Pause, cancel and Stop all take effect between steps. A tool that is already running finishes; nothing interrupts it yet.
- Voice and wake-word questions still go to the classic assistant (`/api/v1/ai/chat`), because Jarvis chat has no tools, and the classic assistant is the one that can act on this PC by voice.
- Stop all Jobs is a button in the Jobs view. The tray item and Ctrl+Alt+End come with D2.

**D1 tests:**
- Tray: 67 unit tests pass (63 existing plus 4 for `JobWatch`).
- 8 integration tests in `JarvisIntegrationTests.cs` ran the real `NexusApiClient` against a throwaway API (migrations 0000–0016, Qwen) through a loopback tunnel. All passed:
  - sign-in and session restore;
  - chat history continued on a second client;
  - a memory saved on the web recalled in a new desktop conversation;
  - a Job's progress;
  - approve, a second approve refused, a tampered input digest refused, reject;
  - pause holding an approved action, then resume, cancel and Stop all;
  - an API and worker restart while a Job waited, with the same client reconnecting and finishing it;
  - the classic assistant.
- They skip unless `NEXUS_IT_URL` is set.
- The WPF views themselves were not driven by an automated UI test.
## Owner decisions (2026-12-08)

| Topic | Decision |
|---|---|
| Desktop integration | Approved as proposed. |
| PowerShell and terminal | **Option (a): named, allowlisted commands only.** No model-generated scripts, not even with per-run approval, until the owner explicitly authorizes that capability. |
| Naming | Jarvis's agentic tasks are **Jobs**. The app's Tasks page stays reminders only. |
| Master switch | "Allow Jarvis to control this PC" is **off by default**. |
| Keyboard and mouse | **Approval for every control session.** Never earns autonomy. |
| Emergency stop | Mandatory. |
| Order | Memory and skills foundations come before broad desktop autonomy. |
| Deploy | No production deploy without separate approval. |

## Audit of `apps/windows-tray`

| Area | Finding |
|---|---|
| Stack | WPF on .NET 10 (`net10.0-windows10.0.19041.0`); WinForms only for the tray icon and screen capture. Packages: ONNX Runtime (wake word), WebView2 (mail bodies), NAudio (microphone), System.Speech (offline fallback). Self-contained single-file build. |
| Structure | One `MainWindow` split into partial files per section: Home, Mail (+Extras), Tasks, Productivity, Palette (Ctrl+K), Voice, Wake, Settings, ServerActions, Alerts, PackageSheet, Chrome, Loader. Views are built in code (`RenderView()`, `Glass(...)` buttons) on top of `Theme.xaml`. Services in `Services/`. |
| Navigation | Overview, Inbox, Packages, Ask, Tasks (reminders), PC, Control, Servers, Settings. |
| Design system | `Theme.xaml`: layered charcoal (#0F0F12 stage, #16161A cards, #1D1D22 nested), one violet accent (#8F7BFE) with presets in `Accents.cs`, Plus Jakarta Sans + Libre Caslon Display, Lucide icons (`LucideIcon.cs`), motion in `Motion.cs`. |
| Backend communication | `NexusApiClient`: HTTPS only (plain http only for loopback), JSON over REST, 20 s timeout (longer for AI). **No WebSocket**: views refresh by polling. |
| Authentication | The owner signs in with password + TOTP as a `windows_desktop` client. The access token lives only in memory. The rotating refresh token is stored with DPAPI (current user, app-specific entropy) in `%LOCALAPPDATA%\Nexus\tray-session.bin`. All calls use the owner's `client:full` session. |
| Remote control | `RemoteControlAgent` polls `POST /api/v1/control/poll` every 1 s with a self-generated device id (`%LOCALAPPDATA%\Nexus\device-id.txt`). It runs screenshot (per screen, DPI-correct), close app (protected-process list), open app, media keys, open https URL, lock, sleep, restart, shutdown and cancel shutdown, then reports the result. Sleep, restart and shutdown need Confirm on the server. A tray balloon tells the owner when a screenshot is taken or an app closed. |
| Assistant | The "Ask" page calls `/api/v1/ai/chat` with the last 20 turns held in the app. It shows the actions taken, Confirm boxes for pending power commands, and screenshots. |
| Voice | Wake word "Jarvis" (openWakeWord ONNX on a 16 kHz NAudio stream), push-to-talk Ctrl+Shift+Space, recording to ~1 s of silence. Speech-to-text and text-to-speech go through the server (`/voice/transcribe`, `/voice/speak`), so the ElevenLabs key never reaches the PC. Piper and Windows speech are fallbacks. `voice.log` records wakes and errors. |
| Tests | `tests/Nexus.Tray.Tests`: 63 tests, all passing (`dotnet test`, SDK 10.0.404). |
| Separate service | `agents/windows-agent` (`Nexus.Agent`, Windows service): read-only telemetry with its own `ingest:pc` device token. It runs in session 0 and can not see or drive the desktop, so it stays a telemetry agent. |

### Weak points for Jarvis use

1. **Device identity is self-asserted.** Any owner session can poll as any device id. That is fine for today's button presses, but not for keyboard, mouse or shell control.
2. **The command queue is in memory on the server.** An API restart drops pending commands, and commands are not tied to a task step, so they can not be resumed or deduplicated.
3. **No push channel.** Approvals and Job progress would have to wait for a poll.
4. **The model can not see screenshots.** The assistant is told "you cannot see it".
5. **Chat history lives in the app**, so it does not carry over to the phone or the web.

## Reuse

| Existing piece | Plan |
|---|---|
| `NexusApiClient`, sign-in, DPAPI session | Reused as is. New Jarvis calls are added beside the old ones. |
| `RemoteControlAgent` poll loop and executors | Reused. A second loop next to it, `CompanionAgent`, runs Jarvis commands with the device credential and the command journal. The existing button-driven loop is untouched. |
| `Capture`, `ListScreens`, `AppLauncher`, `WindowCloser`, protected-process list | Reused by the Jarvis executors. |
| Voice: wake word, recorder, transcribe/speak, Piper fallback | Reused. Voice questions go to Jarvis chat once it has tools. |
| "Ask" page, Confirm boxes, screenshot display | Becomes the Jarvis page (chat, Jobs, approvals). Same layout and components; nothing new in the nav bar. |
| Tray balloons | Approval requests and Job results. |
| `Theme.xaml`, `Glass`, Lucide icons, `Motion` | All new UI uses them; no new styles. |
| `Nexus.Agent` service | Unchanged. |

## Secure communication

1. **Outbound only, HTTPS only.** The companion connects out through Caddy. No port opens on the PC.
2. **A device credential per machine** (policy below). Desktop commands are only handed to, and results only accepted from, that credential.
3. **Durable commands with uncertain-outcome handling** (protocol below).
4. **Push, with polling as fallback.** The app opens the existing realtime WebSocket (one-time ticket, then `wss://`) for Job progress, approval requests and new commands. If the socket drops, it falls back to polling.
5. **Results are untrusted.** Screenshots, window text and command output go back to the model as tool results (data), never as instructions.

## Device credential policy (`companion:desktop`)

| Requirement | Design |
|---|---|
| Narrow scope | A new `DeviceScope` value `companion:desktop`. It is accepted only by `/api/v1/jarvis/companion/*` routes. `requireScopes(["client:full"])` already rejects any token without that scope, so the credential can never call the rest of the API. Tests prove this per route group. |
| Bound to the device | Stored in the existing `devices` table (`platform = windows_desktop`, `device_fingerprint` = the app's device id). Every companion request sends `X-Nexus-Device-Id`; the server rejects a token whose row has a different fingerprint. |
| Enrollment | From the signed-in app, with a **fresh TOTP code** (step-up), so a stolen refresh token alone can not enroll a new machine. Owner-only. |
| Expiry | 30 days (`token_expires_at`, a new nullable column; existing agent tokens keep `null` = no expiry, unchanged). |
| Rotation | From 7 days before expiry, the app calls `/companion/rotate` with the current token and gets a new one. The old token stays valid for 5 minutes, then stops. A token past expiry can not rotate; the app re-enrolls (TOTP again). |
| Independent revocation | Listed in the Security Center as its own device; revoking it does not sign the owner out, and signing out does not revoke it. Revocation is checked on every request (no cache). |
| Storage | DPAPI, current user, entropy `Nexus.Tray.Companion.v1`, in `%LOCALAPPDATA%\Nexus\companion.bin`; written atomically like the session file. |
| Audit | Enroll, rotate, revoke and every use failure write `security_audit` rows, as pairing does today. |

## D2 command state machine (draft for implementation, 2026-12-08)

How the runner and the PC meet. It refines the protocol below.

**Runner.**
- A *device tool* (`device: true` in the registry) never runs in the worker. When its step executes (after approval, if it needs one), the runner inserts one `jarvis_device_commands` row and moves the step to the new status `dispatched`. The step's idempotency key becomes the command's unique key, and the Job moves to the new waiting state `AWAITING_DEVICE`.
- `dispatched` is not `running`: the crash rule (a running side-effect step becomes uncertain) does not apply. Pause, approve and cancel all enqueue an advance, but an advance returns at `AWAITING_DEVICE` without touching the step.
- When the PC reports a result, the server sets the step to `succeeded` or `failed` with that result, and the Job to `OBSERVING`, then enqueues an advance. From there the transcript backfill (`closeDecidedSteps`) gives the model the tool message.

**Command states.** Every transition is a conditional update (`WHERE state = expected`):

| From | To | When |
|---|---|---|
| — | `pending` | runner dispatch (expires 2 min after creation if no PC picks it up) |
| `pending` | `leased` | `/poll` by the Job's target device; lease 30 s; attempt + 1 |
| `leased` | `pending` | lease ran out before ack (nothing ran: safe to lease again, same key) |
| `leased` | `acknowledged` | `/ack`: the PC wrote `received` to its journal |
| `acknowledged` | `executing` | `/start`: refused if cancelled, expired, the Job is cancelled or paused, or the lease is gone; on yes the lease extends to the tool timeout + 30 s |
| `executing` | `succeeded` / `failed` | `/result`, accepted once per key; a repeat with the same outcome answers OK, a different one 409 |
| `pending` / `leased` / `acknowledged` | `cancelled` | Job cancel or emergency stop; `/start` then refuses |
| `pending` | `expired` | not picked up in 2 min (PC off, companion disabled, master switch off); step `failed`, "The PC did not pick it up" |
| `acknowledged` / `executing` | `uncertain` | lease ran out without a result; **never re-leased**; step `uncertain`, Job `AWAITING_INPUT` (the existing owner-resolves flow) |
| `uncertain` | `pending` / result / stays | `/reconcile` with the journal entry: `received` only → `pending` (it never ran); finished → that result; `started` without an outcome → stays uncertain for the owner |

**Cancel and stop** refuse to start. They do not interrupt an `executing` command until an executor honours a cancellation token and a test shows it.

**Verification** for a device change is the executor's own read-back, reported with the result: for example, the app it opened is found running, with its process id. `verify` checks that evidence and never passes without it. A read command has no side effect and no verify.

**First tools (protocol proof only):** `pc_disk_usage` (read, level 1) and `pc_open_app` (change, reversible: close it). Power, screenshots-to-model and input control come later.

**Target device:** the owner's most recently seen, unrevoked companion. With none enrolled, the tool fails with "No enrolled PC". The step records the device id at dispatch.

**On the PC:**
- The `CompanionAgent` polls only while it is enrolled **and** the master switch is on, so with the switch off commands expire unclaimed.
- Its SQLite journal holds key, state and outcome. It writes `received` before ack and `started` before acting. A key already `started` is never executed again.

## Command protocol (uncertain outcomes)

Each desktop action is a row in `jarvis_device_commands`, linked to its Job step and carrying the step's **unique idempotency key**.

**Server states:** `pending → leased → acknowledged → executing → succeeded | failed`, plus `cancelled`, `expired` and `uncertain`.

1. **Lease.** A poll or push delivers a `pending` command as `leased` with a lease (30 s). An unacknowledged lease that runs out returns the command to `pending`. This is safe because of step 3.
2. **Acknowledge.** The app writes the key to its local **command journal** (`%LOCALAPPDATA%\Nexus\companion-journal.db`, SQLite) as `received`, then acknowledges.
3. **Start (second phase).** Just before acting, the app calls `/start`. The server answers yes only if the command is not cancelled or expired, the lease is valid, the Job is not stopped, and (for input control) the session is approved and unexpired. The app writes `started` to its journal **before** it acts. If the key is already in the journal it never runs again; it reports what the journal says.
4. **Result.** The app writes the outcome to the journal, then reports it. Results are retried until the server accepts them; the server accepts each key once.
5. **Uncertain.** If a command is `acknowledged` or `executing` and its lease runs out with no result, the server marks it `uncertain` and **never replays it**. Reconciliation asks the app for the journal entry for that key:
   - `received` only: the action never ran. It may be leased again with the same key.
   - `started` without an outcome (crash mid-action): it stays `uncertain`, the Job moves to `AWAITING_INPUT`, and the owner decides.
   - finished: the server records the journal's result.
   - the app can not be reached: it stays `uncertain`, and the Job waits for the owner.
6. **Cancel and emergency stop.** Cancelling sets `cancelled` on every non-final command of the Job; `/start` then refuses, and an executing action is told to stop on its next check (input sessions check every event). The emergency stop does this for all Jobs, ends input control, and the app turns its master switch off.

Verification after a success (for example a screenshot showing the app opened) is a separate Job step, so "succeeded" means "the app reports it did it", and the Job reports "verified" only after that check.

## Permissions on the desktop

The server's permission engine decides first; the app adds its own checks:

| Capability | Level | Local rule in the app |
|---|---|---|
| Screenshot, list screens and windows | 1 Observe | Balloon each time |
| Open app, media keys, open https URL | 3 at first, 4 once earned | Same validation as today |
| Close app | 3 at first | Protected-process list |
| Lock | 3 | |
| Sleep, restart, shutdown | 3, always | 60 s warning |
| Keyboard and mouse | 3, **approval for every session** | Rules below |
| Named commands (option a) | per command: 1 for read-only, 3 for changes | Only commands compiled into the app run; the model chooses a name and validated parameters, never text that gets executed |

**Named commands** live in code in the app (for example `disk_usage`, `list_processes`, `flush_dns`, `restart_explorer`), each with a fixed program, fixed arguments and typed parameters. The server's tool registry lists the same names. Adding one is a code change in both places, reviewed and tested. Nothing runs elevated.

**Master switch** in Settings, "Allow Jarvis to control this PC", off by default. While it is off the app refuses every Jarvis command except reporting its own status.

**Emergency stop**: the tray menu item and Ctrl+Alt+End. It ends input control first (releasing keys and buttons), refuses the running step, tells the server to cancel all Jobs, and turns the master switch off.

### Keyboard and mouse rules

- A border around every screen and a banner ("Jarvis is controlling this PC, Ctrl+Alt+End to stop") stay visible for the whole session. Both are topmost, click-through windows.
- One approval opens one session for one Job, with a default limit of 5 minutes. The session ends at the limit; there is no silent extension.
- **The owner interrupts:** any physical mouse movement or key press ends the session at once. A low-level hook tells real input from simulated input (`LLMHF_INJECTED` / `LLKHF_INJECTED`).
- **On every end** (owner input, limit, cancel, emergency stop, disconnect, lock screen, UAC prompt or secure desktop, app exit): the app sends key-up for every key it pressed and button-up for every button it held, then removes the indicator.
- It also ends on disconnect (no server heartbeat for 10 s), session lock (`WTS_SESSION_LOCK`), and when the input desktop is not the default desktop (UAC/secure desktop: `OpenInputDesktop` check before every event).
- Input goes through `SendInput` from the app running as the signed-in user, never elevated. Windows itself blocks injection into elevated windows (UIPI); the app reports that as a failure rather than trying to get around it.

## Vision

Superseded by the provider work (see [JARVIS_PROVIDER_DIAGNOSTICS.md](JARVIS_PROVIDER_DIAGNOSTICS.md)). Image requests use only `JARVIS_VISION_ROUTES`, which are free OpenRouter models verified with a real image: Nemotron 3.5 Super VL, Nemotron 3 Nano Omni and `openrouter/free`; Gemma 4 is unverified. If every one fails, the request reports that the image could not be analysed; a text model never guesses. Gemini 4 Hydrogen on the Google key is not a vision route yet, because its image test got only 503s.

## Implementation breakdown

### Order and dependencies

| Step | Contents | Depends on |
|---|---|---|
| S1 (server, M2) | Jobs, steps, tool registry, permission engine, approvals, audit, `jarvis-worker`, realtime events. The existing assistant tools move behind the registry. | M1 |
| S2 (server, M3–M5) | Memory, dreaming, skills (owner's priority before broad desktop autonomy) | S1 |
| D1 (desktop) | Ask page → Jarvis chat with server history; Jobs list, progress and approval cards; approval balloons; old chat kept behind a setting | S1 |
| D2 (both) | Companion credential, master switch, emergency stop, command protocol and journal; the existing PC actions as Jarvis tools (screenshot, open, close, media, URL, lock, power) | S1 |
| D3 (both) | WebSocket client with poll fallback | D1 |
| D4 (both) | Vision step for screenshots | S1, D2 |
| D5 (both) | Named commands (option a) | D2 |
| D6 (both) | Keyboard and mouse sessions | D2, D3, S2 |

### Files that change

Server (`server` branch):

| File | Change |
|---|---|
| `packages/shared-types/src/index.ts` | `DeviceScope` gains `companion:desktop`; Jobs, approvals and companion DTOs |
| `apps/api/src/db/schema.ts` + new migrations | tables below; `devices.token_expires_at` |
| `apps/api/src/plugins/auth.ts` | expiry check; `X-Nexus-Device-Id` binding for companion tokens |
| `apps/api/src/modules/jarvis/` | new `jobs.ts`, `tools.ts`, `permissions.ts`, `companion.ts` (enroll, rotate, poll, ack, start, result, reconcile), `vision.ts`; `gateway.ts` gets image content and the vision model list; `routes.ts` gains routes |
| `apps/api/src/jarvis-worker.ts` (new entrypoint) | Job execution, lease expiry sweeper, reconciliation |
| `apps/api/src/modules/realtime/` | Redis pub/sub relay into `RealtimeHub` |
| `apps/api/src/routes/security.routes.ts` | companion devices listed and revocable |
| `apps/api/src/config/env.ts` | `JARVIS_VISION_MODELS`, lease and session timings |
| `infra/docker-compose.yml` | `jarvis-worker` service (same image, memory limit) |

Desktop (`main` branch, `apps/windows-tray`):

| File | Change |
|---|---|
| `Services/NexusApiClient.cs` | Jarvis chat, Jobs and approvals calls; companion calls with the device token |
| `Services/CompanionCredentialStore.cs` (new) | DPAPI storage, rotation |
| `Services/CommandJournal.cs` (new) | SQLite journal (adds `Microsoft.Data.Sqlite`, already used by `Nexus.Agent`) |
| `Services/CompanionAgent.cs` (new) | lease/ack/start/result loop and executors, reusing `Capture`, `AppLauncher`, `CloseApp` |
| `Services/NamedCommands.cs` (new) | the allowlisted command table |
| `Services/InputSession.cs` (new, D6) | `SendInput`, hooks, held-key tracking, lock/UAC/disconnect watchers |
| `ControlIndicator.cs` (new, D6) | border and banner windows |
| `Services/RealtimeClient.cs` (new, D3) | ticket + `ClientWebSocket`, poll fallback |
| `MainWindow.xaml.cs` (Ask page) | Jarvis chat, Jobs, approval cards |
| `MainWindow.Settings.cs` | master switch, enrolled state, emergency stop |
| `TrayIcon.cs` | emergency stop item, approval balloons |
| `App.xaml.cs` | Ctrl+Alt+End global hotkey; start `CompanionAgent` only when enrolled and the switch is on |

`RemoteControlAgent.cs`, `/api/v1/ai/chat` and `/api/v1/control/*` stay as they are throughout.

### New API endpoints

All under `/api/v1/jarvis`. Owner session (`client:full`) unless marked *device*:

| Endpoint | Purpose |
|---|---|
| `POST /jobs`, `GET /jobs`, `GET /jobs/:id` | create and inspect Jobs |
| `POST /jobs/:id/approve`, `POST /jobs/:id/cancel` | approve a pending step (or an input session); cancel |
| `POST /stop` | emergency stop for every Job and input session |
| `GET /activity` | tool calls, decisions, audit |
| `POST /companion/enroll` | needs a TOTP code; returns the device token once |
| `POST /companion/rotate` *device* | new token, old one valid for 5 more minutes |
| `POST /companion/poll` *device* | heartbeat and leases (fallback to WebSocket push) |
| `POST /companion/commands/:id/ack` *device* | journal written |
| `POST /companion/commands/:id/start` *device* | permission to act now |
| `POST /companion/commands/:id/result` *device* | outcome, accepted once per key |
| `POST /companion/reconcile` *device* | journal entries for keys the server holds as uncertain |
| `GET /companion/devices`, `DELETE /companion/devices/:id` | list and revoke (also shown in the Security Center) |

WebSocket events: `jarvis.job`, `jarvis.step`, `jarvis.approval`, `jarvis.companion.command`, `jarvis.companion.stop`.

### Database changes

| Table | Key columns |
|---|---|
| `jarvis_jobs` | user_id, conversation_id, objective, state, plan, outcome, verification, cancel_requested, created/updated |
| `jarvis_job_steps` | job_id, seq, tool_id, input, input_digest, status, idempotency_key (unique), result, verified |
| `jarvis_approvals` | step_id or input-session id, input_digest, expires_at, decided_at, decision |
| `jarvis_audit` | actor, tool_id, job_id, decision, input digest, result summary |
| `jarvis_permissions` | scope, level, granted_at, revoked_at |
| `jarvis_device_commands` | device_id → devices, step_id, idempotency_key (unique), kind, args, state, lease_expires_at, attempt, acknowledged_at, started_at, finished_at, result, error |
| `jarvis_input_sessions` | device_id, job_id, approval_id, started_at, expires_at, ended_at, end_reason |
| `devices` | + `token_expires_at` (nullable) |

All tables are additive; existing tables are untouched apart from one nullable column.

### Security and permission changes

- New scope `companion:desktop`, device-bound, 30-day expiry with rotation, TOTP step-up to enroll, independent revocation.
- Server-side permission checks before every tool call, using levels from the security model; keyboard/mouse and power are permanently level 3.
- Local enforcement in the app: master switch, emergency stop, allowlist, protected processes, input-session rules.
- No shell text from the model anywhere (option a). The tool registry rejects any tool definition with a free-form command field (a test guards this).

### Test coverage

Server (Vitest, in-memory repositories plus throwaway-Postgres checks for the SQL):
- A companion token gets 403 on `client:full` routes (mail, control, profile, chat); the wrong `X-Nexus-Device-Id` gets 401; an expired, rotated-out or revoked token gets 401; enrollment fails without a valid TOTP code.
- Command protocol: a lost lease before ack is re-leased; a lost result after `started` becomes `uncertain` and is never re-leased; reconcile for each journal state; one result accepted per key; `/start` refused after cancel or emergency stop; Job pause on `uncertain`.
- Approvals expire; a changed input digest needs a new approval; revoking a permission blocks the next call.
- Every tool call writes an audit row.
- Vision: only `JARVIS_VISION_MODELS` get images; all failing gives a truthful error.

Desktop (xUnit, existing 63 kept):
- Credential store round-trip and refusal under another DPAPI scope.
- Journal: a key already `started` is never executed again; the outcome survives a restart.
- Agent: refuses everything while the master switch is off; emergency stop ends the session and switches it off.
- Input session (with a fake `SendInput`): every pressed key and held button is released on each end reason; owner input ends it; the 5-minute limit; lock and UAC desktop stop it.
- Named commands: unknown names refused; parameters validated; no command builds a command line from free text.
- API client: Jarvis calls and companion calls use the right token.

### Rollback

- **Server:** every change is additive. Rollback = retag `nexus-backend:rollback-<date>` as `latest` and recreate `nexus-api`, `nexus-worker` and `jarvis-worker` (or stop `jarvis-worker`). New tables are ignored by older code. The `devices.token_expires_at` column is nullable and unused by older code.
- **Kill switch without a deploy:** `JARVIS_COMPANION_ENABLED=false` in `.env` makes all `/companion/*` routes answer 503, and the app idles.
- **Desktop:** the previous single-file build is kept as `Nexus.Tray.previous.exe` beside the current one. Rolling back means swapping the file. The old chat, control and voice paths never stop working, so an older app keeps running against the newer server.
- **Per device:** revoke the companion credential in the Security Center.
