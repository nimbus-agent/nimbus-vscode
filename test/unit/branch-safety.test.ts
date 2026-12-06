import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { safeExternalUrl, safeRepoPath } from "../../src/branch/safety.js";

describe("safeExternalUrl", () => {
  it("refuses a non-http url", () => {
    for (const bad of [
      "file:///etc/passwd",
      "command:nimbus.x",
      "vscode://x",
      "javascript:alert(1)",
      "/tmp/x",
      "",
      null,
      undefined,
    ]) {
      expect(safeExternalUrl(bad)).toBeUndefined();
    }
  });

  it("passes an http(s) url", () => {
    expect(safeExternalUrl("https://github.com/a/b/pull/1")).toBe("https://github.com/a/b/pull/1");
    expect(safeExternalUrl("http://example.com/x")).toBe("http://example.com/x");
  });

  it("returns the parsed, normalised href rather than the raw input", () => {
    expect(safeExternalUrl("  https://GitHub.com/a/b/pull/1  ")).toBe(
      "https://github.com/a/b/pull/1",
    );
    expect(safeExternalUrl("https://example.com")).toBe("https://example.com/");
    expect(safeExternalUrl("https://example.com/a b")).toBe("https://example.com/a%20b");
  });
});

describe("safeRepoPath", () => {
  const BS = String.fromCharCode(92);
  const root = join(process.cwd(), "some-repo");

  it("refuses a path outside the repo", () => {
    for (const bad of [
      "../../.ssh/id_rsa",
      "/etc/passwd",
      `C:${BS}x`,
      "C:/x",
      `${BS}${BS}server${BS}x`,
      `a${BS}..${BS}..${BS}b`,
      `a${BS}..${BS}..${BS}b`,
      "a/../b",
      "",
      null,
    ]) {
      expect(safeRepoPath(root, bad)).toBeUndefined();
    }
  });

  it("joins a path inside the repo", () => {
    expect(safeRepoPath(root, "src/a.ts")).toBe(join(root, "src/a.ts"));
  });
});
