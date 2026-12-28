import { describe, expect, test } from "vitest";

import {
  createFunctionAttachCommands,
  type FunctionAttachDeps,
  MESSAGES,
} from "../../src/codelens/commands.js";
import type { FunctionCandidate } from "../../src/codelens/symbols.js";

const TEXT = "\n\n\nfunction f() {\n  return 1;\n}\n";
const F_NOW: FunctionCandidate = {
  name: "f",
  kind: "function",
  container: "",
  startLine: 3,
  endLine: 5,
};

interface Editor {
  path: string;
  scheme: string;
  line: number;
  text: string;
}

function make(opts: {
  candidates?: readonly FunctionCandidate[];
  text?: string;
  readRejects?: boolean;
  /** From this read on (1 is the first) the file cannot be read. */
  readRejectsFrom?: number;
  editor?: Editor;
  /** Text returned by every read AFTER the first — an edit during the symbol lookup. */
  textAfter?: string;
}) {
  const attached: Array<[string, number, number, string]> = [];
  const errors: string[] = [];
  let candidateCalls = 0;
  let readCalls = 0;
  const deps: FunctionAttachDeps = {
    candidates: async () => {
      candidateCalls++;
      return opts.candidates ?? [];
    },
    readText: async () => {
      readCalls++;
      if (
        opts.readRejects === true ||
        readCalls >= (opts.readRejectsFrom ?? Number.POSITIVE_INFINITY)
      )
        throw new Error("ENOENT");
      // Unless a test says otherwise, the buffer read by path is what the editor shows.
      return readCalls > 1 && opts.textAfter !== undefined
        ? opts.textAfter
        : (opts.text ?? opts.editor?.text ?? "");
    },
    activeEditor: () => opts.editor,
    attach: (path, start, end, text) => {
      attached.push([path, start, end, text]);
    },
    showError: (m) => {
      errors.push(m);
    },
  };
  return {
    cmds: createFunctionAttachCommands(deps),
    attached,
    errors,
    calls: () => ({ candidateCalls, readCalls }),
  };
}

const ARG = {
  path: "/p/a.ts",
  name: "f",
  kind: "function",
  container: "",
  startLine: 1,
  endLine: 3,
};

describe("attachFromLens", () => {
  test("a malformed argument does nothing at all", async () => {
    const m = make({ candidates: [F_NOW], text: TEXT });
    await m.cmds.attachFromLens({});
    expect(m.attached).toEqual([]);
    expect(m.errors).toEqual([]);
    expect(m.calls().candidateCalls).toBe(0);
  });

  test("attaches the function where it is now, not where the lens was drawn", async () => {
    const m = make({ candidates: [F_NOW], text: TEXT });
    await m.cmds.attachFromLens(ARG);
    expect(m.attached).toEqual([["/p/a.ts", 3, 5, "function f() {\n  return 1;\n}\n"]]);
    expect(m.errors).toEqual([]);
  });

  test("an unreadable file says so", async () => {
    const m = make({ candidates: [F_NOW], readRejects: true });
    await m.cmds.attachFromLens(ARG);
    expect(m.errors).toEqual(["Nimbus: that file can no longer be read."]);
    expect(m.attached).toEqual([]);
  });

  test("a deleted file reports the read failure, not a missing function", async () => {
    const m = make({ candidates: [], readRejects: true });
    await m.cmds.attachFromLens(ARG);
    expect(m.errors).toEqual(["Nimbus: that file can no longer be read."]);
  });

  test("no re-match: the function is gone", async () => {
    const m = make({ candidates: [], text: TEXT });
    await m.cmds.attachFromLens(ARG);
    expect(m.errors).toEqual(["Nimbus: that function is no longer in this file."]);
    expect(m.attached).toEqual([]);
  });

  // The symbols describe the document as it was when the provider ran; text
  // read before an edit landed during that await would be sliced by ranges
  // from after it — another function's lines.
  test("an edit during the symbol lookup attaches nothing", async () => {
    const m = make({ candidates: [F_NOW], text: TEXT, textAfter: `// new\n${TEXT}` });
    await m.cmds.attachFromLens(ARG);
    expect(m.attached).toEqual([]);
    expect(m.errors).toEqual(["Nimbus: the file changed while finding the function. Try again."]);
  });

  test("a whitespace-only function is not attached", async () => {
    const f01: FunctionCandidate = { ...F_NOW, startLine: 0, endLine: 1 };
    const m = make({ candidates: [f01], text: "\n   \n\n" });
    await m.cmds.attachFromLens({ ...ARG, startLine: 0, endLine: 1 });
    expect(m.errors).toEqual(["Nimbus: that function is empty."]);
    expect(m.attached).toEqual([]);
  });
});

describe("attachEnclosing", () => {
  const editor: Editor = { path: "/p/a.ts", scheme: "file", line: 4, text: TEXT };

  test("no active editor", async () => {
    const m = make({});
    await m.cmds.attachEnclosing();
    expect(m.errors).toEqual(["Nimbus: open a file first."]);
  });

  test("not a file on disk", async () => {
    const m = make({ editor: { ...editor, scheme: "untitled" } });
    await m.cmds.attachEnclosing();
    expect(m.errors).toEqual(["Nimbus: only files on disk can be attached this way."]);
  });

  test("the cursor outside every function", async () => {
    const m = make({ candidates: [F_NOW], editor: { ...editor, line: 0 } });
    await m.cmds.attachEnclosing();
    expect(m.errors).toEqual(["Nimbus: the cursor is not inside a function."]);
  });

  test("attaches the enclosing function from the editor's own text", async () => {
    const m = make({ candidates: [F_NOW], editor });
    await m.cmds.attachEnclosing();
    expect(m.attached).toEqual([["/p/a.ts", 3, 5, "function f() {\n  return 1;\n}\n"]]);
    // One read by path: the check that no edit landed during the symbol lookup.
    expect(m.calls().readCalls).toBe(1);
  });

  test("an edit during the symbol lookup attaches nothing (enclosing)", async () => {
    const m = make({ candidates: [F_NOW], editor, text: `// new\n${TEXT}` });
    await m.cmds.attachEnclosing();
    expect(m.attached).toEqual([]);
    expect(m.errors).toEqual(["Nimbus: the file changed while finding the function. Try again."]);
  });

  test("a whitespace-only enclosing function is not attached", async () => {
    const f01: FunctionCandidate = { ...F_NOW, startLine: 0, endLine: 1 };
    const m = make({ candidates: [f01], editor: { ...editor, text: "\n   \n\n", line: 1 } });
    await m.cmds.attachEnclosing();
    expect(m.errors).toEqual(["Nimbus: that function is empty."]);
    expect(m.attached).toEqual([]);
  });
});
describe("a file that goes away during the symbol lookup", () => {
  test("a lens click says the file can no longer be read, and attaches nothing", async () => {
    const t = make({ candidates: [F_NOW], text: TEXT, readRejectsFrom: 2 });
    await t.cmds.attachFromLens(ARG);
    expect(t.errors).toEqual([MESSAGES.unreadable]);
    expect(t.attached).toEqual([]);
  });

  test("so does attaching the enclosing function", async () => {
    const t = make({
      candidates: [F_NOW],
      editor: { path: "/p/a.ts", scheme: "file", line: 4, text: TEXT },
      readRejectsFrom: 1,
    });
    await t.cmds.attachEnclosing();
    expect(t.errors).toEqual([MESSAGES.unreadable]);
    expect(t.attached).toEqual([]);
  });
});
