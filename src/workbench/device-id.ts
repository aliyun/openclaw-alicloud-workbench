import { createHash } from "crypto";

export function deriveDeviceId(appId: string): string {
  const hash = createHash("sha256").update(appId).digest("hex");
  return `dev-${hash.slice(0, 24)}`;
}

export function parseTimestamp(value: string | null | undefined): number {
  if (!value) {
    return 0;
  }
  const d = new Date(value);
  if (!Number.isNaN(d.getTime())) {
    return d.getTime();
  }
  const n = Number(value);
  if (!Number.isNaN(n)) {
    return n;
  }
  return 0;
}

