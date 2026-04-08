import type { ChannelLogSink } from "openclaw/plugin-sdk/channel-runtime";
import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

import type { RelayMessage } from "../relay/protocol.js";
import type { RelayConnection } from "../relay/types.js";
import { handleRelayAction } from "./relay-actions.js";
import { parsePlaintextToAction, parseRelayPayloadToAction } from "./relay-parse.js";
import type { RelayInboundAction } from "../relay/inbound-actions.js";

export async function handleRelayMessage(params: {
  conn: RelayConnection;
  raw: string;
  cfg: OpenClawConfig;
  log?: ChannelLogSink;
}): Promise<void> {
  // Protect the process from accidental/hostile oversized frames.
  if (params.raw.length > 5_000_000) {
    params.log?.warn?.("[AlicloudWorkbench][Relay] dropping oversized frame (>5MB)");
    return;
  }

  let msg: RelayMessage;
  try {
    msg = JSON.parse(params.raw) as RelayMessage;
  } catch {
    params.log?.warn?.(`[AlicloudWorkbench][Relay] invalid message: ${params.raw.slice(0, 200)}`);
    return;
  }

  // Observability: record server-side liveness signals.
  if (msg.type === "HEARTBEAT") {
    const prev = params.conn.heartbeat.ackCount;
    params.conn.heartbeat.ackCount++;
    params.conn.heartbeat.lastAckAtMs = Date.now();
    params.conn.heartbeat.lastAck = msg.heartbeat;
    if (prev === 0) {
      params.log?.info?.("[AlicloudWorkbench][HB] received first server HEARTBEAT");
    }
    return;
  }

  if (msg.type === "CONTROL") {
    params.conn.heartbeat.lastControlAtMs = Date.now();
    return;
  }

  if (msg.type !== "DATA" || !msg.payload) {
    return;
  }

  const payload = msg.payload.trim();
  if (!payload) {
    return;
  }
  if (payload.length > 2_000_000) {
    params.log?.warn?.("[AlicloudWorkbench][Relay] dropping oversized payload (>2MB)");
    return;
  }

  const action: RelayInboundAction | null = parseRelayPayloadToAction(payload);

  if (action) {
    await handleRelayAction({ conn: params.conn, action, cfg: params.cfg, log: params.log });
    return;
  }

  await handleRelayAction({
    conn: params.conn,
    action: parsePlaintextToAction(payload),
    cfg: params.cfg,
    log: params.log,
  });
}
