# Nexus XCC Node Agent (Go)

Lightweight, zero-dependency Go daemon for XCC Amazon K2 Ubuntu/Debian VPS nodes. Collects CPU, load averages, RAM/swap, root disk usage, network RX/TX, uptime, and optional `systemd` service states via native Linux `/proc`, `/sys`, and `statfs` interfaces with no container/virtualization assumptions.

## Build (Linux amd64 / arm64)

```bash
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o nexus-xcc-agent .
```

## Probe Locally

```bash
./nexus-xcc-agent --probe
```

## Pair and Install as a systemd Service

1. Generate a pairing code (`platform: "xcc_agent"`) from Nexus (`POST /api/v1/devices/pair/init`).
2. Pair the node once (stores `0600` credentials cleanly):

```bash
sudo install -m 0755 nexus-xcc-agent /usr/local/bin/nexus-xcc-agent
sudo nexus-xcc-agent --pair YOUR_CODE --server https://nexus.3-141-103-132.sslip.io --name "XCC-K2-01" --location "us-east" --services "nginx,wings"
sudo cp nexus-xcc-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nexus-xcc-agent
```
