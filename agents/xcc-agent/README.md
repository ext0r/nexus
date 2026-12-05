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
sudo nexus-xcc-agent --pair YOUR_CODE --server https://api.n3xusapp.dev --name "XCC-K2-01" --location "us-east" --services "nginx,wings"
sudo cp nexus-xcc-agent.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nexus-xcc-agent
```

## Quick actions (logs and restart)

The Nexus apps can show a watched service's last 200 journal lines and restart it after a confirm.
The agent polls for these every 5 seconds and checks its own config before running anything:

- logs: any unit listed under `services`
- restart: only a unit listed under both `services` and `actions`

New pairings write `"actions": ["nginx", "php8.3-fpm", "mariadb"]`. An older config has no `actions` field,
which allows logs only; add the field to `/etc/nexus-xcc-agent/config.json` to allow restarts.

### Update an installed agent

```bash
sudo install -m 0755 nexus-xcc-agent /usr/local/bin/nexus-xcc-agent
sudo systemctl restart nexus-xcc-agent
```
