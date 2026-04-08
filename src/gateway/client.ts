import { randomUUID } from "crypto";
import type { DeviceIdentity } from "./device-identity.js";
import {
  buildDeviceAuthPayload,
  publicKeyRawBase64Url,
  signDevicePayload,
} from "./device-identity.js";

const DEFAULT_GATEWAY_PROTOCOL_VERSION = 3;

import type { WsClient } from "../infra/ws.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type GatewayChatEventPayload = {
  runId: string;
  sessionKey?: string;
  state: string;
  message?: unknown;
  errorMessage?: string;
};

export type GatewayAgentEventPayload = {
  runId: string;
  stream: string;
  data: Record<string, unknown>;
};

type GatewayConnectChallengePayload = {
  nonce: string;
};

type GatewayResponseFrame = {
  type: "res";
  id: string;
  ok: boolean;
  payload?: unknown;
  error?: { message?: string };
};

type GatewayEventFrame = {
  // Some gateway clients treat "type" as optional. We key off of "event".
  type?: string;
  event: string;
  payload?: unknown;
};

function normalizeConnectChallengePayload(payload: unknown): GatewayConnectChallengePayload | null {
  if (!isRecord(payload)) {
    return null;
  }
  const nonce = typeof payload.nonce === "string" ? payload.nonce : "";
  return nonce ? { nonce } : null;
}

function normalizeChatEventPayload(payload: unknown): GatewayChatEventPayload | null {
  if (!isRecord(payload)) {
    return null;
  }
  const runId = typeof payload.runId === "string" ? payload.runId : "";
  const state = typeof payload.state === "string" ? payload.state : "";
  if (!runId || !state) {
    return null;
  }
  const sessionKey = typeof payload.sessionKey === "string" ? payload.sessionKey : undefined;
  const errorMessage = typeof payload.errorMessage === "string" ? payload.errorMessage : undefined;
  return {
    runId,
    state,
    sessionKey,
    errorMessage,
    message: payload.message,
  };
}

function normalizeAgentEventPayload(payload: unknown): GatewayAgentEventPayload | null {
  if (!isRecord(payload)) {
    return null;
  }
  const runId = typeof payload.runId === "string" ? payload.runId : "";
  const stream = typeof payload.stream === "string" ? payload.stream : "";
  const data = isRecord(payload.data) ? payload.data : null;
  if (!runId || !stream || !data) {
    return null;
  }
  return { runId, stream, data };
}

export class GatewayWsClient {
  private ws: WsClient | null = null;
  private pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private connected = false;
  private stopped = false;
  private connectNonce: string | null = null;

  private WebSocketClass: (new (url: string | URL, ...args: any[]) => WsClient) | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private autoReconnect = {
    enabled: false,
    baseDelayMs: 1000,
    maxDelayMs: 30000,
    maxAttempts: 0, // 0 => unlimited
    jitterRatio: 0.2,
  };
  private connecting = false;

  private chatHandler: ((payload: GatewayChatEventPayload) => void) | null = null;
  private agentHandler: ((payload: GatewayAgentEventPayload) => void) | null = null;
  private connectedHandler: (() => void) | null = null;
  private disconnectedHandler: (() => void) | null = null;

  constructor(
    private opts: {
      url: string;
      token: string;
      deviceIdentity?: DeviceIdentity | null;
      log?: { info?: (msg: string) => void; warn?: (msg: string) => void; error?: (msg: string) => void };
      protocolVersion?: number;
    },
  ) {}

  onChatEvent(handler: (payload: GatewayChatEventPayload) => void) {
    this.chatHandler = handler;
  }
  onAgentEvent(handler: (payload: GatewayAgentEventPayload) => void) {
    this.agentHandler = handler;
  }
  onConnected(handler: () => void) {
    this.connectedHandler = handler;
  }
  onDisconnected(handler: () => void) {
    this.disconnectedHandler = handler;
  }

  get isConnected() {
    return this.connected && this.ws?.readyState === 1;
  }

  enableAutoReconnect(opts?: {
    baseDelayMs?: number;
    maxDelayMs?: number;
    maxAttempts?: number;
    jitterRatio?: number;
  }) {
    this.autoReconnect.enabled = true;
    if (typeof opts?.baseDelayMs === "number" && Number.isFinite(opts.baseDelayMs) && opts.baseDelayMs > 0) {
      this.autoReconnect.baseDelayMs = Math.floor(opts.baseDelayMs);
    }
    if (typeof opts?.maxDelayMs === "number" && Number.isFinite(opts.maxDelayMs) && opts.maxDelayMs > 0) {
      this.autoReconnect.maxDelayMs = Math.floor(opts.maxDelayMs);
    }
    if (typeof opts?.maxAttempts === "number" && Number.isFinite(opts.maxAttempts) && opts.maxAttempts >= 0) {
      this.autoReconnect.maxAttempts = Math.floor(opts.maxAttempts);
    }
    if (
      typeof opts?.jitterRatio === "number" &&
      Number.isFinite(opts.jitterRatio) &&
      opts.jitterRatio >= 0 &&
      opts.jitterRatio <= 1
    ) {
      this.autoReconnect.jitterRatio = opts.jitterRatio;
    }
  }

