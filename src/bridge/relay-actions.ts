import type { ChannelLogSink } from "openclaw/plugin-sdk/channel-runtime";
import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

import type { GatewayWsClient } from "../gateway/client.js";
import type { RelayChatSendAction, RelayInboundAction } from "../relay/inbound-actions.js";
import type { RelayConnection } from "../relay/types.js";
import { makeDataMessage } from "../relay/protocol.js";
import { resolvePendingRelayResponse } from "../relay/requests.js";
import { downloadAttachmentsToTemp } from "./attachments.js";
import { sendAssistantIdentityFromGateway } from "./assistant-identity.js";
import { resolveAttachmentsConfig, resolveFilesSearchConfig } from "../config.js";
import { listDir, searchFiles } from "./files-search.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveSessionKey(conn: RelayConnection, sessionKey?: string) {
  if (sessionKey && sessionKey.trim()) {
    conn.currentSessionKey = sessionKey;
    return sessionKey;
  }
  return conn.currentSessionKey;
}

function resolveLimit(raw: number | undefined, fallback: number) {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

function byteLengthUtf8(text: string): number {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
    return Buffer.byteLength(text, "utf8");
  }
  // Fallback: TextEncoder exists in modern runtimes.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

function measureRelayDataFrameBytes(event: unknown): number {
  const msg = makeDataMessage(JSON.stringify(event));
  return byteLengthUtf8(msg);
}

type TruncateUnknownOpts = {
  maxStringChars: number;
  maxArrayItems: number;
  maxDepth: number;
};

function truncateUnknown(value: unknown, opts: TruncateUnknownOpts, depth = 0, seen?: WeakSet<object>): unknown {
  if (depth > opts.maxDepth) {
    return "[... truncated depth ...]";
  }
  if (typeof value === "string") {
    if (value.length <= opts.maxStringChars) {
      return value;
    }
    const head = value.slice(0, Math.max(0, opts.maxStringChars - 64));
    return `${head}\n... (truncated, ${value.length} chars total)`;
  }
  if (Array.isArray(value)) {
    if (value.length <= opts.maxArrayItems) {
      return value.map((v) => truncateUnknown(v, opts, depth + 1, seen));
    }
    const slice = value.slice(0, opts.maxArrayItems).map((v) => truncateUnknown(v, opts, depth + 1, seen));
    slice.push(`[... truncated, ${value.length} items total ...]`);
    return slice;
  }
  if (typeof value === "object" && value !== null) {
    const obj = value as Record<string, unknown>;
    const nextSeen = seen || new WeakSet<object>();
    if (nextSeen.has(obj)) {
      return "[... truncated circular ...]";
    }
    nextSeen.add(obj);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = truncateUnknown(v, opts, depth + 1, nextSeen);
    }
    return out;
  }
  return value;
}

