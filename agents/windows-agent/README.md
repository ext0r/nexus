# Nexus Windows Monitoring Agent

**Status:** Implemented (Phase 5)

Lightweight, read-only **.NET 10 Windows Service** for local system telemetry collection on Windows 11.

## Capabilities
- **GPU Telemetry (NVIDIA RTX 4070):** Direct P/Invoke to `nvml.dll` for GPU utilization, core temperature, and VRAM used/total.
- **CPU & Motherboard Sensors:** `LibreHardwareMonitorLib` (supports PawnIO when installed/elevated for Intel i7-13700KF package temperature) with graceful `null` fallback when unprivileged.
- **System, Processes, Network & Inventory:** CPU %, RAM, disk capacity and I/O rates, network upload/download throughput, running processes, active TCP connections, disk health, installed apps, startup entries, Windows services, and Defender status.
- **Security & Offline Resilience:** Device tokens stored encrypted via Windows DPAPI; metrics buffered in a bounded SQLite ring buffer during temporary VPS outages; zero inbound ports exposed.

## Quick Commands

Run a local read-only hardware probe:
```powershell
dotnet run --project src/Nexus.Agent -- --probe
```

Pair with your Nexus VPS (using a pairing code from `/api/v1/devices/pair/init`):
```powershell
dotnet run --project src/Nexus.Agent -- --pair NX-XXXX-XXXX-XXXX --server https://nexus.3-141-103-132.sslip.io
```

Run tests:
```powershell
dotnet test
```
