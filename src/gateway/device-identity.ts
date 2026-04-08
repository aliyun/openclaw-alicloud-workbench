import { createPrivateKey, createPublicKey, sign } from "crypto";

export type DeviceIdentity = {
  deviceId: string;
  publicKeyPem: string;
  privateKeyPem: string;
};

// Ed25519 SPKI prefix (DER encoding overhead before the 32-byte raw public key)
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/g, "");
}

function derivePublicKeyRaw(publicKeyPem: string): Buffer {
  const spki = createPublicKey(publicKeyPem).export({ type: "spki", format: "der" });
  if (
    spki.length > ED25519_SPKI_PREFIX.length &&
    spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    return spki.subarray(ED25519_SPKI_PREFIX.length);
  }
  return spki;
}

export function publicKeyRawBase64Url(publicKeyPem: string): string {
  return base64UrlEncode(derivePublicKeyRaw(publicKeyPem));
}

export function buildDeviceAuthPayload(params: {
  deviceId: string;
  clientId: string;
  clientMode: string;
  role: string;
  scopes: string[];
  signedAtMs: number;
  token: string | null;
  nonce: string;
}): string {
  const scopes = params.scopes.join(",");
  const token = params.token ?? "";
  return [
    "v2",
    params.deviceId,
    params.clientId,
    params.clientMode,
    params.role,
    scopes,
    String(params.signedAtMs),
    token,
    params.nonce,
  ].join("|");
}

export function signDevicePayload(privateKeyPem: string, payload: string): string {
  const key = createPrivateKey(privateKeyPem);
  return base64UrlEncode(sign(null, Buffer.from(payload, "utf8"), key));
}

export function loadDeviceIdentity(log?: { info?: (msg: string) => void }): DeviceIdentity | null {
  try {
    const homeDir = process.env.HOME || process.env.USERPROFILE || "";
    const identityPath = awaitImportPathJoin(homeDir, ".openclaw", "identity", "device.json");
    const raw = awaitImportReadFile(identityPath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<DeviceIdentity>;
    if (parsed.deviceId && parsed.publicKeyPem && parsed.privateKeyPem) {
      log?.info?.("[AlicloudWorkbench][GW] loaded device identity");
      return {
        deviceId: parsed.deviceId,
        publicKeyPem: parsed.publicKeyPem,
        privateKeyPem: parsed.privateKeyPem,
      };
    }
  } catch {
    // ignore (identity not available)
  }
  return null;
}

// Avoid importing fs/path at module load time (startup perf).
function awaitImportPathJoin(...parts: string[]) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const path = require("path") as typeof import("path");
  return path.join(...parts);
}

function awaitImportReadFile(path: string, encoding: BufferEncoding) {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require("fs") as typeof import("fs");
  return fs.readFileSync(path, encoding);
}

