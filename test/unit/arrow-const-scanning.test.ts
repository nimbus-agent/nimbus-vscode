import { describe, expect, it } from "vitest";
import {
  initializerOffset,
  insideBindingPattern,
  startsAsFunction,
} from "../../src/codelens/arrow-const.js";

const ts = { jsx: false };

describe("comments and strings before the initialiser", () => {
  it.each([
    ["f /* = 1 */ = () => 1"],
    ["f // = 1\n = () => 1"],
    ['f: "=" = () => 1'],
    ["f: `a \u0024{ {b: '='} } =` = () => 1"],
    ['f: "\\"=" = () => 1'],
  ])("finds the function in %j", (text) => {
    expect(startsAsFunction(text, ts)).toBe(true);
  });

  it.each([["f /* = () => 1"], ['f: "abc\n = () => 1'], ["f: `abc = () => 1"]])(
    "gives up on the unterminated %j",
    (text) => {
      expect(startsAsFunction(text, ts)).toBe(false);
      expect(initializerOffset(text)).toBe(-1);
    },
  );

  it("takes a comparison in a type for what it is", () => {
    expect(initializerOffset("f: A<B >= C, D == E, F != G, H <= I> = 1")).toBe(37);
  });

  it.each([["f) = 1"], ["f; = 1"], ["f, = 1"], ["f"]])("finds no initialiser in %j", (text) => {
    expect(initializerOffset(text)).toBe(-1);
  });
});

describe("the head of an initialiser", () => {
  it.each([
    ["f = async => 1"],
    ["f = async function () {}"],
    ["f = async x => 1"],
    ["f = async <T,>(x: T) => x"],
    ["f = (a = ')', b = /* ) */ 1) => 1"],
    ["f = (): Map<string, () => void> => new Map()"],
    ["f = (): /* => */ void => {}"],
    ["f = <T extends () => void>(x: T) => x"],
    ["f = <T = 'x'>(x: T) => x"],
  ])("is a function in %j", (text) => {
    expect(startsAsFunction(text, ts)).toBe(true);
  });

  it.each([
    ["f = async /* open"],
    ["f = async"],
    ["f = (a, b)"],
    ["f = (a, b"],
    ["f = (a) /* open"],
    ["f = (a): number"],
    ["f = (a): number; x => 1"],
    ["f = (a): B) => 1"],
    ["f = (a): 'x => 1"],
    ["f = (a): /* => 1"],
    ["f = (')"],
    ["f = (/* )"],
    ["f = ] => 1"],
    ["f = <T"],
    ["f = <T,> /* open"],
    ["f = <'T"],
    ["f = </* T"],
    ["f = 1"],
    ["f = /* open"],
  ])("is not a function in %j", (text) => {
    expect(startsAsFunction(text, ts)).toBe(false);
  });

  it("needs the TSX spelling of a type parameter in a .tsx document", () => {
    expect(startsAsFunction("f = <T>(x: T) => x", { jsx: true })).toBe(false);
    expect(startsAsFunction("f = <T,>(x: T) => x", { jsx: true })).toBe(true);
    expect(startsAsFunction("f = <T extends X>(x: T) => x", { jsx: true })).toBe(true);
  });
});

describe("a binding element of a destructuring", () => {
  it.each([["const { a = () => {}, "], ["let [ /* ] */ "], ["var { x: '}', "]])(
    "is one after %j",
    (before) => {
      expect(insideBindingPattern(before)).toBe(true);
    },
  );

  it.each([
    ["const x = 1; { "],
    ["const { a } = o\n"],
    ["const { /* open"],
    ["const { a = 'open"],
    ["const x = f("],
    ["{ "],
  ])("is not one after %j", (before) => {
    expect(insideBindingPattern(before)).toBe(false);
  });
});
