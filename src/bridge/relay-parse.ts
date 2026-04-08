import type { RelayAttachment } from "../relay/protocol.js";
import type {
  RelayFilesSearchAction,
  RelayFilesListDirAction,
  RelayInboundAction,
  RelayResponseAction,
  RelaySessionsPatchAction,
  RelaySessionsSwitchAction,
} from "../relay/inbound-actions.js";
import { isNewSessionCommand } from "../relay/control-commands.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function normalizeAttachments(value: unknown): RelayAttachment[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const out: RelayAttachment[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const mimeType = readString(entry.mimeType);
    if (!mimeType) {
      continue;
    }
    out.push({
      mimeType,
      fileName: readString(entry.fileName),
      content: typeof entry.content === "string" ? entry.content : undefined,
      ossUrl: readString(entry.ossUrl),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function parseRelayPayloadToAction(payload: string): RelayInboundAction | null {
  const trimmed = payload.trim();
  if (!trimmed) {
    return null;
  }
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!isRecord(parsed)) {
      return null;
    }
    const action = readString(parsed.action);
    if (!action) {
      return null;
    }

    switch (action) {
      case "chat.send": {
        const message = typeof parsed.message === "string" ? parsed.message : "";
        const attachments = normalizeAttachments(parsed.attachments) ?? [];

        // Normalize control commands into explicit actions.
        if (isNewSessionCommand(message)) {
          return { action: "sessions.new" };
        }

        return {
          action,
          message,
          sessionKey: readString(parsed.sessionKey),
          attachments,
        };
      }
      case "chat.abort": {
        return {
          action,
          runId: readString(parsed.runId),
          sessionKey: readString(parsed.sessionKey),
        };
      }
      case "chat.history": {
        return {
          action,
          sessionKey: readString(parsed.sessionKey),
          limit: readNumber(parsed.limit),
        };
      }
      case "sessions.list": {
        return {
          action,
          limit: readNumber(parsed.limit),
        };
      }
      case "sessions.new": {
        return { action };
      }
      case "sessions.reset": {
        return {
          action,
          sessionKey: readString(parsed.sessionKey),
        };
      }
      case "sessions.switch": {
        const sessionKey = readString(parsed.sessionKey);
        if (!sessionKey) {
          return null;
        }
        const out: RelaySessionsSwitchAction = { action, sessionKey };
        return out;
      }
      case "sessions.patch": {
        const key = readString(parsed.key);
        if (!key) {
          return null;
        }
        const rawLabel = (parsed as Record<string, unknown>).label;
        let label: string | null | undefined = undefined;
        if (rawLabel === null) {
          label = null;
        } else if (typeof rawLabel === "string") {
          const trimmed = rawLabel.trim();
          if (trimmed) {
            label = trimmed;
          }
        }
        const out: RelaySessionsPatchAction = { action, key, label };
        return out;
      }
      case "response": {
        const requestId = readString(parsed.requestId);
        if (!requestId) {
          return null;
        }
        const out: RelayResponseAction = {
          action,
          requestId,
          data: parsed.data,
          error: typeof parsed.error === "string" ? parsed.error : undefined,
        };
        return out;
      }
      case "commands.run": {
        const command = readString(parsed.command);
        if (!command) {
          return null;
        }
        return {
          action,
          command,
          sessionKey: readString(parsed.sessionKey),
        };
      }
      case "files.search": {
        const requestId = readString(parsed.requestId);
        if (!requestId) {
          return null;
        }
        const out: RelayFilesSearchAction = {
          action,
          requestId,
          query: readString(parsed.query),
          limit: readNumber(parsed.limit),
          includeHidden: readBoolean(parsed.includeHidden),
        };
        return out;
      }
      case "files.list_dir": {
        const requestId = readString(parsed.requestId);
        if (!requestId) {
          return null;
        }
        const out: RelayFilesListDirAction = {
          action,
          requestId,
          dir: readString(parsed.dir),
          limit: readNumber(parsed.limit),
          includeHidden: readBoolean(parsed.includeHidden),
        };
        return out;
      }
      default: {
        return { action: "unknown", originalAction: action, raw: parsed };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export function parsePlaintextToAction(text: string): RelayInboundAction {
  const message = text.trim();
  if (isNewSessionCommand(message)) {
    return { action: "sessions.new" };
  }
  return { action: "chat.send", message, attachments: [] };
}
