import type { GatewayWsClient } from "../gateway/client.js";
import { makeDataMessage } from "./protocol.js";
import type { IntervalHandle, TimeoutHandle, WsClient } from "../infra/ws.js";
import type { RelayOutboundEvent } from "./outbound-events.js";

export type RelayHeartbeatState = {
  intervalMs: number;
  /** How many times the heartbeat tick attempted to send a HEARTBEAT frame. */
  sentCount: number;
  /** How many ws.send callbacks completed without error (best-effort; not a server ack). */
  sendOkCount: number;
  /** How many ws.send callbacks returned an error. */
  sendErrCount: number;
  lastSendOkAtMs: number | null;
  lastSendErrAtMs: number | null;
  lastSendErrMessage: string | null;
  ackCount: number;
  lastSentAtMs: number | null;
  lastAckAtMs: number | null;
  lastAck?: {
    rttMs?: number;
    cpuUsage?: number;
    bandwidthMbps?: number;
  };
  // Transport-level observability (ws ping/pong). Not all runtimes support ping().
  pingSentCount: number;
  pongCount: number;
  lastPingAtMs: number | null;
  lastPongAtMs: number | null;
  // CONTROL frames are currently ignored by the action layer, but keeping a timestamp helps debugging.
  lastControlAtMs: number | null;
};

type LogLike = {
  warn?: (msg: string) => void;
};

export type RelayConnection = {
  ws: WsClient;
  deviceId: string;
  tokenId: string;
  token: string;
  tokenExpiresAt: number;
  heartbeatTimer: IntervalHandle | null;
  tokenRefreshTimer: TimeoutHandle | null;
  stopped: boolean;
  gwClient: GatewayWsClient | null;
  heartbeat: RelayHeartbeatState;
  activeRunId: string | null;
  currentSessionKey: string;
  allocateSessionKey: () => string;
  sendEvent: (event: RelayOutboundEvent) => void;
};

function summarizeOutboundEvent(event: RelayOutboundEvent): string {
  if (event.event === "system") {
    const extra = [
      typeof (event as { requestId?: unknown }).requestId === "string"
        ? `requestId=${String((event as { requestId: string }).requestId)}`
        : null,
      typeof (event as { sessionKey?: unknown }).sessionKey === "string"
        ? `sessionKey=${String((event as { sessionKey: string }).sessionKey)}`
        : null,
    ].filter(Boolean);
    return `event=system action=${event.action}${extra.length ? ` ${extra.join(" ")}` : ""}`;
  }
  if (event.event === "chat") {
    const extra = [
      event.runId ? `runId=${event.runId}` : null,
      event.sessionKey ? `sessionKey=${event.sessionKey}` : null,
    ].filter(Boolean);
    return `event=chat state=${event.state}${extra.length ? ` ${extra.join(" ")}` : ""}`;
  }
  // agent
  const agent = event as { stream: string; phase: string; runId?: string; sessionKey?: string; toolName?: string };
  const extra = [
    agent.runId ? `runId=${agent.runId}` : null,
    agent.sessionKey ? `sessionKey=${agent.sessionKey}` : null,
    agent.toolName ? `tool=${agent.toolName}` : null,
  ].filter(Boolean);
  return `event=agent stream=${agent.stream} phase=${agent.phase}${extra.length ? ` ${extra.join(" ")}` : ""}`;
}

function byteLengthUtf8(text: string): number {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
    return Buffer.byteLength(text, "utf8");
  }
  return text.length;
}

export function sendRelayEventRaw(
  ws: WsClient,
  event: RelayOutboundEvent,
  opts?: { log?: LogLike; warnThresholdBytes?: number },
) {
  const msg = makeDataMessage(JSON.stringify(event));

  const threshold = typeof opts?.warnThresholdBytes === "number" ? opts.warnThresholdBytes : 60 * 1024;
  const bytes = byteLengthUtf8(msg);
  if (bytes > threshold) {
    opts?.log?.warn?.(
      `[AlicloudWorkbench][Relay] outbound DATA oversized: bytes=${bytes} threshold=${threshold} ${summarizeOutboundEvent(event)}`,
    );
  }

  ws.send(msg);
}
