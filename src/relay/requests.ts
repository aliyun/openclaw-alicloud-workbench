import { randomUUID } from "crypto";
import type { RelayConnection } from "./types.js";
import type { RelayResponseAction } from "./inbound-actions.js";
import type {
  RelayRequestDownloadUrlEvent,
  RelayRequestUploadCertEvent,
} from "./outbound-events.js";

const pendingRelayRequests = new Map<
  string,
  { resolve: (data: unknown) => void; reject: (err: Error) => void }
>();

export function resolvePendingRelayResponse(action: RelayResponseAction) {
  const { requestId, data, error } = action;
  const pending = pendingRelayRequests.get(requestId);
  if (!pending) {
    return;
  }
  pendingRelayRequests.delete(requestId);
  if (error) {
    pending.reject(new Error(String(error)));
  } else {
    pending.resolve(data);
  }
}

export type RelaySystemRequest =
  | { action: "request_upload_cert" }
  | {
      action: "request_download_url";
      bucketName: string;
      objectName: string;
      regionId?: string;
    };

export function requestFromBrowser(
  conn: RelayConnection,
  request: RelaySystemRequest,
): Promise<unknown> {
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRelayRequests.delete(requestId);
      reject(new Error("Browser request timeout (30s)"));
    }, 30000);
    pendingRelayRequests.set(requestId, {
      resolve: (data) => {
        clearTimeout(timeout);
        resolve(data);
      },
      reject: (err) => {
        clearTimeout(timeout);
        reject(err);
      },
    });
    if (request.action === "request_upload_cert") {
      const evt: RelayRequestUploadCertEvent = { event: "system", action: request.action, requestId };
      conn.sendEvent(evt);
      return;
    }
    const evt: RelayRequestDownloadUrlEvent = { event: "system", ...request, requestId };
    conn.sendEvent(evt);
  });
}
