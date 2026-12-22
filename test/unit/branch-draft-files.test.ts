import { describe, expect, test, vi } from "vitest";
import { countDiffLines, draftPaths, draftSize } from "../../src/branch/draft-files.js";

const file = (path: string, originalPath?: string) => ({
  path,
  status: "5",
  ...(originalPath === undefined ? {} : { originalPath }),
});

describe("draftPaths", () => {
  test("a rename sends both of its paths, and no path twice", () => {
    expect(draftPaths([file("b.ts", "a.ts"), file("a.ts")])).toEqual(["a.ts", "b.ts"]);
  });

  test("300 paths are sent; one more, old paths counted, is refused rather than cut", () => {
    const many = Array.from({ length: 300 }, (_, i) => file(`f${i}.ts`));
    expect(draftPaths(many)).toHaveLength(300);
    expect(draftPaths([...many.slice(0, 299), file("new.ts", "old.ts")])).toBeUndefined();
  });

  test("so is a list of too many characters", () => {
    expect(draftPaths([file("a".repeat(131_072))])).toHaveLength(1);
    expect(draftPaths([file("a".repeat(131_073))])).toBeUndefined();
  });
});

describe("countDiffLines", () => {
  test("counts inside hunks only, a line that itself begins with ++ or -- included", () => {
    const diff =
      "--- a/x\n+++ b/x\n@@ -1,2 +1,3 @@\n same\n-- old\n+++i;\n+two\n@@ -9 +10 @@\n-z\n";
    expect(countDiffLines(diff)).toEqual({ additions: 2, deletions: 2 });
  });

  test("a binary file has no lines", () => {
    expect(countDiffLines("Binary files a/x and b/x differ\n")).toEqual({
      additions: 0,
      deletions: 0,
    });
  });
});

describe("draftSize", () => {
  test("adds up every file, at most four diffs at once", async () => {
    let now = 0;
    let most = 0;
    const rangeFileDiff = vi.fn(async () => {
      most = Math.max(most, ++now);
      await Promise.resolve();
      now--;
      return "@@ -1 +1 @@\n+a\n-b\n";
    });
    const files = Array.from({ length: 10 }, (_, i) => file(`f${i}`));
    expect(await draftSize({ rangeFileDiff }, "mb", files)).toEqual({
      additions: 10,
      deletions: 10,
    });
    expect(most).toBe(4);
  });

  test("a rename, or more than 50 files, is not measured", async () => {
    const rangeFileDiff = vi.fn(async () => "");
    expect(await draftSize({ rangeFileDiff }, "mb", [file("b", "a")])).toBeUndefined();
    const many = Array.from({ length: 51 }, (_, i) => file(`f${i}`));
    expect(await draftSize({ rangeFileDiff }, "mb", many)).toBeUndefined();
    expect(rangeFileDiff).not.toHaveBeenCalled();
  });
});
