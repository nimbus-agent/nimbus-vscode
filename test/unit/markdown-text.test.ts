import { describe, expect, it } from "vitest";

import {
  clampText,
  escapeInline,
  fenceFor,
  inlineCode,
  mdLink,
  oneLine,
  plainLine,
  previewSafe,
  proseLine,
  safeTitlePart,
  splitStrippedLines,
  stripControls,
  stripLineControls,
} from "../../src/markdown-text.js";

describe("escapeInline", () => {
  it("collapses whitespace and escapes pipes", () => {
    expect(escapeInline("a\nb|c")).toBe("a b\\|c");
  });
  it("escapes angle brackets", () => {
    expect(escapeInline("<img src=x>")).toBe("\\<\u2060img src=x\\>");
  });
  it("leaves an underscore inside a word, and escapes one that could start emphasis", () => {
    expect(escapeInline("git_commit and merged_as")).toBe("git_commit and merged_as");
    expect(escapeInline("_x_ a__b")).toBe("\\_x\\_ a\\_\\_b");
  });
  it("escapes a leading ordered-list marker", () => {
    expect(escapeInline("1) x")).toBe("1\\) x");
    expect(escapeInline("2. x")).toBe("2\\. x");
  });
  it("escapes a leading bullet", () => {
    expect(escapeInline("- x")).toBe("\\- x");
    expect(escapeInline("+ x")).toBe("\\+ x");
  });
  it("strips control characters", () => {
    expect(escapeInline("a\u0007b")).toBe("ab");
    expect(escapeInline("a\u0085b")).toBe("ab");
    expect(escapeInline("a\u009fb")).toBe("ab");
  });
  it("escapes a tilde, which could open a fence or strike text through, but not a home path's", () => {
    expect(escapeInline("~~~")).toBe("\\~\\~\\~");
    expect(escapeInline("a ~~b~~ ~c~")).toBe("a \\~\\~b\\~\\~ \\~c\\~");
    expect(escapeInline("~/a ~/b~/c")).toBe("~/a ~/b\\~/c");
  });
  it("leaves #, _ and * alone inside a bare address, and only there", () => {
    expect(escapeInline("#a https://x.test/_b*#c #d")).toBe("\\#a https://x.test/_b*#c \\#d");
  });
  it("escapes what follows a prefix that makes no address", () => {
    expect(escapeInline("www.**a** xwww.b**c** https://**d**")).toBe(
      "www.\\*\\*a\\*\\* xwww.b\\*\\*c\\*\\* https://\\*\\*d\\*\\*",
    );
    expect(escapeInline("www.x.test/#a_ https://x.test/~b~")).toBe(
      "www.x.test/#a_ https://x.test/~b~",
    );
  });
  it("escapes image syntax", () => {
    expect(escapeInline("![x](y)")).toBe("\\!\\[x\\](y)");
  });
});

describe("stripControls", () => {
  it("keeps the joiner this module puts after < and !, and no other", () => {
    const escaped = escapeInline("fix <T> and ![x]");
    expect(stripControls(escaped)).toBe(escaped);
    expect(previewSafe(previewSafe(escaped))).toBe(previewSafe(escaped));
    expect(stripControls("a\u2060b <\u2060\u2060c")).toBe("a b <\u2060 c");
  });
});

describe("inlineCode", () => {
  it("lengthens the delimiter past an inner backtick", () => {
    expect(inlineCode("a`b")).toBe("``a`b``");
  });
  it("pads when the text starts with a backtick", () => {
    expect(inlineCode("`x")).toBe("`` `x ``");
  });
  it("pads when the text ends with a backtick", () => {
    expect(inlineCode("x`")).toBe("`` x` ``");
  });
  it("uses a single backtick for plain text", () => {
    expect(inlineCode("x")).toBe("`x`");
  });
});

describe("fenceFor", () => {
  it("is one longer than the longest run", () => {
    expect(fenceFor("```")).toBe("````");
  });
  it("is at least three", () => {
    expect(fenceFor("x")).toBe("```");
  });
});

