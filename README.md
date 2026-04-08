# openclaw-alicloud-workbench

OpenClaw channel plugin for **Alicloud ECS Workbench (Relay)**.

English | [简体中文](./README.zh-CN.md)

## What This Plugin Does

Workbench users interact in a **browser UI**. That browser UI connects to an
**Alicloud Workbench relay server**. This plugin runs inside the **local OpenClaw
Gateway process** and bridges the relay messages into the local Gateway via
WebSocket RPC.

Key properties:

- The Workbench browser session is the “entry point”. The plugin does **not**
  support proactive outbound messages (no “push” without a browser session).
- The bridge is “chat-like” (DM-style): messages from Workbench become agent runs
  in the local Gateway; results stream back to the browser.

### High-Level Data Flow

```mermaid
sequenceDiagram
  participant WB as Workbench Browser UI
  participant Relay as Workbench Relay Server
  participant Plug as OpenClaw Gateway<br/>Plugin: alicloud-workbench
  participant GW as Local OpenClaw Gateway<br/>(agent runner)

  WB->>Relay: WebSocket (Workbench session)
  Plug->>Relay: WebSocket (device connection)<br/>(register + connect)
  Plug->>GW: WebSocket RPC (gateway client)

  WB->>Relay: user message / actions
  Relay->>Plug: relay events
  Plug->>GW: run agent / tool calls
  GW-->>Plug: streamed tokens + final result
  Plug-->>Relay: assistant events
  Relay-->>WB: render response
```

## Status / Features

- Relay <-> Gateway bridge: implemented
- Attachments from Workbench browser: supported (with strict guardrails)
- Workbench UI “@ file picker” (`files.search` / `files.list_dir`): implemented, **disabled by default**
- Agent tool `alicloud_workbench_share_file`: implemented, **disabled by default**

## Install

This repository contains the plugin source under `openclaw-alicloud-workbench/`.
How you install it depends on how your OpenClaw build discovers plugins.

Recommended: one-line install + auto-config (best for Workbench web onboarding):

```bash
# Default serverUrl: https://ecs-workbench.aliyun.com/
npx -y openclaw-alicloud-workbench@latest install --appId bot-xxx --token t-xxx
```

To use custom environments, pass `--serverUrl`:

```bash
npx -y openclaw-alicloud-workbench@latest install --serverUrl https://workbench.example.com/ --appId bot-xxx --token t-xxx
```

The command will:

- Install `openclaw-alicloud-workbench`
- Write minimum required config under `channels.alicloud-workbench`
- Restart the OpenClaw Gateway to apply changes

Common options (manual):

1. Install from an npm registry:

```bash
openclaw plugins install openclaw-alicloud-workbench
```

2. Local development: link a local path (example):

```bash
openclaw plugins install --link /path/to/ecs-workbench-frontend/openclaw-alicloud-workbench
```

After installing/enabling, restart the OpenClaw Gateway.

## Enable

Enable the plugin by id:

```json
{
  "plugins": {
    "entries": {
      "alicloud-workbench": { "enabled": true }
    }
  }
}
```

Then configure the channel under `channels.alicloud-workbench`.

## Configuration

All configuration lives under `channels.alicloud-workbench` (not under
`plugins.entries.alicloud-workbench.config`).

### Minimum Required Config

```json
{
  "channels": {
    "alicloud-workbench": {
      "enabled": true,
      "serverUrl": "https://workbench.example.com",
      "appId": "bot-xxx",
      "token": "t-xxx"
    }
  }
}
```

Fields:

- `serverUrl` (required): Workbench server base URL.
- `appId` (required): Workbench “bot app id” (typically `bot-...`).
- `token` (required): Workbench “bot token” (typically `t-...`).
- `enabled` (optional, default `true`): whether the channel runtime can start.

### Gateway Authentication (Optional, But Usually Needed)

The plugin must authenticate to the **local OpenClaw Gateway WebSocket**.
It resolves the token/password in this order:

1. `channels.alicloud-workbench.gatewayToken` or `gatewayPassword`
2. `gateway.auth.token` or `gateway.auth.password` (global OpenClaw config)
3. `~/.openclaw/openclaw.json` (legacy fallback)

Config keys:

```json
{
  "channels": {
    "alicloud-workbench": {
      "gatewayToken": "Bearer ...",
      "gatewayPassword": "..."
    }
  }
}
```

