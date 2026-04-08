import { describe, expect, it } from "vitest";

import { isNewSessionCommand } from "./control-commands.js";

describe("relay control commands", () => {
  it("detects new session commands", () => {
    expect(isNewSessionCommand("/new")).toBe(true);
    expect(isNewSessionCommand("新会话")).toBe(true);
    expect(isNewSessionCommand(" /reset ")).toBe(true);
    expect(isNewSessionCommand("hello")).toBe(false);
  });
});

