export type RelayGatewayReconnectedEvent = {
  event: "system";
  action: "gateway_reconnected";
};

export type RelayGatewayDisconnectedEvent = {
  event: "system";
  action: "gateway_disconnected";
};

export type RelayAssistantIdentityEvent = {
  event: "system";
  action: "assistant_identity";
  /** Human-friendly assistant display name (e.g. "贾维斯"). */
  name: string;
  /**
   * Optional assistant avatar string as returned by OpenClaw gateway.
   * Could be a 1-4 char monogram, emoji, or URL/data-uri/path depending on policy.
   */
  avatar?: string | null;
  /** Resolved agent id (usually "main"). */
  agentId?: string | null;
};

export type RelaySessionResetEvent = {
  event: "system";
  action: "session_reset";
  sessionKey: string;
};

export type RelaySessionSwitchedEvent = {
  event: "system";
  action: "session_switched";
  sessionKey: string;
};

export type RelayHistoryLoadedEvent = {
  event: "system";
  action: "history_loaded";
  sessionKey: string;
  data: unknown;
};

export type RelaySessionsListedEvent = {
  event: "system";
  action: "sessions_listed";
  data: unknown;
};

export type RelaySharedFileEvent = {
  event: "system";
  action: "shared_file";
  fileName: string;
  fileSize: number;
  mimeType: string;
  /** Back-compat: current Workbench UI expects `url` for preview. */
  url: string;
  /** Optional alias; keep for readability in newer clients. */
  downloadUrl?: string;
};

export type RelayRequestUploadCertEvent = {
  event: "system";
  action: "request_upload_cert";
  requestId: string;
};

export type RelayRequestDownloadUrlEvent = {
  event: "system";
  action: "request_download_url";
  requestId: string;
  bucketName: string;
  objectName: string;
  regionId?: string;
};

export type RelayFilesSearchResultEvent = {
  event: "system";
  action: "files.search_result";
  requestId: string;
  items: Array<{
    path: string;
    kind: "file";
  }>;
  truncated?: boolean;
  error?: string;
};

export type RelayFilesListDirResultEvent = {
  event: "system";
  action: "files.list_dir_result";
  requestId: string;
  dir?: string;
  items: Array<{
    path: string;
    kind: "file" | "dir";
  }>;
  truncated?: boolean;
  error?: string;
};

export type RelayStatusSummaryResultEvent = {
  event: "system";
  action: "status.summary_result";
  requestId: string;
  sessionKey: string;
  model?: string | null;
  context?: string | null;
  runtimeVersion?: string | null;
  error?: string;
};

export type RelaySystemEvent =
  | RelayGatewayReconnectedEvent
  | RelayGatewayDisconnectedEvent
  | RelayAssistantIdentityEvent
  | RelaySessionResetEvent
  | RelaySessionSwitchedEvent
  | RelayHistoryLoadedEvent
  | RelaySessionsListedEvent
  | RelaySharedFileEvent
  | RelayRequestUploadCertEvent
  | RelayRequestDownloadUrlEvent
  | RelayFilesSearchResultEvent
  | RelayFilesListDirResultEvent
  | RelayStatusSummaryResultEvent;

export type RelayChatEvent = {
  event: "chat";
  state: "delta" | "final" | "aborted" | "error";
  runId?: string;
  sessionKey?: string;
  content?: string;
  stopReason?: string;
  errorMessage?: string;
};

export type RelayAgentEvent = {
  event: "agent";
  stream: "tool" | "lifecycle";
  phase: string;
  runId?: string;
  sessionKey?: string;

  // tool stream fields
  toolCallId?: string;
  toolName?: string;
  toolArgs?: unknown;
  toolResult?: unknown;
  isError?: boolean;
};

export type RelayOutboundEvent = RelaySystemEvent | RelayChatEvent | RelayAgentEvent;
