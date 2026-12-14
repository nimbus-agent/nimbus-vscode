import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resolveFindingFile } from "../../src/security/open-finding.js";

const code = (repoRoot: string, file: string, startLine = 1) =>
  ({ kind: "code", repoRoot, file, startLine }) as const;

describe("resolveFindingFile", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "nimbus-open-")));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, ".env"), "TOKEN=x\n");
  const identity = async (p: string): Promise<string | undefined> => p;

  it("refuses traversal and absolute paths without touching the filesystem", async () => {
    let calls = 0;
    const rp = async (p: string): Promise<string | undefined> => {
      calls++;
      return p;
    };
    expect(await resolveFindingFile(code(root, "../../etc/passwd"), [root], rp)).toBeUndefined();
    expect(await resolveFindingFile(code(root, "/etc/passwd"), [root], rp)).toBeUndefined();
    expect(calls).toBe(0);
  });

  it("opens a secret-named file inside the folder, at the zero-based line", async () => {
    const r = await resolveFindingFile(code(root, ".env", 12), [root], identity);
    expect(r).toEqual({ target: join(root, ".env"), line: 11 });
  });

  it("refuses a path whose realpath lands outside every folder", async () => {
    const rp = async (p: string): Promise<string | undefined> =>
      p === root ? root : join(tmpdir(), "elsewhere", "x");
    expect(await resolveFindingFile(code(root, "src/a.ts"), [root], rp)).toBeUndefined();
  });

  it("refuses when the folder is not the finding's repository", async () => {
    const other = join(root, "src");
    expect(await resolveFindingFile(code(root, ".env"), [other], identity)).toBeUndefined();
  });
});
