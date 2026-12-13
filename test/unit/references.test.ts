import { describe, expect, test } from "vitest";

import {
  findReferenceAt,
  parseReferenceText,
  type ReferenceContext,
} from "../../src/references.js";

const gh = (languageId = "typescript"): ReferenceContext => ({ languageId, forge: "github" });
const gl = (languageId = "typescript"): ReferenceContext => ({ languageId, forge: "gitlab" });
const none: ReferenceContext = { languageId: "typescript", forge: "none" };

describe("findReferenceAt — URLs", () => {
  test("a URL under the cursor, trailing . trimmed", () => {
    const line = "see https://x.dev/a/b. next";
    expect(findReferenceAt(line, 10, gh())).toEqual({ kind: "url", url: "https://x.dev/a/b" });
  });
  test("a balanced (bar) is kept, an unbalanced ) is trimmed", () => {
    expect(findReferenceAt("https://x/foo_(bar)", 3, gh())).toEqual({
      kind: "url",
      url: "https://x/foo_(bar)",
    });
    expect(findReferenceAt("(https://x/foo)", 5, gh())).toEqual({
      kind: "url",
      url: "https://x/foo",
    });
  });
  test("a #12 inside a URL belongs to the URL", () => {
    const line = "https://x/y#12";
    expect(findReferenceAt(line, 13, gh())).toEqual({ kind: "url", url: "https://x/y#12" });
  });
  test("trailing markdown and sentence punctuation is trimmed, a query is kept", () => {
    const url = (l: string, c: number) => findReferenceAt(l, c, gh());
    expect(url("**https://x/pull/1**", 6)).toEqual({ kind: "url", url: "https://x/pull/1" });
    expect(url("see https://x/y!", 8)).toEqual({ kind: "url", url: "https://x/y" });
    expect(url("_https://x/y_", 4)).toEqual({ kind: "url", url: "https://x/y" });
    expect(url("https://x/y?a=1", 4)).toEqual({ kind: "url", url: "https://x/y?a=1" });
  });
  test("the cursor outside the URL finds nothing", () => {
    expect(findReferenceAt("a https://x/y b", 0, gh())).toBeUndefined();
  });
});

describe("findReferenceAt — numbers", () => {
  test("see #142 (cursor col 6)", () => {
    expect(findReferenceAt("see #142", 6, gh())).toEqual({ kind: "number", n: 142, style: "hash" });
  });
  test("Refs: GH-7 (col 8)", () => {
    expect(findReferenceAt("Refs: GH-7", 8, gh())).toEqual({ kind: "number", n: 7, style: "gh" });
  });
  test("o/r#3 carries the repo (col 3)", () => {
    expect(findReferenceAt("o/r#3", 3, gh())).toEqual({
      kind: "number",
      n: 3,
      repo: "o/r",
      style: "hash",
    });
  });
  test("GitLab // see !12 is a bang (col 8)", () => {
    expect(findReferenceAt("// see !12", 8, gl())).toEqual({
      kind: "number",
      n: 12,
      style: "bang",
    });
  });
  test("GitLab if (!1) is not a reference (col 5)", () => {
    expect(findReferenceAt("if (!1)", 5, gl())).toBeUndefined();
  });
  test("GitLab !12 in markdown is a reference even off a comment line", () => {
    expect(findReferenceAt("fixes !12", 7, gl("markdown"))).toEqual({
      kind: "number",
      n: 12,
      style: "bang",
    });
  });
  test("GitHub !12 is not a reference", () => {
    expect(findReferenceAt("// see !12", 8, gh())).toBeUndefined();
  });
  test("GitLab #12 and GH-12 are not references", () => {
    expect(findReferenceAt("see #12", 6, gl())).toBeUndefined();
    expect(findReferenceAt("GH-12", 3, gl())).toBeUndefined();
  });
  test("GitLab nested g/s/r!4 carries the repo (col 6)", () => {
    expect(findReferenceAt("// g/s/r!4", 9, gl())).toEqual({
      kind: "number",
      n: 4,
      repo: "g/s/r",
      style: "bang",
    });
  });
  test("with no forge, #n, GH-n and owner/repo#n are still numbers; !n is not", () => {
    expect(findReferenceAt("#5", 1, none)).toEqual({ kind: "number", n: 5, style: "hash" });
    expect(findReferenceAt("GH-5", 2, none)).toEqual({ kind: "number", n: 5, style: "gh" });
    expect(findReferenceAt("o/r#5", 4, none)).toMatchObject({ n: 5, repo: "o/r" });
    expect(findReferenceAt("// !5", 4, none)).toBeUndefined();
  });
  test.each([
    ["#000000", 3, "typescript"],
    ["a#1", 2, "typescript"],
    ["HIGH-12", 5, "typescript"],
    ["doc.md#12", 8, "typescript"],
    ["x/#12", 3, "typescript"],
    ["#0", 1, "typescript"],
    ["#1000000000", 3, "typescript"],
    ["#12abc", 2, "typescript"],
  ])("%s at col %i is not a reference", (line, col, languageId) => {
    expect(findReferenceAt(line, col, gh(languageId))).toBeUndefined();
  });
  test("a file path or relative path before # is not a cross-repo reference", () => {
    expect(findReferenceAt("src/foo.ts#12", 11, gh())).toBeUndefined();
    expect(findReferenceAt("../x#1", 4, gh())).toBeUndefined();
    expect(findReferenceAt("my-org/my_repo#4", 14, gh())).toMatchObject({ repo: "my-org/my_repo" });
    expect(findReferenceAt("// g/s/r.js!4", 11, gl())).toBeUndefined();
  });
  test("the largest accepted number is 999999999", () => {
    expect(findReferenceAt("#999999999", 3, gh())).toMatchObject({ n: 999999999 });
  });
});

describe("findReferenceAt — hex colours in style languages", () => {
  test("#12 matches in css; #123 and #123456 do not", () => {
    expect(findReferenceAt("a { color: #12 }", 12, gh("css"))).toMatchObject({ n: 12 });
    expect(findReferenceAt("a { color: #123 }", 12, gh("css"))).toBeUndefined();
    expect(findReferenceAt("a { color: #123456 }", 12, gh("css"))).toBeUndefined();
    expect(findReferenceAt("#fff", 2, gh("css"))).toBeUndefined();
  });
  test("4 and 8 digits are colours; 5 is a number", () => {
    expect(findReferenceAt("#1234", 2, gh("scss"))).toBeUndefined();
    expect(findReferenceAt("#12345678", 2, gh("html"))).toBeUndefined();
    expect(findReferenceAt("#12345", 2, gh("less"))).toMatchObject({ n: 12345 });
  });
  test("in other languages #123 is a reference", () => {
    expect(findReferenceAt("#123", 2, gh("typescript"))).toMatchObject({ n: 123 });
  });
});

describe("parseReferenceText", () => {
  test("a whole selection", () => {
    expect(parseReferenceText("  #142 ", gh())).toEqual({ kind: "number", n: 142, style: "hash" });
    expect(parseReferenceText("https://x/y.", gh())).toEqual({ kind: "url", url: "https://x/y" });
  });
  test("a selection with more than the reference, or several lines, is nothing", () => {
    expect(parseReferenceText("see #142", gh())).toBeUndefined();
    expect(parseReferenceText("#1\n#2", gh())).toBeUndefined();
    expect(parseReferenceText("", gh())).toBeUndefined();
  });
});
