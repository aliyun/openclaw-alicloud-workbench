import type { OpenClawConfig } from "openclaw/plugin-sdk/core";

export type AlicloudWorkbenchShareFileConfig = {
  enabled?: boolean;
  allowPaths?: string[];
  denyPaths?: string[];
  maxBytes?: number;
};

export type AlicloudWorkbenchAttachmentsConfig = {
  maxCount?: number;
  maxBytes?: number;
  timeoutMs?: number;
  allowedHostSuffixes?: string[];
};

export type AlicloudWorkbenchFilesSearchConfig = {
  /**
   * Enables file search over the target machine filesystem for the Workbench UI "@ file picker".
   *
   * Security posture: this is still sensitive (file paths can leak information), so the feature
   * is only considered enabled when allowRoots is configured.
   */
  enabled?: boolean;
  /** Allowed roots for search (required to enable). */
  allowRoots?: string[];
  /** Explicit deny roots (takes precedence over allowRoots). */
  denyRoots?: string[];
  /** Max results per request. */
  maxResults?: number;
  /** Max query length (defense-in-depth against abuse / regex-like patterns). */
  maxQueryLength?: number;
  /** Include hidden files (dotfiles). Default: false. */
  includeHidden?: boolean;
  /** Limit search depth for empty-query listing. */
  maxDepth?: number;
  /** Timeout per search request. */
  timeoutMs?: number;
};

export type AlicloudWorkbenchAccountConfig = {
  enabled?: boolean;
  serverUrl: string;
  appId: string;
  token: string;
  ownerUserId?: string;
  gatewayToken?: string;
  gatewayPassword?: string;
  /**
   * Gateway WS auto-reconnect settings (to the local OpenClaw gateway).
   * If unset, sensible defaults are used.
   */
  gatewayReconnectDelayMs?: number;
  gatewayMaxReconnectDelayMs?: number;
  gatewayMaxReconnectAttempts?: number;
  heartbeatIntervalMs?: number;
  tokenRefreshBeforeExpireMs?: number;
  reconnectDelayMs?: number;
  /**
   * Max reconnect delay (cap) for relay reconnect backoff.
   * When maxReconnectAttempts is finite and exhausted, the plugin will also
   * enter a cooldown roughly equal to this duration and then retry again.
   */
  maxReconnectDelayMs?: number;
  /** Jitter ratio (0..1) applied to reconnect delays to avoid thundering herd. */
  reconnectJitterRatio?: number;
  maxReconnectAttempts?: number;
  debug?: boolean;
  shareFile?: AlicloudWorkbenchShareFileConfig;
  attachments?: AlicloudWorkbenchAttachmentsConfig;
  filesSearch?: AlicloudWorkbenchFilesSearchConfig;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out = value.filter((v) => typeof v === "string").map((v) => v.trim()).filter(Boolean);
  return out.length > 0 ? out : undefined;
}

function normalizeFilesSearchConfig(raw: unknown): AlicloudWorkbenchFilesSearchConfig | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  return {
    enabled: readBoolean(raw.enabled),
    allowRoots: readStringArray(raw.allowRoots),
    denyRoots: readStringArray(raw.denyRoots),
    maxResults: readNumber(raw.maxResults),
    maxQueryLength: readNumber(raw.maxQueryLength),
    includeHidden: readBoolean(raw.includeHidden),
    maxDepth: readNumber(raw.maxDepth),
    timeoutMs: readNumber(raw.timeoutMs),
  };
}

function normalizeShareFileConfig(raw: unknown): AlicloudWorkbenchShareFileConfig | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  return {
    enabled: readBoolean(raw.enabled),
    allowPaths: readStringArray(raw.allowPaths),
    denyPaths: readStringArray(raw.denyPaths),
    maxBytes: readNumber(raw.maxBytes),
  };
}

function normalizeAttachmentsConfig(raw: unknown): AlicloudWorkbenchAttachmentsConfig | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  return {
    maxCount: readNumber(raw.maxCount),
    maxBytes: readNumber(raw.maxBytes),
    timeoutMs: readNumber(raw.timeoutMs),
    allowedHostSuffixes: readStringArray(raw.allowedHostSuffixes),
  };
}