function shrinkHistoryForRelay(args: {
  sessionKey: string;
  history: unknown;
  maxFrameBytes: number;
  log?: ChannelLogSink;
}): unknown {
  const baseEvent = { event: "system", action: "history_loaded", sessionKey: args.sessionKey, data: args.history };
  const baseBytes = measureRelayDataFrameBytes(baseEvent);
  if (baseBytes <= args.maxFrameBytes) {
    return args.history;
  }

  // Normalize to messages array if possible.
  const originalWasArray = Array.isArray(args.history);
  const originalObj = isRecord(args.history) ? (args.history as Record<string, unknown>) : null;
  const messages = Array.isArray(args.history)
    ? args.history
    : Array.isArray(originalObj?.messages)
      ? (originalObj?.messages as unknown[])
      : null;

  if (!messages) {
    // Unknown shape; best-effort: truncate the payload generically.
    const truncated = truncateUnknown(args.history, { maxStringChars: 8_000, maxArrayItems: 50, maxDepth: 6 });
    args.log?.warn?.(
      `[AlicloudWorkbench][Relay] history_loaded oversized; applied generic truncation: bytes=${baseBytes} max=${args.maxFrameBytes}`,
    );
    return truncated;
  }

  const buildData = (tailMessages: unknown[], meta: { truncated: boolean; dropped: number; originalCount: number }) => {
    if (originalWasArray && !meta.truncated) {
      return tailMessages;
    }
    if (originalObj) {
      return { ...originalObj, messages: tailMessages, ...meta };
    }
    return { messages: tailMessages, ...meta };
  };

  // Find the largest suffix of messages that fits in the relay frame.
  let lo = 1;
  let hi = messages.length;
  let best = 0;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const tail = messages.slice(-mid);
    const nextData = buildData(tail, { truncated: mid !== messages.length, dropped: messages.length - mid, originalCount: messages.length });
    const nextBytes = measureRelayDataFrameBytes({ ...baseEvent, data: nextData });
    if (nextBytes <= args.maxFrameBytes) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (best > 0 && best < messages.length) {
    const tail = messages.slice(-best);
    args.log?.info?.(
      `[AlicloudWorkbench][Relay] history_loaded truncated: original=${messages.length} kept=${best} dropped=${messages.length - best} bytes=${baseBytes} max=${args.maxFrameBytes}`,
    );
    return buildData(tail, { truncated: true, dropped: messages.length - best, originalCount: messages.length });
  }

  // Still too large even with 1 message: truncate that last message payload.
  const last = messages.slice(-1);
  const originalCount = messages.length;
  let opts: TruncateUnknownOpts = { maxStringChars: 8_000, maxArrayItems: 50, maxDepth: 6 };
  for (let i = 0; i < 6; i++) {
    const truncatedMsg = truncateUnknown(last[0], opts);
    const nextData = buildData([truncatedMsg], { truncated: true, dropped: originalCount - 1, originalCount });
    const nextBytes = measureRelayDataFrameBytes({ ...baseEvent, data: nextData });
    if (nextBytes <= args.maxFrameBytes) {
      args.log?.warn?.(
        `[AlicloudWorkbench][Relay] history_loaded truncated last message: original=${originalCount} kept=1 dropped=${originalCount - 1} bytes=${baseBytes} max=${args.maxFrameBytes} maxString=${opts.maxStringChars}`,
      );
      return nextData;
    }
    // Aggressively reduce string budget.
    opts = { ...opts, maxStringChars: Math.max(512, Math.floor(opts.maxStringChars / 2)) };
  }

  args.log?.warn?.(
    `[AlicloudWorkbench][Relay] history_loaded oversized even after truncation; sending empty history: bytes=${baseBytes} max=${args.maxFrameBytes}`,
  );
  return buildData([], { truncated: true, dropped: originalCount, originalCount });
}

function toPrettyJson(value: unknown, maxChars: number) {
  let text: string;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  if (text.length <= maxChars) {
    return text;
  }
  return text.slice(0, maxChars) + `\n... (truncated, ${text.length} chars total)`;
}

function formatList(values: unknown, maxItems: number): string {
  if (!Array.isArray(values)) {
    return "n/a";
  }
  const list = values
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean)
    .slice(0, maxItems);
  return list.length > 0 ? list.join(", ") : "none";
}

function formatIsoTs(tsMs: number | null): string {
  if (typeof tsMs !== "number" || !Number.isFinite(tsMs) || tsMs <= 0) {
    return "n/a";
  }
  return new Date(tsMs).toISOString();
}

function formatAgeSeconds(tsMs: number | null): string {
  if (typeof tsMs !== "number" || !Number.isFinite(tsMs) || tsMs <= 0) {
    return "n/a";
  }
  const ageSec = Math.max(0, Math.round((Date.now() - tsMs) / 1000));
  return `${ageSec}s ago`;
}

