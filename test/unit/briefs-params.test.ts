import { describe, expect, test } from "vitest";

import {
  fileParams,
  isGlossaryTerm,
  janitorParams,
  preflightParams,
  rootFor,
  sameFile,
  toOneBased,
  toRelativeRef,
  validateEpicRef,
  whyParams,
} from "../../src/briefs/params.js";

describe("toRelativeRef", () => {
  const roots = ["/home/dev/proj"];

  test("strips a matching workspace root", () => {
    expect(toRelativeRef("/home/dev/proj/src/auth/session.ts", roots)).toBe("src/auth/session.ts");
  });

  test("normalises Windows separators so the Gateway sees one shape", () => {
    expect(toRelativeRef("C:\\work\\proj\\src\\a.ts", ["C:\\work\\proj"])).toBe("src/a.ts");
  });

  test("falls back to the basename when no root matches — never an absolute path", () => {
    expect(toRelativeRef("/etc/hosts", roots)).toBe("hosts");
    expect(toRelativeRef("C:\\Users\\dev\\notes.md", roots)).toBe("notes.md");
  });

  test("picks the longest matching root, so a nested folder wins", () => {
    expect(
      toRelativeRef("/home/dev/proj/pkg/src/a.ts", ["/home/dev/proj", "/home/dev/proj/pkg"]),
    ).toBe("src/a.ts");
  });

  test("never returns a leading separator", () => {
    expect(toRelativeRef("/home/dev/proj/a.ts", roots).startsWith("/")).toBe(false);
  });

  test("an empty root list still yields a basename", () => {
    expect(toRelativeRef("/home/dev/proj/src/a.ts", [])).toBe("a.ts");
  });

  test("matches a root whose drive-letter case differs, as Windows reports it", () => {
    expect(toRelativeRef("c:\\work\\proj\\src\\a.ts", ["C:\\work\\proj"])).toBe("src/a.ts");
    expect(toRelativeRef("C:\\Work\\Proj\\src\\a.ts", ["c:\\work\\proj"])).toBe("src/a.ts");
  });

  test("preserves the real casing of the part it returns", () => {
    expect(toRelativeRef("c:\\work\\proj\\src\\MyFile.ts", ["C:\\work\\proj"])).toBe(
      "src/MyFile.ts",
    );
  });
});

test("rootFor returns the containing root in its original casing", () => {
  expect(rootFor("c:/proj/src/a.ts", ["C:/Proj"])).toBe("C:/Proj");
});

test("rootFor prefers the innermost of nested roots", () => {
  expect(rootFor("/a/b/c/x.ts", ["/a", "/a/b"])).toBe("/a/b");
});

test("rootFor returns undefined when no root contains the file", () => {
  expect(rootFor("/elsewhere/x.ts", ["/a"])).toBeUndefined();
});

test("rootFor does not cross-match differently-cased POSIX roots (case-sensitive filesystem)", () => {
  // "/work/Proj" and "/work/proj" are different directories on a
  // case-sensitive filesystem — a file under one must never match the
  // other's workspace root (that would misdirect toRelativeRef/memoryFolder
  // to the wrong project's namespace).
  expect(rootFor("/work/proj/src/a.ts", ["/work/Proj"])).toBeUndefined();
  expect(rootFor("/work/Proj/src/a.ts", ["/work/proj"])).toBeUndefined();
  expect(rootFor("/work/proj/src/a.ts", ["/work/proj"])).toBe("/work/proj");
});

