export type ApiResponse<T> = {
  success: boolean;
  code?: string;
  message?: string;
  root?: T;
};

export type DeviceRegistrationResult = {
  deviceId: string;
  tenantId: string;
  appId: string;
  tokenId: string;
  token: string;
  tokenExpiresAt: string;
};

export type TokenRefreshResult = {
  tokenId: string;
  token: string;
  expiresAt: string;
};

function normalizeBaseUrl(baseUrl: string) {
  const trimmed = String(baseUrl || "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid serverUrl: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`serverUrl must use http or https: ${trimmed}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("serverUrl must not include credentials");
  }
  parsed.search = "";
  parsed.hash = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.toString().replace(/\/+$/, "");
}

async function fetchJsonWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const json = (await res.json()) as unknown;
    return { res, json };
  } finally {
    clearTimeout(timeout);
  }
}

export async function apiPost<T>(params: {
  baseUrl: string;
  path: string;
  body: unknown;
  timeoutMs?: number;
  log?: { info?: (msg: string) => void };
}): Promise<T> {
  const url = `${normalizeBaseUrl(params.baseUrl)}${params.path}`;
  params.log?.info?.(`[AlicloudWorkbench][API] POST ${url}`);

  const { res, json } = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params.body),
    },
    params.timeoutMs ?? 15000,
  );

  const parsed = json as ApiResponse<T>;
  if (!parsed.success || !parsed.root) {
    throw new Error(`API error: ${parsed.message || parsed.code || res.status}`);
  }

  return parsed.root;
}

export async function registerDevice(params: {
  serverUrl: string;
  appId: string;
  token: string;
  ownerUserId?: string;
  deviceId?: string;
  log?: { info?: (msg: string) => void };
}): Promise<DeviceRegistrationResult> {
  const body: Record<string, unknown> = {
    appId: params.appId,
    token: params.token,
    ownerUserId: params.ownerUserId || "openclaw",
  };
  if (params.deviceId) {
    body.deviceId = params.deviceId;
  }
  return apiPost<DeviceRegistrationResult>({
    baseUrl: params.serverUrl,
    path: "/bot/v1/devices/register",
    body,
    log: params.log,
  });
}

export async function refreshToken(params: {
  serverUrl: string;
  deviceId: string;
  tokenId: string;
  oldToken: string;
  log?: { info?: (msg: string) => void };
}): Promise<TokenRefreshResult> {
  return apiPost<TokenRefreshResult>({
    baseUrl: params.serverUrl,
    path: "/bot/v1/token/refresh",
    body: {
      deviceId: params.deviceId,
      tokenId: params.tokenId,
      oldToken: params.oldToken,
    },
    log: params.log,
  });
}
