import { describe, expect, test } from "vitest";
import { checkDropUri, DROP_MAX, describeSkips, parseDroppedUris } from "../../src/chat/drop.js";

describe("parseDroppedUris", () => {
  test("keeps file: lines, drops comments, blanks and other schemes", () => {
    expect(parseDroppedUris("file:///a/x.ts\r\n# c\r\n\r\nhttps://e.com\nFILE:///b/y.ts")).toEqual([
      "file:///a/x.ts",
      "FILE:///b/y.ts",
    ]);
  });

  test("caps at DROP_MAX", () => {
    const list = Array.from({ length: 25 }, (_, i) => `file:///a/${i}.ts`).join("\n");
    expect(parseDroppedUris(list)).toHaveLength(DROP_MAX);
  });
});

describe("checkDropUri", () => {
  const file = (fsPath: string, authority = "", scheme = "file") => ({
    scheme,
    authority,
    fsPath,
  });
  test.each([
    [file("/w/a.ts", "", "https"), "/w", "not-file"],
    [file("/w/a.ts", "host"), "/w", "remote"],
    [file("/w/a.ts"), undefined, "no-folder"],
    [file("/other/a.ts"), "/w", "outside"],
    [file("/w/../x.ts"), "/w", "outside"],
    [file("/workspace/a.ts"), "/w", "outside"],
    [file("c:\\W\\..\\x.ts"), "C:\\w", "outside"],
  ])("%j with root %s -> %s", (uri, root, reason) => {
    expect(checkDropUri(uri, root)).toEqual({ ok: false, reason });
  });

  test("inside paths are ok", () => {
    expect(checkDropUri(file("/w/src/a.ts"), "/w")).toEqual({ ok: true });
    expect(checkDropUri(file("c:\\W\\src\\a.ts"), "C:\\w")).toEqual({ ok: true });
  });
});

describe("describeSkips", () => {
  test("none -> undefined", () => {
    expect(describeSkips([])).toBeUndefined();
  });
  test("plural with breakdown", () => {
    const s = describeSkips(["folder", "outside"]);
    expect(s).toContain("2 dropped items");
    expect(s).toContain("1 folder");
    expect(s).toContain("1 outside the workspace");
  });
  test("single", () => {
    expect(describeSkips(["secret"])).toContain("1 dropped item was not attached");
  });
});
