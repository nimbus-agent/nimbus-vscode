import { describe, expect, it } from "vitest";

import {
  escapeInline,
  fenced,
  inlineCode,
  jsonText,
  oneLine,
  previewSafe,
  showControls,
  stripControls,
} from "../../src/markdown-text.js";
import { C1, dirty, expectClean, RLO } from "./control-chars-fixtures.js";

describe("the shared helpers", () => {
  it("strips control and format characters and keeps lines and indentation", () => {
    expect(stripControls(`a${RLO}b${C1}c\r\n\td\n    e\u2028f`)).toBe("a b c\n\td\n    e\nf");
  });

  it("fences the stripped text, longer than any run of backticks in it", () => {
    expect(fenced(dirty("a ``` b"), "json")).toBe("````json\na ``` b \n````");
  });

  it.each([
    ["a joined emoji", "\u{1F469}\u200D\u{1F4BB}"],
    ["a flag joined after a variation selector", "\u{1F3F3}\uFE0F\u200D\u{1F308}"],
    ["a Persian word", "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"],
    ["a Hindi word", "\u0915\u094D\u200D\u0937"],
    ["an Arabic number sign", "\u0600\u0661\u0662"],
  ])("%s stays as it is written", (_what, text) => {
    expect(stripControls(text)).toBe(text);
    expect(escapeInline(text)).toBe(text);
    expect(oneLine(text)).toBe(text);
    expect(previewSafe(text)).toBe(text);
    expect(inlineCode(text)).toBe(`\`${text}\``);
    expect(jsonText(text)).toBe(`"${text}"`);
  });

  it.each([
    ["a joiner in an ASCII word", "pay\u200Dpal", "pay pal"],
    ["a joiner beside an ASCII character", "\u0645\u200C/etc", "\u0645 /etc"],
    ["joiners in a row", "\u0645\u200C\u200C\u200C\u0645", "\u0645 \u0645"],
    ["a joiner alone", "\u200D", " "],
    ["a joiner at the end of a word", "\u0645\u200C", "\u0645 "],
    ["a joiner between spaces", "\u0645 \u200C \u0645", "\u0645   \u0645"],
    ["a joiner beside a character that goes", "\u0645\u200C\u202E\u0645", "\u0645 \u0645"],
    ["tag characters", "\u{1F3F4}\u{E0067}\u{E0062}x", "\u{1F3F4} x"],
    ["direction marks, which can swap two numbers", "\u200F2 \u2192 10\u200F", " 2 \u2192 10 "],
    ["a soft hyphen", "co\u00ADoperate", "co operate"],
  ])("%s: shown as a space", (_what, text, shown) => {
    expect(stripControls(text)).toBe(shown);
  });

  it("JSON keeps the exact value, with every such character as an escape", () => {
    const value = { a: dirty("x"), b: "tag\u{E0067}", c: "line\u2028end", d: "tab\tnew\n" };
    const out = jsonText(value);
    expect(out).toContain(String.raw`"x\u202e\u0085"`);
    expect(out).toContain(String.raw`"tag\udb40\udc67"`);
    expect(out).toContain(String.raw`"line\u2028end"`);
    expect(JSON.parse(out)).toEqual(value);
  });

  it("a question shows each such character as an escape, and keeps its lines", () => {
    expect(showControls(`${dirty("Send it?")}\r\n\tto: ops\u2028now\r`)).toBe(
      String.raw`Send it?\u202e\u0085${"\n\t"}to: ops\u2028now\u000d`,
    );
    expect(showControls("\u{1F469}\u200D\u{1F4BB} ok")).toBe("\u{1F469}\u200D\u{1F4BB} ok");
  });

  it("the inline escaper and the code span drop them", () => {
    expectClean(escapeInline(dirty("name")), "name");
    expectClean(inlineCode(dirty("name")), "name");
  });

  it("every rendered preview is stripped, and still cannot load an image", () => {
    const out = previewSafe(`${dirty("title")}\n\n![x](http://e/x.png)`);
    expectClean(out, "title");
    expect(out).toContain("!\u2060[x]");
  });
});
