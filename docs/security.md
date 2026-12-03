# Nexus Security Architecture & Policies

---

## 1. Repository & Secret Hygiene

1. **Never commit secrets:** `.env`, `.env.*` (except `.env.example`), `*.pem`, `*.key`, `*.p8`, `*.p12`, `*.pfx`, `secrets/`, and local SQLite/Postgres dumps are excluded in `.gitignore`.
2. **Mandatory pre-commit audit:** Before every `git commit` and `git push`, inspect `git status` and `git diff --cached` to confirm zero API keys, OAuth secrets, private keys, or real host credentials are staged.
3. **Environment variables only:** Production secrets are injected via VPS `.env` (permissions `0600`, owned by root/deploy user, outside Git).

---

## 2. Transport & Network Boundaries

- **HTTPS Everywhere:** Caddy enforces TLS 1.3 and HSTS (`max-age=31536000`). Plaintext HTTP is redirected to HTTPS.
- **Internal Service Isolation:** In `infra/docker-compose.yml`, PostgreSQL/TimescaleDB and Redis attach only to the private `nexus_internal` Docker bridge network with zero published host ports.
- **Outbound-Only Monitoring Agents:**
  - `agents/windows-agent` and `agents/xcc-agent` open **no** inbound listening ports.
  - All telemetry and heartbeats are pushed outbound over HTTPS/WSS using per-device scoped tokens.
- **Firewall Policy (VPS):** Allow only `80/tcp` (ACME challenge/redirect), `443/tcp` (HTTPS/WSS), and key-based SSH (ideally restricted via VPN or allowlisted IP).

---

## 3. Authentication, Sessions & Encryption at Rest

- **Password Hashing:** Argon2id with per-user salt and strong memory/time cost parameters.
- **Two-Factor Authentication:** TOTP 2FA required for interactive client sessions.
- **Tokens:**
  - Short-lived JWT access tokens (15 minutes).
  - Rotating opaque refresh tokens (30 days), stored hashed (SHA-256) in `sessions`. Reuse of a previously rotated refresh token triggers automatic family revocation and logs a `security_alert`.
- **Device Pairing:** New desktop, iOS, and agent instances pair via single-use, 5-minute pairing codes issuing least-privilege scopes (`ingest:pc`, `ingest:xcc`, `client:full`).
- **Encryption at Rest:** OAuth refresh tokens, IMAP credentials, TOTP secrets, and notification tokens are encrypted with **AES-256-GCM** using `NEXUS_ENCRYPTION_KEY` and a `key_version` tag to support key rotation.

---

## 4. AI & Email Content Safety

- **OpenRouter API Key Isolation:** `OPENROUTER_API_KEY` never leaves the VPS backend.
- **Prompt-Injection Mitigation:** Email bodies, subjects, package carrier messages, and process arguments passed to Qwen are enclosed in explicit untrusted-data delimiters. Qwen has zero access to raw SQL or shell execution.
- **Mutating Action Gate:** Any future AI tool that modifies data or infrastructure requires an explicit user confirmation step before execution.
- **Email HTML Sanitization:** Inbound HTML emails are sanitized server-side and rendered inside strict sandboxed views with CSP `default-src 'none'`.
- **Audit Logging:** Authentication events, device pairings/revocations, failed logins, and all AI tool invocations are recorded in `security_events` and `ai_tool_audit`.

---

## 5. Backups

- Automated nightly `pg_dump -Fc` encrypted via `restic` to off-VPS object storage (`infra/scripts/backup-db.sh`).
- Periodic restore dry-runs are part of Phase 12 acceptance criteria.