function formatRelayMarkdown(conn: RelayConnection): string {
  const wsState = typeof conn.ws?.readyState === "number" ? conn.ws.readyState : null;
  const hb = conn.heartbeat;

  const lines: string[] = [];
  lines.push("## Relay");
  lines.push("");
  lines.push(`- Device: \`${conn.deviceId}\``);
  lines.push(`- WS: readyState=${wsState ?? "n/a"}${conn.stopped ? " (stopped)" : ""}`);
  lines.push("");
  lines.push("### Heartbeat (App)");
  lines.push(`- Interval: ${hb.intervalMs}ms`);
  lines.push(`- Sent: ${hb.sentCount} (last: ${formatIsoTs(hb.lastSentAtMs)}; ${formatAgeSeconds(hb.lastSentAtMs)})`);
  lines.push(`- Send OK: ${hb.sendOkCount} (last: ${formatIsoTs(hb.lastSendOkAtMs)}; ${formatAgeSeconds(hb.lastSendOkAtMs)})`);
  lines.push(`- Send Err: ${hb.sendErrCount} (last: ${formatIsoTs(hb.lastSendErrAtMs)}; ${formatAgeSeconds(hb.lastSendErrAtMs)})`);
  if (hb.lastSendErrMessage) {
    lines.push(`- Last send error: ${hb.lastSendErrMessage}`);
  }
  lines.push(`- Ack: ${hb.ackCount} (last: ${formatIsoTs(hb.lastAckAtMs)}; ${formatAgeSeconds(hb.lastAckAtMs)})`);
  if (hb.lastAck && (hb.lastAck.rttMs !== undefined || hb.lastAck.cpuUsage !== undefined || hb.lastAck.bandwidthMbps !== undefined)) {
    lines.push(
      `- Last ack metrics: rttMs=${hb.lastAck.rttMs ?? "n/a"}, cpuUsage=${hb.lastAck.cpuUsage ?? "n/a"}, bandwidthMbps=${hb.lastAck.bandwidthMbps ?? "n/a"}`,
    );
  }
  lines.push("");
  lines.push("### Keepalive (WS Ping/Pong)");
  lines.push(`- Ping sent: ${hb.pingSentCount} (last: ${formatIsoTs(hb.lastPingAtMs)}; ${formatAgeSeconds(hb.lastPingAtMs)})`);
  lines.push(`- Pong recv: ${hb.pongCount} (last: ${formatIsoTs(hb.lastPongAtMs)}; ${formatAgeSeconds(hb.lastPongAtMs)})`);
  if (hb.lastControlAtMs) {
    lines.push("");
    lines.push(`- Last CONTROL frame: ${formatIsoTs(hb.lastControlAtMs)} (${formatAgeSeconds(hb.lastControlAtMs)})`);
  }
  lines.push("");
  lines.push("> 说明：Ack 目前以“收到服务端发来的 HEARTBEAT 帧”为准；如果 relay 服务端不回 HEARTBEAT，则 Ack 计数会一直为 0，此时可看 WS Pong 作为服务端活跃信号。");
  return lines.join("\n");
}

