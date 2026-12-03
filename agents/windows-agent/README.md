# Nexus Windows Monitoring Agent

**Status:** Planned (Phase 5)

Lightweight, read-only **.NET Windows Service** for local system telemetry collection on Windows 11.

- Target hardware baseline: Intel Core i7-13700KF, NVIDIA RTX 4070 12GB, 32GB DDR5 RAM, ASRock B760M Steel Legend WiFi.
- Uses `LibreHardwareMonitorLib` with the signed **PawnIO** driver for CPU/motherboard temperatures and **NVML** (`nvml.dll`) for RTX 4070 telemetry.
- Buffers telemetry locally in an embedded SQLite ring buffer during temporary VPS disconnects.
- Pushes telemetry outbound over HTTPS/WSS with zero inbound ports exposed.
