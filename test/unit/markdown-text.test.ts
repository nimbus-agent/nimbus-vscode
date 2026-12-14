import { describe, expect, it } from "vitest";

import { clampText, escapeInline, fenceFor, inlineCode, oneLine } from "../../src/markdown-text.js";

describe("escapeInline", () => {
  it("collapses whitespace and escapes pipes", () => {
    expect(escapeInline("a\nb|c")).toBe("a b\\|c");
  });
  it("escapes angle brackets", () => {
    expect(escapeInline("<img src=x>")).toBe("\\<img src=x\\>");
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
  it("escapes image syntax", () => {
    expect(escapeInline("![x](y)")).toBe("\\!\\[x\\](y)");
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
