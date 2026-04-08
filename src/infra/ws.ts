export type WsReadyState = 0 | 1 | 2 | 3;

export type WsClient = {
  readyState: WsReadyState | number;
  // `ws` (Node) supports `send(data, cb)`. Keep this signature optional so other runtimes can ignore it.
  send: (data: string, cb?: (err?: unknown) => void) => void;
  close: (code?: number, reason?: string) => void;
  on: (
    event: "open" | "message" | "close" | "error" | "pong" | "ping",
    cb: (...args: any[]) => void,
  ) => void;
  /**
   * Optional websocket-level ping supported by Node ws clients.
   * Used only for observability ("did server respond to transport keepalive").
   */
  ping?: (...args: any[]) => void;
};

export type TimeoutHandle = ReturnType<typeof setTimeout>;
export type IntervalHandle = ReturnType<typeof setInterval>;
