import { describe, expect, test } from "vitest";
import {
  captureQuickAsk,
  editInstruction,
  editOmission,
  liveTextOf,
  noTargetNote,
  planEditReply,
  type QuickAskTarget,
  SHOW_AS_DIFF,
  showAsDiffPrompt,
  splitFirstFence,
} from "../../src/quick-ask-edit.js";
import type { TextDocumentLike } from "../../src/vscode-shim.js";

const PATH = "/p/a.ts";
const sel = (sl: number, sc: number, el: number, ec: number) => ({
  isEmpty: sl === el && sc === ec,
  start: { line: sl, character: sc },
  end: { line: el, character: ec },
});
const NONE = sel(0, 0, 0, 0);
const cap = (fullText: string, selection = NONE, scheme = "file", max = 50_000) =>
  captureQuickAsk({ fullText, scheme, path: PATH, selection, max });

describe("splitFirstFence", () => {
  test("no fence is no block", () => {
    expect(splitFirstFence("just prose")).toBeUndefined();
  });

  test("an unclosed fence is no block", () => {
    expect(splitFirstFence("```ts\nx")).toBeUndefined();
  });

  test("a mid-line triple backtick is not an opener", () => {
    expect(splitFirstFence("use ```x``` here")).toBeUndefined();
  });

  test("splits the code from the prose around it", () => {
    expect(splitFirstFence("Here:\n```ts\nconst a = 1;\n```\nBecause.")).toEqual({
      code: "const a = 1;",
      prose: "Here:\nBecause.",
    });
  });

  test("a longer fence holds a shorter one", () => {
    expect(splitFirstFence("````md\n```js\nx\n```\n````")?.code).toBe("```js\nx\n```");
  });

  test("CRLF inside the code becomes LF", () => {
    expect(splitFirstFence("```\r\na\r\nb\r\n```")?.code).toBe("a\nb");
  });

  test("drops trailing blank lines", () => {
    expect(splitFirstFence("```\na\n\n\n```")?.code).toBe("a");
  });

  test("a reply that is only the block has empty prose", () => {
    expect(splitFirstFence("```\na\n```")?.prose).toBe("");
  });
});

describe("captureQuickAsk", () => {
  test("widens a mid-line selection to whole lines", () => {
    const c = cap("a1\nb2\nc3\n", sel(0, 1, 1, 1));
    expect(c.code).toBe("a1\nb2");
    expect(c.note).toBe("lines 1–2");
    expect(c.scope).toBe("selection");
    expect(c.target).toMatchObject({
      start: 0,
      end: 5,
      firstLine: 1,
      lastLine: 2,
      eol: "\n",
      scope: "selection",
      path: PATH,
      fullText: "a1\nb2\nc3\n",
    });
  });

  test("an end at character 0 of a later line does not count that line", () => {
    expect(cap("a1\nb2\nc3\n", sel(0, 0, 2, 0)).target).toMatchObject({ end: 5, lastLine: 2 });
  });

  test("a single line reads as one line", () => {
    const c = cap("a1\nb2\nc3\n", sel(1, 0, 1, 2));
    expect(c.code).toBe("b2");
    expect(c.note).toBe("line 2");
    expect(c.target).toMatchObject({ start: 3, end: 5 });
  });

  test("the last line with no trailing newline ends at the end of the text", () => {
    expect(cap("a\nb", sel(1, 0, 1, 1)).target).toMatchObject({ start: 2, end: 3 });
  });

  test("a CRLF line ends before its \\r", () => {
    expect(cap("a\r\nb\r\n", sel(0, 0, 0, 1)).target).toMatchObject({
      start: 0,
      end: 1,
      eol: "\r\n",
    });
  });

  test("a character past the end of its line clamps to the line end", () => {
    expect(cap("a1\nb2\nc3\n", sel(0, 0, 0, 999)).target).toMatchObject({ start: 0, end: 2 });
  });

  test("no selection targets the whole file, keeping its final newline out", () => {
    const c = cap("x\ny\n");
    expect(c.scope).toBe("file");
    expect(c.code).toBe("x\ny\n");
    expect(c.note).toBe("whole file");
    expect(c.target).toMatchObject({ start: 0, end: 3, scope: "file", firstLine: 1, lastLine: 2 });
  });

  test("a selection ending on a blank line ends on its last content line", () => {
    // The reply's trailing blank lines are dropped, so a target ending on one
    // would show that line removed in every diff.
    const c = cap("a\nb\n\nc\n", sel(0, 0, 3, 0));
    expect(c.code).toBe("a\nb");
    expect(c.note).toBe("lines 1–2");
    expect(c.target).toMatchObject({ start: 0, end: 3, lastLine: 2 });
  });

  test("a whole file ending in blank lines ends on its last content line", () => {
    expect(cap("x\ny\n\n\n").target).toMatchObject({ start: 0, end: 3, lastLine: 2 });
    expect(cap("x\r\n\r\n").target).toMatchObject({ end: 1, lastLine: 1 });
  });

  test("a whitespace-only selection is no selection", () => {
    expect(cap("a\n  \nb", sel(1, 0, 1, 2)).scope).toBe("file");
  });

  test("a document that is not a file has no target", () => {
    const c = cap("x", NONE, "untitled");
    expect(c.target).toBeUndefined();
    expect(c.target === undefined && c.noTarget).toBe("not-file");
  });

  test("blank code has no target", () => {
    const c = cap("   \n");
    expect(c.target === undefined && c.noTarget).toBe("blank");
  });

  test("truncated code has no target, selection or whole file", () => {
    const file = cap("abcdef", NONE, "file", 3);
    expect(file.truncated).toBe(true);
    expect(file.code).toBe("abc");
    expect(file.target === undefined && file.noTarget).toBe("truncated");
    const selection = cap("abcdef\nz\n", sel(0, 0, 0, 6), "file", 3);
    expect(selection.truncated).toBe(true);
    expect(selection.target === undefined && selection.noTarget).toBe("truncated");
  });
});

