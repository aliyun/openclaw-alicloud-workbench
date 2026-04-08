import { describe, expect, it } from "vitest";

import { extractDeltaText, isSessionKeyMatch, truncateToolData } from "./session.js";

describe("session helpers", () => {
  it("matches session keys loosely", () => {
    expect(isSessionKeyMatch("agent:main:session:x:1", "agent:main:session:x:1")).toBe(true);
    expect(isSessionKeyMatch("agent:main:session:x:1", "session:x:1")).toBe(true);
    expect(isSessionKeyMatch("session:x:1", "agent:main:session:x:1")).toBe(true);
    expect(isSessionKeyMatch("agent:main:session:x:1", "session:y:1")).toBe(false);
  });

  it("extracts delta text from gateway payload shapes", () => {
    expect(extractDeltaText("hi")).toBe("hi");
    expect(extractDeltaText({ content: "yo" })).toBe("yo");
    expect(extractDeltaText({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] })).toBe("ab");
  });

  it("truncates large tool payloads", () => {
    const data = { a: "x".repeat(100_000) };
    const out = truncateToolData(data, { maxBytes: 1000 });
    expect(out).toMatchObject({ _truncated: true });
  });
});
