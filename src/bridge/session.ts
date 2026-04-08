export function isSessionKeyMatch(gwKey: string, connKey: string): boolean {
  if (gwKey === connKey) {
    return true;
  }
  const strip = (k: string) => k.replace(/^agent:main:/, "");
  if (strip(gwKey) === strip(connKey)) {
    return true;
  }
  if (gwKey.endsWith(`:${connKey}`) || connKey.endsWith(`:${gwKey}`)) {
    return true;
  }
  if (gwKey.includes(connKey) || connKey.includes(gwKey)) {
    return true;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function extractDeltaText(message: unknown): string | null {
  if (!message) {
    return null;
  }
  if (typeof message === "string") {
    return message;
  }
  if (isRecord(message) && typeof message.content === "string") {
    return message.content;
  }
  if (isRecord(message) && Array.isArray(message.content)) {
    const texts: string[] = [];
    for (const block of message.content) {
      if (typeof block === "string") {
        texts.push(block);
      } else if (block?.type === "text" && block.text) {
        texts.push(block.text);
      }
    }
    return texts.join("") || null;
  }
  return null;
}

type TruncateToolDataOptions = {
  /**
   * Maximum UTF-8 bytes we are willing to send for tool args/result payloads.
   * Keep this small because these events also travel over relay DATA frames
   * with a practical size ceiling.
   */
  maxBytes?: number;
  /** Preview size (UTF-8 bytes). Only used when truncation is needed. */
  maxPreviewBytes?: number;
  /** Max number of keys to expose in the summary. */
  maxObjectKeys?: number;
};

function byteLengthUtf8(text: string): number {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof Buffer !== "undefined" && typeof Buffer.byteLength === "function") {
    return Buffer.byteLength(text, "utf8");
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).length;
  }
  return text.length;
}

function sliceUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return "";
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(text, "utf8");
    if (buf.length <= maxBytes) {
      return text;
    }
    return buf.subarray(0, maxBytes).toString("utf8");
  }
  // Fallback: crude but safe enough for small caps.
  return text.slice(0, maxBytes);
}

type PreviewTruncateOptions = {
  maxDepth: number;
  maxStringChars: number;
  maxArrayItems: number;
  maxObjectKeys: number;
};

function truncateForPreview(
  value: unknown,
  opts: PreviewTruncateOptions,
  depth = 0,
  seen?: WeakSet<object>,
): { value: unknown; truncated: boolean } {
  if (depth > opts.maxDepth) {
    return { value: "[... depth omitted ...]", truncated: true };
  }
  if (value == null) {
    return { value, truncated: false };
  }
  if (typeof value === "string") {
    if (value.length <= opts.maxStringChars) {
      return { value, truncated: false };
    }
    return {
      value: value.slice(0, Math.max(0, opts.maxStringChars - 32)) + "\n... (truncated)",
      truncated: true,
    };
  }
  if (typeof value === "bigint") {
    return { value: value.toString(), truncated: false };
  }
  if (typeof value === "function") {
    return { value: "[Function]", truncated: false };
  }
  if (Array.isArray(value)) {
    const arr = value as unknown[];
    let truncated = false;
    const head = arr.slice(0, opts.maxArrayItems).map((v) => {
      const out = truncateForPreview(v, opts, depth + 1, seen);
      if (out.truncated) truncated = true;
      return out.value;
    });
    if (arr.length > opts.maxArrayItems) {
      truncated = true;
      head.push(`[... ${arr.length - opts.maxArrayItems} more items omitted ...]`);
    }
    return { value: head, truncated };
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const nextSeen = seen || new WeakSet<object>();
    if (nextSeen.has(obj)) {
      return { value: "[Circular]", truncated: true };
    }
    nextSeen.add(obj);
    const keys = Object.keys(obj);
    const out: Record<string, unknown> = {};
    let truncated = false;
    for (const k of keys.slice(0, opts.maxObjectKeys)) {
      const child = truncateForPreview(obj[k], opts, depth + 1, nextSeen);
      out[k] = child.value;
      if (child.truncated) truncated = true;
    }
    if (keys.length > opts.maxObjectKeys) {
      out._omittedKeys = keys.length - opts.maxObjectKeys;
      truncated = true;
    }
    return { value: out, truncated };
  }
  return { value, truncated: false };
}