const lineTarget = (
  fullText: string,
  start: number,
  end: number,
  line: number,
): QuickAskTarget => ({
  path: PATH,
  fullText,
  start,
  end,
  eol: fullText.includes("\r\n") ? "\r\n" : "\n",
  scope: "selection",
  firstLine: line,
  lastLine: line,
});

describe("editInstruction / editOmission", () => {
  const range: QuickAskTarget = { ...lineTarget("a\nb\nc\n", 0, 3, 1), lastLine: 2 };
  const one = lineTarget("a\nb\n", 2, 3, 2);
  const file: QuickAskTarget = { ...lineTarget("a\n", 0, 1, 1), scope: "file" };

  test("a range of lines", () => {
    expect(editInstruction(range)).toBe(
      "Reply with the replacement for the whole of lines 1–2, as a single fenced code block, indented as it should appear in the file. Put any explanation after the block.",
    );
    expect(editOmission(range)).toBe("The reply is requested as a code edit of lines 1–2.");
  });

  test("a single line", () => {
    expect(editInstruction(one)).toBe(
      "Reply with the replacement for the whole of line 2, as a single fenced code block, indented as it should appear in the file. Put any explanation after the block.",
    );
    expect(editOmission(one)).toBe("The reply is requested as a code edit of line 2.");
  });

  test("the whole file", () => {
    expect(editInstruction(file)).toBe(
      "Reply with the complete updated file as a single fenced code block. Put any explanation after the block.",
    );
    expect(editOmission(file)).toBe("The reply is requested as a code edit of the whole file.");
  });

  test("the omission names no path", () => {
    for (const t of [range, one, file]) expect(editOmission(t)).not.toMatch(/[/\\]/);
  });
});

describe("notes and the Show as diff offer", () => {
  test("each missing target says why", () => {
    expect(noTargetNote("not-file")).toBe(
      "Nimbus: this document is not a file on disk, so the reply opened as text, not a diff.",
    );
    expect(noTargetNote("blank")).toBe(
      "Nimbus: there was no code to edit, so the reply opened as text, not a diff.",
    );
    expect(noTargetNote("truncated")).toBe(
      "Nimbus: the code was too large to send whole, so the reply opened as text, not a diff.",
    );
  });

  test("the offer states its assumption", () => {
    expect(SHOW_AS_DIFF).toBe("Show as diff");
    expect(showAsDiffPrompt(lineTarget("a\n", 0, 1, 1))).toBe(
      "Nimbus: this reply has code. Show it as a diff, assuming its first code block replaces the whole selection?",
    );
    expect(showAsDiffPrompt({ ...lineTarget("a\n", 0, 1, 1), scope: "file" })).toBe(
      "Nimbus: this reply has code. Show it as a diff, assuming its first code block replaces the whole file?",
    );
  });
});

