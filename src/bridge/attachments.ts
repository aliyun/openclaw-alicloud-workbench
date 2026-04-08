import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { RelayAttachment } from "../relay/protocol.js";
import { validateExternalUrl } from "../infra/url-guards.js";
import type { ChannelLogSink } from "openclaw/plugin-sdk/channel-runtime";

async function fetchBufferWithLimits(params: {
  url: string;
  timeoutMs: number;
  maxBytes: number;
}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const res = await fetch(params.url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const contentLength = res.headers.get("content-length");
    if (contentLength) {
      const n = Number(contentLength);
      if (!Number.isNaN(n) && n > params.maxBytes) {
        throw new Error(`attachment too large: ${n} bytes > ${params.maxBytes}`);
      }
    }

    const body = res.body;
    if (!body) {
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      if (buf.length > params.maxBytes) {
        throw new Error(`attachment too large: ${buf.length} bytes > ${params.maxBytes}`);
      }
      return buf;
    }

    // Stream into memory with a hard cap.
    const reader = body.getReader();
    const chunks: Buffer[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        received += value.byteLength;
        if (received > params.maxBytes) {
          throw new Error(`attachment too large: ${received} bytes > ${params.maxBytes}`);
        }
        chunks.push(Buffer.from(value));
      }
    }
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timeout);
  }
}

export async function downloadAttachmentsToTemp(params: {
  attachments: RelayAttachment[];
  timeoutMs: number;
  maxBytes: number;
  allowedHostSuffixes: string[];
  cleanupAfterMs?: number;
  log?: ChannelLogSink;
}): Promise<string[]> {
  if (params.attachments.length === 0) {
    return [];
  }

  const tempImagePaths: string[] = [];
  const tempDir = path.join(os.tmpdir(), `alicloud-workbench-images-${Date.now()}`);
  fs.mkdirSync(tempDir, { recursive: true });

  for (const att of params.attachments) {
    try {
      let imageBuffer: Buffer | null = null;
      if (att.ossUrl) {
        const checked = validateExternalUrl({
          url: att.ossUrl,
          policy: { allowedHostSuffixes: params.allowedHostSuffixes, requireHttps: true },
        });
        if (!checked.ok) {
          params.log?.error?.(`[AlicloudWorkbench] blocked attachment url: ${checked.error}`);
          continue;
        }

        const parsed = checked.parsed;
        params.log?.info?.(
          `[AlicloudWorkbench] downloading attachment: ${parsed.hostname}${parsed.pathname}`,
        );
        imageBuffer = await fetchBufferWithLimits({
          url: att.ossUrl,
          timeoutMs: params.timeoutMs,
          maxBytes: params.maxBytes,
        });
      } else if (att.content) {
        imageBuffer = Buffer.from(att.content, "base64");
        if (imageBuffer.length > params.maxBytes) {
          params.log?.error?.(
            `[AlicloudWorkbench] blocked attachment (base64 too large): ${imageBuffer.length} bytes`,
          );
          continue;
        }
      }

      if (!imageBuffer) {
        continue;
      }

      const ext = att.mimeType?.includes("png")
        ? "png"
        : att.mimeType?.includes("gif")
          ? "gif"
          : att.mimeType?.includes("webp")
            ? "webp"
            : "jpg";
      const fileName = att.fileName || `image-${tempImagePaths.length + 1}.${ext}`;
      const filePath = path.join(tempDir, fileName);
      fs.writeFileSync(filePath, imageBuffer);
      tempImagePaths.push(filePath);
      params.log?.info?.(
        `[AlicloudWorkbench] attachment saved: ${filePath} (${(imageBuffer.length / 1024).toFixed(1)}KB)`,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      params.log?.error?.(`[AlicloudWorkbench] attachment handling failed: ${message}`);
    }
  }

  // Best-effort cleanup: keep files around long enough for Gateway to read them.
  const cleanupAfterMs = typeof params.cleanupAfterMs === "number" ? params.cleanupAfterMs : 30 * 60 * 1000;
  if (tempImagePaths.length > 0 && cleanupAfterMs >= 0) {
    setTimeout(() => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }, cleanupAfterMs);
  }

  return tempImagePaths;
}
