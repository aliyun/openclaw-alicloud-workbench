# openclaw-alicloud-workbench

简体中文 | [English](./README.md)

用于 **阿里云 ECS Workbench（Relay）** 的 OpenClaw 渠道（channel）插件。

## 这个插件做什么

Workbench 用户在 **浏览器 UI** 中操作。浏览器 UI 连接到 **阿里云 Workbench Relay 服务端**。本插件运行在本机 **OpenClaw Gateway 进程** 内，通过 WebSocket 将 Relay 消息桥接到本机 Gateway 的 WebSocket RPC，从而触发本地 agent 执行并将结果回传到浏览器。

关键特性：

- Workbench 的浏览器会话是“入口”。插件 **不支持** 主动外呼推送（没有浏览器会话就无法“push”消息）。
- 桥接形态接近“聊天”（私聊/DM）：Workbench 的消息会触发本地 Gateway 的 agent run；执行结果以流式 token 的形式回传并在浏览器侧渲染。

### 高层数据流

```mermaid
sequenceDiagram
  participant WB as Workbench 浏览器 UI
  participant Relay as Workbench Relay 服务端
  participant Plug as OpenClaw Gateway<br/>插件：alicloud-workbench
  participant GW as 本机 OpenClaw Gateway<br/>(agent runner)

  WB->>Relay: WebSocket（Workbench 会话）
  Plug->>Relay: WebSocket（设备连接）<br/>(register + connect)
  Plug->>GW: WebSocket RPC（gateway client）

  WB->>Relay: 用户消息 / 操作
  Relay->>Plug: Relay 事件
  Plug->>GW: 触发 agent / 工具调用
  GW-->>Plug: 流式 token + 最终结果
  Plug-->>Relay: assistant 事件
  Relay-->>WB: 渲染响应
```

## 状态 / 功能

- Relay <-> Gateway 桥接：已实现
- Workbench 浏览器附件：已支持（带严格防护）
- Workbench UI “@ 文件选择器”（`files.search` / `files.list_dir`）：已实现，**默认禁用**
- Agent 工具 `alicloud_workbench_share_file`：已实现，**默认禁用**

## 安装

本仓库的插件源码位于 `openclaw-alicloud-workbench/`。具体安装方式取决于你的 OpenClaw 构建如何发现插件。

推荐方式：一行安装 + 自动写入配置（适合 Workbench 网页产品引导）：

```bash
# 默认 serverUrl: https://ecs-workbench.aliyun.com/
npx -y openclaw-alicloud-workbench@latest install --appId bot-xxx --token t-xxx
```

如需连接自建环境，可指定 `--serverUrl`：

```bash
npx -y openclaw-alicloud-workbench@latest install --serverUrl https://workbench.example.com/ --appId bot-xxx --token t-xxx
```

上述命令会自动完成：

- 安装插件 `openclaw-alicloud-workbench`
- 写入 `channels.alicloud-workbench` 的最小配置
- 重启 OpenClaw Gateway 使配置生效

常见方式（手动）：

1. 从 npm registry 安装：

```bash
openclaw plugins install openclaw-alicloud-workbench
```

2. 本地开发：以本地路径链接（示例）：

```bash
openclaw plugins install --link /path/to/ecs-workbench-frontend/openclaw-alicloud-workbench
```

安装/启用后，重启 OpenClaw Gateway。

## 启用

按插件 id 启用：

```json
{
  "plugins": {
    "entries": {
      "alicloud-workbench": { "enabled": true }
    }
  }
}
```

随后在 `channels.alicloud-workbench` 下配置该通道。

## 配置

所有配置都位于 `channels.alicloud-workbench`（而不是 `plugins.entries.alicloud-workbench.config`）。

### 最小必需配置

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

字段说明：

- `serverUrl`（必填）：Workbench 服务端 base URL。
- `appId`（必填）：Workbench “bot app id”（通常形如 `bot-...`）。
- `token`（必填）：Workbench “bot token”（通常形如 `t-...`）。
- `enabled`（可选，默认 `true`）：该通道运行时是否允许启动。

