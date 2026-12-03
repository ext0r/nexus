# Nexus Desktop Application

**Status:** Planned (Phase 10)

Windows 11 desktop client built with **Tauri v2**, **React**, **TypeScript**, **Tailwind CSS**, and **uPlot** for historical telemetry charts.

- Connects exclusively to the central Nexus VPS API over HTTPS, WebSockets, and SSE.
- Never hosts the central backend or database locally.
- Consumes shared visual tokens from `@nexus/design-tokens` and API contracts from `@nexus/shared-types`.