function formatStatusMarkdown(status: unknown): string {
  if (!isRecord(status)) {
    return [
      "## Status",
      "",
      "Status payload is not an object.",
      "",
      "<details>",
      "<summary>Raw JSON</summary>",
      "```json",
      toPrettyJson(status, 20_000),
      "```",
      "</details>",
    ].join("\n");
  }

  const runtimeVersion =
    typeof status.runtimeVersion === "string" ? status.runtimeVersion.trim() : undefined;

  const linkChannel = isRecord(status.linkChannel) ? status.linkChannel : null;
  const linkId = linkChannel && typeof linkChannel.id === "string" ? linkChannel.id : null;
  const linkLabel = linkChannel && typeof linkChannel.label === "string" ? linkChannel.label : null;
  const linked = linkChannel && typeof linkChannel.linked === "boolean" ? linkChannel.linked : null;
  const authAgeMs =
    linkChannel && typeof linkChannel.authAgeMs === "number" ? linkChannel.authAgeMs : null;

  const heartbeat = isRecord(status.heartbeat) ? status.heartbeat : null;
  const defaultAgentId =
    heartbeat && typeof heartbeat.defaultAgentId === "string" ? heartbeat.defaultAgentId : null;
  const agents = heartbeat && Array.isArray(heartbeat.agents) ? heartbeat.agents : [];
  const enabledCount = agents.filter((a) => isRecord(a) && a.enabled === true).length;

  const sessions = isRecord(status.sessions) ? status.sessions : null;
  const sessionCount = sessions && typeof sessions.count === "number" ? sessions.count : null;
  const defaults = sessions && isRecord(sessions.defaults) ? sessions.defaults : null;
  const defaultModel = defaults && typeof defaults.model === "string" ? defaults.model : null;
  const defaultCtx = defaults && typeof defaults.contextTokens === "number" ? defaults.contextTokens : null;

  const channelSummary = Array.isArray(status.channelSummary) ? status.channelSummary : [];
  const queuedSystemEvents = Array.isArray(status.queuedSystemEvents) ? status.queuedSystemEvents : [];

  const lines: string[] = [];
  lines.push("## Status");
  lines.push("");
  if (runtimeVersion) lines.push(`- Runtime: \`${runtimeVersion}\``);
  if (linkId || linkLabel || linked !== null) {
    const linkBits = [
      linkLabel ? linkLabel : null,
      linkId ? `(${linkId})` : null,
      linked === null ? null : linked ? "linked" : "not linked",
    ].filter(Boolean);
    lines.push(`- Link channel: ${linkBits.join(" ")}`);
    if (authAgeMs !== null) {
      lines.push(`- Link auth age: ${Math.round(authAgeMs / 1000)}s`);
    }
  }
  if (defaultAgentId) {
    lines.push(`- Heartbeat: default agent \`${defaultAgentId}\`, enabled ${enabledCount}/${agents.length}`);
  }
  if (sessionCount !== null) {
    lines.push(`- Sessions: ${sessionCount}${defaultModel ? ` (default model: \`${defaultModel}\`)` : ""}${defaultCtx !== null ? ` (default ctx: ${defaultCtx})` : ""}`);
  }
  if (channelSummary.length > 0) {
    lines.push("");
    lines.push("### Channels");
    for (const entry of channelSummary.slice(0, 12)) {
      lines.push(`- ${String(entry)}`);
    }
  }
  if (queuedSystemEvents.length > 0) {
    lines.push("");
    lines.push(`### Queued System Events (${queuedSystemEvents.length})`);
    for (const entry of queuedSystemEvents.slice(0, 8)) {
      lines.push(`- ${String(entry)}`);
    }
  }

  lines.push("");
  lines.push("<details>");
  lines.push("<summary>Raw JSON</summary>");
  lines.push("```json");
  lines.push(toPrettyJson(status, 20_000));
  lines.push("```");
  lines.push("</details>");

  return lines.join("\n");
}

function extractStatusSummary(status: unknown): {
  model: string | null;
  context: string | null;
  runtimeVersion: string | null;
} {
  if (!isRecord(status)) {
    return { model: null, context: null, runtimeVersion: null };
  }

  const runtimeVersion =
    typeof status.runtimeVersion === "string" ? status.runtimeVersion.trim() : null;

  const sessions = isRecord(status.sessions) ? status.sessions : null;
  const defaults = sessions && isRecord(sessions.defaults) ? sessions.defaults : null;
  const defaultModel = defaults && typeof defaults.model === "string" ? defaults.model.trim() : null;
  const defaultCtx =
    defaults && typeof defaults.contextTokens === "number" && Number.isFinite(defaults.contextTokens)
      ? Math.floor(defaults.contextTokens)
      : null;

  return {
    model: defaultModel,
    context: defaultCtx === null ? null : String(defaultCtx),
    runtimeVersion,
  };
}

function formatSkillsMarkdown(report: unknown): string {
  const lines: string[] = [];
  lines.push("## Skills");
  lines.push("");

  if (!isRecord(report) || !Array.isArray(report.skills)) {
    lines.push("Skills payload is not a valid report.");
    lines.push("");
    lines.push("<details>");
    lines.push("<summary>Raw JSON</summary>");
    lines.push("```json");
    lines.push(toPrettyJson(report, 20_000));
    lines.push("```");
    lines.push("</details>");
    return lines.join("\n");
  }

  const workspaceDir =
    typeof report.workspaceDir === "string" && report.workspaceDir.trim()
      ? report.workspaceDir.trim()
      : null;
  const managedSkillsDir =
    typeof report.managedSkillsDir === "string" && report.managedSkillsDir.trim()
      ? report.managedSkillsDir.trim()
      : null;

  const skills = report.skills.filter((s) => isRecord(s)) as Array<Record<string, unknown>>;
  const total = skills.length;
  const disabled = skills.filter((s) => s.disabled === true).length;
  const blocked = skills.filter((s) => s.blockedByAllowlist === true).length;
  const eligible = skills.filter((s) => s.eligible === true).length;

  if (workspaceDir) lines.push(`- Workspace: \`${workspaceDir}\``);
  if (managedSkillsDir) lines.push(`- Managed skills dir: \`${managedSkillsDir}\``);
  lines.push(`- Total: ${total}`);
  lines.push(`- Eligible: ${eligible}`);
  lines.push(`- Disabled: ${disabled}`);
  lines.push(`- Blocked by allowlist: ${blocked}`);

  const problematic = skills
    .filter((s) => s.eligible !== true)
    .slice(0, 12);

  if (problematic.length > 0) {
    lines.push("");
    lines.push("### Not Eligible (Top)");
    for (const s of problematic) {
      const name = typeof s.name === "string" ? s.name : "<unknown>";
      const missing = isRecord(s.missing) ? s.missing : null;
      const missingBins = missing ? formatList(missing.bins, 6) : "n/a";
      const missingAnyBins = missing ? formatList(missing.anyBins, 6) : "n/a";
      const missingEnv = missing ? formatList(missing.env, 6) : "n/a";
      const missingCfg = missing ? formatList(missing.config, 6) : "n/a";
      const missingOs = missing ? formatList(missing.os, 6) : "n/a";
      const reasonBits: string[] = [];
      if (s.disabled === true) reasonBits.push("disabled");
      if (s.blockedByAllowlist === true) reasonBits.push("allowlist-blocked");
      if (missing) {
        if (Array.isArray(missing.bins) && missing.bins.length) reasonBits.push(`bins: ${missingBins}`);
        if (Array.isArray(missing.anyBins) && missing.anyBins.length) reasonBits.push(`anyBins: ${missingAnyBins}`);
        if (Array.isArray(missing.env) && missing.env.length) reasonBits.push(`env: ${missingEnv}`);
        if (Array.isArray(missing.config) && missing.config.length) reasonBits.push(`config: ${missingCfg}`);
        if (Array.isArray(missing.os) && missing.os.length) reasonBits.push(`os: ${missingOs}`);
      }
      const reason = reasonBits.length > 0 ? reasonBits.join(" · ") : "unknown";
      lines.push(`- \`${name}\` — ${reason}`);
    }
  }

  lines.push("");
  lines.push("<details>");
  lines.push("<summary>Raw JSON</summary>");
  lines.push("```json");
  lines.push(toPrettyJson(report, 20_000));
  lines.push("```");
  lines.push("</details>");
  return lines.join("\n");
}

type ChatSendCommand = {
  userText: string;
  rawAttachments: RelayChatSendAction["attachments"];
  sessionKey: string;
};

function buildChatSendCommand(conn: RelayConnection, action: RelayChatSendAction): ChatSendCommand {
  const userText = action.message.trim();
  return {
    userText,
    rawAttachments: action.attachments,
    sessionKey: resolveSessionKey(conn, action.sessionKey),
  };
}

export async function handleRelayAction(params: {
  conn: RelayConnection;
  action: RelayInboundAction;
  cfg: OpenClawConfig;
  log?: ChannelLogSink;
}): Promise<void> {
  const gwClient: GatewayWsClient | null = params.conn.gwClient;

  switch (params.action.action) {
    case "chat.send": {
      const cmd = buildChatSendCommand(params.conn, params.action);
      if (!cmd.userText && cmd.rawAttachments.length === 0) {
        return;
      }

      if (!gwClient?.isConnected) {
        params.conn.sendEvent({ event: "chat", state: "error", errorMessage: "AI service not connected" });
        return;
      }

      const attachmentCfg = resolveAttachmentsConfig(params.cfg);
      const attachments = cmd.rawAttachments.slice(0, attachmentCfg.maxCount);
      if (cmd.rawAttachments.length > attachments.length) {
        params.log?.warn?.(
          `[AlicloudWorkbench] attachments truncated: ${cmd.rawAttachments.length} -> ${attachments.length}`,
        );
      }

      const tempImagePaths = await downloadAttachmentsToTemp({
        attachments,
        timeoutMs: attachmentCfg.timeoutMs,
        maxBytes: attachmentCfg.maxBytes,
        allowedHostSuffixes: attachmentCfg.allowedHostSuffixes,
        log: params.log,
      });

      let finalMessage = cmd.userText || (tempImagePaths.length > 0 ? "Please review the images." : "");
      if (tempImagePaths.length > 0) {
        // Gateway detects and loads prompt images by scanning local file paths.
        finalMessage = `${tempImagePaths.join("\n")}\n\n${finalMessage}`;
      }

      params.log?.info?.(`[AlicloudWorkbench] chat.send: "${finalMessage.slice(0, 200)}"`);

      try {
        const { runId } = await gwClient.sendChat({ sessionKey: cmd.sessionKey, message: finalMessage });
        params.conn.activeRunId = runId;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] chat.send failed: ${message}`);
        params.conn.sendEvent({ event: "chat", state: "error", errorMessage: message });
      }
      return;
    }

    case "chat.abort": {
      if (!gwClient?.isConnected) {
        return;
      }
      const runId = params.action.runId || params.conn.activeRunId;
      if (!runId) {
        return;
      }
      const sessionKey = resolveSessionKey(params.conn, params.action.sessionKey);
      params.log?.info?.(`[AlicloudWorkbench] chat.abort: runId=${runId}`);
      try {
        await gwClient.abortChat(sessionKey, runId);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] chat.abort failed: ${message}`);
      }
      return;
    }

    case "chat.history": {
      if (!gwClient?.isConnected) {
        return;
      }
      const sessionKey = resolveSessionKey(params.conn, params.action.sessionKey);
      const limit = resolveLimit(params.action.limit, 50);
      try {
        const history = await gwClient.loadHistory(sessionKey, limit);
        // Relay DATA frames have a practical size ceiling (~64KB). History often contains large tool results;
        // keep the most recent messages and annotate truncation metadata when needed so the UI stays responsive.
        const safeHistory = shrinkHistoryForRelay({
          sessionKey,
          history,
          // Keep a small safety margin under the warning threshold (60KB) and any gateway/frame overhead.
          maxFrameBytes: 56 * 1024,
          log: params.log,
        });
        params.conn.sendEvent({ event: "system", action: "history_loaded", sessionKey, data: safeHistory });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] chat.history failed: ${message}`);
      }
      return;
    }

    case "sessions.list": {
      if (!gwClient?.isConnected) {
        // Best-effort: user opened the UI right as the local gateway was restarting.
        // Kick the reconnect loop so the next sessions.list works quickly.
        gwClient?.triggerReconnect?.("sessions.list");
        return;
      }
      try {
        const sessions = await gwClient.listSessions({ limit: resolveLimit(params.action.limit, 20) });
        params.conn.sendEvent({ event: "system", action: "sessions_listed", data: sessions });
        // Workbench 前端连接后会主动触发 sessions.list；如果仅在 relay/gateway 重连时推送 assistant_identity，
        // 浏览器后打开会错过该事件，导致 botName 回退为默认 "AI Agent"。
        // 这里在 sessions.list 的响应链路里补发一次，确保 UI 总能拿到身份信息（best-effort）。
        void sendAssistantIdentityFromGateway({ gwClient, conn: params.conn, log: params.log });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] sessions.list failed: ${message}`);
      }
      return;
    }

    case "sessions.reset": {
      if (!gwClient?.isConnected) {
        return;
      }
      const sessionKey = resolveSessionKey(params.conn, params.action.sessionKey);
      try {
        await gwClient.resetSession(sessionKey);
        params.conn.sendEvent({ event: "system", action: "session_reset", sessionKey });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] sessions.reset failed: ${message}`);
      }
      return;
    }

    case "sessions.new": {
      const newKey = params.conn.allocateSessionKey();
      params.conn.currentSessionKey = newKey;
      if (gwClient?.isConnected) {
        try {
          await gwClient.resetSession(newKey);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          params.log?.error?.(`[AlicloudWorkbench] sessions.new reset failed: ${message}`);
        }
      }
      params.conn.sendEvent({ event: "system", action: "session_reset", sessionKey: newKey });
      return;
    }

    case "sessions.switch": {
      params.conn.currentSessionKey = params.action.sessionKey;
      params.conn.sendEvent({ event: "system", action: "session_switched", sessionKey: params.action.sessionKey });
      return;
    }

    case "sessions.patch": {
      if (!gwClient?.isConnected) {
        return;
      }
      try {
        const patch: Record<string, unknown> = { key: params.action.key };
        if ("label" in params.action) {
          patch.label = params.action.label ?? null;
        }
        await gwClient.request("sessions.patch", patch);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] sessions.patch failed: ${message}`);
      }
      return;
    }

    case "response": {
      resolvePendingRelayResponse(params.action);
      return;
    }

    case "status.summary": {
      const requestId = params.action.requestId;
      const sessionKey = resolveSessionKey(params.conn, params.action.sessionKey);

      if (!gwClient?.isConnected) {
        params.conn.sendEvent({
          event: "system",
          action: "status.summary_result",
          requestId,
          sessionKey,
          error: "AI service not connected",
        });
        return;
      }

      try {
        const status = await gwClient.request("status");
        const summary = extractStatusSummary(status);
        params.conn.sendEvent({
          event: "system",
          action: "status.summary_result",
          requestId,
          sessionKey,
          ...summary,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] status.summary failed: ${message}`);
        params.conn.sendEvent({
          event: "system",
          action: "status.summary_result",
          requestId,
          sessionKey,
          error: message,
        });
      }
      return;
    }

    case "unknown": {
      const raw = params.action.raw;
      const preview = (() => {
        try {
          return JSON.stringify(raw).slice(0, 500);
        } catch {
          return String(raw).slice(0, 500);
        }
      })();
      params.log?.warn?.(
        `[AlicloudWorkbench] unknown relay action "${params.action.originalAction}": ${preview}`,
      );
      return;
    }

    case "commands.run": {
      const cmd = params.action.command.trim().toLowerCase();
      const sessionKey = resolveSessionKey(params.conn, params.action.sessionKey);

      // Keep this allowlist tight. We can extend this later to match the TUI command set.
      const runId = `cmd:${cmd}:${Date.now()}`;

      try {
        if (cmd === "relay") {
          const body = formatRelayMarkdown(params.conn);
          params.conn.sendEvent({ event: "chat", state: "delta", sessionKey, runId, content: body });
          params.conn.sendEvent({ event: "chat", state: "final", sessionKey, runId, stopReason: "command" });
          return;
        }

        if (!gwClient?.isConnected) {
          params.conn.sendEvent({ event: "chat", state: "error", sessionKey, runId, errorMessage: "AI service not connected" });
          return;
        }

        if (cmd === "status") {
          const status = await gwClient.request("status");
          const body = formatStatusMarkdown(status);
          params.conn.sendEvent({ event: "chat", state: "delta", sessionKey, runId, content: body });
          params.conn.sendEvent({ event: "chat", state: "final", sessionKey, runId, stopReason: "command" });
          return;
        }

        if (cmd === "skills") {
          const report = await gwClient.request("skills.status", {});
          const body = formatSkillsMarkdown(report);
          params.conn.sendEvent({ event: "chat", state: "delta", sessionKey, runId, content: body });
          params.conn.sendEvent({ event: "chat", state: "final", sessionKey, runId, stopReason: "command" });
          return;
        }

        params.conn.sendEvent({
          event: "chat",
          state: "error",
          sessionKey,
          runId,
          errorMessage: `Unknown command "${params.action.command}". Supported: relay, status, skills.`,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] commands.run failed: ${message}`);
        params.conn.sendEvent({ event: "chat", state: "error", sessionKey, runId, errorMessage: message });
      }
      return;
    }

    case "files.search": {
      const cfg = resolveFilesSearchConfig(params.cfg);
      const requestId = params.action.requestId;

      if (!cfg.enabled || cfg.allowRoots.length === 0) {
        params.conn.sendEvent({
          event: "system",
          action: "files.search_result",
          requestId,
          items: [],
          error:
            "files.search is disabled (set channels.alicloud-workbench.filesSearch.enabled=true and configure allowRoots)",
        });
        return;
      }

      const rawQuery = params.action.query ?? "";
      const query = rawQuery.length > cfg.maxQueryLength ? rawQuery.slice(0, cfg.maxQueryLength) : rawQuery;
      const limit = resolveLimit(params.action.limit, cfg.maxResults);

      try {
        const result = await searchFiles({
          query,
          limit,
          includeHidden: params.action.includeHidden ?? cfg.includeHidden,
          allowRoots: cfg.allowRoots,
          denyRoots: cfg.denyRoots,
          maxDepth: cfg.maxDepth,
          timeoutMs: cfg.timeoutMs,
        });
        params.conn.sendEvent({
          event: "system",
          action: "files.search_result",
          requestId,
          items: result.items,
          truncated: result.truncated || undefined,
          error: result.error,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] files.search failed: ${message}`);
        params.conn.sendEvent({
          event: "system",
          action: "files.search_result",
          requestId,
          items: [],
          error: message,
        });
      }
      return;
    }

    case "files.list_dir": {
      const cfg = resolveFilesSearchConfig(params.cfg);
      const requestId = params.action.requestId;

      if (!cfg.enabled || cfg.allowRoots.length === 0) {
        params.conn.sendEvent({
          event: "system",
          action: "files.list_dir_result",
          requestId,
          dir: params.action.dir,
          items: [],
          error:
            "files.list_dir is disabled (set channels.alicloud-workbench.filesSearch.enabled=true and configure allowRoots)",
        });
        return;
      }

      const limit = resolveLimit(params.action.limit, cfg.maxResults);
      try {
        const result = await listDir({
          dir: params.action.dir,
          limit,
          includeHidden: params.action.includeHidden ?? cfg.includeHidden,
          allowRoots: cfg.allowRoots,
          denyRoots: cfg.denyRoots,
        });
        params.conn.sendEvent({
          event: "system",
          action: "files.list_dir_result",
          requestId,
          dir: result.dir,
          items: result.items,
          truncated: result.truncated || undefined,
          error: result.error,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] files.list_dir failed: ${message}`);
        params.conn.sendEvent({
          event: "system",
          action: "files.list_dir_result",
          requestId,
          dir: params.action.dir,
          items: [],
          error: message,
        });
      }
      return;
    }

    case "unknown": {
      params.log?.warn?.(`[AlicloudWorkbench] unknown action: ${params.action.originalAction}`);
      return;
    }
  }
}
