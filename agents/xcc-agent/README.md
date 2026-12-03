# Nexus XCC Node Monitoring Agent

**Status:** Planned (Phase 7)

Lightweight static **Go** binary (`systemd` service) for **XCC (XTor Cloud Computing)** infrastructure nodes.

- Target baseline: **Amazon K2 VPS instances** running a standard **Ubuntu Linux** base image.
- Makes zero assumptions about containerization or virtualization platforms.
- Collects host-level telemetry natively via `/proc`, `/sys`, `statvfs`, network interfaces, and configured `systemd` unit statuses.
- Optional container/virtualization collectors are disabled by default and strictly opt-in per node.
- Pushes telemetry outbound over authenticated HTTPS/WSS independent of the Windows PC.
