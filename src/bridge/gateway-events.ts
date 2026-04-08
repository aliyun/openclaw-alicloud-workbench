import type { GatewayWsClient } from "../gateway/client.js";
import type { GatewayAgentEventPayload, GatewayChatEventPayload } from "../gateway/client.js";
import type { RelayConnection } from "../relay/types.js";
import { extractDeltaText, isSessionKeyMatch, truncateToolData } from "./session.js";
import { sendAssistantIdentityFromGateway } from "./assistant-identity.js";

export function setupGatewayEventHandlers(params: {
  gwClient: GatewayWsClient;
  conn: RelayConnection;
  log?: { info?: (msg: string) => void };
}) {
  // Gateway delta is cumulative; convert to true delta.
  const deltaBuffers = new Map<string, string>();

  params.gwClient.onChatEvent((payload: GatewayChatEventPayload) => {
    const { runId, sessionKey, state, message, errorMessage } = payload;

    if (sessionKey && !isSessionKeyMatch(sessionKey, params.conn.currentSessionKey)) {
      return;
    }

    if (state === "delta") {
      const fullText = extractDeltaText(message);
      if (fullText) {
        const prev = deltaBuffers.get(runId) || "";
        const increment = fullText.startsWith(prev) ? fullText.slice(prev.length) : fullText;
        deltaBuffers.set(runId, fullText);
        if (increment) {
          params.conn.sendEvent({
            event: "chat",
            state: "delta",
            runId,
            sessionKey: params.conn.currentSessionKey,
            content: increment,
          });
        }
      }
      return;
    }

    if (state === "final") {
      const msg = message as unknown;
      const stopReason =
        typeof (msg as { stopReason?: unknown } | null)?.stopReason === "string"
          ? String((msg as { stopReason?: unknown }).stopReason)
          : "end_turn";
      const fullText = extractDeltaText(message);
      const prev = deltaBuffers.get(runId) || "";
      const tail = fullText && fullText.startsWith(prev) ? fullText.slice(prev.length) : "";
      if (tail) {
        params.conn.sendEvent({
          event: "chat",
          state: "delta",
          runId,
          sessionKey: params.conn.currentSessionKey,
          content: tail,
        });
      }
      deltaBuffers.delete(runId);
      params.conn.activeRunId = null;
      params.conn.sendEvent({
        event: "chat",
        state: "final",
        runId,
        sessionKey: params.conn.currentSessionKey,
        stopReason,
      });
      return;
    }

    if (state === "aborted") {
      deltaBuffers.delete(runId);
      params.conn.activeRunId = null;
      params.conn.sendEvent({
        event: "chat",
        state: "aborted",
        runId,
        sessionKey: params.conn.currentSessionKey,
      });
      return;
    }

    if (state === "error") {
      deltaBuffers.delete(runId);
      params.conn.activeRunId = null;
      params.conn.sendEvent({
        event: "chat",
        state: "error",
        runId,
        sessionKey: params.conn.currentSessionKey,
        errorMessage: errorMessage || "unknown error",
      });
    }
  });

  params.gwClient.onAgentEvent((payload: GatewayAgentEventPayload) => {
    const { runId, stream, data } = payload;

    if (stream === "tool") {
      const phase = typeof data.phase === "string" ? data.phase : "";
      const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : undefined;
      const name = typeof data.name === "string" ? data.name : undefined;
      const args = data.args;
      const result = data.result;
      const isError = data.isError;
      if (phase === "start") {
        params.conn.sendEvent({
          event: "agent",
          stream: "tool",
          phase: "start",
          sessionKey: params.conn.currentSessionKey,
          runId,
          toolCallId,
          toolName: name,
          // Keep tool payloads tiny; relay frames have a practical size ceiling.
          toolArgs: truncateToolData(args, { maxBytes: 500 }),
        });
      } else if (phase === "update") {
        params.conn.sendEvent({
          event: "agent",
          stream: "tool",
          phase: "update",
          sessionKey: params.conn.currentSessionKey,
          runId,
          toolCallId,
          toolName: name,
        });
      } else if (phase === "result") {
        params.conn.sendEvent({
          event: "agent",
          stream: "tool",
          phase: "result",
          sessionKey: params.conn.currentSessionKey,
          runId,
          toolCallId,
          toolName: name,
          // Keep tool payloads tiny; relay frames have a practical size ceiling.
          toolResult: truncateToolData(result, { maxBytes: 500 }),
          isError: Boolean(isError),
        });
      }
      return;
    }

    if (stream === "lifecycle") {
      const phase = typeof data.phase === "string" ? data.phase : "";
      params.conn.sendEvent({
        event: "agent",
        stream: "lifecycle",
        phase,
        runId,
        sessionKey: params.conn.currentSessionKey,
      });
    }
  });

  params.gwClient.onDisconnected(() => {
    params.conn.sendEvent({ event: "system", action: "gateway_disconnected" });
  });
  params.gwClient.onConnected(() => {
    params.conn.sendEvent({ event: "system", action: "gateway_reconnected" });
    // Best-effort: update the UI with the assistant identity after gateway reconnects.
    void sendAssistantIdentityFromGateway({
      gwClient: params.gwClient,
      conn: params.conn,
      log: params.log,
    });
  });
}
