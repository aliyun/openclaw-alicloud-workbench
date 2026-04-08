import { describe, expect, it } from "vitest";

import { applyTokenRefresh, computeTokenRefreshDelayMs } from "./token-refresh.js";

describe("token refresh helpers", () => {
  it("computes a minimum delay of 10s", () => {
    const delay = computeTokenRefreshDelayMs({
      tokenExpiresAtMs: 1_000_000,
      refreshBeforeMs: 900_000,
      nowMs: 200_000,
    });
    expect(delay).toBe(10_000);
  });

  it("computes normal refresh delay", () => {
    const now = 1_000_000;
    const expires = now + 600_000;
    const delay = computeTokenRefreshDelayMs({
      tokenExpiresAtMs: expires,
      refreshBeforeMs: 300_000,
      nowMs: now,
    });
    expect(delay).toBe(300_000);
  });

  it("applies token refresh to connection", () => {
    const conn: { tokenId: string; token: string; tokenExpiresAt: number } = {
      tokenId: "t1",
      token: "old",
      tokenExpiresAt: 0,
    };
    applyTokenRefresh(conn, { tokenId: "t2", token: "new", expiresAt: "1700000000000" });
    expect(conn.tokenId).toBe("t2");
    expect(conn.token).toBe("new");
    expect(conn.tokenExpiresAt).toBe(1700000000000);
  });
});