export function getAlicloudWorkbenchConfig(cfg: OpenClawConfig): AlicloudWorkbenchAccountConfig {
  const raw = cfg.channels?.["alicloud-workbench"];
  if (!isRecord(raw)) {
    return { serverUrl: "", appId: "", token: "" };
  }
  return {
    enabled: readBoolean(raw.enabled),
    serverUrl: readString(raw.serverUrl) || "",
    appId: readString(raw.appId) || "",
    token: readString(raw.token) || "",
    ownerUserId: readString(raw.ownerUserId),
    gatewayToken: readString(raw.gatewayToken),
    gatewayPassword: readString(raw.gatewayPassword),
    gatewayReconnectDelayMs: readNumber(raw.gatewayReconnectDelayMs),
    gatewayMaxReconnectDelayMs: readNumber(raw.gatewayMaxReconnectDelayMs),
    gatewayMaxReconnectAttempts: readNumber(raw.gatewayMaxReconnectAttempts),
    heartbeatIntervalMs: readNumber(raw.heartbeatIntervalMs),
    tokenRefreshBeforeExpireMs: readNumber(raw.tokenRefreshBeforeExpireMs),
    reconnectDelayMs: readNumber(raw.reconnectDelayMs),
    maxReconnectDelayMs: readNumber(raw.maxReconnectDelayMs),
    reconnectJitterRatio: readNumber(raw.reconnectJitterRatio),
    maxReconnectAttempts: readNumber(raw.maxReconnectAttempts),
    debug: readBoolean(raw.debug),
    shareFile: normalizeShareFileConfig(raw.shareFile),
    attachments: normalizeAttachmentsConfig(raw.attachments),
    filesSearch: normalizeFilesSearchConfig(raw.filesSearch),
  };
}

export function isAlicloudWorkbenchConfigured(cfg: OpenClawConfig): boolean {
  const config = getAlicloudWorkbenchConfig(cfg);
  return Boolean(config.serverUrl && config.appId && config.token);
}

export function resolveShareFileConfig(cfg: OpenClawConfig): Required<AlicloudWorkbenchShareFileConfig> {
  const config = getAlicloudWorkbenchConfig(cfg);
  const share = (config.shareFile || {}) as AlicloudWorkbenchShareFileConfig;
  return {
    enabled: share.enabled === true,
    allowPaths: Array.isArray(share.allowPaths) ? share.allowPaths : [],
    denyPaths: Array.isArray(share.denyPaths) ? share.denyPaths : [],
    maxBytes: typeof share.maxBytes === "number" && share.maxBytes > 0 ? share.maxBytes : 50 * 1024 * 1024,
  };
}

export function resolveAttachmentsConfig(cfg: OpenClawConfig): Required<AlicloudWorkbenchAttachmentsConfig> {
  const config = getAlicloudWorkbenchConfig(cfg);
  const attachments = (config.attachments || {}) as AlicloudWorkbenchAttachmentsConfig;
  const defaultAllowed = ["aliyuncs.com", "aliyuncs.com.cn"];
  return {
    maxCount: typeof attachments.maxCount === "number" && attachments.maxCount > 0 ? attachments.maxCount : 5,
    maxBytes: typeof attachments.maxBytes === "number" && attachments.maxBytes > 0 ? attachments.maxBytes : 10 * 1024 * 1024,
    timeoutMs: typeof attachments.timeoutMs === "number" && attachments.timeoutMs > 0 ? attachments.timeoutMs : 15000,
    allowedHostSuffixes: Array.isArray(attachments.allowedHostSuffixes)
      ? attachments.allowedHostSuffixes
      : defaultAllowed,
  };
}

export function resolveFilesSearchConfig(cfg: OpenClawConfig): Required<AlicloudWorkbenchFilesSearchConfig> {
  const config = getAlicloudWorkbenchConfig(cfg);
  const files = (config.filesSearch || {}) as AlicloudWorkbenchFilesSearchConfig;
  return {
    enabled: files.enabled === true,
    allowRoots: Array.isArray(files.allowRoots) ? files.allowRoots : [],
    denyRoots: Array.isArray(files.denyRoots) ? files.denyRoots : [],
    maxResults:
      typeof files.maxResults === "number" && files.maxResults > 0 ? Math.min(files.maxResults, 200) : 50,
    maxQueryLength:
      typeof files.maxQueryLength === "number" && files.maxQueryLength > 0
        ? Math.min(files.maxQueryLength, 500)
        : 200,
    includeHidden: files.includeHidden === true,
    maxDepth: typeof files.maxDepth === "number" && files.maxDepth > 0 ? Math.min(files.maxDepth, 10) : 4,
    timeoutMs: typeof files.timeoutMs === "number" && files.timeoutMs > 0 ? Math.min(files.timeoutMs, 30000) : 4000,
  };
}
