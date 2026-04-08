import type { ChannelLogSink } from "openclaw/plugin-sdk/channel-runtime";
import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

import { GatewayWsClient } from "../gateway/client.js";
import { loadDeviceIdentity } from "../gateway/device-identity.js";
import { handleRelayMessage } from "../bridge/relay-handler.js";
import { setupGatewayEventHandlers } from "../bridge/gateway-events.js";
import { sendAssistantIdentityFromGateway } from "../bridge/assistant-identity.js";
import { makeHeartbeatMessage } from "../relay/protocol.js";
import { sendRelayEventRaw, type RelayConnection } from "../relay/types.js";
import { deriveDeviceId, parseTimestamp } from "../workbench/device-id.js";
import { refreshToken, registerDevice } from "../workbench/api.js";
import { getAlicloudWorkbenchRuntime } from "../runtime.js";
import { deleteActiveEntry, getActiveEntry, setActiveEntry, updateActiveConn } from "./registry.js";
import { applyTokenRefresh, computeTokenRefreshDelayMs } from "./token-refresh.js";
import type { AlicloudWorkbenchAccountConfig } from "../config.js";
import type { TimeoutHandle } from "../infra/ws.js";
import { randomLowerAlphaNum } from "../infra/random.js";

function normalizeSecretInputString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildDeviceWsUrl(params: { serverUrl: string; deviceId: string; tokenId: string; token: string }) {
  // Server-side route: /relay/v1/ws/device
  const base = params.serverUrl.replace(/\/+$/, "");
  const wsBase = base.replace(/^http/i, "ws");
  const query = `deviceId=${encodeURIComponent(params.deviceId)}&tokenId=${encodeURIComponent(
    params.tokenId,
  )}&token=${encodeURIComponent(params.token)}`;
  return `${wsBase}/relay/v1/ws/device?${query}`;
}

async function resolveGatewayAuthToken(params: {
  accountConfig: AlicloudWorkbenchAccountConfig;
  cfg: OpenClawConfig;
  log?: ChannelLogSink;
}) {
  let gatewayAuth =
    params.accountConfig.gatewayToken ||
    params.accountConfig.gatewayPassword ||
    normalizeSecretInputString(params.cfg.gateway?.auth?.token) ||
    normalizeSecretInputString(params.cfg.gateway?.auth?.password) ||
    "";

  if (gatewayAuth) {
    return gatewayAuth;
  }

  // Fallback: ~/.openclaw/openclaw.json (legacy behavior).
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require("path") as typeof import("path");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require("fs") as typeof import("fs");
    const homeDir = process.env.HOME || process.env.USERPROFILE || "";
    const configPath = path.join(homeDir, ".openclaw", "openclaw.json");
    const raw = fs.readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(raw);
    gatewayAuth = parsed?.gateway?.auth?.token || parsed?.gateway?.auth?.password || "";
    if (gatewayAuth) {
      params.log?.info?.("[AlicloudWorkbench][GW] loaded auth token from ~/.openclaw/openclaw.json");
    }
  } catch {
    // ignore
  }

  return gatewayAuth;
}

