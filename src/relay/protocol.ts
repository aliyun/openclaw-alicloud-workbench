export type RelayMessage = {
  type: "DATA" | "HEARTBEAT" | "CONTROL" | "BINARY";
  payload?: string;
  heartbeat?: {
    rttMs?: number;
    cpuUsage?: number;
    bandwidthMbps?: number;
  };
};

export type RelayAttachment = {
  mimeType: string;
  fileName?: string;
  content?: string; // base64 (legacy)
  ossUrl?: string; // url uploaded by browser
};

// Inbound actions are defined as a discriminated union in `src/relay/inbound-actions.ts`.

export function makeDataMessage(payload: string): string {
  return JSON.stringify({ type: "DATA", payload });
}

export function makeHeartbeatMessage(): string {
  return JSON.stringify({
    type: "HEARTBEAT",
    heartbeat: { rttMs: 0, cpuUsage: 0, bandwidthMbps: 0 },
  });
}
