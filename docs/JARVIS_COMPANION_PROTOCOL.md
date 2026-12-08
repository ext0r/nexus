# Jarvis desktop companion: transport protocol (D3)

This is the wire reference for how the Windows tray (the companion) talks to the API. Design and status are in [JARVIS_DESKTOP_COMPANION.md](JARVIS_DESKTOP_COMPANION.md).

| Part | Code |
|---|---|
| Server service | `apps/api/src/modules/jarvis/companion-service.ts` |
| Socket | `apps/api/src/modules/jarvis/companion-socket.ts` |
| Live gate | `apps/api/src/modules/jarvis/companion-gate.ts` |
| Machine key | `apps/api/src/modules/jarvis/machine-key.ts` |
| PC side | `apps/windows-tray/src/Nexus.Tray/Services/Companion.cs`, `CompanionTransport.cs` |

## One queue, two transports

The command queue is `jarvis_device_commands` in Postgres. The PC reaches it in one of two ways, and both call the same `CompanionCommandService`:

- **HTTPS polling:** `POST /api/v1/jarvis/companion/commands/*`.
- **The WebSocket:** `/api/v1/jarvis/companion/ws`.

**The socket never pushes a command.** When there is work it sends `commands_available`, and the PC pulls with a `poll` message. That poll runs the same `FOR UPDATE SKIP LOCKED` lease as HTTPS.

**Every state change is a conditional SQL update.** It applies only from the expected state, and, for `ack`, `start`, `decline` and `reconcile`, only for the delivery attempt that the PC was handed. Postgres is the authority; there is no in-memory lock.

| Protection | How |
|---|---|
| One owner per command | The lease is `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`. Socket and HTTPS polls running at once from two pools never share a command (shown on Postgres by `jarvis-db-check`). |
| A late handler of an expired delivery | `attempts` goes up on every lease. `ack`, `start`, `decline` and `reconcile` carry `attempt`, and a mismatch returns 409 `COMMAND_STALE_DELIVERY`. |
| A duplicate notification | `commands_available` is only a hint, so a second one leases nothing new. |
| A duplicate message or a repeated call | `ack` and `start` for the same attempt are idempotent. A result is recorded once per key: the same outcome again is OK, a different one is 409. |
| A start whose reply was lost | The PC journals `not_started` and never acts. On the next tick it sends `reconcile` with journal `refused`. The server then marks the command as never started, or puts it back to `pending` if the start never arrived. |
| A crash during an action | The journal says `started` with no outcome. The PC sends `reconcile` with `started`, and the server marks the command `uncertain`. The Job pauses for the owner, and the command is never replayed. |
| A retried start after a stop | `start` checks cancellation and the gate before its idempotent return. |
| A socket that dies holding a lease | Leases expire: 30 s while delivered, or the tool timeout plus 30 s while executing, extended by `progress`. The 15-second sweep sends a lost delivery back to `pending` and marks a silent execution `uncertain`. |

## Tickets

- `POST /api/v1/jarvis/companion/ws-ticket` is a signed HTTPS call with the companion credential. It is gated (see below) and rate-limited to 12 per minute.
- It returns `{ ticket, expiresInSeconds: 30, protocol: 1 }`.
- The ticket is 32 random bytes. The server stores only its SHA-256, in the API process, and keeps one live ticket per PC (a new one replaces the old).
- The ticket is sent in the first socket message, never in the URL, so it appears in no access log.
- It is consumed synchronously (get and delete with no await in between), so it works once even when two sockets race.
- A ticket is bound to the PC's device row. The socket then has to prove the machine key for that same row.
- A ticket may come only from the companion credential. The owner's session gets 403, and a companion token gets 403 on the owner's `/ws/ticket`.

## The gate

`companionGate` is checked at four points: when a ticket is issued, on HTTPS `poll`, `ack` and `start`, on the socket's `poll` and `ack`, and inside `start`. It is also checked on every connection's 5-second tick.

It refuses with distinct codes:

| Condition | Response |
|---|---|
| Server kill switch `JARVIS_COMPANION_ENABLED=false` | 503 `COMPANION_DISABLED` |
| Device revoked | 401 `COMPANION_REVOKED` |
| Token expired | 401 `DEVICE_TOKEN_EXPIRED` |
| Owner's switch `users.companion_disabled` (`PUT /jarvis/companion/switch`) | 503 `COMPANION_PAUSED` |

