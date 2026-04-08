import type { RelayConnection } from "../relay/types.js";

type ActiveEntry = { conn: RelayConnection | null; stop: () => void };

// Prevent multiple concurrent startAccount calls from creating duplicate connections.
const activeConnections = new Map<string, ActiveEntry>();

export function getActiveEntry(deviceId: string): ActiveEntry | undefined {
  return activeConnections.get(deviceId);
}

export type ActiveRelayConnectionDebug = {
  deviceId: string;
  hasConn: boolean;
  stopped: boolean;
  wsReadyState: number | null;
  heartbeatSentCount: number | null;
  heartbeatAckCount: number | null;
  lastHeartbeatSentAtMs: number | null;
  lastHeartbeatAckAtMs: number | null;
  lastPongAtMs: number | null;
};

/**
 * Diagnostics helper to understand why `getActiveRelayConnection()` returns null.
 * This is intentionally lightweight and does not include any sensitive fields.
 */
export function debugActiveRelayConnections(): ActiveRelayConnectionDebug[] {
  const out: ActiveRelayConnectionDebug[] = [];
  for (const [deviceId, entry] of activeConnections) {
    const wsReadyState =
      typeof entry.conn?.ws?.readyState === "number" ? entry.conn.ws.readyState : null;
    out.push({
      deviceId,
      hasConn: Boolean(entry.conn),
      stopped: Boolean(entry.conn?.stopped),
      wsReadyState,
      heartbeatSentCount: typeof entry.conn?.heartbeat?.sentCount === "number" ? entry.conn.heartbeat.sentCount : null,
      heartbeatAckCount: typeof entry.conn?.heartbeat?.ackCount === "number" ? entry.conn.heartbeat.ackCount : null,
      lastHeartbeatSentAtMs: typeof entry.conn?.heartbeat?.lastSentAtMs === "number" ? entry.conn.heartbeat.lastSentAtMs : null,
      lastHeartbeatAckAtMs: typeof entry.conn?.heartbeat?.lastAckAtMs === "number" ? entry.conn.heartbeat.lastAckAtMs : null,
      lastPongAtMs: typeof entry.conn?.heartbeat?.lastPongAtMs === "number" ? entry.conn.heartbeat.lastPongAtMs : null,
    });
  }
  return out;
}

export function setActiveEntry(deviceId: string, entry: ActiveEntry) {
  activeConnections.set(deviceId, entry);
}

export function deleteActiveEntry(deviceId: string) {
  activeConnections.delete(deviceId);
}

export function updateActiveConn(deviceId: string, conn: RelayConnection | null) {
  const entry = activeConnections.get(deviceId);
  if (!entry) {
    return;
  }
  entry.conn = conn;
}

export function getActiveRelayConnection(): RelayConnection | null {
  for (const [, entry] of activeConnections) {
    if (entry.conn && !entry.conn.stopped && entry.conn.ws?.readyState === 1) {
      return entry.conn;
    }
  }
  return null;
}