function safeStringify(value: unknown): string {
  try {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(value, (_key, v) => {
      if (typeof v === "bigint") {
        return v.toString();
      }
      if (typeof v === "function") {
        return "[Function]";
      }
      if (typeof v === "object" && v !== null) {
        const obj = v as object;
        if (seen.has(obj)) {
          return "[Circular]";
        }
        seen.add(obj);
      }
      return v;
    });
    return typeof text === "string" ? text : String(text);
  } catch {
    // Last resort: String(value) should never throw.
    try {
      return String(value);
    } catch {
      return "[Unstringifiable]";
    }
  }
}

function summarizeValue(value: unknown, maxObjectKeys: number): Record<string, unknown> {
  if (value == null) {
    return { kind: value === null ? "null" : "undefined" };
  }
  if (typeof value === "string") {
    return { kind: "string", chars: value.length };
  }
  if (Array.isArray(value)) {
    return { kind: "array", items: value.length };
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    const sample = keys.slice(0, maxObjectKeys).map((k) => (k.length > 64 ? k.slice(0, 64) + "…" : k));
    return { kind: "object", keyCount: keys.length, keys: sample };
  }
  return { kind: typeof value };
}

/**
 * Truncate tool args/results before sending them over relay. This is a UI transport
 * concern (frame size & responsiveness), not a "make history smaller" guarantee.
 */
export function truncateToolData(data: unknown, optsOrMaxBytes: number | TruncateToolDataOptions = {}): unknown {
  const opts: TruncateToolDataOptions =
    typeof optsOrMaxBytes === "number" ? { maxBytes: optsOrMaxBytes } : optsOrMaxBytes;

  const maxBytes = typeof opts.maxBytes === "number" && opts.maxBytes > 0 ? Math.floor(opts.maxBytes) : 500;
  const maxPreviewBytes =
    typeof opts.maxPreviewBytes === "number" && opts.maxPreviewBytes > 0 ? Math.floor(opts.maxPreviewBytes) : Math.min(400, maxBytes);
  const maxObjectKeys =
    typeof opts.maxObjectKeys === "number" && opts.maxObjectKeys > 0 ? Math.floor(opts.maxObjectKeys) : 12;

  if (data == null) {
    return data;
  }

  // Fast-path for short strings.
  if (typeof data === "string") {
    const bytes = byteLengthUtf8(data);
    if (bytes <= maxBytes) {
      return data;
    }
    return {
      _truncated: true,
      ...summarizeValue(data, maxObjectKeys),
      originalBytes: bytes,
      preview: sliceUtf8Bytes(data, maxPreviewBytes) + "\n... (omitted)",
    };
  }

  // For objects/arrays: stringify once (best-effort) and decide based on bytes.
  // IMPORTANT: do not stringify unbounded structures (could be huge); build a small preview first.
  const preview = truncateForPreview(data, {
    maxDepth: 4,
    maxStringChars: 2048,
    maxArrayItems: 20,
    maxObjectKeys: maxObjectKeys,
  });
  if (!preview.truncated) {
    // Likely small; safe to stringify the original for a precise decision.
    const full = safeStringify(data);
    const fullBytes = byteLengthUtf8(full);
    if (fullBytes <= maxBytes) {
      return data;
    }
    return {
      _truncated: true,
      ...summarizeValue(data, maxObjectKeys),
      estimatedPreviewBytes: fullBytes,
      preview: sliceUtf8Bytes(full, maxPreviewBytes) + "\n... (omitted)",
    };
  }

  const repr = safeStringify(preview.value);
  const bytes = byteLengthUtf8(repr);
  if (bytes <= maxBytes) {
    return {
      _truncated: true,
      ...summarizeValue(data, maxObjectKeys),
      estimatedPreviewBytes: bytes,
      preview: sliceUtf8Bytes(repr, maxPreviewBytes) + "\n... (omitted)",
    };
  }

  return {
    _truncated: true,
    ...summarizeValue(data, maxObjectKeys),
    // For non-strings this is a preview-size estimate (we intentionally avoid full JSON.stringify of the original).
    estimatedPreviewBytes: bytes,
    preview: sliceUtf8Bytes(repr, maxPreviewBytes) + "\n... (omitted)",
  };
}