If the state can't be read, the gate fails closed.

Results, declines and reconciles of actions that already ran are not gated. That way a running action that finishes after the switch flips is still recorded, instead of turning uncertain.

## Machine key

| | |
|---|---|
| Algorithm | ECDSA P-256 with SHA-256. Signatures are IEEE P1363 (r‖s, 64 bytes, base64). |
| Enrolment | `publicKey` (SPKI DER, base64) is required. There is no unsigned companion. |
| Private key | `%LOCALAPPDATA%\Nexus\companion-key.bin`: PKCS#8 under DPAPI (current user, entropy `Nexus.Tray.Companion.Key.v1`). It never leaves the PC. |
| Request signature | Headers `X-Nexus-Timestamp` (Unix ms) and `X-Nexus-Signature` over `NEXUS-COMPANION-REQ-v1\n{timestamp}\n{METHOD}\n{path and query}\n{sha256 hex of the exact body bytes}`. |
| Socket proof | Over `NEXUS-COMPANION-WS-v1\n{device row id}\n{server nonce}`. The prefixes differ, so a proof can't pass as a request signature or the other way round. |
| Checks | Clock skew of at most 5 minutes; each signature is accepted once within its window (the replay cache lives in the API process). |
| Errors | 401 `SIGNATURE_REQUIRED`, `SIGNATURE_INVALID`, `SIGNATURE_REPLAYED`, `CLOCK_SKEW`, `COMPANION_KEY_MISSING`. |
| Rotation | Re-enrolling makes a new key; token rotation keeps the key. |
| Lost key | If DPAPI can't read the key (another Windows profile, a restored backup), the tray clears the credential and asks the owner to enroll again, with TOTP. |
| Cross-language check | `machine-key-vector.json` is signed by the tray's test and verified by Node in `machine-key.test.ts`. |

**This is software protection, not a TPM.** Anything that runs as the same Windows user can use the key. A TPM-backed key through the Microsoft Platform Crypto Provider is the follow-up. It is not built, and nothing here claims hardware backing.

## Socket messages (protocol 1)

Every message is one JSON text frame carrying `"v": 1`.

**The server rejects:**
- binary frames and invalid JSON;
- anything over 16 KiB (`maxPayload`, closed by the library with 1009);
- unknown types and extra fields (strict TypeBox schemas, one per type);
- more than 40 messages in 10 s.

**The tray rejects:** a wrong version, an unknown type, binary frames, a malformed reply, and anything over 64 KiB. It closes and falls back to polling.

**Handshake (5-second deadline from the upgrade)**

| From | Message |
|---|---|
| PC | `{ v, type: "auth", ticket }` |
| Server | `{ v, type: "challenge", nonce }` |
| PC | `{ v, type: "proof", signature }` |
| Server | `{ v, type: "ready", deviceId, heartbeatSeconds: 15, rotateFrom }` |

**PC to server** (each carries a `req` integer; the server answers `{ type: "reply", req, ok, data | error: { status, code, message } }`)

| type | fields | same as HTTPS |
|---|---|---|
| `poll` | none | `POST commands/poll` |
| `ack`, `start`, `progress` | `commandId`, `attempt` | `commands/:id/ack`, `/start` (`progress` is socket-only and extends the executing lease by 45 s) |
| `result` | `commandId`, `ok`, `result?`, `error?` | `commands/:id/result` |
| `decline` | `commandId`, `attempt`, `reason` | `commands/:id/decline` |
| `reconcile` | `commandId`, `attempt`, `journal` (none, received, refused, started, finished), `ok`, `result?`, `error?` | `commands/:id/reconcile` |
| `emergency_stop` | none | `POST /jarvis/companion/stop` |
| `heartbeat`, `bye` | none, and no `req` | none |

**Server to PC.** These carry ids and states only, never Job content. Companion sockets are kept out of the owner's `RealtimeHub`.

| type | when |
|---|---|
| `commands_available` | After a device step is dispatched (relayed from the worker), on connect, and on a tick when anything is pending |
| `job` `{ jobId, state }` | When a Job of the owner changes state (pause, resume, cancel, finished) |
| `credential` `{ event: "rotate_due" }` | Once, when rotation opens |
| `heartbeat` | The answer to the PC's heartbeat |
| `bye` `{ code }` | Just before the server closes |

**Close codes**

