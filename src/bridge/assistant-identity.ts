import type { GatewayWsClient } from "../gateway/client.js";
import type { RelayConnection } from "../relay/types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export type AssistantIdentityPayload = {
  name: string;
  avatar?: string | null;
  agentId?: string | null;
};

export function normalizeAssistantIdentityPayload(payload: unknown): AssistantIdentityPayload | null {
  if (!isRecord(payload)) {
    return null;
  }
  const name = coerceString(payload.name);
  if (!name) {
    return null;
  }
  const avatar = typeof payload.avatar === "string" ? payload.avatar.trim() : null;
  const agentId = coerceString(payload.agentId);
  return {
    name,
    avatar: avatar || null,
    agentId: agentId || null,
  };
}

export async function sendAssistantIdentityFromGateway(params: {
  gwClient: GatewayWsClient;
  conn: RelayConnection;
  log?: { info?: (msg: string) => void; warn?: (msg: string) => void };
}): Promise<void> {
  if (!params.gwClient.isConnected) {
    return;
  }
  try {
    const payload = await params.gwClient.request("agent.identity.get", {
      sessionKey: params.conn.currentSessionKey,
    });
    const identity = normalizeAssistantIdentityPayload(payload);
    if (!identity) {
      params.log?.warn?.("[AlicloudWorkbench][GW] agent.identity.get returned invalid payload");
      return;
    }
    params.conn.sendEvent({
      event: "system",
      action: "assistant_identity",
      name: identity.name,
      avatar: identity.avatar ?? null,
      agentId: identity.agentId ?? null,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    params.log?.info?.(`[AlicloudWorkbench][GW] agent.identity.get failed: ${message}`);
  }
}

