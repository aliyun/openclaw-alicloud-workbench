import type { TokenRefreshResult } from "../workbench/api.js";
import type { RelayConnection } from "../relay/types.js";
import { parseTimestamp } from "../workbench/device-id.js";

export function computeTokenRefreshDelayMs(params: {
  tokenExpiresAtMs: number;
  refreshBeforeMs: number;
  nowMs: number;
}): number {
  const refreshAt = params.tokenExpiresAtMs - params.refreshBeforeMs;
  return Math.max(refreshAt - params.nowMs, 10_000);
}

export function applyTokenRefresh(conn: RelayConnection, result: TokenRefreshResult) {
  conn.tokenId = result.tokenId;
  conn.token = result.token;
  conn.tokenExpiresAt = parseTimestamp(result.expiresAt);
}