| Code | Meaning | What the tray does |
|---|---|---|
| 1000 | `bye` | Reconnects with backoff |
| 1009 | Message too large | Reconnects with backoff |
| 4000 | `REPLACED`: a newer connection of this PC (one per PC) | Waits 1 minute |
| 4001 | Unauthenticated: bad or used ticket, no or invalid proof, auth deadline | Reconnects with backoff and a fresh ticket |
| 4002 | `STALE`: nothing heard for 45 s | Reconnects with backoff |
| 4003 | Not allowed. The reason is `COMPANION_REVOKED`, `DEVICE_TOKEN_EXPIRED`, `COMPANION_PAUSED`, `COMPANION_DISABLED` or `CHECK_FAILED` | Revoked or expired: clears the credential and key, and asks to enroll again. Otherwise it waits 1 minute and stays enrolled |
| 4004 | Bad message | Reconnects with backoff |
| 4008 | Too many messages | Reconnects with backoff |
| 4029 | Server full (50 sockets) | Waits 1 minute |
| 4400 | Unsupported protocol version | Stays on polling |

**Revocation is immediate.** Revoking the device in the Security Center, re-enrolling the same machine, or the owner switching control off closes the socket at once. It doesn't wait for the next tick.

## The tray's link (`CompanionConnection`)

**States shown in Settings:**

| State | Meaning |
|---|---|
| Connected | The socket is ready; HTTPS polling has stopped. |
| Reconnecting | A ticket and socket attempt is in progress. |
| Polling fallback | No socket; HTTPS polling every 3 s. |
| Disconnected | HTTPS calls fail too. |
| Disabled | The master switch is off: no socket and no polling. |

**Which transport a call uses.**
- A call goes over the socket while the socket is ready. Otherwise it goes over HTTPS.
- A socket call that breaks before the reply is repeated over HTTPS. This is safe because the server's transitions are conditional and attempt-fenced.

**Reconnecting.**
- Every reconnect gets a fresh ticket.
- Backoff starts at 1 s and doubles to 60 s, with ±30% jitter. It resets once the socket is ready.
- On connect, the agent reports its journal (finished, started, not_started) before it pulls new work.

**Detecting a dead socket.**
- An app heartbeat goes out every 15 s.
- 45 s with nothing heard drops a half-open socket.
- Resuming from sleep (`PowerModeChanged`) drops the socket and reconnects.

**Polling interval.** HTTPS polls every 3 s. With a ready socket, the PC waits for `commands_available`, and at most 30 s.

**What clears the credential.** Only `INVALID_DEVICE_TOKEN`, `DEVICE_TOKEN_EXPIRED`, `COMPANION_REVOKED`, `DEVICE_MISMATCH` and `COMPANION_KEY_MISSING`. Clock, signature, pause, kill-switch and rate-limit errors are retried later, and a report refused for one of them stays in the journal.

**The link log.** It records states and close codes only, never tickets, tokens or command contents.

**Emergency stop** (tray item and Ctrl+Alt+End):
1. The master switch turns off immediately; the agent checks it before every action.
2. The tray tells the server over the socket, then companion HTTPS, then the owner's session.
3. The server cancels the owner's Jobs, so nothing new starts.
4. An action already running is **not** interrupted, and the tray says so.

## Operations and troubleshooting

| Symptom | Check |
|---|---|
| Settings stays on "Polling fallback" | Is Caddy proxying the WebSocket upgrade on `/api/v1/jarvis/companion/ws`? Is there a 4400 (version) close? Is the `ws-ticket` rate limit being hit? |
| "Enroll this PC again" | The security log shows `companion_signature_rejected` (look at its `code`), or the device was revoked or expired. A DPAPI profile change also loses the key. |
| `CLOCK_SKEW` | The PC clock is more than 5 minutes off. Fix Windows time sync; the credential is kept. |
| Commands sit in `pending` | Is the owner's switch on (`GET /jarvis/companion/switch`)? Is `JARVIS_COMPANION_ENABLED=true`? Is the PC's master switch on? |
| A Job is paused with an uncertain step | The PC restarted during an action. The owner decides in the approval card; the command is never replayed. |

**Limits of this design:**
- Tickets, sockets and the signature replay cache live in the API process. Production runs one API instance. With more than one, move tickets and the replay cache to Redis or Postgres, and route sockets per instance.
- TLS and the Caddy upgrade path were not exercised by the tests, which use plain `ws` through an SSH tunnel to a throwaway API.