export async function startAlicloudWorkbenchAccount(params: {
  accountId: string;
  accountConfig: AlicloudWorkbenchAccountConfig;
  cfg: OpenClawConfig;
  log?: ChannelLogSink;
  abortSignal?: AbortSignal;
}): Promise<{ stop: () => void }> {
  const config = params.accountConfig;
  const fixedDeviceId = deriveDeviceId(config.appId);

  const existing = getActiveEntry(fixedDeviceId);
  if (existing) {
    const existingWs = existing.conn?.ws;
    if (existingWs && (existingWs.readyState === 0 || existingWs.readyState === 1)) {
      params.log?.info?.(`[${params.accountId}] device ${fixedDeviceId} already connected; skipping`);
      return { stop: existing.stop };
    }
    params.log?.info?.(`[${params.accountId}] cleaning up stale connection`);
    existing.stop();
  }

  const WebSocket = (await import("ws")).default;

  let conn: RelayConnection | null = null;
  let stopped = false;
  let reconnectAttempts = 0;
  let reconnectBursts = 0;
  let reconnectTimer: TimeoutHandle | null = null;

  let resolveKeepAlive: (() => void) | null = null;
  const keepAlivePromise = new Promise<void>((resolve) => {
    resolveKeepAlive = resolve;
  });

  // Session key rationale:
  // - Treat Workbench-created sessions as DM sessions (per-channel-peer scope):
  //   `agent:main:alicloud-workbench:dm:<peerId>`
  // - Avoid embedding deviceId into the key (the UI can surface device separately).
  // - Peer id is only an internal "chat window id"; user-facing naming belongs in session label.
  const defaultSessionKey = `agent:main:alicloud-workbench:dm:main`;

  const deviceIdentity = loadDeviceIdentity(params.log);
  const gatewayAuth = await resolveGatewayAuthToken({
    accountConfig: config,
    cfg: params.cfg,
    log: params.log,
  });

  function cleanup(c: RelayConnection | null) {
    if (!c) {
      return;
    }
    c.stopped = true;
    if (c.heartbeatTimer) {
      clearInterval(c.heartbeatTimer);
      c.heartbeatTimer = null;
    }
    if (c.tokenRefreshTimer) {
      clearTimeout(c.tokenRefreshTimer);
      c.tokenRefreshTimer = null;
    }
    c.gwClient?.stop();
    c.gwClient = null;
  }

  function stopConnection() {
    if (stopped) {
      return;
    }
    stopped = true;
    params.log?.info?.(`[${params.accountId}] Alicloud Workbench stopped`);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    cleanup(conn);
    if (conn?.ws?.readyState === 0 || conn?.ws?.readyState === 1) {
      try {
        conn.ws.close(1000, "shutdown");
      } catch {
        // ignore
      }
    }
    deleteActiveEntry(fixedDeviceId);
    // Record something non-null so status surfaces don't show the account as never-active.
    getAlicloudWorkbenchRuntime().channel.activity.record({
      channel: "alicloud-workbench",
      accountId: params.accountId,
      direction: "inbound",
    });
    resolveKeepAlive?.();
  }

  setActiveEntry(fixedDeviceId, { conn, stop: stopConnection });

  function computeReconnectDelayMs(attempt: number): number {
    const baseDelay = typeof config.reconnectDelayMs === "number" && config.reconnectDelayMs > 0 ? config.reconnectDelayMs : 3000;
    const maxDelay =
      typeof config.maxReconnectDelayMs === "number" && config.maxReconnectDelayMs > 0 ? config.maxReconnectDelayMs : 3600000;
    const safeAttempt = Math.max(1, attempt);
    const exp = Math.min(baseDelay * Math.pow(2, safeAttempt - 1), maxDelay);
    return applyReconnectJitter(exp);
  }

  function applyReconnectJitter(delayMs: number): number {
    const rawJitter = config.reconnectJitterRatio ?? 0.2;
    const jitter = typeof rawJitter === "number" && Number.isFinite(rawJitter) ? Math.min(Math.max(rawJitter, 0), 1) : 0.2;
    if (!jitter) {
      return Math.max(0, Math.floor(delayMs));
    }
    const spread = delayMs * jitter;
    const delta = (Math.random() * 2 - 1) * spread;
    return Math.max(0, Math.floor(delayMs + delta));
  }

  function formatAttempts(maxAttempts: number) {
    return maxAttempts > 0 ? `${reconnectAttempts}/${maxAttempts}` : `${reconnectAttempts}/∞`;
  }

  async function scheduleTokenRefresh(c: RelayConnection) {
    if (c.stopped || !c.tokenExpiresAt) {
      return;
    }
    const refreshBefore = config.tokenRefreshBeforeExpireMs || 300000;
    const delay = computeTokenRefreshDelayMs({
      tokenExpiresAtMs: c.tokenExpiresAt,
      refreshBeforeMs: refreshBefore,
      nowMs: Date.now(),
    });

    c.tokenRefreshTimer = setTimeout(async () => {
      if (c.stopped) {
        return;
      }
      try {
        params.log?.info?.(`[AlicloudWorkbench] refreshing token: deviceId=${c.deviceId} tokenId=${c.tokenId}`);
        const result = await refreshToken({
          serverUrl: config.serverUrl,
          deviceId: c.deviceId,
          tokenId: c.tokenId,
          oldToken: c.token,
          log: params.log,
        });
        applyTokenRefresh(c, result);
        params.log?.info?.(`[AlicloudWorkbench] token refreshed: tokenId=${result.tokenId}`);
        await scheduleTokenRefresh(c);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] token refresh failed: ${message}`);
      }
    }, delay);
  }

  function scheduleReconnect(reason: string) {
    if (stopped) {
      return;
    }
    if (reconnectTimer) {
      return;
    }

    // Note: `0` means unlimited attempts (do not coerce with `||`).
    const maxAttempts = config.maxReconnectAttempts ?? 10;
    const maxDelay =
      typeof config.maxReconnectDelayMs === "number" && config.maxReconnectDelayMs > 0 ? config.maxReconnectDelayMs : 3600000;

    // If a finite "burst" of attempts is exhausted, do not stop forever.
    // Instead, cool down and then reset the attempt counter.
    if (maxAttempts > 0 && reconnectAttempts >= maxAttempts) {
      reconnectBursts++;
      const cooldown = applyReconnectJitter(maxDelay);
      (params.log?.warn ?? params.log?.info)?.(
        `[AlicloudWorkbench] reconnect attempts exhausted (${maxAttempts}); cooling down for ${cooldown}ms (burst ${reconnectBursts}; last: ${reason})`,
      );
      reconnectAttempts = 0;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, cooldown);
      return;
    }

    reconnectAttempts++;
    const delay = computeReconnectDelayMs(reconnectAttempts);
    params.log?.info?.(
      `[AlicloudWorkbench] reconnecting in ${delay}ms (attempt ${formatAttempts(maxAttempts)}; reason=${reason})`,
    );
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  }

  async function connect() {
    if (stopped) {
      return;
    }

    try {
      params.log?.info?.(`[AlicloudWorkbench] registering device: appId=${config.appId} deviceId=${fixedDeviceId}`);
      const reg = await registerDevice({
        serverUrl: config.serverUrl,
        appId: config.appId,
        token: config.token,
        ownerUserId: config.ownerUserId,
        deviceId: fixedDeviceId,
        log: params.log,
      });

      if (stopped) {
        return;
      }

      // Close old connection (if any) to avoid parallel loops.
      if (conn) {
        const oldConn = conn;
        oldConn.stopped = true;
        cleanup(oldConn);
        if (oldConn.ws && (oldConn.ws.readyState === 0 || oldConn.ws.readyState === 1)) {
          try {
            oldConn.ws.close(1000, "reconnecting");
          } catch {
            // ignore
          }
        }
      }

      // Establish gateway WS first so we can stream tool events to the browser.
      const rt = getAlicloudWorkbenchRuntime();
      const gwPort = typeof params.cfg.gateway?.port === "number" ? params.cfg.gateway.port : 18789;
      const gwUrl = `ws://127.0.0.1:${gwPort}`;
      params.log?.info?.(`[AlicloudWorkbench][GW] connecting: ${gwUrl}`);

      const gwClient = new GatewayWsClient({
        url: gwUrl,
        token: gatewayAuth,
        deviceIdentity,
        log: params.log,
      });

      // Keep trying in the background: relay may stay up while the local gateway restarts.
      gwClient.enableAutoReconnect({
        baseDelayMs: config.gatewayReconnectDelayMs ?? 1000,
        maxDelayMs: config.gatewayMaxReconnectDelayMs ?? 30000,
        maxAttempts: config.gatewayMaxReconnectAttempts ?? 0,
        jitterRatio: 0.2,
      });
      void gwClient.start(WebSocket).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench][GW] connect failed: ${message}`);
      });

      if (stopped) {
        gwClient.stop();
        return;
      }

      const wsUrl = buildDeviceWsUrl({
        serverUrl: config.serverUrl,
        deviceId: reg.deviceId,
        tokenId: reg.tokenId,
        token: reg.token,
      });
      params.log?.info?.(`[AlicloudWorkbench] connecting relay: ${wsUrl.replace(/token=[^&]+/, "token=***")}`);

      // Do not await "open" here; the lifecycle handlers below rely on ws.on("open").
      const ws = new WebSocket(wsUrl);
      const heartbeatInterval = config.heartbeatIntervalMs || 30000;

      const newConn: RelayConnection = {
        ws,
        deviceId: reg.deviceId,
        tokenId: reg.tokenId,
        token: reg.token,
        tokenExpiresAt: parseTimestamp(reg.tokenExpiresAt),
        heartbeatTimer: null,
        tokenRefreshTimer: null,
        stopped: false,
        // Always attach the client so relay actions can "wake" reconnect attempts;
        // auto-reconnect will flip isConnected once the gateway returns.
        gwClient,
        heartbeat: {
          intervalMs: heartbeatInterval,
          sentCount: 0,
          sendOkCount: 0,
          sendErrCount: 0,
          lastSendOkAtMs: null,
          lastSendErrAtMs: null,
          lastSendErrMessage: null,
          ackCount: 0,
          lastSentAtMs: null,
          lastAckAtMs: null,
          lastAck: undefined,
          pingSentCount: 0,
          pongCount: 0,
          lastPingAtMs: null,
          lastPongAtMs: null,
          lastControlAtMs: null,
        },
        activeRunId: null,
        currentSessionKey: defaultSessionKey,
        allocateSessionKey: () => {
          const peerId = randomLowerAlphaNum(6);
          return `agent:main:alicloud-workbench:dm:${peerId}`;
        },
        sendEvent: (event) => {
          if (newConn.stopped || ws.readyState !== 1) {
            return;
          }
          try {
            sendRelayEventRaw(ws, event, { log: params.log, warnThresholdBytes: 60 * 1024 });
          } catch {
            // ignore
          }
        },
      };
      conn = newConn;

      // Wire GW event forwarding to the browser (handlers survive reconnects).
      setupGatewayEventHandlers({ gwClient, conn: newConn, log: params.log });

      updateActiveConn(fixedDeviceId, newConn);

      // Transport-level observability: record when the server responds to websocket pings.
      ws.on("pong", () => {
        if (stopped || newConn.stopped) {
          return;
        }
        const prev = newConn.heartbeat.pongCount;
        newConn.heartbeat.pongCount++;
        newConn.heartbeat.lastPongAtMs = Date.now();
        if (prev === 0) {
          params.log?.info?.("[AlicloudWorkbench][HB] received first WS pong");
        }
      });

      ws.on("open", () => {
        if (stopped || newConn.stopped) {
          return;
        }
        params.log?.info?.("[AlicloudWorkbench] relay connected");
        reconnectAttempts = 0;
        reconnectBursts = 0;

        getAlicloudWorkbenchRuntime().channel.activity.record({
          channel: "alicloud-workbench",
          accountId: params.accountId,
          direction: "inbound",
        });

        params.log?.info?.(`[AlicloudWorkbench][HB] starting heartbeat: interval=${heartbeatInterval}ms`);
        newConn.heartbeatTimer = setInterval(() => {
          if (!newConn.stopped && ws.readyState === 1) {
            const payload = makeHeartbeatMessage();
            newConn.heartbeat.sentCount++;
            newConn.heartbeat.lastSentAtMs = Date.now();
            try {
              ws.send(payload, (err?: unknown) => {
                if (stopped || newConn.stopped) {
                  return;
                }
                if (err) {
                  const msg = err instanceof Error ? err.message : String(err);
                  newConn.heartbeat.sendErrCount++;
                  newConn.heartbeat.lastSendErrAtMs = Date.now();
                  newConn.heartbeat.lastSendErrMessage = msg;
                  params.log?.warn?.(`[AlicloudWorkbench][HB] HEARTBEAT send callback error: ${msg}`);
                  return;
                }
                newConn.heartbeat.sendOkCount++;
                newConn.heartbeat.lastSendOkAtMs = Date.now();
                if (newConn.heartbeat.sendOkCount === 1) {
                  params.log?.info?.(`[AlicloudWorkbench][HB] sent first HEARTBEAT frame (${payload.length} bytes)`);
                }
              });
            } catch (err: unknown) {
              const msg = err instanceof Error ? err.message : String(err);
              newConn.heartbeat.sendErrCount++;
              newConn.heartbeat.lastSendErrAtMs = Date.now();
              newConn.heartbeat.lastSendErrMessage = msg;
              params.log?.warn?.(`[AlicloudWorkbench][HB] HEARTBEAT send threw: ${msg}`);
            }

            // Best-effort websocket ping for an explicit server "pong" signal.
            try {
              if (typeof (ws as unknown as { ping?: (...args: unknown[]) => void }).ping === "function") {
                newConn.heartbeat.pingSentCount++;
                newConn.heartbeat.lastPingAtMs = Date.now();
                (ws as unknown as { ping: (...args: unknown[]) => void }).ping();
              }
            } catch {
              // ignore
            }
          }
        }, heartbeatInterval);

        void scheduleTokenRefresh(newConn);

        if (newConn.gwClient?.isConnected) {
          newConn.sendEvent({ event: "system", action: "gateway_reconnected" });
          // Once the relay is ready, fetch assistant identity from the gateway and forward it to the UI.
          void sendAssistantIdentityFromGateway({
            gwClient: newConn.gwClient,
            conn: newConn,
            log: params.log,
          });
        } else {
          newConn.sendEvent({ event: "system", action: "gateway_disconnected" });
        }
      });

      ws.on("message", (data: unknown) => {
        if (stopped || newConn.stopped) {
          return;
        }
        const raw =
          typeof data === "string" ? data : Buffer.isBuffer(data) ? data.toString("utf-8") : String(data);
        handleRelayMessage({ conn: newConn, raw, cfg: params.cfg, log: params.log }).catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          params.log?.error?.(`[AlicloudWorkbench] relay handler error: ${message}`);
        });
      });

      ws.on("close", (code: unknown, reason: unknown) => {
        const codeNum = typeof code === "number" ? code : 0;
        const reasonStr = typeof reason === "string" ? reason : Buffer.isBuffer(reason) ? reason.toString("utf-8") : "";
        params.log?.info?.(`[AlicloudWorkbench] relay closed: code=${codeNum} reason=${reasonStr}`);
        cleanup(newConn);
        if (!stopped && conn === newConn) {
          scheduleReconnect(`relay_closed code=${codeNum}`);
        }
      });

      ws.on("error", (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        params.log?.error?.(`[AlicloudWorkbench] relay error: ${message}`);
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      params.log?.error?.(`[AlicloudWorkbench] connect failed: ${message}`);
      scheduleReconnect(`connect_failed ${message}`);
    }
  }

  if (params.abortSignal) {
    if (params.abortSignal.aborted) {
      stopConnection();
    } else {
      params.abortSignal.addEventListener("abort", () => {
        params.log?.info?.(`[${params.accountId}] abort requested; stopping`);
        stopConnection();
      });
    }
  }

  await connect();

  // Keep startAccount alive until stopped, so the channel health monitor doesn't treat it as exited.
  await keepAlivePromise;

  return { stop: stopConnection };
}
