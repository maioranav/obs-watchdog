# OBS Watchdog

Monitors an OBS 28–32 instance via WebSocket and automatically restarts the stream if it goes offline.

## Requirements

- OBS Studio 28+ (WebSocket server is built-in)
- [Node.js](https://nodejs.org) ≥ 18 _(only needed for the non-Docker setup)_
- [Docker](https://docs.docker.com/get-docker/) + [Docker Compose](https://docs.docker.com/compose/) _(recommended)_

In OBS: **Tools → WebSocket Server Settings** → enable the server (default port: `4455`), optionally set a password.

---

## Docker (recommended)

### 1. Configure

```bash
cp .env.example .env
# edit .env and set OBS_PASSWORD (and any other values you need)
```

### 2. Build & run

```bash
docker compose up -d
```

### 3. Logs

```bash
docker compose logs -f
```

### 4. Stop

```bash
docker compose down
```

> **Note — reaching OBS on the host machine**
> The default `OBS_HOST=host.docker.internal` works out of the box on macOS and Windows Docker Desktop.
> On Linux, `extra_hosts: host.docker.internal:host-gateway` in `docker-compose.yml` handles it automatically.
> If OBS is on a different machine, set `OBS_HOST` to its IP address.

---

## Manual setup (without Docker)

### Install

```bash
npm install
```

### Run

```bash
# Default (localhost:4455, no password)
npm start

# With environment variables
OBS_PASSWORD=secret CHECK_INTERVAL_MS=5000 npm start
```

## Configuration

All settings are controlled via environment variables. No config file is needed.

| Variable | Default | Description |
|---|---|---|
| `OBS_HOST` | `localhost` | Hostname or IP of the OBS machine |
| `OBS_PORT` | `4455` | WebSocket server port |
| `OBS_PASSWORD` | _(empty)_ | WebSocket password (leave empty if none) |
| `CHECK_INTERVAL_MS` | `10000` | How often to poll stream status (ms) |
| `RECONNECT_BASE_MS` | `5000` | Base delay for reconnect back-off (ms) |
| `RECONNECT_MAX_MS` | `60000` | Maximum reconnect delay cap (ms) |
| `START_RETRY_LIMIT` | `3` | How many times to retry `StartStream` before giving up until next check |
| `START_RETRY_DELAY_MS` | `5000` | Delay between `StartStream` retry attempts (ms) |

## Failover behaviour

| Scenario | What happens |
|---|---|
| OBS not running | Logs "OBS is not running", retries with exponential back-off (5 → 10 → 20 … 60s) |
| OBS starts later | Automatically connects and begins watching as soon as OBS is reachable |
| Wrong password | Logs an authentication error and retries (password won't change at runtime, but the retry loop keeps the watchdog alive) |
| Stream stops / crashes | Detected within `CHECK_INTERVAL_MS`; `StartStream` is sent immediately |
| OBS emits `StreamStateChanged` (stopped) | An immediate re-check is triggered (2 s delay to let OBS settle) only on `OBS_STREAM_STOPPED`; intermediate states (`STARTING`, `STOPPING`) are ignored to prevent retry loops |
| `StartStream` fails | Retried up to `START_RETRY_LIMIT` times with `START_RETRY_DELAY_MS` between attempts |
| OBS crashes mid-session | WebSocket close event triggers reconnect back-off loop |
| Stream already active (race) | OBS error code 500 is caught and treated as success |
| Network blip | Connection error / close event → reconnect loop, stream re-checked on reconnect |

## Log levels

```
[INFO ] Normal operation messages
[WARN ] Recoverable issues (stream down, reconnecting)
[ERROR] Unrecoverable or repeated failures (bad password, StartStream exhausted)
```

Example output:

```
[2026-03-27T10:00:00.000Z] [INFO ] OBS Watchdog starting …
[2026-03-27T10:00:00.001Z] [INFO ] Target: ws://localhost:4455 | Check interval: 10s | StartStream retries: 3
[2026-03-27T10:00:00.050Z] [INFO ] Connecting to OBS at ws://localhost:4455 …
[2026-03-27T10:00:00.120Z] [INFO ] WebSocket connection opened.
[2026-03-27T10:00:00.140Z] [INFO ] Authenticated. Watchdog active — checking every 10s.
[2026-03-27T10:00:00.160Z] [WARN ] Stream is NOT active.
[2026-03-27T10:00:00.162Z] [INFO ] Sending StartStream command (attempt 1/3) …
[2026-03-27T10:00:00.200Z] [INFO ] StartStream accepted by OBS.
[2026-03-27T10:00:10.200Z] [INFO ] Stream is LIVE.
```

## Running as a background service

### macOS (launchd)

Create `/Library/LaunchDaemons/com.obswatchdog.plist` (or `~/Library/LaunchAgents/` for per-user):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>             <string>com.obswatchdog</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/local/bin/node</string>
    <string>/Users/vm93/Desktop/obs-watchdog/index.js</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>OBS_PASSWORD</key><string>secret</string>
  </dict>
  <key>RunAtLoad</key>         <true/>
  <key>KeepAlive</key>         <true/>
  <key>StandardOutPath</key>   <string>/tmp/obs-watchdog.log</string>
  <key>StandardErrorPath</key> <string>/tmp/obs-watchdog.log</string>
</dict>
</plist>
```

```bash
launchctl load ~/Library/LaunchAgents/com.obswatchdog.plist
```

### Linux (systemd)

```ini
[Unit]
Description=OBS Watchdog
After=network.target

[Service]
ExecStart=/usr/bin/node /opt/obs-watchdog/index.js
Restart=always
RestartSec=5
Environment=OBS_PASSWORD=secret

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now obs-watchdog
```
