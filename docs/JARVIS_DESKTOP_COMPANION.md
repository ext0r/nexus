# Jarvis desktop companion

**Status (2026-12-08): D1–D5 are built and integration-tested on a throwaway stack. D6 (keyboard and mouse) is built and unit-tested; its real-desktop test is written but not yet run (see D6 below). Nothing is deployed.** The architecture was approved by the owner on 2026-12-08 with the decisions below. The first audit was on `main` at `c717d8b`.

## Progress

| Step | State | Where |
|---|---|---|
| Gemini quota (prerequisite) | Built. Shared Postgres cap: provisional 15/day, real quota unverified. | `server` `d4f91d7`, [provider diagnostics](JARVIS_PROVIDER_DIAGNOSTICS.md) |
| Server for D1 | Built: Job pause/resume (between steps); approval-card fields (reason, tool, scope, reversibility from code) | `server` `743c708`, migration 0016 |
| **D1 desktop** | Built: Ask → Jarvis chat on server history (voice stays Classic); Jobs view with live server state, Pause/Resume/Cancel/Stop all; approval cards; tray notifications; Settings switch back to Classic | `main` `10a1e65` |
| D2 server: companion credential | Built and tested. Enrol with a fresh 2FA code (locks after wrong codes); `companion:desktop` only on `/jarvis/companion/*` (403 on 25 owner and agent routes); bound to the machine (`X-Nexus-Device-Id`); 30 days, rotation in the last 7 with a 5-minute grace; revoke in the Security Center; kill switch `JARVIS_COMPANION_ENABLED` (default off) | `server` `99b9ee5`, `cecf7b3`, migration 0017 |
| D2 server: command protocol | Built and tested (in-memory protocol tests, plus Postgres races with two pools) | `server`, migration 0018 |
| D2 desktop: enrollment UI, DPAPI credential, journal, agent, master switch, emergency stop | Built and tested (11 agent unit tests, plus an end-to-end test against a throwaway API). The Settings card and tray item were compiled but never displayed on screen. | `main` `59d7213` |
| D3 server: shared command service, attempt fencing, owner's runtime switch, companion WebSocket, machine key, server-side argument validation | Built and tested (see the D3 test record) | `server` `5c17ced`…`18c2cb6`, migration 0019; wire reference: [JARVIS_COMPANION_PROTOCOL.md](JARVIS_COMPANION_PROTOCOL.md) |
| D3 desktop: machine key (DPAPI), signed calls, socket link with polling fallback, connection state in Settings, emergency stop over the live link | Built and tested (unit tests, plus an end-to-end test against a throwaway API). The Settings card was compiled but not displayed on screen. | `main` `6a85f76` |
| D4 PC vision: approved screenshot, analysed by Claude Haiku 5.5 only | Built and tested (see the D4 test record) | `server` `8bd2e9b`, `main` `aeec4f4`; no migration |
| D5 named PC commands, plus the screenshot privacy boundary | Built and tested (see the D5 test record) | `server` `1353c82`, `8a3dbfb`; `main` `b0eeaef`, `cf41870`; no migration |
| D6 keyboard and mouse | Built (server `ab21887`, tray `85f3a81`). Server, tray unit and real-Postgres tests pass. The real-desktop test is not run yet. | See "D6" below |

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
4. **Push, with polling as fallback (D3).** The companion has its own WebSocket, `/api/v1/jarvis/companion/ws`, separate from the owner's realtime socket. A single-use ticket goes in the first message, then a machine-key proof. The socket only announces work; the PC pulls through the same service as HTTPS. If the socket drops, the PC polls over HTTPS. Details: [JARVIS_COMPANION_PROTOCOL.md](JARVIS_COMPANION_PROTOCOL.md).
5. **Results are untrusted.** Screenshots, window text and command output go back to the model as tool results (data), never as instructions.

## Device credential policy (`companion:desktop`)

