import type { ChannelGatewayContext, ChannelMeta, ChannelPlugin } from "openclaw/plugin-sdk/channel-runtime";
import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

import { startAlicloudWorkbenchAccount } from "./runner/account-runner.js";
import { getAlicloudWorkbenchConfig, isAlicloudWorkbenchConfigured } from "./config.js";
import type { ResolvedAlicloudWorkbenchAccount } from "./types.js";

const meta: ChannelMeta = {
  id: "alicloud-workbench",
  label: "Alicloud Workbench",
  selectionLabel: "Alicloud ECS Workbench (Relay)",
  docsPath: "/channels/alicloud-workbench",
  docsLabel: "alicloud-workbench",
  blurb: "Alicloud ECS Workbench Relay channel bridging Workbench browser sessions to a local OpenClaw gateway.",
  order: 85,
  aliases: ["ecs-workbench", "workbench", "wb"],
  quickstartAllowFrom: false,
};

export const alicloudWorkbenchPlugin: ChannelPlugin<ResolvedAlicloudWorkbenchAccount> = {
  id: "alicloud-workbench",
  meta,
  capabilities: {
    chatTypes: ["direct"],
    reactions: false,
    threads: false,
    media: false,
    nativeCommands: false,
    blockStreaming: false,
  },
  reload: { configPrefixes: ["channels.alicloud-workbench"] },
  configSchema: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean", default: true },
        serverUrl: {
          type: "string",
          default: "https://ecs-workbench.aliyun.com",
          description: "Workbench server URL (e.g. https://workbench.example.com)",
        },
        appId: { type: "string", description: "Bot App ID (bot-xxx)" },
        token: { type: "string", description: "Bot App Token (t-xxx)" },
        ownerUserId: { type: "string", default: "openclaw", description: "Device owner user ID" },
        gatewayToken: { type: "string", default: "", description: "Gateway auth token (Bearer)" },
        gatewayPassword: { type: "string", default: "", description: "Gateway auth password" },
        gatewayReconnectDelayMs: { type: "number", default: 1000, description: "Initial gateway WS reconnect delay in ms" },
        gatewayMaxReconnectDelayMs: { type: "number", default: 30000, description: "Max gateway WS reconnect delay in ms" },
        gatewayMaxReconnectAttempts: { type: "number", default: 0, description: "Max gateway WS reconnect attempts (0 = unlimited)" },
        heartbeatIntervalMs: { type: "number", default: 30000, description: "Heartbeat interval in ms" },
        tokenRefreshBeforeExpireMs: { type: "number", default: 300000, description: "Refresh token this many ms before expiry" },
        reconnectDelayMs: { type: "number", default: 3000, description: "Initial reconnect delay in ms" },
        maxReconnectDelayMs: {
          type: "number",
          default: 3600000,
          description: "Max reconnect delay cap in ms (also used as cooldown when attempts are exhausted)",
        },
        reconnectJitterRatio: {
          type: "number",
          default: 0.2,
          description: "Reconnect delay jitter ratio (0..1) to reduce thundering herd",
        },
        maxReconnectAttempts: {
          type: "number",
          default: 10,
          description:
            "Max reconnect attempts per burst (0 = unlimited). When finite and exhausted, the plugin cools down then retries again.",
        },
        debug: { type: "boolean", default: false },
        shareFile: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean", default: false },
            allowPaths: { type: "array", items: { type: "string" }, default: [] },
            denyPaths: { type: "array", items: { type: "string" }, default: [] },
            maxBytes: { type: "number", default: 52428800 }
          }
        },
        attachments: {
          type: "object",
          additionalProperties: false,
          properties: {
            maxCount: { type: "number", default: 5 },
            maxBytes: { type: "number", default: 10485760 },
            timeoutMs: { type: "number", default: 15000 },
            allowedHostSuffixes: { type: "array", items: { type: "string" }, default: [] }
          }
        },
        filesSearch: {
          type: "object",
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean", default: false },
            allowRoots: { type: "array", items: { type: "string" }, default: [] },
            denyRoots: { type: "array", items: { type: "string" }, default: [] },
            maxResults: { type: "number", default: 50 },
            maxQueryLength: { type: "number", default: 200 },
            includeHidden: { type: "boolean", default: false },
            maxDepth: { type: "number", default: 4 },
            timeoutMs: { type: "number", default: 4000 }
          }
        }
      }
    },
    uiHints: {
      enabled: { label: "Enable Alicloud Workbench" },
      serverUrl: { label: "Server URL", sensitive: false, placeholder: "https://ecs-workbench.aliyun.com" },
      appId: { label: "App ID", sensitive: false },
      token: { label: "Token", sensitive: true }
    }
  },
  config: {
    listAccountIds: (cfg: OpenClawConfig) => (isAlicloudWorkbenchConfigured(cfg) ? ["default"] : []),
    resolveAccount: (cfg: OpenClawConfig, _accountId?: string | null) => {
      const config = getAlicloudWorkbenchConfig(cfg);
      return { accountId: "default", config, enabled: config.enabled !== false };
    },
    defaultAccountId: () => "default",
    isConfigured: (account) =>
      Boolean(account.config.serverUrl && account.config.appId && account.config.token),
    describeAccount: (account, _cfg) => ({
      accountId: account.accountId,
      name: "Alicloud Workbench",
      enabled: account.enabled,
      configured: Boolean(account.config.serverUrl && account.config.appId && account.config.token),
    }),
  },
  security: {
    resolveDmPolicy: () => ({
      policy: "open",
      allowFrom: [],
      policyPath: "channels.alicloud-workbench.dmPolicy",
      allowFromPath: "channels.alicloud-workbench.allowFrom",
      approveHint: "Allow this Workbench user to message the agent.",
    }),
  },
  groups: {
    resolveRequireMention: () => false,
  },
  messaging: {
    normalizeTarget: (raw: string) => raw?.trim() || undefined,
    targetResolver: {
      looksLikeId: (id: string) => /^[\\w-]+$/.test(id),
      hint: "<sessionId>",
    },
  },
  outbound: {
    deliveryMode: "direct",
    textChunkLimit: 4000,
    sendText: async () => {
      throw new Error(
        "Alicloud Workbench relay does not support proactive outbound messages. Users connect via Workbench browser.",
      );
    },
    sendMedia: async () => {
      throw new Error("Alicloud Workbench relay does not support media messages");
    },
  },
  gateway: {
    startAccount: async (ctx: ChannelGatewayContext<ResolvedAlicloudWorkbenchAccount>) => {
      const { account, cfg, abortSignal } = ctx;
      const config = account.config;

      if (!config.serverUrl || !config.appId || !config.token) {
        // This should be unreachable because config.isConfigured gates startup. Keep it non-fatal
        // so a partially-configured channel never prevents the gateway from booting.
        ctx.log?.warn?.(
          `[${account.accountId}] Alicloud Workbench not configured (missing serverUrl/appId/token); skipping start.`,
        );
        return;
      }

      return await startAlicloudWorkbenchAccount({
        accountId: account.accountId,
        accountConfig: config,
        cfg,
        abortSignal,
        log: ctx.log,
      });
    },
  },
  status: {
    defaultRuntime: {
      accountId: "default",
      running: false,
      lastStartAt: null,
      lastStopAt: null,
      lastError: null,
    },
    probeAccount: async ({ account, cfg }) => {
      if (!isAlicloudWorkbenchConfigured(cfg)) {
        return { ok: false, error: "Not configured" };
      }
      // Keep probe side-effect-free: report configured endpoints only.
      return {
        ok: true,
        details: {
          serverUrl: account.config.serverUrl,
          appId: account.config.appId,
        },
      };
    },
    buildChannelSummary: ({ snapshot }) => ({
      configured: snapshot.configured ?? false,
      running: snapshot.running ?? false,
      lastStartAt: snapshot.lastStartAt ?? null,
      lastStopAt: snapshot.lastStopAt ?? null,
      lastError: snapshot.lastError ?? null,
    }),
  },
};
