import { describe, expect, test } from "vitest";

import { activeFileIn } from "../../src/audit/active-file.js";

const doc = (fileName: string, scheme = "file") => ({ fileName, uri: { scheme } });

describe("activeFileIn", () => {
  test("a file inside folder 0 gives a forward-slash relative path, the absolute path and the basename", () => {
    expect(activeFileIn("/home/dev/proj", doc("/home/dev/proj/src/a.ts"), false)).toEqual({
      relative: "src/a.ts",
      absolute: "/home/dev/proj/src/a.ts",
      basename: "a.ts",
    });
  });

  test("Windows separators become forward slashes in the relative path; absolute is kept as given", () => {
    expect(activeFileIn("C:\\repo", doc("C:\\repo\\src\\a.ts"), true)).toEqual({
      relative: "src/a.ts",
      absolute: "C:\\repo\\src\\a.ts",
      basename: "a.ts",
    });
  });

  test("a trailing separator on the root is tolerated", () => {
    expect(activeFileIn("/home/dev/proj/", doc("/home/dev/proj/a.ts"), false)?.relative).toBe(
      "a.ts",
    );
  });

  test("containment is case-insensitive only when asked", () => {
    expect(activeFileIn("C:\\Repo", doc("c:\\repo\\a.ts"), true)?.relative).toBe("a.ts");
    expect(activeFileIn("/Repo", doc("/repo/a.ts"), false)).toBeUndefined();
  });

  test.each([
    ["no workspace folder", undefined, doc("/home/dev/proj/a.ts")],
    ["a non-file scheme", "/home/dev/proj", doc("/home/dev/proj/a.ts", "untitled")],
    ["a file outside the folder", "/home/dev/proj", doc("/home/dev/other/a.ts")],
    ["a prefix sibling", "/home/dev/proj", doc("/home/dev/project/a.ts")],
    ["the folder itself", "/home/dev/proj", doc("/home/dev/proj")],
    ["an empty relative path", "/home/dev/proj", doc("/home/dev/proj/")],
    ["a path climbing out", "/home/dev/proj", doc("/home/dev/proj/../other/a.ts")],
  ])("%s gives nothing", (_label, root, d) => {
    expect(activeFileIn(root, d, false)).toBeUndefined();
  });
});
