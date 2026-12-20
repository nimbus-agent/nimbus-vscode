import { describe, expect, it } from "vitest";
import { shareFileFromArg } from "../../src/share/file-arg.js";

const doc = (fsPath: string, isDirty: boolean, scheme = "file") => ({
  uri: { fsPath, scheme },
  isDirty,
});

describe("shareFileFromArg", () => {
  it("a file: URI argument, dirty when its document is", () => {
    expect(
      shareFileFromArg({ scheme: "file", fsPath: "C:\\w\\s.json" }, undefined, [
        doc("C:\\w\\s.json", true),
      ]),
    ).toEqual({
      path: "C:\\w\\s.json",
      name: "s.json",
      dirty: true,
    });
  });

  it("a non-file argument gives nothing, even with an active editor", () => {
    const editor = { document: { fileName: "/w/a.json", uri: { scheme: "file" } } };
    expect(shareFileFromArg({ scheme: "untitled", fsPath: "x" }, editor, [])).toBeUndefined();
    expect(shareFileFromArg("row", editor, [])).toBeUndefined();
  });

  it("no argument: the active editor's file", () => {
    const editor = { document: { fileName: "/w/a.yaml", uri: { scheme: "file" } } };
    expect(shareFileFromArg(undefined, editor, [doc("/w/a.yaml", false)])).toEqual({
      path: "/w/a.yaml",
      name: "a.yaml",
      dirty: false,
    });
    expect(
      shareFileFromArg(
        undefined,
        { document: { fileName: "Untitled-1", uri: { scheme: "untitled" } } },
        [],
      ),
    ).toBeUndefined();
    expect(shareFileFromArg(undefined, undefined, [])).toBeUndefined();
  });
});
