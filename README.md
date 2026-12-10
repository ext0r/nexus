# Nexus

**Owner:** XTor  
**Infrastructure:** XCC (XTor Cloud Computing)  
**AI Provider:** Qwen via OpenRouter  
**Status:** Private Development

Nexus is a self-hosted personal management, monitoring, and automation platform designed to bring multiple services and devices together through a unified interface.

It connects email inboxes, package tracking, Windows desktop telemetry, historical system analytics, XCC infrastructure monitoring, and centralized notifications through a central VPS backend. An integrated AI assistant, powered by Qwen through OpenRouter, is planned to provide an additional layer of intelligent interaction across the platform.

Nexus is designed around a central principle: **one platform, multiple clients, and a single source of truth.**

> **Repository branches:**
> - `main` — Client applications, including the Windows tray application, Electron desktop application, and Windows monitoring agent.
> - `server` — Backend API, infrastructure configuration, and XCC monitoring agent. Deployed to the central VPS.
> - `ios` — Native SwiftUI iOS application.
> - `web` — Main Lander/Website Structure.

---

## Core Features

| Component | Description |
|---|---|
| Unified Inbox | Centralized email synchronization across supported providers. |
| Package Tracking | Automatic shipment detection, carrier identification, and delivery updates. |
| Windows Monitoring | Hardware telemetry, system metrics, and historical analytics. |
| XCC Monitoring | Infrastructure and VPS node monitoring through dedicated agents. |
| Notifications | Centralized notifications and real-time event delivery. |
| AI Assistant | Planned Qwen-powered assistant with centralized AI routing. |
| Multi-Platform | Shared backend supporting Windows, web, and iOS clients. |

## Architecture

Nexus uses a centralized backend architecture. Client applications communicate with a single VPS-hosted API, allowing data, authentication, notifications, and services to remain synchronized across devices.

### Central Backend — `apps/api`

A continuously running backend hosted on the central VPS.

Responsibilities include:
- Authentication and session management.
- Email synchronization and inbox management.
- Package tracking and carrier integrations.
- Windows telemetry ingestion and historical analytics.
- XCC infrastructure monitoring.
- Notification delivery and event processing.
- AI provider integration and request routing through OpenRouter.

**Technology:** Fastify, TypeScript, Drizzle ORM, BullMQ, PostgreSQL/TimescaleDB, and Redis.

### Windows Desktop — `apps/desktop`

The desktop interface provides access to Nexus services through a dedicated Windows application.

**Technology:** Tauri v2, React, TypeScript, and uPlot.

### Windows Monitoring Agent — `agents/windows-agent`

An independent .NET Windows Service responsible for collecting system telemetry.

Designed to operate independently of the desktop interface, with:
- Hardware and system monitoring.
- NVIDIA GPU telemetry through NVML.
- Hardware sensor integration through LibreHardwareMonitor.
- Local SQLite offline buffering.
- DPAPI-protected credentials.
- Automatic recovery and offline monitoring.

### iOS Application — `apps/ios`

A native SwiftUI application providing mobile access to the central Nexus backend.

Features include:
- Secure credential storage through Keychain.
- Face ID authentication.
- Historical telemetry visualization through Swift Charts.
- Communication with the shared VPS API.

### XCC Monitoring Agent — `agents/xcc-agent`

A lightweight Go-based monitoring daemon deployed across XCC infrastructure nodes.

It collects server metrics and communicates with the Nexus backend for centralized infrastructure monitoring.

---

## Documentation

Detailed technical documentation is maintained separately:

- [Architecture](docs/architecture.md) — System architecture, services, and communication flows.
- [Security](docs/security.md) — Security architecture, credential handling, and secret-management policies.

---

## Repository Structure

```text
.
├── apps/
│   ├── api/                     # Central VPS backend
│   ├── desktop/                 # Tauri + React desktop client
│   └── ios/                     # Native SwiftUI iOS application
│
├── agents/
│   ├── windows-agent/           # .NET Windows monitoring service
│   └── xcc-agent/               # Go-based XCC node monitoring daemon
│
├── packages/
│   ├── design-tokens/           # Shared Nexus design tokens
│   └── shared-types/            # Shared TypeScript domain models
│
├── infra/
│   ├── docker-compose.dev.yml   # Local development services
│   ├── docker-compose.yml       # Production infrastructure
│   ├── caddy/
│   │   └── Caddyfile            # Reverse proxy configuration
│   └── scripts/
│       └── backup-db.sh         # Database backup template
│
└── docs/
    ├── architecture.md
    └── security.md
```

---

## Local Development

### Prerequisites

- Node.js 22+
- pnpm
- Docker Desktop
- Git

Additional platform-specific dependencies may be required for developing the Windows and iOS applications.

### Getting Started

**1. Clone the repository**

```powershell
git clone <repository-url>
cd <repository-directory>
```

**2. Configure environment variables**

```powershell
Copy-Item .env.example .env
```

Configure the required environment variables locally. Never commit `.env` files, credentials, API keys, or other secrets.

**3. Install dependencies**

```powershell
pnpm.cmd install
```

**4. Run workspace typechecking**

```powershell
pnpm.cmd typecheck
```

**5. Start local infrastructure**

Ensure Docker Desktop is running, then execute:

```powershell
pnpm.cmd infra:dev:up
```

This starts the local PostgreSQL/TimescaleDB and Redis services.

For additional configuration and development instructions, consult the relevant application documentation.

---

## Development Roadmap

The following roadmap tracks the implementation progress of Nexus.

| Phase | Component | Status |
|---|---|---|
| 1 | Planning & Monorepo Scaffold | Complete |
| 2 | Backend Foundation | Complete |
| 3 | Unified Inbox | Complete |
| 4 | Package Tracking | Complete |
| 5 | Windows Monitoring Agent | Complete |
| 6 | Historical PC Analytics & Public Web Surfaces | Complete |
| 7 | XCC Server Monitoring & Reference UI Overhaul | Complete |
| 8 | Qwen AI Assistant via OpenRouter | Next |
| 9 | Native iOS Application | Complete |
| 10 | Windows Desktop Application | Pending |
| 11 | Notifications & Automation | Pending |
| 12 | Testing, Security Review, Optimization & Deployment | Pending |

---

## Design Philosophy

Nexus is built around a few core principles:

- **Centralization:** Services and devices communicate through one backend.
- **Self-hosting:** Infrastructure and data remain under the operator's control.
- **Modularity:** Individual services and clients can evolve independently.
- **Security:** Authentication, credential protection, and controlled access are fundamental.
- **Reliability:** Background workers, offline buffering, and persistent infrastructure support continuous operation.
- **Consistency:** A unified experience across supported platforms.

---

**Nexus — One platform. Everything connected.**
