import type { RelayAttachment } from "./protocol.js";

export type RelayChatSendAction = {
  action: "chat.send";
  message: string;
  sessionKey?: string;
  attachments: RelayAttachment[];
};

export type RelayChatAbortAction = {
  action: "chat.abort";
  runId?: string;
  sessionKey?: string;
};

export type RelayChatHistoryAction = {
  action: "chat.history";
  sessionKey?: string;
  limit?: number;
};

export type RelaySessionsListAction = {
  action: "sessions.list";
  limit?: number;
};

export type RelaySessionsResetAction = {
  action: "sessions.reset";
  sessionKey?: string;
};

export type RelaySessionsNewAction = {
  action: "sessions.new";
};

export type RelaySessionsSwitchAction = {
  action: "sessions.switch";
  sessionKey: string;
};

export type RelaySessionsPatchAction = {
  action: "sessions.patch";
  key: string;
  label?: string | null;
};

export type RelayResponseAction = {
  action: "response";
  requestId: string;
  data?: unknown;
  error?: string;
};

export type RelayCommandsRunAction = {
  action: "commands.run";
  /** Built-in command id (e.g. "status", "skills"). */
  command: string;
  sessionKey?: string;
};

export type RelayStatusSummaryAction = {
  /**
   * Fetch a lightweight gateway status summary without emitting a chat message.
   * Intended for UI chrome (e.g. session bar) refreshes.
   */
  action: "status.summary";
  requestId: string;
  sessionKey?: string;
};

export type RelayFilesSearchAction = {
  action: "files.search";
  requestId: string;
  query?: string;
  limit?: number;
  /** Allow hidden files on the target machine (dotfiles). */
  includeHidden?: boolean;
};

export type RelayFilesListDirAction = {
  action: "files.list_dir";
  requestId: string;
  /**
   * Directory absolute path. If omitted, the plugin returns configured allowRoots as directory entries.
   */
  dir?: string;
  limit?: number;
  includeHidden?: boolean;
};

export type RelayUnknownAction = {
  action: "unknown";
  originalAction: string;
  raw: Record<string, unknown>;
};

export type RelayInboundAction =
  | RelayChatSendAction
  | RelayChatAbortAction
  | RelayChatHistoryAction
  | RelaySessionsListAction
  | RelaySessionsNewAction
  | RelaySessionsResetAction
  | RelaySessionsSwitchAction
  | RelaySessionsPatchAction
  | RelayResponseAction
  | RelayCommandsRunAction
  | RelayStatusSummaryAction
  | RelayFilesSearchAction
  | RelayFilesListDirAction
  | RelayUnknownAction;
