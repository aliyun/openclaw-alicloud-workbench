import { randomUUID } from "crypto";
import * as fs from "fs";
import * as path from "path";

import type { AnyAgentTool, OpenClawPluginApi } from "openclaw/plugin-sdk/core";

import { resolveShareFileConfig } from "../config.js";
import { requestFromBrowser } from "../relay/requests.js";
import { debugActiveRelayConnections, getActiveRelayConnection } from "../runner/registry.js";
import { validateExternalUrl } from "../infra/url-guards.js";
import { validateShareFilePath } from "./share-file.policy.js";

function guessMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const mimeMap: Record<string, string> = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".txt": "text/plain",
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".json": "application/json",
    ".xml": "application/xml",
    ".csv": "text/csv",
    ".zip": "application/zip",
    ".gz": "application/gzip",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".mp4": "video/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
  };
  return mimeMap[ext] || "application/octet-stream";
}

export function registerAlicloudWorkbenchShareFileTool(api: OpenClawPluginApi) {
  const tool: AnyAgentTool = {
    name: "alicloud_workbench_share_file",
    label: "Share File to Alicloud Workbench",
    description:
      "Upload a local file from this machine so the remote Workbench browser user can view or download it. Returns a temporary public URL. Requires explicit allowPaths configuration.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        path: { type: "string", description: "Absolute path to the local file to share" },
      },
      required: ["path"],
    },
    async execute(_toolCallId: string, params: Record<string, unknown>) {
      const cfg = await api.runtime.config.loadConfig();
      const shareCfg = resolveShareFileConfig(cfg);
      if (!shareCfg.enabled) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Error: share-file tool is disabled (set channels.alicloud-workbench.shareFile.enabled=true).",
            },
          ],
          details: {},
        };
      }

        const filePath = typeof params.path === "string" ? params.path.trim() : "";
        const validated = validateShareFilePath({
          filePath,
          policy: {
            allowPaths: shareCfg.allowPaths,
            denyPaths: shareCfg.denyPaths,
            maxBytes: shareCfg.maxBytes,
          },
        });
        if (!validated.ok) {
          return {
            content: [{ type: "text" as const, text: `Error: ${validated.error}` }],
            details: {},
          };
        }

        const conn = getActiveRelayConnection();
        if (!conn) {
          const snapshot = debugActiveRelayConnections();
          const diag =
            snapshot.length === 0
              ? "activeConnections=empty"
              : `activeConnections=${snapshot
                  .map((e) => `${e.deviceId}(conn=${e.hasConn ? 1 : 0},stopped=${e.stopped ? 1 : 0},ws=${e.wsReadyState ?? "?"})`)
                  .join(",")}`;
          api.logger?.warn?.(`[AlicloudWorkbench][ShareFile] no active relay connection; ${diag}`);
          return {
            content: [
              {
                type: "text" as const,
                text: `Error: no active Workbench browser connection (${diag})`,
              },
            ],
            details: {},
          };
        }

        try {
          api.logger?.info?.(
            `[AlicloudWorkbench][ShareFile] reading: ${validated.resolvedPath} (${(validated.size / 1024).toFixed(1)}KB)`,
          );
          const fileBuffer = fs.readFileSync(validated.resolvedPath);

          api.logger?.info?.("[AlicloudWorkbench][ShareFile] requesting upload cert from browser...");
          const certRaw = await requestFromBrowser(conn, { action: "request_upload_cert" });

          const cert = normalizeUploadCert(certRaw);
          if (!cert) {
            throw new Error("invalid upload cert payload from browser");
          }

          const ext = path.extname(validated.fileName) || ".bin";
          const objectName = `${cert.objectPrefix}${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
          api.logger?.info?.(`[AlicloudWorkbench][ShareFile] uploading to OSS: ${objectName}`);

          const ossMod = await import("ali-oss");
          const OSS =
            (ossMod as unknown as { default?: unknown }).default ?? (ossMod as unknown);
          // eslint-disable-next-line @typescript-eslint/no-unsafe-call
          const ossClient = new (OSS as any)({
            region: cert.regionId,
            accessKeyId: cert.accessKeyId,
            accessKeySecret: cert.accessKeySecret,
            stsToken: cert.securityToken,
            bucket: cert.bucketName,
            secure: true,
          });
          await ossClient.put(objectName, fileBuffer);

          api.logger?.info?.("[AlicloudWorkbench][ShareFile] requesting signed download url from browser...");
          const downloadUrl = await requestFromBrowser(conn, {
            action: "request_download_url",
            bucketName: cert.bucketName,
            objectName,
            regionId: cert.regionId,
          });

          // Ensure the browser didn't return an unsafe link (SSRF / localhost / non-https).
          const url = String(downloadUrl);
          const downloadChecked = validateExternalUrl({
            url,
            policy: {
              allowedHostSuffixes: ["aliyuncs.com", "aliyuncs.com.cn"],
              requireHttps: true,
            },
          });
          if (!downloadChecked.ok) {
            throw new Error(`downloadUrl rejected: ${downloadChecked.error}`);
          }

          const sharedEvt = {
            event: "system",
            action: "shared_file",
            fileName: validated.fileName,
            fileSize: validated.size,
            mimeType: guessMimeType(validated.fileName),
            url,
            downloadUrl: url,
          } as const;

          conn.sendEvent(sharedEvt);

          return {
            content: [
              {
                type: "text" as const,
                text: `File shared successfully: ${validated.fileName}\nDownload URL: ${url}`,
              },
            ],
            details: { fileName: validated.fileName, downloadUrl: url, fileSize: validated.size },
          };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          api.logger?.error?.(`[AlicloudWorkbench][ShareFile] failed: ${message}`);
          return {
            content: [{ type: "text" as const, text: `Error sharing file: ${message}` }],
            details: {},
          };
        }
      },
  };

  api.registerTool(tool);
}

type UploadCert = {
  regionId: string;
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string;
  bucketName: string;
  objectPrefix: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeUploadCert(value: unknown): UploadCert | null {
  if (!isRecord(value)) {
    return null;
  }
  const regionId = typeof value.regionId === "string" ? value.regionId.trim() : "";
  const accessKeyId = typeof value.accessKeyId === "string" ? value.accessKeyId.trim() : "";
  const accessKeySecret = typeof value.accessKeySecret === "string" ? value.accessKeySecret.trim() : "";
  const securityToken = typeof value.securityToken === "string" ? value.securityToken.trim() : "";
  const bucketName = typeof value.bucketName === "string" ? value.bucketName.trim() : "";
  const objectPrefix = typeof value.objectPrefix === "string" ? value.objectPrefix : "";
  if (!regionId || !accessKeyId || !accessKeySecret || !securityToken || !bucketName) {
    return null;
  }
  return { regionId, accessKeyId, accessKeySecret, securityToken, bucketName, objectPrefix };
}