| Requirement | Design |
|---|---|
| Narrow scope | A new `DeviceScope` value `companion:desktop`. It is accepted only by `/api/v1/jarvis/companion/*` routes. `requireScopes(["client:full"])` already rejects any token without that scope, so the credential can never call the rest of the API. Tests prove this per route group. |
| Bound to the device | Stored in the existing `devices` table (`platform = windows_companion`, `device_fingerprint` = the app's device id). Every companion request sends `X-Nexus-Device-Id`; the server rejects a token whose row has a different fingerprint. The device id alone is not proof. Since D3, every request and the socket are also signed with the PC's machine key (`devices.public_key`), so a stolen token plus a copied device id is refused. |
| Enrollment | From the signed-in app, with a **fresh TOTP code** (step-up), so a stolen refresh token alone can not enroll a new machine. Owner-only. |
| Expiry | 30 days (`token_expires_at`, a new nullable column; existing agent tokens keep `null` = no expiry, unchanged). |
| Rotation | From 7 days before expiry, the app calls `/companion/rotate` with the current token and gets a new one. The old token stays valid for 5 minutes, then stops. A token past expiry can not rotate; the app re-enrolls (TOTP again). |
| Independent revocation | Listed in the Security Center as its own device; revoking it does not sign the owner out, and signing out does not revoke it. Revocation is checked on every request (no cache). |
| Storage | DPAPI, current user, entropy `Nexus.Tray.Companion.v1`, in `%LOCALAPPDATA%\Nexus\companion.bin`; written atomically like the session file. |
| Audit | Enroll, rotate, revoke and every use failure write `security_audit` rows, as pairing does today. |

## D2 test record (2026-12-08)

**Server (vitest).** 188 tests pass. New in D2:
- `companion.test.ts`, 6 tests:
  - a companion token gets 403 on 25 routes across every owner and agent group;
  - it is bound to the machine;
  - enrolment needs 2FA and a fresh code, a code works once (also across sign-in), and wrong codes lock it;
  - pairing can not mint one;
  - 30-day expiry, rotation, 5-minute grace;
  - revoking the owner's session leaves the credential working; revoking the credential leaves the owner signed in;
  - the kill switch.
- `device-commands.test.ts`, 7 tests:
  - one delivery per command; another PC can not see or touch it;
  - approval card names the PC; read-back verification;
  - no enrolled PC means no command;
  - a lost lease is delivered again under the same key; an executing command that goes silent becomes uncertain and is never delivered again; a late confirmed result settles it;
  - cancel and emergency stop refuse to start, and a running action is waited for;
  - pause and resume do not re-plan;
  - decline and reconcile;
  - a dry run never reaches the PC.

**Postgres** (`scripts/jarvis-db-check.ts`, throwaway container, migrations 0000–0018). All pass:
- one command per step when dispatching twice at once;
- 8 concurrent polls from 2 pools deliver each of 10 commands exactly once;
- `/start` racing cancel: one wins;
- two results for one key: one is recorded;
- sweep.

**Desktop (xunit).** 78 pass:
- `CompanionAgentTests`, 11 tests:
  - runs once; a duplicate delivery is never run again;
  - after a crash mid-action it reconciles instead of running;
  - a finished but unreported result is sent after a restart;
  - with control off it declines;
  - an unlisted command is declined;
  - a refused start runs nothing;
  - a 401 surfaces;
  - rotation;
  - a torn journal line is ignored;
  - its own allowlist.

**End to end** (throwaway `jit-*` stack on the VPS, Qwen only, companion enabled). The 8 D1 integration tests pass. Then `CompanionIntegrationTests.EnrollRunRefuseAndRevoke` passes in 27 s:
- enrolment is refused before 2FA, then succeeds with a fresh code;
- the expiry is 30 days;
- another machine id gets 401; the owner's token on companion routes gets 403; the companion token on `/jarvis/jobs` gets 403;
- a real disk read through the queue gives COMPLETED;
- an approved `pc_open_app` with control off is declined, so nothing opens;
- after revocation the companion gets 401 while the owner stays signed in.

The database afterwards showed both commands at 1 attempt, the credential revoked, and the audit rows `companion_enrolled`, `companion_device_mismatch` and `device_revoked`. The stack was removed by name; production was unchanged.

**Review fixes (advisor, 2026-12-08):**
- **Cancel outcome.** A Job cancelled while a PC action ran now ends with what that action really did: finished, failed, or "may or may not have happened; check it" if it went silent. Tested, including lease expiry during cancel.
- **Dry runs.** They stub every device tool, reads included.
- **Dispatch race.** Two dispatches at once could collide on `step_id`. Found by the Postgres check, and fixed: any unique conflict now means "already dispatched". Three clean runs since.
- **Rotation on Postgres.** Two rotations racing: one wins. The old token works during its grace, stops after it, and can not rotate again. Revocation refuses the current token.
- **Agent.** A rejected report no longer blocks later commands. It refuses while running elevated. Apps launch by full path.

**Evidence levels:**
- **End to end:** enrolment, machine binding, the scope wall, a real read through the queue, decline with control off, revocation.
- **Postgres:** delivery once, start against cancel, one result per key, sweep, rotation.
- **In memory only:**
  - server restart with a command in flight;
  - cancel and emergency stop during a run;
  - token expiry;
  - a late result after uncertain;
  - reconcile after a PC restart.

**Not proven:**
- `pc_open_app` has never launched anything for real. Only the fake executor and the declined path ran. The process names (Notepad, CalculatorApp, mspaint) and the Paint alias path are unverified, and an app that was already open may start no new process, so the read-back could fail.
- With Qwen, no step had a "why" sentence (`reason` was empty on the cards).
- Settings and the tray item have never been displayed.
- Ctrl+Alt+End is registered when the window handle is created. A `--tray` start now creates the handle without showing the window (`main`, after `59d7213`). It has not been pressed in a live session. If another app owns the shortcut, registration fails silently; the tray item always works.
- Cancel does not interrupt a running action. The two built actions finish within seconds.

## D3 test record (2026-12-08)

The wire reference is [JARVIS_COMPANION_PROTOCOL.md](JARVIS_COMPANION_PROTOCOL.md). Test numbers follow the D3 brief.

| # | Test | Evidence |
|---|---|---|
| 1 | A valid ticket connects | Server socket test, real loopback listener; tray end-to-end |
| 2 | An expired ticket is refused | Server socket test |
| 3 | A reused ticket is refused | Server socket test |
| 4 | A ticket bound to another companion is refused | Server socket test: a ticket authenticates only its own device row, and the proof must match that row's key. Signature tests cover a stolen token with another key, and the tray end-to-end shows `SIGNATURE_INVALID` and `DEVICE_MISMATCH` |
| 5 | A revoked companion is refused | Server socket test; tray end-to-end: revoking in the Security Center closed the live socket, and the tray asked to enroll again |
| 6 | An expired credential is refused | Server socket test: ticket refused, and the live socket closed on the 5-second check |
| 7 | The kill switch prevents connections | Server socket test: `JARVIS_COMPANION_ENABLED=false` and the owner's switch |
| 8 | No ticket or credential in logs | Server: captured debug log after success, reuse and mismatch. Tray: the link log in the end-to-end run |
| 9 | Command delivered over the socket | Server socket test; tray end-to-end: a real disk read with zero HTTPS polls or command calls while connected |
| 10 | Ack updates durable state | Server socket test (the store row) |
| 11 | Result updates the Job | Server socket test; tray end-to-end (Job COMPLETED) |
| 12 | A duplicate notification doesn't execute twice | Server socket test (a second poll leases nothing); tray agent journal tests |
| 13 | Polling and socket can't claim the same command | **Postgres**: socket and HTTPS polls at once from two pools, 8 commands each delivered once; start racing over both, one executing row. Also in-memory wiring |
| 14 | Lease expiry and recovery | **Postgres**: the sweep; the stale-delivery race (attempt 1 vs 2); attempt fencing over HTTPS |
| 15 | An uncertain execution isn't replayed | D2 Postgres and protocol tests (unchanged); tray: `started` → reconcile, never run |
| 16 | Journal reconciliation after reconnect | Tray agent tests: lost start reply → `not_started` → reconcile `refused` → a new delivery may run once; server: a retried start after a stop is refused |
| 17 | A disconnect falls back to polling | Tray end-to-end: socket dropped → Polling fallback → a disk read delivered over HTTPS |
| 18 | A reconnect restores the socket | Tray end-to-end: Connected again with exactly one fresh ticket |
| 19 | A server restart doesn't duplicate commands | Tray end-to-end: API and worker restarted while connected → Disconnected → Connected; executor count unchanged |
| 20 | A companion restart doesn't duplicate commands | Tray agent tests (journal across a new process); D2 end-to-end |
| 21 | Credential rotation is safe | D2 tests (conditional rotate, Postgres race); token rotation keeps the machine key (server signature test after rotation) |
| 22 | Revocation ends an active connection | Server socket test; tray end-to-end |
| 23 | The kill switch ends active delivery | Server: switch → socket closed, poll and start refused, a running action's result still accepted. Tray end-to-end |
| 24 | Malformed or oversized messages are refused | Server socket test: bad JSON, unknown type, extra field, binary, >16 KiB (1009), rate limit |
| 25–29 | Tool argument validation | Server `5c17ced`: allowlisted ids, paths, shell strings, extra fields, bad disk-usage arguments, never queued |

**Results on 2026-12-08:**

**Server**
- `tsc` is clean.
- Vitest: 44 files, 208 tests pass.
- `jarvis-db-check` on a throwaway Postgres: 40 checks pass. All 20 migrations (0000–0019) applied.

**Tray**
- Build: 0 warnings.
- Unit tests: 93 pass, 9 skipped. The 9 are the integration tests, which skip without `NEXUS_IT_URL`.

**Throwaway VPS stack (production untouched)**
- All 8 D1 Jarvis integration tests pass.
- The companion end-to-end test passes (1 min 57 s).

**Two failed runs, both caused by my setup or test, not by the product:**
- The first D1 run failed four tests because I started the worker before the API had migrated.
- The first companion run expected 403 where an unsigned companion token now gets 401 `SIGNATURE_REQUIRED`. The assertion was updated.

**Not proven:**
- **TLS and Caddy.** The tests used plain `ws` through an SSH tunnel. `wss://` through Caddy (`@realtime` now includes the companion path) is untested.
- **The UI was never displayed.** The Settings connection line was compiled, never shown on screen.
- **Sleep and wake** is wired to `PowerModeChanged`; a real sleep was not tested.
- **Emergency stop** was tested through the link's API. Ctrl+Alt+End and the tray item were not pressed.
- **`pc_open_app`** was never launched for real.
- **TPM.** The machine key is software-protected (DPAPI); no TPM is used.

## D2 command state machine (server built, 2026-12-08)

How the runner and the PC meet. It refines the protocol below. The advisor reviewed the draft, and six corrections are built in.
Code: `device-commands.ts`, `device-tools.ts`, `companion.routes.ts` and `jobs.ts` (`dispatch`, `awaitDevice` and `cancel`). Tests: `device-commands.test.ts`, plus the Postgres races in `scripts/jarvis-db-check.ts`.

**Runner (the one writer of step results).**
- A *device tool* (`device: true`) never runs in the worker. When its step executes, after approval if it needs one, the runner writes one `jarvis_device_commands` row, keyed by the step's idempotency key. Writing it twice returns the same row. The step then becomes `dispatched` and the Job `AWAITING_DEVICE`.
- **The guard is on the step, not on the Job state.** While any step is `dispatched`, an advance reads its command and plans nothing. This holds after pause and resume too, so the model is never called with an unanswered tool call.
- `dispatched` is not `running`, so a worker restart does not make it uncertain. Pause leaves `AWAITING_DEVICE` alone.
- The PC's routes change only the command row and enqueue the Job. The runner then records the step through the same path as every other tool: verify, audit, event, and the tool message for the model.

**Command states.** Every transition is a conditional update (`WHERE state IN (…)`):

| From | To | When |
|---|---|---|
| — | `pending` | dispatch; it expires if not picked up within 2 min |
| `pending` | `leased` | `/poll` by the target PC (`FOR UPDATE SKIP LOCKED`); lease 30 s; attempts + 1 |
| `leased` / `acknowledged` | `pending` | lease ran out before `/start` said yes. Nothing ran, so it is delivered again under the same key. |
| `leased` | `acknowledged` | `/ack` while the lease lasts; the PC journal shows `received` |
| `acknowledged` | `executing` | `/start` while the lease lasts. Refused, and the command is cancelled, if the Job is cancelled or finished. Pause does not refuse. On yes, the lease is the tool timeout + 30 s. A repeated `/start` answers yes again, and the PC journal keeps it to one run. |
| `executing` / `uncertain` | `succeeded` / `failed` | `/result`, once per key. The same outcome again answers OK; a different one gets 409. |
| `leased` / `acknowledged` | `declined` | `/decline`: control is switched off, the kind is unknown, or the app is outside the PC's own allowlist. The model hears "The PC declined". |
| `pending` / `leased` / `acknowledged` | `cancelled` | Job cancel or emergency stop |
| `pending` | `expired` | not picked up in 2 min (PC off, companion off, control off) |
| `executing` | `uncertain` | lease ran out without a result. **It is never delivered again.** The step becomes `uncertain` and the Job `AWAITING_INPUT`. |

**`/reconcile`.** After a PC restart, the PC sends this for every journal entry it has not finished reporting:
- **Before `/start` said yes** (`leased` or `acknowledged`): back to `pending` with a new 2-minute window.
- **`finished`:** that outcome, as `/result`.
- **`received` or `refused` while `executing` or `uncertain`:** `failed`, "The PC's journal shows it never started". It is not delivered again; the model may plan it again.
- **`started` without an outcome, or no entry, while `executing`:** `uncertain`, for the owner to resolve.

**A late result for an uncertain step.**
- If the owner has not resolved the step yet, the PC's report settles it. A success needs the PC's read-back to pass verify; without that, the owner still decides.
- If the owner already resolved it, the report is kept on the command and audited as `device_result_after_owner`.

**Cancel and emergency stop.**
- They refuse to start: commands that are pending, leased or acknowledged are cancelled first, conditionally.
- A command already `executing` is **waited for, not interrupted**. The Job shows "Cancelling: waiting for the PC to finish the action it already started" and becomes `CANCELLED` once the result or lease expiry arrives. The step keeps what really happened.
- `/start` racing cancel was tested on Postgres with two pools: exactly one wins.

**Verification, labelled "Confirmed by the PC".** This replaces the earlier sentence that called a separate screenshot step the check.
- For a device change, the evidence is the PC's own read-back. For example, `pc_open_app` reports the process it found running, with its id.
- `verify` passes only with that evidence. A success without it leaves the step unverified, so the Job cannot report COMPLETED.
- A read command has no verify.

**Tools (protocol proof only):**
- `pc_disk_usage`: scope `pc:read`, read.
- `pc_open_app`: scope `pc:control`, a change, reversible ("close it"). Allowlist: notepad, calculator, paint (explorer is left out: it is always running, so a new process can not prove it opened).
- A scope the owner never set defaults to approval for changes; it is never allowed by default.
- Both tools are registered only when `JARVIS_COMPANION_ENABLED=true`.
- A skill dry run drops the device flag, so it never reaches the PC (tested).

**Target PC:** chosen at plan time. It is the owner's most recently seen, enrolled, unexpired companion. Its id and name go into the step input, so the approval digest covers them and the card names the PC. With none enrolled, the step fails with "No enrolled PC", and no command is written.

**Sweep:** the worker runs it every 15 s, together with approval expiry.

**On the PC (next):**
- The `CompanionAgent` polls only while it is enrolled **and** the master switch is on. With the switch off, commands expire unclaimed.
- Its journal is keyed by command key. It writes `received` before ack and `started` before `/start`, flushed to disk before acting, then `finished` with the outcome, then `reported`.
- A key already `started` is never executed again. No entry means unknown.

**Rollback:** an older worker does not know `dispatched` or `AWAITING_DEVICE`. Before rolling the code back, cancel those Jobs:
`UPDATE jarvis_jobs SET cancel_requested = true WHERE state = 'AWAITING_DEVICE';`
Then let the sweep settle them, or set them `CANCELLED`.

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

Verification of a device change is the PC's own read-back, labelled "Confirmed by the PC" (see the D2 state machine above). A success without it is not verified.

## Permissions on the desktop

The server's permission engine decides first; the app adds its own checks:

| Capability | Level | Local rule in the app |
|---|---|---|
| Screenshot (`pc:screen`) | 3: asks each time until level 4 | Notice each time; never journalled |
| Apps, windows, system info (`pc:read`) | **0 (off) until the owner sets 1**; then no approval | Bounded results; no notice |
| Open app (`pc:control`) | 3 at first, 4 once earned | Notepad, Calculator, Paint only |
| Close app (`pc:apps:manage`) | **0 (off)**; when on, **asks every time, even at 4** | Graceful only; protected-process list; id must still be that app |
| Media (`pc:media:control`) | **0 (off)**; controls ask at 3, status is a read | Windows media session only |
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

## D4 PC vision (2026-12-08)

**Flow.**
1. The model calls `pc_screenshot` (scope `pc:screen`, optional `screen` index 0–15).
2. The tool is read-only but marked `sensitive`, so the owner approves every capture (default level 3). Setting the scope to 0 blocks it. It never earns autonomy by default.
3. The approved command goes through the normal queue: lease, ack, start (90 s plus 30 s lease).
4. The tray checks the screen index against its real monitors. It captures with the existing `RemoteControlAgent.Capture` (per-monitor DPI; null captures every screen), fits the image to 2560 px on the long edge and at most 4.5 MB as JPEG, and shows "Jarvis took a screenshot".
5. The tray uploads the image once to `POST /api/v1/jarvis/companion/commands/:id/screenshot`. The call is signed HTTPS with the companion credential, the delivery's attempt, and a body limit of about 7 MB. It never uses the socket, whose messages are capped at 16 KiB.
6. The API accepts only the PC running that command on that attempt. It checks the image by content (PNG signature, IHDR and IEND, or JPEG SOI, SOF and EOI), at most 5 MB and 16–8000 px per side. It then replies 202 and analyses the image in memory.
7. The analysis is one Claude Haiku 5.5 call through a gateway whose only route is `anthropic:claude-haiku-5-5`. That route shares the Haiku daily cap and is never sent to Google or any free tier. The call uses strict JSON output (`screen_observation`): summary, active window, applications, visible text, dialogs, errors with likely meaning, UI elements, state, and `seen` / `inferred` / `cannot_determine` with a confidence level.
8. The text observation and `analysedBy` become the command result, so the Job model continues with them. The model call is logged with purpose `vision`, the provider and `image_input`.

**Privacy.**
- The image exists only in request memory. The command result, Job steps, messages, model-call log and journal hold text only.
- No public URL. Server logs carry neither the body nor the image.
- If Haiku fails, the step fails with "could not be analysed"; no other model is asked.

**Failure cases.**
- A refused image (422) or a cancelled Job (409) is settled by the server. The tray does not report again.
- A failed upload, a locked or unavailable screen, or an emergency stop during capture is reported by the tray as ok:false, without the image.

**Where the owner asks.**
- Jobs: any objective.
- Ask: the "What's on my screen?" chip, which starts a Job.
- Text typed in Ask goes to Jarvis chat, which has no tools, so it cannot take a screenshot.
- The approval card is the existing one; it shows for any step waiting for approval. It was not displayed on screen in a test.

**The description is text and follows the Job's routes.**
- The image goes only to Anthropic.
- The observation (visible text, dialogs, errors) becomes a tool result. Later turns of the same Job can therefore reach the next text route if Haiku fails; with the default routes that is `google:gemini-4-hydrogen` on the free tier.
- If the model calls `recall_memory` or `remember` with screen text, the free OpenRouter embedder receives it.
- Option, not built: pin a Job to Haiku once it has a screenshot result.

**Deploy and rollback.**
- No migration.
- Server and tray ship together. An older tray declines `pc_screenshot`, which is a safe failure.
- Rollback: revert `server` 8bd2e9b and the docs commit, and `main` aeec4f4 and its follow-up.
- A body of up to about 6 MB through Caddy and TLS is untested; the end-to-end run used the SSH tunnel. The Caddyfile sets no `request_body` limit.
- The tray test `Captures_the_real_desktop_per_monitor_DPI_and_each_screen` (trait `Desktop`) reads the live desktop. It fails on a locked or headless machine; exclude it there with `--filter Category!=Desktop`.

**Not done.** Vision does not authorize anything: actions after it still need their own approval and the queue (tested). The tool cannot capture a single window, only screens. The Ask page shows the answer as text; it does not show the image. All screens captured together on a wide layout give small text, so the model may say it cannot read it.

## Privacy boundary for screen content (2026-12-08, before D5)

**Before:** the screenshot image went only to Haiku, but its text description joined the Job. Later turns could fall back to Gemini's free tier, and memory tools could send that text to the free embedder.

**Now:**
- A Job with a succeeded `pc_screenshot` step holds private context. This is derived from the saved steps, so it survives a restart, and `GET /jobs/:id` shows `privateContext: true`.
- From then on every planning call sends `onlyRoutes: ["anthropic:claude-haiku-5-5"]`. The gateway drops all other routes for that request, so nothing falls through.
- If Haiku does not answer, the Job is **paused** with the reason, and nothing goes to another model. Resume tries Haiku again. A Haiku refusal still ends the Job.
- Its memory tools (`recall_memory`, `remember`, `correct_memory`, `search_history`) are taken out of the model's tool list, and refused if called anyway. Nothing from the Job reaches the embedder or permanent memory.
- Jobs are never written into chat messages, and nothing summarises Job transcripts in the background.
- Jobs without a screenshot keep their normal fallback and memory.

**D5.1: every PC tool is inside the boundary.**
- `PRIVATE_CONTEXT_TOOLS` is now the set of every device tool, taken from `deviceTools()`. A new PC tool is covered automatically. The set includes:
  - screenshot;
  - apps, windows, system, CPU, memory, disk, network and uptime;
  - media status;
  - open, close and media controls, whose results also come from the PC.
- A Job counts as private once one of those steps has succeeded, or has failed: a failure the PC reports carries its own words, such as an app name. A denied step never reached the PC and does not count.
- PC results are still kept in the Job's steps and transcript, as before. On the PC itself, titles are capped (40 entries, 120 characters) and nothing is stored.
- Nothing extracts memories automatically, from Jobs or from chat. The only ways to save a memory are the `remember` tool, which is off in these Jobs, and the owner's own Memory page.

Tests: `privacy.test.ts` (6, mocked providers through the real gateway and runner). End to end: the screenshot Job's model calls were all Haiku, and none of its steps after the screenshot touched memory.

## D5.1 approval verification (2026-12-08)

**Approval card (tray, `MainWindow.Jarvis.cs`).** The card shows:

- the action in plain words, such as "Close an app on your PC";
- the target PC by name (`deviceName`); the internal device id is hidden from the arguments;
- what it affects (the arguments; for a screenshot, "what is on your primary screen right now");
- why Jarvis wants it;
- why it needs approval, which comes from the tool's scope;
- the tool and its scope;
- whether it can be undone;
- the expiry, with the minutes left.

When the step targets this PC and this PC's control switch is off, a red line says that approving would do nothing, because the PC would decline it. A step aimed at another enrolled PC shows no warning. An approved step that has not run yet reads "approved, about to run". The status line and the card title now wrap; at 420 px they were clipped.

**Server.** Before an approved step runs, its stored input is hashed again and compared with the digest the owner approved. If the input changed, the step fails with "The action's input changed after it was approved; it did not run.", the audit records `approval_invalidated`, and nothing is queued.

**Credential test flake, cause found.** The replay check in `machine-key.ts` keys on what was signed: device, timestamp in milliseconds, method, path and body hash. The token is not part of it. The rotation test sends `GET /status` with the new token and then with the old one. When both were signed in the same millisecond they were the same message, so the second got `401 SIGNATURE_REPLAYED`, which is correct. The test signer now gives each machine strictly increasing timestamps, and a new test pins the replay behaviour. Server authentication is unchanged. Before the fix the test failed about once in 4 to 18 runs; after it, 30 of 30 runs passed.

The real tray also signs with wall-clock milliseconds. Two identical requests in the same millisecond would get one 401 `SIGNATURE_REPLAYED`. That code is not in `MeansEnrollAgain`, so the tray does not drop its credential; the request is retried on the next poll.

### D5.1 test record

| Check | Kind | Result |
|---|---|---|
| Approval security 1 to 12 (`approvals.test.ts`, 9 tests): expired, rejected, duplicate submissions, owner, enrolled PC, another step's digest or id, input changed after approval, scope revoked after approval, control switch, emergency stop, action already running, stale approval | server integration (real routes, runner, permission engine, queue; in-memory stores, scripted model, PC played through signed routes) | pass |
| Approval card: 8 states at 720 and 420 px (`ApprovalCardRenderTests`; the 8th is another PC with this PC's control off). Checks that no element passes its parent's edge, that Approve and Reject show only while pending, and that the device id is never shown | real WPF rendering, offscreen, with synthetic Job data (the tool texts are written for the test, not taken from the server). The window is never shown and no session or credential is read. PNGs inspected by eye | pass |
| Credential rotation test (`companion.test.ts`) | server | 30 of 30 runs |
| Server suite | unit and route | 260 pass, 9 skipped |
| Tray suite without Desktop, Integration and Companion | unit and render | 111 pass |
| `jarvis-db-check` on a fresh Postgres 16 container (since removed) | throwaway Postgres | all live checks passed |
| Tray Desktop, Integration and Companion against a throwaway stack | real desktop and end to end | not run in D5.1. Last run in D5, when all passed. |

## D5 named PC commands (2026-12-08)

Every command is a fixed tool id with a strict schema. The server checks the arguments before queueing: the validator now also enforces `pattern`, `minimum` and `maximum`. The tray checks them again in `PcCommands.Refusal`. Commands use the existing queue (lease, ack, start, result, journal, fencing), socket or polling, the master switch and the emergency stop. The PC never runs anything elevated. Results are bounded: the worst case is 8,971 bytes, under the 16 KiB socket message.

| Tool | Arguments | Scope, approval | Windows API | Failure |
|---|---|---|---|---|
| `pc_list_running_apps` | none | `pc:read` | `EnumWindows` (visible, unowned, not cloaked, not tool windows) | — |
| `pc_check_app_running` | `app` (pattern `^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$`) | `pc:read` | `Process.GetProcessesByName` | bad name refused |
| `pc_get_active_window` | none | `pc:read` | `GetForegroundWindow` | `window: null` |
| `pc_list_open_windows` | none | `pc:read` | as the app list, with titles | — |
| `pc_get_system_info` | none | `pc:read` | `RuntimeInformation`, read-only registry CPU name, `GlobalMemoryStatusEx` | no machine or user names (tested) |
| `pc_get_cpu_usage` | none | `pc:read` | `GetSystemTimes` over 1 s | — |
| `pc_get_memory_usage` | none | `pc:read` | `GlobalMemoryStatusEx` | — |
| `pc_disk_usage` (the brief's `pc_get_disk_usage`; kept so D2–D4 and journals stay valid) | none | `pc:read` | `DriveInfo` | — |
| `pc_get_network_status` | none | `pc:read` | `NetworkInterface` (type and speed only) | — |
| `pc_get_uptime` | none | `pc:read` | `Environment.TickCount64` | — |
| `pc_close_app` | `pid` (1–2147483647), `app` (pattern) | `pc:apps:manage`, asks every time | `CloseMainWindow`; Store apps: `WM_CLOSE` to the `ApplicationFrameHost` frame | refused if the id is no longer that app, the app is protected, outside the session, Nexus itself or windowless; not closed in 8 s means "may be asking to save, nothing was forced" |
| `pc_open_app` | `app`: notepad, calculator, paint | `pc:control`, approval | `Process.Start` with a fixed full path | unchanged |
| `pc_get_media_status` | none | `pc:media:control` | `GlobalSystemMediaTransportControlsSessionManager` | `session: null` |
| `pc_media_play_pause`, `pc_media_next`, `pc_media_previous` | none | `pc:media:control`, approval | the same session's `TryTogglePlayPause` and `TrySkipNext`/`Previous` (no simulated keys) | "nothing is playing", or the app refused |

**Permissions.**
- `pc:read`, `pc:apps:manage` and `pc:media:control` are off by default.
- **Behaviour change:** `pc:read` used to default to on (level 1), so disk usage now needs the owner to switch `pc:read` on as well.
- `alwaysAsk` keeps `pc_close_app` at approval even at level 4.
- Revocation applies to the next call.
- Not built: shell, scripts, arbitrary paths or processes, force kill, registry writes, credentials, security settings, elevation, file access, keyboard, mouse. A request outside the registered tools has no tool to call.

**UI.** It uses the existing Jobs view and approval card: requested action, scope, input (process id and app), reversibility, status, and the PC's verified result or failure. No redesign.

**Limitations.**
- A closed Store app (Calculator) can stay suspended in the background after its window closes. The result says `exited: false`.
- Media controls were never pressed on the real desktop, because that would change your playback. They are tested on the server, and the status was read for real.
- Window titles are capped but follow normal routes (see above).
- One process id per close; several instances are several approvals.
- `pc_list_running_apps` counts only apps with a visible window.

## D5 test record (2026-12-08)

M = mocked model, server suite. U = tray unit test. R = real desktop on this PC (trait `Desktop`). E = end to end on the throwaway stack with the real companion and Haiku.

| # | Test | Evidence |
|---|---|---|
| 1 | List running apps | R (17 apps with a window), E |
| 2 | Active window | R |
| 3 | App running | R (`explorer` yes, a made-up name no) |
| 4–6 | Open Notepad, Calculator, Paint | R: each opened (`running: true` with its process id) |
| 7 | Graceful close | R: Notepad, Paint, and Calculator through its frame, only processes the test started. E: Paint closed by Jarvis after approval at level 4, verified. M: "did not close, nothing forced" reaches the model |
| 8 | Arbitrary termination refused | U: a process id that no longer matches the name; a windowless process (a hidden PING started by the test) left running; no force kill exists |
| 9 | System processes refused | U: lsass, csrss, winlogon, explorer, MsMpEng, svchost, Nexus.Tray, and the test host itself |
| 10 | Malformed app ids | M + U |
| 11–15 | CPU, memory, disk, network, uptime | R; M through the queue; E (memory) |
| 16 | Bounded output | U (worst case 8,971 bytes); R (every read under 12 KB) |
| 17–19 | Play/pause, next, previous | M only (not pressed on the real desktop) |
| 20 | Media status | R (a session exists, paused); M |
| 21 | Missing permissions | M (three scopes off by default; nothing queued); E (disk read and close denied before the grant) |
| 22 | Revoked | M |
| 23 | Master switch off | U (declined before running, every kind); E (D2 step) |
| 24 | No approval bypass | M + E (level 4 still asks for a close) |
| 25 | Emergency stop | E (D3 step); U |
| 26 | Malicious arguments, server | M (17 bad close inputs, 5 bad names, unknown fields; nothing queued) |
| 27 | Malicious arguments, PC | U |
| 28 | Duplicate delivery | E: every D5 command `attempts = 1`; a re-poll after the close ran nothing. Existing D2/D3 tests |
| 29 | Uncertain not replayed | M: a started close without an outcome becomes uncertain and the Job waits for the owner |
| 30 | D1–D4 regression | Server 246 pass, 9 skipped (live). Tray 110 pass, 9 skipped (integration), plus 7 desktop tests. Stack: 8 D1 integration tests and the companion end to end (D2, D3, D4, D5) pass |
| 31 | Privacy boundary | `privacy.test.ts` 6 pass; E |

Postgres: `jarvis-db-check` on a fresh throwaway Postgres, 40 of 40 pass. The stack database ran migrations 0000–0020; D5 adds none.

## D4 test record (2026-12-08)

Test numbers follow the D4 brief. M = mocked vision model, server suite (`screenshot.test.ts`, 12 tests). L = real Claude Haiku 5.5. E = end to end on the throwaway stack with this PC's real desktop.

| # | Test | Evidence |
|---|---|---|
| 1 | Authorized capture | M; E: approved, captured, uploaded, analysed, Job COMPLETED |
| 2 | Unauthorized | M: owner session, another PC, a wrong attempt, unsigned or before start are refused; no approval means no capture; a denial or the scope at 0 blocks it |
| 3 | Disconnected PC | M: no capture, and a truthful failure |
| 4 | Locked screen | M (reported failure, nothing analysed); tray unit: capture errors become "locked or unavailable". Not reproduced on a really locked desktop |
| 5 | Multi-monitor | M (screen 1; 99 refused by the schema); tray `Desktop` test captured each of this PC's screens at its real per-monitor-DPI size; E captured all screens (2560×760 after fitting) |
| 6 | Cancellation during capture | M: the upload is refused (409), nothing analysed; tray unit: emergency stop drops the image |
| 7–10 | Valid, malformed, oversized, wrong format | M: PNG and JPEG pass. A truncated PNG or JPEG, GIF, SVG, over 8000 px or under 16 px are refused by content (422) and never analysed. A body over the limit or not base64 is refused before the check (400/413) |
| 11 | Not in logs | M (captured logs); E: zero image data in API and worker logs |
| 12 | Never sent to Google's free tier | M: production-like gateway with stubbed fetch, only `api.anthropic.com`; L: the same; E: the only image call is `anthropic:claude-haiku-5-5` |
| 13 | Not retained | M; tray unit (journal); E: no image data in command results, steps or messages |
| 14 | Real model request | L: 3 images, 4 calls, about $0.002 |
| 15 | Identifies the app | L: "Notepad", title "groceries.txt - Notepad" |
| 16 | Extracts text and dialogs | L: the list's lines; the dialog's title, message and Retry and Cancel buttons |
| 17 | Interprets an error | L: 0x80070070 explained as "drive E: likely does not have enough free space" |
| 18 | Uncertainty | L: an unreadable screen gave confidence low, four `cannot_determine` items and none of the hidden words |
| 19 | Provider failure | M: the step fails truthfully; the image is dropped and no other model is asked |
| 20 | Correct conversation | M: the vision call is logged against the Job's conversation |
| 21 | No approval bypass | M: an on-screen instruction to act still needs approval |
| 22 | Actions still use the queue | M |
| 23 | Cancellation | M (as 6) |
| 24 | D1–D3 still green | Server 231 pass, 9 skipped (live tests). Tray 100 pass, 9 skipped (integration). On the stack: the 8 D1 integration tests and `EnrollRunRefuseAndRevoke` (D2, D3, plus the D4 step) pass on Haiku 5.5 |

The live images were drawn test screens (System.Drawing): Notepad with a list, a backup error dialog, and the Notepad screen shrunk to 64×40 and scaled back up. They are not committed. Run the live test with `NEXUS_LIVE_ANTHROPIC=1`, `ANTHROPIC_API_KEY` and `NEXUS_LIVE_IMAGES`.

## Vision (before D4)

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

## D6: keyboard and mouse sessions (2026-12-08)

**How a session works**
- The scope `pc:input` is off by default.
- `pc_control_session` is approved for every session, at any trust level. The card shows:
  - the window (process id and title);
  - keyboard and/or mouse;
  - 1 to 5 minutes;
  - the purpose.
- The approval creates one `jarvis_input_sessions` row. It is tied to that step, that PC and that Job, so it can't be reused for another PC, Job or session.
- `pc_input` actions (move, click, double/right click, scroll, type of 200 characters at most with no control characters, and allowlisted keys with optional Ctrl/Shift; never Win, Alt or function keys) need an open session on the same PC and Job, plus the matching capability. They are not approved one by one. Each is audited; typed text is recorded only as length and digest.

**What ends a session**
- **On the server:**
  - Job finished;
  - cancel;
  - emergency stop;
  - `pc:input` lowered below 3;
  - master switch off;
  - companion revoked;
  - socket disconnect;
  - expiry;
  - approved but never started (2 minutes).
- **On the PC:**
  - owner input (low-level hooks that read only the injected flag);
  - Ctrl+Alt+End;
  - tray stop;
  - lock;
  - secure desktop or `consent.exe` (UAC);
  - the approved window losing the foreground;
  - link down;
  - switch off;
  - expiry.
  - All are checked before every action, between every key and pointer event, and by a 250 ms watchdog.
- On every end the PC:
  - releases the keys and buttons it pressed;
  - removes the hooks;
  - hides the indicator (a red frame and banner showing the time left; click-through, never focused);
  - reports the reason over HTTPS. The server pushes its own ends over the socket as `input_session_end`.
- Input deliveries whose lease lapses are expired and never re-offered, so a reconnect does not replay input.

**What the PC refuses to start a session on**
- Ctrl+Alt+End not registered;
- the live socket down;
- the PC locked, or a secure desktop;
- shells, admin, security and password tools, Explorer and Nexus;
- elevated or uncheckable processes;
- minimized windows;
- an owner who is still using the PC;
- a window that can't be brought to the front.

**Tests**
- Server unit: 6 tests (D6 file).
- Tray unit: 12 tests with a recording sink and a fake desktop, covering:
  - validation;
  - refusals;
  - typing, clicking and keys with nothing left held;
  - owner input mid-shortcut releasing Ctrl;
  - each stop condition mid-action;
  - server ends not echoed back;
  - the injected-flag rule.
- Real Postgres: 0021 plus sessions and the no-replay sweep, from two pools.
- **Real desktop: `InputSessionDesktopTests` (Category=Desktop) is written but not run.** It drives only a window the test creates, plus the hotkey test only if the test owns Ctrl+Alt+End.
  - One attempt was refused by the owner-active guard ("You were using the PC") because the owner was using the PC.
  - The owner was playing a game with anti-cheat (EAC), which blocks injected input, so the run was postponed at the owner's request.
- **Manual checks still to do** (a program can't fake these):
  - real physical input ending a session;
  - a real lock;
  - a real UAC prompt.

