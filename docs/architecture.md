# Nexus Architecture Blueprint (Phase 1)

**Product Name:** Nexus  
**Owner:** XTor  
**Infrastructure:** XCC (XTor Cloud Computing)  
**AI Provider:** Qwen via OpenRouter

---

## 1. Core Architectural Principles

Nexus uses a **hub-and-spoke, outbound-only** topology:

1. **VPS Backend (`apps/api`):** The central server and single source of truth. Runs 24/7 independently of the Windows PC. Synchronizes emails, tracks packages, collects telemetry, computes historical rollups, monitors XCC nodes, dispatches notifications, and proxies AI requests.
2. **Windows PC (`apps/desktop` + `agents/windows-agent`):** Split into two decoupled processes:
   - `Nexus.Agent` (.NET Windows Service) starts at boot before login and pushes read-only hardware/process telemetry outbound to the VPS.
   - `Nexus Desktop` (Tauri v2 + React) is a pure client connecting exclusively to the VPS API. It never hosts the central backend or database.
3. **iOS App (`apps/ios`):** Native SwiftUI client built for iPhone 17 Pro Max, communicating with the exact same VPS API.
4. **Domain Isolation:** Personal Windows PC telemetry (`pc_*`) and XCC server infrastructure (`xcc_*`) remain strictly separated in ingestion endpoints, storage tables, and alert engines while appearing cleanly side by side on the Overview dashboard.

---

## 2. Technology Stack

