import { describe, expect, it } from "vitest";
import { isFileDirty } from "../../src/branch/dirty.js";
import type { TextDocumentLike } from "../../src/vscode-shim.js";

const WIN = process.platform === "win32";
const ROOT = WIN ? "C:\\repo" : "/repo";
const abs = (p: string): string => (WIN ? `${ROOT}\\${p.replaceAll("/", "\\")}` : `${ROOT}/${p}`);

const doc = (fsPath: string, isDirty: boolean, scheme = "file"): TextDocumentLike => ({
  getText: () => "",
  isDirty,
  uri: { fsPath, scheme },
});

describe("isFileDirty", () => {
  it("is true for a dirty file document at the path", () => {
    expect(isFileDirty([doc(abs("src/a.ts"), true)], ROOT, "src/a.ts")).toBe(true);
  });

  it("is false for a clean one, or none", () => {
    expect(isFileDirty([doc(abs("src/a.ts"), false)], ROOT, "src/a.ts")).toBe(false);
    expect(isFileDirty([], ROOT, "src/a.ts")).toBe(false);
  });

  it("ignores a dirty virtual document at the same fsPath", () => {
    expect(isFileDirty([doc(abs("src/a.ts"), true, "git")], ROOT, "src/a.ts")).toBe(false);
  });

  it.runIf(WIN)("matches a path differing only in case or separator on Windows", () => {
    expect(isFileDirty([doc("c:\\REPO\\SRC\\A.ts", true)], ROOT, "src/a.ts")).toBe(true);
  });

  it("refuses a path that leaves the repository", () => {
    const outside = WIN ? "C:\\etc\\passwd" : "/etc/passwd";
    expect(isFileDirty([doc(outside, true)], ROOT, "../etc/passwd")).toBe(false);
  });
});
