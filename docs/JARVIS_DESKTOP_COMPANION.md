# Jarvis desktop companion

**Status: proposal, waiting for the owner's approval.** No desktop code has changed. Audited 2026-12-08 on the `main` branch at `c717d8b`.

The Jarvis desktop companion is the existing Nexus Windows app (`apps/windows-tray`, `Nexus.Tray.exe`), extended. No new desktop application is created. `apps/scrapped-react-app` (Electron 35 + React 19, v0.8.0) is legacy reference only and is not used.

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
3. **No push channel.** Approvals and task progress would have to wait for a poll.
4. **The model can not see screenshots.** The assistant is told "you cannot see it", so visual inspection needs a vision model step on the server.
5. **Chat history lives in the app**, so it does not carry over to the phone or the web.

## What is reused and what is extended

| Existing piece | Plan |
|---|---|
| `NexusApiClient`, sign-in, DPAPI session | Reused as is. New Jarvis calls are added beside the old ones. |
| `RemoteControlAgent` poll loop and executors | Reused. It becomes the companion's executor: same loop, new command kinds, plus checks that a command is tied to an approved task step. |
| `Capture`, `ListScreens`, `AppLauncher`, `WindowCloser`, protected-process list | Reused for Jarvis screenshot, launch and close tools. |
| Voice: wake word, recorder, transcribe/speak, Piper fallback | Reused. Voice questions go to Jarvis chat instead of `/ai/chat`. |
| "Ask" page, Confirm boxes, screenshot display | Becomes the Jarvis page (chat, task progress, approvals). Same layout and components; nothing new in the nav bar. |
| Tray balloons | Used for approval requests and task results, as today for screenshots. |
| `Theme.xaml`, `Glass`, Lucide icons, `Motion` | All new UI uses them; no new styles. |
| `Nexus.Agent` service | Unchanged. |

## Secure communication

1. **Outbound only, HTTPS only.** The companion connects out to `api.<domain>` through Caddy. No port opens on the PC, so nothing on it is reachable from the internet.
2. **A device credential per machine.** On first start after the update, the signed-in app enrolls this PC: `POST /api/v1/jarvis/companion/enroll` with the owner session returns a device token (an `nx_dev_` token with a new `companion:desktop` scope) bound to the device id. It is stored with DPAPI beside the session. Desktop commands are only handed to, and results only accepted from, that token. Enrolled PCs show in the Security Center, where revoking one cuts it off at once.
3. **Durable commands tied to task steps.** Jarvis desktop actions are stored as rows in Postgres (`jarvis_task_steps`), each with an idempotency key. The companion reports results against that key, so a reconnect or API restart neither loses nor repeats an action. The existing in-memory queue keeps serving the current buttons until they move over.
4. **Push, with polling as fallback.** The app opens the existing realtime WebSocket (one-time ticket, then `wss://`) for task progress, approval requests and new commands. If the socket drops, it falls back to the current poll.
5. **Results are untrusted.** Screenshots, window text and command output go back to the model as tool results (data), never as instructions.

## Permissions on the desktop

The server's permission engine decides (see the security model). The app adds its own checks, so a compromised server or a prompt injection still can not do everything:

| Capability | Level | Extra local rule |
|---|---|---|
| Screenshot, list screens and windows | 1 Observe | Balloon each time, as today |
| Open app, media keys, open https URL | 3 at first, 4 once earned | Same validation as today |
| Close app | 3 at first | Protected-process list stays in the app |
| Lock | 3 | |
| Sleep, restart, shutdown | 3, always | 60 s warning as today |
| Keyboard and mouse | 3, per session | Visible border and banner while active; time-boxed (default 5 minutes); stops on the owner's own mouse movement or Ctrl+Alt+End; refused on the lock screen and UAC prompts |
| PowerShell and terminal | see the open decision below | Never elevated; runs as the signed-in user |

A **local master switch** in Settings, "Allow Jarvis to control this PC" (off by default), makes the app refuse every Jarvis desktop command. The **emergency stop** (tray menu item and Ctrl+Alt+End) cancels the running step, ends input control and turns the switch off.

## Required changes

Desktop (`main` branch), in order:
1. Jarvis chat on the Ask page using `/api/v1/jarvis/chat` (server-side history), with the old chat kept behind a setting until it is at parity. Voice questions follow.
2. Task progress and approval cards on the Ask page; approval balloons.
3. Companion enrollment, the device token, the master switch and the emergency stop.
4. The WebSocket client with poll fallback.
5. New executors in `RemoteControlAgent`: window list, keyboard and mouse (SendInput) with the on-screen indicator, then shell if approved.

Server (`server` branch), alongside Milestone 2:
1. `companion:desktop` scope and the enrollment endpoint.
2. Desktop tools in the tool registry, dispatched as persisted task steps.
3. Realtime events `jarvis.task`, `jarvis.approval`, `jarvis.desktop.command`.
4. A vision step that sends screenshots to a model that accepts images (to be verified on OpenRouter before it is built).

Nothing in the current app is removed. The old `/ai/chat`, `/control` and their buttons keep working throughout.

## Decisions needed from the owner

1. **Approve this plan**, or say what to change.
2. **PowerShell and terminal.** On 2026-12-06 you chose not to let the model run arbitrary shell commands. Options:
   - (a) Keep that. Jarvis gets a growing list of named, allowlisted commands (like the server quick actions).
   - (b) Allow arbitrary scripts, but every run needs your approval showing the full script, and it never runs elevated.
   - (c) Both: named commands earn autonomy, while arbitrary scripts always need approval.
3. **Name clash.** The app's "Tasks" page is reminders. Jarvis tasks would show as "Jobs" (or another name) on the Ask page so the two never mix.