  /**
   * Best-effort trigger:
   * - If already connected / connecting, no-op.
   * - If autoReconnect is enabled, schedules (or accelerates) the next attempt.
   */
  triggerReconnect(reason = "manual") {
    if (this.stopped) {
      return;
    }
    if (this.isConnected || this.connecting) {
      return;
    }
    if (!this.autoReconnect.enabled) {
      return;
    }
    this.scheduleReconnect(reason, { immediate: true });
  }

  async start(WebSocketClass: new (url: string | URL, ...args: any[]) => WsClient): Promise<void> {
    if (this.stopped) {
      return;
    }

    this.WebSocketClass = WebSocketClass;
    this.connecting = true;

    // Ensure previous connection is fully torn down.
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
      try {
        this.ws.close(1000, "reconnecting");
      } catch {
        // ignore
      }
    }
    this.ws = new WebSocketClass(this.opts.url);

    return await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Gateway WS connect timeout (10s)"));
        // Do not permanently stop the client; allow auto-reconnect to recover.
        try {
          this.ws?.close(1000, "connect timeout");
        } catch {
          // ignore
        }
      }, 10000);

      this.ws?.on("open", () => {
        this.opts.log?.info?.("[AlicloudWorkbench][GW] ws open; waiting for connect.challenge");
      });

      this.ws?.on("message", (data: unknown) => {
        const raw =
          typeof data === "string"
            ? data
            : Buffer.isBuffer(data)
              ? data.toString("utf-8")
              : String(data);
        this.handleMessage(raw, () => {
          clearTimeout(timeout);
          this.connecting = false;
          resolve();
        });
      });

      this.ws?.on("close", (code: unknown, reason: unknown) => {
        const codeNum = typeof code === "number" ? code : 0;
        const reasonStr = typeof reason === "string" ? reason : Buffer.isBuffer(reason) ? reason.toString("utf-8") : "";
        this.opts.log?.info?.(`[AlicloudWorkbench][GW] closed: code=${code} reason=${reasonStr}`);
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        this.ws = null;
        this.flushPending(new Error(`Gateway WS closed: ${codeNum}`));
        if (wasConnected) {
          this.disconnectedHandler?.();
        }
        if (!this.stopped && this.autoReconnect.enabled) {
          // If we were mid-connecting, the caller's catch() may also schedule.
          // Guard via reconnectTimer to avoid duplicate timers.
          this.scheduleReconnect(`close:${codeNum}`, { immediate: false });
        }
        clearTimeout(timeout);
        reject(new Error(`Gateway WS closed during connect: ${codeNum} ${reasonStr}`));
      });

      this.ws?.on("error", (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.opts.log?.error?.(`[AlicloudWorkbench][GW] error: ${message}`);
      });
    });
  }

  stop() {
    this.stopped = true;
    this.connected = false;
    this.connecting = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.flushPending(new Error("Gateway client stopped"));
    if (this.ws) {
      try {
        this.ws.close(1000, "shutdown");
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    if (!this.ws || this.ws.readyState !== 1) {
      throw new Error(`Gateway WS not connected (request: ${method})`);
    }
    const id = randomUUID();
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws?.send(JSON.stringify({ type: "req", id, method, params }));
    });
  }

  async sendChat(opts: {
    sessionKey: string;
    message: string;
    runId?: string;
    thinking?: string;
  }): Promise<{ runId: string }> {
    const runId = opts.runId || randomUUID();
    await this.request("chat.send", {
      sessionKey: opts.sessionKey,
      message: opts.message,
      thinking: opts.thinking,
      idempotencyKey: runId,
    });
    return { runId };
  }

  async abortChat(sessionKey: string, runId: string): Promise<void> {
    await this.request("chat.abort", { sessionKey, runId });
  }

  async loadHistory(sessionKey: string, limit: number): Promise<unknown> {
    return await this.request("chat.history", { sessionKey, limit });
  }

  async listSessions(opts?: { limit?: number }): Promise<unknown> {
    return await this.request("sessions.list", opts || {});
  }

  async resetSession(sessionKey: string): Promise<void> {
    await this.request("sessions.reset", { sessionKey });
  }

  private handleMessage(raw: string, onReady: () => void) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    // Event frame: { event, payload, seq? }
    if (isRecord(parsed) && typeof parsed.event === "string") {
      const evt = parsed as GatewayEventFrame;
      if (evt.event === "connect.challenge") {
        const challenge = normalizeConnectChallengePayload(evt.payload);
        this.connectNonce = challenge?.nonce ?? "";
        this.sendConnect(onReady);
        return;
      }
      if (evt.event === "tick") {
        return;
      }
      if (evt.event === "chat") {
        const payload = normalizeChatEventPayload(evt.payload);
        if (payload) {
          this.chatHandler?.(payload);
        }
        return;
      }
      if (evt.event === "agent") {
        const payload = normalizeAgentEventPayload(evt.payload);
        if (payload) {
          this.agentHandler?.(payload);
        }
        return;
      }
      return;
    }

    // Response frame: { type:"res", id, ok, payload?, error? }
    if (isRecord(parsed) && typeof parsed.id === "string") {
      const res = parsed as Partial<GatewayResponseFrame>;
      const id = parsed.id;
      const pending = this.pending.get(id);
      if (!pending) {
        return;
      }
      this.pending.delete(id);
      if (res.ok) {
        pending.resolve(res.payload);
      } else {
        const errMessage =
          isRecord(res.error) && typeof res.error.message === "string"
            ? res.error.message
            : "unknown gateway error";
        pending.reject(new Error(errMessage));
      }
    }
  }

  private sendConnect(onReady: () => void) {
    const role = "operator";
    const scopes = ["operator.admin"];
    const signedAtMs = Date.now();
    const nonce = this.connectNonce || "";
    const authToken = this.opts.token || undefined;
    const clientId = "gateway-client";
    const clientMode = "ui";

    let device:
      | {
          id: string;
          publicKey: string;
          signature: string;
          signedAt: number;
          nonce: string;
        }
      | undefined;
    const identity = this.opts.deviceIdentity;
    if (identity) {
      const payload = buildDeviceAuthPayload({
        deviceId: identity.deviceId,
        clientId,
        clientMode,
        role,
        scopes,
        signedAtMs,
        token: authToken ?? null,
        nonce,
      });
      const signature = signDevicePayload(identity.privateKeyPem, payload);
      device = {
        id: identity.deviceId,
        publicKey: publicKeyRawBase64Url(identity.publicKeyPem),
        signature,
        signedAt: signedAtMs,
        nonce,
      };
    }

    const protocol = this.opts.protocolVersion ?? DEFAULT_GATEWAY_PROTOCOL_VERSION;
    const params = {
      minProtocol: protocol,
      maxProtocol: protocol,
      client: {
        id: clientId,
        displayName: "alicloud-workbench",
        version: "0.1.0",
        platform: process.platform,
        mode: clientMode,
        instanceId: randomUUID(),
      },
      caps: ["tool-events"],
      auth: authToken ? { token: authToken } : undefined,
      role,
      scopes,
      device,
    };

    const id = randomUUID();
    this.pending.set(id, {
      resolve: () => {
        this.connected = true;
        this.reconnectAttempt = 0;
        this.opts.log?.info?.("[AlicloudWorkbench][GW] connected");
        this.connectedHandler?.();
        onReady();
      },
      reject: (err) => {
        this.opts.log?.error?.(`[AlicloudWorkbench][GW] connect failed: ${err.message}`);
        this.ws?.close(1008, "connect failed");
      },
    });
    this.ws?.send(JSON.stringify({ type: "req", id, method: "connect", params }));
  }

  private flushPending(err: Error) {
    for (const [, p] of this.pending) {
      p.reject(err);
    }
    this.pending.clear();
  }

  private computeReconnectDelayMs(): number {
    const base = this.autoReconnect.baseDelayMs;
    const max = this.autoReconnect.maxDelayMs;
    const attempt = Math.max(1, this.reconnectAttempt);
    const exp = Math.min(base * Math.pow(2, attempt - 1), max);
    const jitter = this.autoReconnect.jitterRatio;
    if (!jitter) {
      return Math.floor(exp);
    }
    const spread = exp * jitter;
    const delta = (Math.random() * 2 - 1) * spread;
    return Math.max(0, Math.floor(exp + delta));
  }

  private scheduleReconnect(reason: string, opts?: { immediate?: boolean }) {
    if (this.stopped) {
      return;
    }
    if (!this.WebSocketClass) {
      // Not started yet; nothing to do.
      return;
    }
    if (this.isConnected || this.connecting) {
      return;
    }
    if (this.reconnectTimer) {
      if (opts?.immediate) {
        // Pull in the next attempt sooner.
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      } else {
        return;
      }
    }
    const maxAttempts = this.autoReconnect.maxAttempts;
    if (maxAttempts > 0 && this.reconnectAttempt >= maxAttempts) {
      this.opts.log?.error?.(
        `[AlicloudWorkbench][GW] reached max reconnect attempts (${maxAttempts}); giving up (last: ${reason})`,
      );
      return;
    }

    const delay = opts?.immediate ? 0 : this.computeReconnectDelayMs();
    const nextAttempt = this.reconnectAttempt + 1;
    this.opts.log?.info?.(
      `[AlicloudWorkbench][GW] scheduling reconnect in ${delay}ms (attempt ${nextAttempt}${maxAttempts > 0 ? `/${maxAttempts}` : ""}; reason=${reason})`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAttempt = nextAttempt;
      void this.start(this.WebSocketClass as new (url: string | URL, ...args: any[]) => WsClient).catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        (this.opts.log?.warn ?? this.opts.log?.info)?.(
          `[AlicloudWorkbench][GW] reconnect attempt failed: ${message}`,
        );
        this.scheduleReconnect("reconnect_failed", { immediate: false });
      });
    }, delay);
  }
}
