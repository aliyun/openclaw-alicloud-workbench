import { describe, expect, it, vi } from "vitest";

import { downloadAttachmentsToTemp } from "./attachments.js";

describe("downloadAttachmentsToTemp", () => {
  it("blocks disallowed host suffixes (ossUrl)", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("should not fetch");
    });
    vi.stubGlobal("fetch", fetchSpy as any);

    const result = await downloadAttachmentsToTemp({
      attachments: [{ mimeType: "image/png", ossUrl: "https://evil.example.com/a.png" }],
      timeoutMs: 1000,
      maxBytes: 1024,
      allowedHostSuffixes: ["aliyuncs.com"],
      log: {},
    });

    expect(result).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks localhost even if suffix matches", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("should not fetch");
    });
    vi.stubGlobal("fetch", fetchSpy as any);

    const result = await downloadAttachmentsToTemp({
      attachments: [{ mimeType: "image/png", ossUrl: "https://localhost/ok.png" }],
      timeoutMs: 1000,
      maxBytes: 1024,
      allowedHostSuffixes: ["localhost"],
      log: {},
    });

    expect(result).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks oversized base64 attachments", async () => {
    const result = await downloadAttachmentsToTemp({
      attachments: [{ mimeType: "image/png", content: Buffer.from("x".repeat(10_000)).toString("base64") }],
      timeoutMs: 1000,
      maxBytes: 100,
      allowedHostSuffixes: [],
      log: {},
    });
    expect(result).toEqual([]);
  });
});