describe("params", () => {
  test("whyParams converts VS Code's 0-based line to 1-based", () => {
    expect(whyParams({ ref: "src/a.ts", line: 41 })).toEqual({ ref: "src/a.ts", line: 42 });
  });

  test("the first line of a file is line 1, never line 0", () => {
    expect(whyParams({ ref: "src/a.ts", line: 0 }).line).toBe(1);
  });

  test("toOneBased is the single conversion point", () => {
    expect(toOneBased(0)).toBe(1);
    expect(toOneBased(41)).toBe(42);
  });

  test("fileParams carries the file only", () => {
    expect(fileParams({ ref: "src/a.ts", line: 42 })).toEqual({ file: "src/a.ts" });
  });

  test("janitorParams omits idleDays entirely when it was not supplied", () => {
    expect(janitorParams({ resourceRef: "svc/legacy" })).toEqual({ resourceRef: "svc/legacy" });
    expect("idleDays" in janitorParams({ resourceRef: "svc/legacy" })).toBe(false);
  });

  test("janitorParams passes idleDays through when supplied", () => {
    expect(janitorParams({ resourceRef: "svc/legacy", idleDays: 30 })).toEqual({
      resourceRef: "svc/legacy",
      idleDays: 30,
    });
  });

  test("janitorParams leaves a non-file resource ref untouched", () => {
    expect(janitorParams({ resourceRef: "svc/legacy" }).resourceRef).toBe("svc/legacy");
  });

  test("preflightParams carries the ref and namespace verbatim", () => {
    expect(preflightParams({ ref: "release-1.4", namespace: "billing" })).toEqual({
      ref: "release-1.4",
      namespace: "billing",
    });
  });
});
// UNC shares are the OTHER case-insensitive shape, alongside a drive letter.
// A file opened as //nas/Share/... and a workspace folder recorded as
// //NAS/share/... are the same directory, and treating them as different roots
// sends the whole absolute path to the Gateway instead of a relative ref.
describe("UNC roots", () => {
  test("rootFor matches a UNC root case-insensitively, in its original casing", () => {
    expect(rootFor("//nas/share/proj/src/a.ts", ["//NAS/Share/proj"])).toBe("//NAS/Share/proj");
  });

  test("toRelativeRef relativises against a UNC root", () => {
    expect(toRelativeRef("\\\\nas\\Share\\proj\\src\\a.ts", ["//NAS/share/proj"])).toBe("src/a.ts");
  });

  test("a different share is not a match", () => {
    expect(rootFor("//nas/other/proj/a.ts", ["//nas/share/proj"])).toBeUndefined();
  });
});

// A workspace folder can arrive with a trailing separator. Without normalising
// it the prefix test would look for "/a/b//", match nothing, and every file in
// that folder would fall back to its bare basename.
describe("a root with a trailing separator", () => {
  test("still contains its files", () => {
    expect(rootFor("/a/b/x.ts", ["/a/b/"])).toBe("/a/b/");
    expect(toRelativeRef("/a/b/src/x.ts", ["/a/b/"])).toBe("src/x.ts");
  });

  test("is still a boundary — a sibling folder sharing the prefix does not match", () => {
    expect(rootFor("/a/bc/x.ts", ["/a/b/"])).toBeUndefined();
  });
});

describe("sameFile", () => {
  test("treats drive-letter and UNC paths case-insensitively, and slash styles alike", () => {
    expect(sameFile("C:\\r\\a.ts", "c:\\r\\a.ts")).toBe(true);
    expect(sameFile("c:/r/a.ts", "C:\\r\\a.ts")).toBe(true);
    expect(sameFile("//NAS/Share/a.ts", "//nas/share/a.ts")).toBe(true);
  });

  test("keeps POSIX paths case-sensitive", () => {
    expect(sameFile("/r/A.ts", "/r/a.ts")).toBe(false);
    expect(sameFile("/r/a.ts", "/r/a.ts")).toBe(true);
  });
});

describe("isGlossaryTerm", () => {
  test("takes 1 to 64 single-line characters with no control characters", () => {
    expect(isGlossaryTerm("idempotency key")).toBe(true);
    expect(isGlossaryTerm("x".repeat(64))).toBe(true);
    expect(isGlossaryTerm("")).toBe(false);
    expect(isGlossaryTerm("x".repeat(65))).toBe(false);
    expect(isGlossaryTerm("a\nb")).toBe(false);
    expect(isGlossaryTerm("a\u0007b")).toBe(false);
  });
});

describe("validateEpicRef", () => {
  test("trims and accepts", () => {
    expect(validateEpicRef("  PROJ-1 ")).toEqual({ ok: true, epicRef: "PROJ-1" });
  });
  test.each(["", "   ", "x".repeat(1025), "a\nb", "a\u0007"])("rejects %j", (raw) => {
    expect(validateEpicRef(raw).ok).toBe(false);
  });
  test("accepts 1,024 characters", () => {
    expect(validateEpicRef("x".repeat(1024)).ok).toBe(true);
  });
});
