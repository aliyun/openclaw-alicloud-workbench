import { describe, expect, it } from "vitest";

import { parseRelayPayloadToAction } from "./relay-parse.js";

describe("parseRelayPayloadToAction", () => {
  it("returns null for plaintext", () => {
    expect(parseRelayPayloadToAction("hello")).toBeNull();
  });

  it("parses structured action JSON", () => {
    const action = parseRelayPayloadToAction(JSON.stringify({ action: "chat.send", message: "hi" }));
    expect(action).toMatchObject({ action: "chat.send", message: "hi", attachments: [] });
  });

  it("converts chat.send '/new' into sessions.new", () => {
    const action = parseRelayPayloadToAction(JSON.stringify({ action: "chat.send", message: "/new" }));
    expect(action).toMatchObject({ action: "sessions.new" });
  });

  it("returns null for malformed JSON", () => {
    expect(parseRelayPayloadToAction("{")).toBeNull();
  });

  it("wraps unknown actions", () => {
    const action = parseRelayPayloadToAction(JSON.stringify({ action: "foo.bar", x: 1 }));
    expect(action).toMatchObject({ action: "unknown", originalAction: "foo.bar" });
  });
});