describe("planEditReply", () => {
  const FULL = "a\nOLD\nc\n";
  const T = lineTarget(FULL, 2, 5, 2);
  const plan = (reply: string, live: string | undefined = FULL, target = T) =>
    planEditReply({ reply, target, live });

  test("no code block is text", () => {
    const p = plan("just words");
    expect(p).toEqual({
      kind: "text",
      note: "Nimbus: the reply had no code block, so there is no diff.",
    });
  });

  test("code that matches the file is text", () => {
    expect(plan("```\nOLD\n```")).toEqual({
      kind: "text",
      note: "Nimbus: the reply's code matches the file — nothing to change.",
    });
  });

  test("a file changed since the capture is text", () => {
    const stale = {
      kind: "text",
      note: "Nimbus: a.ts changed while Nimbus was answering, so the diff would be misleading. Ask again.",
    };
    expect(plan("```\nNEW\n```", "a\nNEW\nc\n")).toEqual(stale);
    // Called directly: `plan`'s default would replace an explicit undefined.
    expect(planEditReply({ reply: "```\nNEW\n```", target: T, live: undefined })).toEqual(stale);
  });

  test("splices the code over the target lines", () => {
    expect(plan("```\nNEW\n```\nWhy.")).toEqual({
      kind: "diff",
      left: FULL,
      right: "a\nNEW\nc\n",
      prose: "Why.",
    });
  });

  test("a whole-file reply to a selection is not spliced", () => {
    const full = "const alpha = 1;\nOLD\nconst gamma = 3;\n";
    const p = planEditReply({
      reply: "```\nconst alpha = 1;\nNEW\nconst gamma = 3;\n```",
      target: lineTarget(full, 17, 20, 2),
      live: full,
    });
    expect(p).toMatchObject({ kind: "diff", right: "const alpha = 1;\nNEW\nconst gamma = 3;\n" });
  });

  test("a whole-file target keeps the file's final newline", () => {
    const t: QuickAskTarget = { ...lineTarget("x\n", 0, 1, 1), scope: "file" };
    expect(plan("```\ny\n```", "x\n", t)).toMatchObject({ kind: "diff", right: "y\n" });
  });

  test("CRLF stays CRLF and the next line is intact", () => {
    const full = "a\r\nOLD\r\nc\r\n";
    const p = plan("```\nN1\nN2\n```", full, lineTarget(full, 3, 6, 2));
    expect(p).toMatchObject({ kind: "diff", right: "a\r\nN1\r\nN2\r\nc\r\n" });
    expect(p.kind === "diff" && p.right.includes("\r\r")).toBe(false);
  });

  test("a faithful echo of a target with blank lines after it changes nothing", () => {
    const full = "a\nb\n\nc\n";
    const t = captureQuickAsk({
      fullText: full,
      scheme: "file",
      path: PATH,
      selection: sel(0, 0, 3, 0),
      max: 50_000,
    }).target;
    if (t === undefined) throw new Error("expected a target");
    expect(planEditReply({ reply: "```\na\nb\n\n```", target: t, live: full })).toEqual({
      kind: "text",
      note: "Nimbus: the reply's code matches the file — nothing to change.",
    });
  });

  test("no prose is empty prose", () => {
    expect(plan("```\nNEW\n```")).toMatchObject({ kind: "diff", prose: "" });
  });
});

describe("liveTextOf", () => {
  const doc = (fsPath: string, scheme: string, text: string): TextDocumentLike => ({
    uri: { fsPath, scheme },
    isDirty: false,
    getText: () => text,
  });

  test("a file document at the same path", () => {
    expect(liveTextOf([doc("/p/b.ts", "file", "B"), doc(PATH, "file", "A")], PATH)).toBe("A");
  });

  test("an untitled document at the same path is not the file", () => {
    expect(liveTextOf([doc(PATH, "untitled", "A")], PATH)).toBeUndefined();
  });
});
