import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { describe, expect, it } from "vitest";

import { validateShareFilePath } from "./share-file.policy.js";

describe("validateShareFilePath", () => {
  it("requires absolute path", () => {
    const res = validateShareFilePath({
      filePath: "relative.txt",
      policy: { allowPaths: ["/tmp"], denyPaths: [], maxBytes: 10 },
    });
    expect(res.ok).toBe(false);
  });

  it("requires allowPaths to be configured", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aw-share-"));
    const fp = path.join(dir, "a.txt");
    fs.writeFileSync(fp, "hi");
    const res = validateShareFilePath({
      filePath: fp,
      policy: { allowPaths: [], denyPaths: [], maxBytes: 10_000 },
    });
    expect(res.ok).toBe(false);
  });

  it("allows files under allowPaths and blocks denyPaths", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aw-share-"));
    const allow = path.join(root, "allow");
    const deny = path.join(root, "deny");
    fs.mkdirSync(allow, { recursive: true });
    fs.mkdirSync(deny, { recursive: true });
    const okFile = path.join(allow, "ok.txt");
    const badFile = path.join(deny, "bad.txt");
    fs.writeFileSync(okFile, "ok");
    fs.writeFileSync(badFile, "no");

    const okRes = validateShareFilePath({
      filePath: okFile,
      policy: { allowPaths: [allow], denyPaths: [deny], maxBytes: 10_000 },
    });
    expect(okRes.ok).toBe(true);

    const badRes = validateShareFilePath({
      filePath: badFile,
      policy: { allowPaths: [root], denyPaths: [deny], maxBytes: 10_000 },
    });
    expect(badRes.ok).toBe(false);
  });
});