### Gateway 认证（可选，但通常需要）

插件需要认证连接到 **本机 OpenClaw Gateway WebSocket**。它会按以下顺序解析 token/password：

1. `channels.alicloud-workbench.gatewayToken` 或 `gatewayPassword`
2. `gateway.auth.token` 或 `gateway.auth.password`（OpenClaw 全局配置）
3. `~/.openclaw/openclaw.json`（旧版兜底）

配置项示例：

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

### 连接与可靠性参数（可选）

用于控制重连/退避与心跳：

- `heartbeatIntervalMs`（默认 `30000`）
- `tokenRefreshBeforeExpireMs`（默认 `300000`）
- `reconnectDelayMs`（默认 `3000`）
- `maxReconnectDelayMs`（默认 `3600000`）—— 退避上限 + 一轮重试耗尽后的冷却时间
- `reconnectJitterRatio`（默认 `0.2`）—— 为重连延迟增加抖动，避免“羊群效应”
- `maxReconnectAttempts`（默认 `10`）—— 每一轮最多尝试次数（`0` 表示无限重试，不会“放弃”）

### 附件（Workbench -> Gateway）

Workbench 发送附件的两种方式：

- `ossUrl`（远程 HTTPS URL；由插件下载），或
- `content`（base64 payload）

默认防护策略（示例）：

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

安全行为：

- 仅允许 `https:` URL。
- 禁止 `localhost` 与私网 IP 段（SSRF 防御加强）。
- Host 必须匹配 `allowedHostSuffixes`（后缀 allowlist）。

### Workbench UI “@ 文件选择器”（默认禁用）

Workbench UI 可能会触发两个 action：

- `files.search`（按文件名子串搜索）
- `files.list_dir`（列出根目录/列出某个目录）

这类能力比较敏感（路径信息本身可能泄露环境信息），因此只有配置了 `allowRoots` 时才会“实际可用”。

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

实现备注：

- 为了性能，插件优先使用 `fd`；若不可用，会回退到 `find`。
- 搜索为固定字符串、大小写不敏感（不支持正则）。

## Agent 工具：`alicloud_workbench_share_file`（默认禁用）

该工具会把运行 OpenClaw 的机器上的 **本地文件** 上传，使远端 Workbench 浏览器用户可以下载。

注意：该工具默认具有较高风险，因此只有在你明确开启并配置 allowlist 策略后才会生效。

### 启用与策略

1. 在 channel 配置中启用该工具：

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

2. 在你希望使用它的 agent 上进行工具 allowlist：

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

### 工具参数

- `path`（string，必填）：本地文件的 **绝对路径**

校验规则：

- 必须是绝对路径
- 必须存在且为普通文件
- 必须位于 `shareFile.allowPaths` 内
- 不能位于 `shareFile.denyPaths` 内（deny 优先生效）
- 文件大小必须 `<= shareFile.maxBytes`

### 工具输出

工具会向当前连接的浏览器会话发送 `shared_file` 系统事件，并返回包含签名下载 URL 的文本。

如果当前没有活跃的 Workbench 浏览器连接，会返回类似 `Error: no active Workbench browser connection` 的错误诊断。

## 限制

- 不支持主动外呼：`sendText` / `sendMedia` 不支持。
- 对话形态：仅支持私聊/DM 风格。
- 不支持线程、表情反应、原生命令、媒体消息等能力。

## 排障

- “Not configured”：
  确认已配置 `channels.alicloud-workbench.serverUrl`、`appId`、`token`。
- “no active Workbench browser connection”：
  需要浏览器 UI 先建立连接；share-file 工具依赖活跃的 Relay 会话。
- 附件下载失败：
  检查 `ossUrl` 的 host 是否符合 `attachments.allowedHostSuffixes`，且必须是 HTTPS。
- 文件选择器无结果：
  确认 `filesSearch.enabled=true` 且已设置 `filesSearch.allowRoots`。为提升性能，建议在 Gateway 机器上安装 `fd`。
