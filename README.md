# Nexus

**Owner:** XTor  
**Infrastructure:** XCC (XTor Cloud Computing)  
**AI Provider:** Qwen via OpenRouter

Nexus is a private, self-hosted personal management and monitoring platform that connects unified email inboxes, package tracking, Windows 11 desktop telemetry and analytics, XCC server monitoring, centralized notifications, and a Qwen AI assistant through one central VPS backend.

> **Branches:** `main` holds the client apps (Windows tray app, Electron desktop, Windows agent). The API, infrastructure and XCC agent live on the [`server`](../../tree/server) branch (deployed to the VPS), and the SwiftUI iPhone app on the [`ios`](../../tree/ios) branch.

---

## Core Architecture

- **Central VPS (`apps/api`):** Runs 24/7 independent of the Windows PC. Handles email synchronization, package tracking, telemetry ingestion, historical analytics, XCC infrastructure monitoring, notifications, and OpenRouter AI routing.
- **Windows Desktop (`apps/desktop`) & Agent (`agents/windows-agent`):** Tauri v2 + React desktop interface paired with an independent, read-only .NET Windows Service monitoring agent.
- **iOS Client (`apps/ios`):** Native SwiftUI app tailored for iPhone 17 Pro Max, communicating with the same VPS backend.

Full architectural specification: [docs/architecture.md](docs/architecture.md)  
Security architecture and secret policies: [docs/security.md](docs/security.md)

---

## Monorepo Layout

```text
.
├── apps/
│   ├── api/                 # Central VPS modular monolith (Fastify, TypeScript, Drizzle, BullMQ)
│   ├── desktop/             # Windows Desktop UI (Tauri v2 + React + TS + uPlot)
│   └── ios/                 # Native SwiftUI iOS client (iPhone 17 Pro Max)
├── agents/
│   ├── windows-agent/       # .NET Windows Service (PawnIO/LibreHardwareMonitor + NVML)
│   └── xcc-agent/           # Static Go binary for XCC Amazon K2 Ubuntu VPS nodes
├── packages/
│   ├── design-tokens/       # Shared Nexus dark theme tokens (CSS + JSON)
│   └── shared-types/        # Shared TypeScript domain models and API envelopes
├── infra/
│   ├── docker-compose.dev.yml   # Local Docker Desktop TimescaleDB + Redis (+ optional ntfy)
│   ├── docker-compose.yml       # Production VPS stack (Caddy, TimescaleDB, Redis, ntfy)
│   ├── caddy/Caddyfile          # TLS 1.3 reverse proxy and SSE/WebSocket routing
│   └── scripts/backup-db.sh     # Encrypted PostgreSQL backup template
└── docs/
    ├── architecture.md
    └── security.md
```

---

## Local Development Setup

### Prerequisites
- Node.js 22+ and `pnpm` (`pnpm.cmd` on Windows PowerShell)
- Docker Desktop (for local PostgreSQL/TimescaleDB and Redis)

### Quick Commands

1. Copy environment template (never commit `.env`):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Install workspace dependencies:
   ```powershell
   pnpm.cmd install
   ```
3. Run workspace typecheck:
   ```powershell
   pnpm.cmd typecheck
   ```
4. Start local TimescaleDB + Redis (when Docker Desktop is running):
   ```powershell
   pnpm.cmd infra:dev:up
   ```

---

## Roadmap Status

- **Phase 1 (Planning & Monorepo Scaffold):** Complete
- **Phase 2 (Backend Foundation):** Complete (API, auth/2FA, pairing, security center, notifications core, WS hub, BullMQ workers, Dockerfile)
- **Phase 3 (Unified Inbox):** Complete (Gmail OAuth/PubSub, MS Graph Delta/Webhooks, IMAP adapter, HTML sanitizer, cross-inbox search, notifications)
- **Phase 4 (Package Tracking):** Complete (Carrier detection, email tracking extractor, Amazon Logistics email-parsed flow, free USPS/UPS/FedEx/DHL adapters, adaptive polling)
- **Phase 5 (Windows Monitoring Agent):** Complete (.NET 10 Windows Service, NVML GPU + LHM sensors, SQLite offline ring buffer, DPAPI credentials, TimescaleDB hypertables, offline watchdog)
- **Phase 6 (Historical PC Analytics & Public Web Surfaces):** Complete (TimescaleDB continuous aggregates, compression & retention policies, gapfilled analytics/process history APIs, DB-backed public status page `/status`, default landing page `/` & auth UI `/login`)
- **Phase 7 (XCC Server Monitoring & Reference UI Overhaul):** Complete (XCC Amazon K2 Linux Go daemon agent, ingestion/analytics/threshold APIs, TimescaleDB continuous aggregates, live XCC status integration, exact 3-reference web UI overhaul)
- **Phase 8 (Qwen AI Assistant via OpenRouter):** Next
- **Phase 9 (iOS Application):** Complete (Native SwiftUI iPhone 17 Pro Max app in `apps/ios`, Keychain + Face ID, Swift Charts telemetry, zero paid entitlements for Sideloadly)
- **Phase 10 (Windows Desktop Application):** Pending
- **Phase 11 (Notifications & Automation):** Pending
- **Phase 12 (Testing, Security Review, Optimization & Deployment):** Pending