### Connection + Reliability Knobs (Optional)

These control reconnect/backoff and heartbeat behavior:

- `heartbeatIntervalMs` (default `30000`)
- `tokenRefreshBeforeExpireMs` (default `300000`)
- `reconnectDelayMs` (default `3000`)
- `maxReconnectDelayMs` (default `3600000`) — backoff cap + cooldown after a failed burst
- `reconnectJitterRatio` (default `0.2`) — adds jitter to reconnect delays
- `maxReconnectAttempts` (default `10`) — attempts per burst (`0` = unlimited; never gives up)

### Attachments (Workbench -> Gateway)

Workbench can send attachments as:

- `ossUrl` (remote HTTPS URL; downloaded by the plugin), or
- `content` (base64 payload)

Guardrails (defaults shown):

```json
{
  "channels": {
    "alicloud-workbench": {
      "attachments": {
        "maxCount": 5,
        "maxBytes": 10485760,
        "timeoutMs": 15000,
        "allowedHostSuffixes": ["aliyuncs.com", "aliyuncs.com.cn"]
      }
    }
  }
}
```

Security behavior:

- Only `https:` URLs are allowed.
- `localhost` and private IP ranges are blocked (SSRF defense-in-depth).
- Hostnames must match `allowedHostSuffixes` (suffix allowlist).

### Workbench UI “@ file picker” (Disabled By Default)

Workbench UI may call two actions:

- `files.search` (search by name substring)
- `files.list_dir` (list roots / list a directory)

This is sensitive (file paths leak information), so it is only “effectively
enabled” when `allowRoots` is configured.

```json
{
  "channels": {
    "alicloud-workbench": {
      "filesSearch": {
        "enabled": true,
        "allowRoots": ["/path/to/workspace"],
        "denyRoots": ["/path/to/workspace/secrets"],
        "maxResults": 50,
        "maxQueryLength": 200,
        "includeHidden": false,
        "maxDepth": 4,
        "timeoutMs": 4000
      }
    }
  }
}
```

Implementation notes:

- The plugin prefers `fd` for speed; if unavailable, it falls back to `find`.
- Searches are fixed-string and case-insensitive (no regex patterns).

## Agent Tool: `alicloud_workbench_share_file` (Disabled By Default)

The tool uploads a **local file** from the machine running OpenClaw so the remote
Workbench browser user can download it.

Important: this tool is **dangerous by default**, so it is disabled unless you
opt in explicitly and configure an allowlist.

### Enable + Policy

1. Enable the tool in channel config:

```json
{
  "channels": {
    "alicloud-workbench": {
      "shareFile": {
        "enabled": true,
        "allowPaths": ["/path/to/exports"],
        "denyPaths": ["/path/to/exports/private"],
        "maxBytes": 52428800
      }
    }
  }
}
```

2. Allowlist the tool for the agent(s) you want to use it:

```json
{
  "agents": {
    "list": [
      {
        "id": "main",
        "tools": { "allow": ["alicloud_workbench_share_file"] }
      }
    ]
  }
}
```

### Tool Parameters

- `path` (string, required): **absolute** path to a local file

Validation rules:

- must be an absolute path
- must exist and be a regular file
- must be within `shareFile.allowPaths`
- must not be within `shareFile.denyPaths` (deny wins)
- file size must be `<= shareFile.maxBytes`

### Tool Output

The tool sends a `shared_file` system event to the connected browser session and
returns text with a signed download URL.

If there is no active Workbench browser connection, the tool fails with a
diagnostic like `Error: no active Workbench browser connection`.

## Limitations

- No proactive outbound messages: `sendText` / `sendMedia` are not supported.
- Chat type: direct/DM-style only.
- Threads, reactions, native commands, and media messages are not supported.

## Troubleshooting

- “Not configured”:
  Ensure `channels.alicloud-workbench.serverUrl`, `appId`, and `token` are set.
- “no active Workbench browser connection”:
  The browser UI must be connected first; the share-file tool requires an active
  relay session.
- Attachments not downloading:
  Confirm the `ossUrl` host matches `attachments.allowedHostSuffixes` and is HTTPS.
- File picker not returning results:
  Ensure `filesSearch.enabled=true` and `filesSearch.allowRoots` is set. For best
  performance, install `fd` on the machine running the Gateway.