describe("clampText", () => {
  it("clamps", () => {
    expect(clampText("abcdef", 4)).toEqual({ text: "abcd", clamped: true });
  });
  it("leaves short text alone", () => {
    expect(clampText("abc", 4)).toEqual({ text: "abc", clamped: false });
  });
  it("never splits a surrogate pair at the cap", () => {
    // "ab😀c": the emoji is code units 2 and 3; a cap of 3 would keep its high half.
    expect(clampText("ab\u{1F600}c", 3)).toEqual({ text: "ab", clamped: true });
    expect(clampText("ab\u{1F600}c", 4)).toEqual({ text: "ab\u{1F600}", clamped: true });
  });
});

describe("oneLine", () => {
  it("turns control, format and line-separator runs into one space", () => {
    expect(oneLine("a\nb\u202Ec\u0085d")).toBe("a b c d");
  });
  it("keeps an inline code span on one line", () => {
    const out = inlineCode(oneLine("ab`c\nd"));
    expect(out).not.toContain("\n");
    expect(out).toBe("``ab`c d``");
  });
});

describe("proseLine", () => {
  it("strips a bidi override", () => {
    expect(proseLine("a\u202eb", 200)).not.toContain("\u202e");
  });
  it("does not let stripped characters use up the cap", () => {
    expect(proseLine(`${"\u0000".repeat(300)}abc`, 200)).toBe("abc");
  });
  it("cuts at the cap and marks it", () => {
    expect(proseLine("a".repeat(201), 200)).toBe(`${"a".repeat(200)}…`);
  });
  it("escapes Markdown", () => {
    expect(proseLine("[x](command:nimbus.evil)", 500)).toContain("\\[x\\]");
  });
  it("never leaves a lone trailing backslash", () => {
    expect(proseLine("[".repeat(201), 200)).toBe(`${"\\[".repeat(200)}…`);
  });
});

describe("plainLine", () => {
  it("joins lines", () => {
    expect(plainLine("Dana\nRuiz", 80)).toBe("Dana Ruiz");
  });
  it("cuts at the cap and marks it", () => {
    expect(plainLine("n".repeat(300), 40)).toBe(`${"n".repeat(40)}…`);
  });
});

describe("mdLink", () => {
  it("writes ) in the href as %29", () => {
    expect(mdLink("t", "https://x.test/a)b", (u) => u)).toBe("[t](https://x.test/a%29b)");
    expect(mdLink("t", "https://x.test/runbook(a)", (u) => u)).toBe(
      "[t](https://x.test/runbook%28a%29)",
    );
    expect(mdLink("t", "https://x.test/a(b", (u) => u)).toBe("[t](https://x.test/a%28b)");
  });
  it("returns the text alone when rejected or null", () => {
    expect(mdLink("t", "javascript:x", () => undefined)).toBe("t");
    expect(mdLink("t", null, (u) => u)).toBe("t");
  });
});

describe("splitStrippedLines / stripLineControls", () => {
  it("leaves Markdown specials alone", () => {
    const t = 'a*b_[c]`d` {"k":1}';
    expect(stripLineControls(t, 100)).toBe(t);
  });
  it("turns controls and bidi marks into a space", () => {
    expect(stripLineControls("x\u202ey\u0000z", 100)).toBe("x y z");
  });
  it("splits on every line break kind", () => {
    expect(splitStrippedLines("a\u2028b\rc")).toEqual(["a", "b", "c"]);
    expect(splitStrippedLines("a\r\nb\u2029c\nd")).toEqual(["a", "b", "c", "d"]);
  });
  it("cuts on a line boundary", () => {
    const text = Array.from({ length: 700 }, () => "y".repeat(100)).join("\n");
    const out = stripLineControls(text, 64000);
    expect(out.endsWith("\n… (cut)")).toBe(true);
    const lines = out.split("\n");
    expect(lines.slice(0, -1).every((l) => l.length === 100)).toBe(true);
  });
  it("keeps a fence longer than any backtick run in the output", () => {
    expect(fenceFor(stripLineControls("a `````  b", 100))).toBe("``````");
  });
});

describe("safeTitlePart", () => {
  it("removes #?/\\ and newlines", () => {
    const r = safeTitlePart("pay#svc?/a\\b\nc");
    expect(r).not.toMatch(/[#?/\\\n]/);
  });
  it("clamps to 40", () => {
    expect(safeTitlePart("x".repeat(60))).toHaveLength(40);
  });
  it("is empty when nothing is left", () => {
    expect(safeTitlePart("#?")).toBe("");
    expect(safeTitlePart("\u200D")).toBe("");
  });
});