| Layer | Selection | Rationale |
|---|---|---|
| **Backend API** | Node.js 22 LTS + TypeScript + Fastify | Low overhead, native JSON Schema/TypeBox validation, plugin encapsulation for a modular monolith, clean SSE/WebSocket support. |
| **Database & Time-Series** | PostgreSQL 16 + TimescaleDB + Drizzle ORM | Unified relational + time-series store with continuous aggregates, compression, and retention policies; avoids operating a separate TSDB cluster. |
| **Queues & Pub/Sub** | Redis 7 + BullMQ | Repeatable sync/polling jobs, exponential backoff retries, webhook renewals, heartbeat watchdogs, and WebSocket event fan-out. |
| **Reverse Proxy** | Caddy 2 | Automatic TLS 1.3 certificates, HTTP/2, WebSocket proxying, and unbuffered SSE streaming. |
| **Windows Desktop** | Tauri v2 + React + TypeScript + Tailwind CSS + uPlot | Uses Windows 11 WebView2 (~40-80 MB RAM), native toast notifications, system tray, and Canvas-based uPlot charts with explicit `null` offline gap handling. |
| **Windows Monitoring Agent** | .NET 8/9 Worker Service (C#) | Direct Windows Service integration, `LibreHardwareMonitorLib` with signed **PawnIO** driver (Intel i7-13700KF / ASRock B760M sensors), and **NVML** (RTX 4070 12GB). |
| **XCC Node Agent** | Go (static binary) | Single ~10 MB executable, <15 MB RAM, zero runtime dependencies on Ubuntu Linux, native `/proc` and `/sys` collection. |
| **iOS Client** | SwiftUI (Swift 6, iOS 18+) + Swift Charts | Native iPhone 17 Pro Max ergonomics, Keychain storage, Face ID lock, hardware-accelerated Swift Charts. |

---

## 3. Database Schema (PostgreSQL 16 + TimescaleDB)

All secrets and OAuth tokens stored at rest use AES-256-GCM (`ciphertext`, `iv`, `auth_tag`, `key_version`).

### Auth, Devices & Security Center
- `users`: `id`, `username`, `display_name`, `password_hash` (Argon2id), `totp_secret_enc`, `totp_enabled`, `created_at`
- `devices`: `id`, `user_id`, `name`, `platform` (`windows_desktop`, `ios`, `windows_agent`, `xcc_agent`), `device_fingerprint`, `apns_token_enc` (optional future use), `push_endpoint_enc` (Web Push / ntfy metadata), `token_hash`, `scopes`, `last_seen_at`, `revoked_at`, `created_at`
- `sessions`: `id`, `user_id`, `device_id`, `refresh_token_hash`, `ip_address`, `user_agent`, `expires_at`, `revoked_at`, `created_at`
- `security_events`: `id`, `actor_type`, `actor_id`, `event_type`, `ip_address`, `metadata`, `created_at`

### Unified Inbox
- `email_accounts`: `id`, `user_id`, `provider` (`gmail`, `outlook`, `imap`), `email_address`, `display_name`, `credentials_enc`, `sync_cursor`, `webhook_subscription_id`, `webhook_expires_at`, `notify_mode`, `status`, `last_synced_at`
- `email_threads`: `id`, `account_id`, `provider_thread_id`, `subject`, `snippet`, `participants`, `last_message_at`, `unread_count`, `is_starred`, `is_archived`, `category`
- `email_messages`: `id`, `account_id`, `thread_id`, `provider_message_id`, `from_addr`, `to_addrs`, `cc_addrs`, `subject`, `body_text`, `body_html_sanitized`, `received_at`, `is_read`, `is_starred`, `has_attachments`, `search_tsv` (GIN indexed)
- `email_attachments`: `id`, `message_id`, `provider_attachment_id`, `filename`, `mime_type`, `size_bytes`, `storage_key`

### Package Tracking (Free-First)
- `packages`: `id`, `user_id`, `tracking_number`, `carrier_code`, `carrier_name`, `custom_label`, `tracking_source` (`direct_api`, `email_parsed`), `status`, `estimated_delivery_at`, `delivered_at`, `source_email_id`, `tracking_url`, `is_archived`, `last_checked_at`, `created_at`
- `package_events`: `id`, `package_id`, `occurred_at`, `status`, `description`, `location`, `raw_payload` (unique on `(package_id, occurred_at, description)`)

### Windows PC Monitoring & Historical Analytics
- `pc_hosts`: `id`, `device_id`, `hostname`, `os_version`, `cpu_model`, `gpu_model`, `ram_total_mb`, `motherboard`, `status` (`online`, `offline`), `last_heartbeat_at`, `boot_time_at`, `static_inventory`
- `pc_metrics_raw` (TimescaleDB hypertable, 1-day chunks): `recorded_at`, `host_id`, `cpu_pct`, `cpu_temp_c`, `gpu_pct`, `gpu_temp_c`, `gpu_vram_used_mb`, `gpu_vram_total_mb`, `ram_used_mb`, `ram_total_mb`, `disk_used_pct`, `disk_read_kbps`, `disk_write_kbps`, `net_up_kbps`, `net_down_kbps`, `uptime_sec`
- `pc_process_samples` (TimescaleDB hypertable, top-N and thresholded processes): `recorded_at`, `host_id`, `pid`, `process_name`, `exe_path`, `cpu_pct`, `ram_mb`, `gpu_pct`, `disk_kbps`, `net_kbps`, `started_at`
- `pc_process_sessions`: `id`, `host_id`, `process_name`, `exe_path`, `pid`, `started_at`, `ended_at`, `peak_cpu_pct`, `avg_cpu_pct`, `peak_ram_mb`, `avg_ram_mb`, `sample_count`
- `pc_live_snapshots`: `host_id` (PK), `processes`, `network_connections`, `disks_smart`, `updated_at`
- Continuous Aggregates: `pc_metrics_1m`, `pc_metrics_15m`, `pc_metrics_1h`

### XCC Infrastructure Monitoring
- `xcc_nodes`: `id`, `device_id`, `name`, `hostname`, `location`, `os_info`, `instance_type` (default: `amazon_k2_ubuntu`), `cpu_cores`, `ram_total_mb`, `disk_total_gb`, `status` (`online`, `degraded`, `critical`, `offline`), `last_heartbeat_at`, `alert_thresholds`
- `xcc_node_metrics_raw` (TimescaleDB hypertable, 1-day chunks): `recorded_at`, `node_id`, `cpu_pct`, `ram_used_mb`, `ram_total_mb`, `swap_used_mb`, `disk_used_gb`, `disk_total_gb`, `load_1m`, `load_5m`, `load_15m`, `net_up_kbps`, `net_down_kbps`, `uptime_sec`
- `xcc_service_statuses`: `node_id`, `unit_name`, `active_state`, `sub_state`, `updated_at`
- `xcc_containers` (populated only on nodes with an opt-in container collector enabled): `id`, `node_id`, `container_ref`, `name`, `image`, `status`, `cpu_limit`, `ram_limit_mb`, `started_at`, `last_seen_at`
- `xcc_availability_events`: `id`, `node_id`, `event_type`, `details`, `created_at`
- Continuous Aggregates: `xcc_node_metrics_1m`, `xcc_node_metrics_15m`, `xcc_node_metrics_1h`

### AI Assistant (OpenRouter + Qwen)
- `ai_models`: `id`, `display_name`, `context_length`, `supports_tools`, `supports_reasoning`, `input_cost_per_m`, `output_cost_per_m`, `is_enabled`, `is_default`
- `ai_conversations`: `id`, `user_id`, `title`, `model_id`, `total_prompt_tokens`, `total_completion_tokens`, `total_cost_usd`, `created_at`, `updated_at`
- `ai_messages`: `id`, `conversation_id`, `role`, `content`, `model_id`, `prompt_tokens`, `completion_tokens`, `reasoning_tokens`, `cost_usd`, `tool_calls`, `created_at`
- `ai_tool_audit`: `id`, `conversation_id`, `message_id`, `tool_name`, `arguments`, `result_summary`, `requires_confirmation`, `confirmed_by_user_at`, `duration_ms`, `status`, `created_at`

### Notifications & Automation
- `notifications`: `id`, `user_id`, `category`, `priority`, `title`, `body`, `deep_link`, `source_ref`, `read_at`, `delivered_channels`, `created_at`
- `notification_preferences`: `user_id`, `category`, `enabled`, `push_ntfy`, `push_web`, `push_windows`, `push_apns`, `min_priority`, `quiet_hours_start`, `quiet_hours_end`, `timezone`
- `automation_rules`: `id`, `user_id`, `name`, `trigger_type`, `conditions`, `actions`, `enabled`, `last_triggered_at`
- `subscriptions` (schema hook for later phase): `id`, `merchant`, `amount_cents`, `currency`, `cadence`, `next_renewal_at`, `source_email_id`, `status`

---

## 4. Notification Architecture (Zero Paid Apple Developer Dependency)

Nexus does **not** require a paid Apple Developer account (\$99/yr) to develop or receive remote alerts, and does **not** rely on iOS Background Fetch (`BGAppRefreshTask`) for guaranteed or immediate notifications.

1. **Pluggable `NotificationTransport` Interface:**
   - **Self-Hosted `ntfy` Transport (Primary Immediate Mobile Push):** Runs in Docker on the Nexus VPS (profile `ntfy`). Delivers immediate, reliable lock-screen push notifications to the free `ntfy` app on iPhone 17 Pro Max at \$0 cost, with priority mapping and deep links back to Nexus.
   - **Standard Web Push (VAPID) Transport:** Supported natively on iOS Safari Home Screen Web Apps (PWAs) and desktop browsers at \$0 recurring cost.
   - **Live WebSocket + Desktop Native Transport:** Real-time `WSS /api/v1/ws` events trigger instant in-app updates on iOS/Desktop and native Windows 11 toast notifications via Tauri.
   - **Optional Future `ApnsTransport`:** Schema (`devices.apns_token_enc`), preferences (`push_apns`), and HTTP/2 `.p8` transport stub remain cleanly supported behind `APNS_ENABLED=false` for future enrollment.

---

## 5. Package Tracking Strategy (Free-First)

Nexus prioritizes zero-cost official APIs and email-based tracking before considering any paid service:

| Carrier | Integration Method | Cost & Limitations |
|---|---|---|
| **USPS** | Official USPS Developer Portal API v3 (OAuth 2.0) | Free developer tier for personal tracking. |
| **UPS** | Official UPS Developer Portal Track API (OAuth 2.0) | Free developer tier; adaptive polling keeps usage minimal. |
| **FedEx** | Official FedEx Track API (OAuth 2.0) | Free developer tier; rate-limited per minute, sufficient for personal deliveries. |
| **DHL** | Official DHL Shipment Tracking - Unified API (`DHL-API-Key`) | 250 free API calls/day across DHL divisions. |
| **Amazon Logistics (`TBA...`)** | Automated email parser + tracking link | **Limitation:** Amazon does not offer a viable free public API for `TBA` parcels. Nexus parses Amazon shipping/delivery/delay emails into package events and labels them transparently as `Email-tracked`. *(Cheapest paid fallback if requested later: 17TRACK prepaid credits ~\$9/mo; never added without explicit approval.)* |
| **Other Carriers** | Carrier regex auto-detection + email-parsed milestones + lookup URLs | Expandable via modular carrier adapters. |

---

## 6. XCC Infrastructure Monitoring Strategy

- **Confirmed Infrastructure:** Amazon K2 VPS instances running a standard **Ubuntu Linux** base image.
- **No Assumptions:** The Go agent (`agents/xcc-agent`) makes no assumptions about Docker, Podman, Proxmox, or KVM.
- **Default Host Metrics:** Collects CPU utilization, load averages (1m/5m/15m), RAM + swap, disk capacity/usage, network RX/TX, uptime, OS version, hostname, location metadata, and configured `systemd` unit states via `/proc`, `/sys`, and `statvfs`.
- **Opt-In Collectors:** Container/hypervisor collectors remain disabled by default and are enabled per node only when configured.
- **Alerting:** Server-side evaluation triggers notifications on heartbeat timeout (>45s -> `offline`), recovery, sustained CPU/RAM/disk threshold breaches, and monitored service failures.

---

## 7. Historical Analytics Tiering (TimescaleDB)

| Tier | Resolution | Retention | Served UI Ranges |
|---|---|---|---|
| **Raw Hypertable** | 10s (compressed after 24h) | 7 days | `15m`, `1h`, `6h` |
| **1m Aggregate** | 1 minute (avg, min, max) | 30 days | `24h` |
| **15m Aggregate** | 15 minutes (avg, min, max) | 180 days | `7d`, `30d` |
| **1h Aggregate** | 1 hour (avg, min, max) | 365+ days | Long-term & AI queries |

- All chart queries use `time_bucket_gapfill()` so offline intervals return explicit `null` values rather than misleading interpolated lines.

---

## 8. OpenRouter / Qwen AI Integration

- **Server-Side Only:** `OPENROUTER_API_KEY` stays strictly in VPS environment variables.
- **Model Catalog:** Configurable `qwen/*` model slugs stored in `ai_models` and synced against OpenRouter's `/api/v1/models` endpoint.
- **Cost & Token Accounting:** Automatically persists `prompt_tokens`, `completion_tokens`, `reasoning_tokens`, and `usage.cost` returned by OpenRouter on every turn (streaming SSE and non-streaming).
- **Controlled Tools:** Read-only JSON Schema tools scoped to Nexus modules (email search/summary, package status, PC live + historical analytics, XCC nodes + history, notifications). Any mutating tool requires explicit user confirmation. External email/package text is delimited as untrusted input, and all tool calls are written to `ai_tool_audit`.

---

## 9. UI & Visual Design Direction (`/impeccable` + `/antislop`)

- **Mode & Dials:** Operate mode, **ENERGY 1 / RHYTHM 2 / MOTION 1**.
- **Palette (`@nexus/design-tokens`):** Matte obsidian (`#0B0C0E`), rail (`#08090B`), charcoal cards (`#131518`), elevated tiles (`#1A1D22`), 1px borders (`#242830`), crisp WCAG AA text (`#F2F4F8` / `#A0A7B4` / `#7A8291`), single matte violet accent (`#8B5CF6` / `#7C3AED`), and semantic state colors (`#22C55E`, `#EAB308`, `#EF4444`, `#6B7280`). Zero gradients, zero ambient glows.
- **Desktop Shell:** Grouped collapsible sidebar (`Overview`, `Inbox`, `Packages`, `AI Assistant` | `PC Monitoring`, `PC Analytics`, `XCC Infrastructure` | `Notifications`, `Security`, `Settings`). Navigation items are added only as each backend module ships.
- **iOS Shell (iPhone 17 Pro Max):** Native 5-tab bar (`Overview`, `Inbox`, `Packages`, `Monitoring`, `AI`) with top-bar access to `Notifications`, `Security`, and `Settings`.
- **Non-Negotiable UI Discipline:** Every screen includes real empty, loading (skeleton), and error states; zero fabricated numbers or placeholder activity feeds; zero dead controls.
