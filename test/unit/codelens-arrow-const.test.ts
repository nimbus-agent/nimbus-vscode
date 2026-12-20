import { describe, expect, test } from "vitest";

import {
  insideBindingPattern,
  propertyStartsAsFunction,
  startsAsFunction,
} from "../../src/codelens/arrow-const.js";

const plain = { jsx: false };
const jsx = { jsx: true };

describe("startsAsFunction", () => {
  test.each([
    "f = () => 1",
    "f = x => x",
    "f = async (x) => x",
    "f = async x => x",
    "f = async => async + 1",
    "f = function (a) { return a; }",
    "f = async function () {}",
    "f = function* () {}",
    "export const f = () => {}",
    "const f = () => {}",
    "let f = () => {}",
    "var f = () => {}",
    "f: Handler = (e) => e",
    "f: (a: number) => void = (a) => {}",
    "f: <T = string>(x: T) => void = (x) => {}",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the text is TypeScript source with a template-literal type
    "f: `a=${string}` = () => {}",
    "f = <T,>(x: T) => x",
    "f = <T extends () => void>(x: T) => x",
    "f = <T extends Array<string>>(x: T) => x",
    "f = (cb = () => {}) => cb()",
    "f = (a: number): (b: number) => number => (b) => a + b",
    "f = (a): Promise<void> => go(a)",
    "f = /* c */ () => 1",
    "b = () => {}",
    "f = async <T,>(x: T) => x",
    "f = (\n  a: number,\n  b: string,\n) => {\n  return a;\n}",
  ])("true: %s", (text) => {
    expect(startsAsFunction(text, plain)).toBe(true);
  });

  test.each([
    "f = functionName",
    "total = (a + b) * c",
    "w = (a as Foo).map(x => x + 1)",
    "x = (cond) ? a : () => {}",
    "y = (fn)(() => {})",
    "x = (() => 1)()",
    "f = ((x) => x) as Handler",
    "f = useCallback(() => 1)",
    "o = { f: () => 1 }",
    "a = [() => 1]",
    "n = 1",
    "let f;",
    "f",
    "x: <T = () => void>(a: T) => void = getFn()",
    's = "=> () =>"',
    "s = '(a) =>' + b",
    'f = "abc',
    "f = /* abc",
    "f = (() => {}) satisfies Fn",
    "f = (a): T; g = () => 1",
    "f = (a): T, g => 1",
    "f != g",
    "f == () => 1",
  ])("false: %s", (text) => {
    expect(startsAsFunction(text, plain)).toBe(false);
  });

  test("a huge unbalanced input returns false promptly", () => {
    const text = `f = ${"(".repeat(100_000)}`;
    const start = performance.now();
    expect(startsAsFunction(text, plain)).toBe(false);
    expect(performance.now() - start).toBeLessThan(50);
  });

  test.each([
    ["f = <T,>(x: T) => x", true],
    ["f = <T extends X>(x: T) => x", true],
    ["el = <Foo>(x) => 1</Foo>", false],
    ["f = <T>(x: T) => x", false],
  ] as const)("jsx: %s → %s", (text, expected) => {
    expect(startsAsFunction(text, jsx)).toBe(expected);
  });

  test("outside JSX a bare <T> type-parameter list is accepted", () => {
    expect(startsAsFunction("f = <T>(x: T) => x", plain)).toBe(true);
  });
});

describe("insideBindingPattern", () => {
  test.each([
    ["const { ", true],
    ["const { x, ", true],
    ["const [a, ", true],
    ["export const { a: { ", true],
    ["const ", false],
    ["const a = 1, ", false],
    ["let x = { k: 1 }, ", false],
    ["", false],
    ["a.b; ", false],
    ["const s = '{', ", false],
    ["const /* { */ ", false],
    ["constant { ", false],
    ["const x = 1; namespace N { ", false],
  ] as const)("%j → %s", (before, expected) => {
    expect(insideBindingPattern(before)).toBe(expected);
  });

  test("an apostrophe in earlier JSX text does not hide a later declaration", () => {
    const before =
      "export const Login = () => {\n  return <p>Don't have an account?</p>;\n};\n\nexport const ";
    expect(insideBindingPattern(before)).toBe(false);
  });

  test("a quote inside an earlier regex does not hide a later declaration", () => {
    const before = 'export const unquote = (s: string) => s.replace(/[\'"]/g, "");\nexport const ';
    expect(insideBindingPattern(before)).toBe(false);
  });

  test("an unterminated string after the keyword: not a binding element", () => {
    expect(insideBindingPattern("const { a = 'x, ")).toBe(false);
  });
});

describe("propertyStartsAsFunction", () => {
  const yes = (s: string, jsx = false) => propertyStartsAsFunction(s, { jsx });
  test("an object member whose value starts as a function", () => {
    expect(yes("a: () => 1")).toBe(true);
    expect(yes("'a-b': async () => {}")).toBe(true);
    expect(yes("[k]: function () {}")).toBe(true);
    expect(yes("a: <T,>(x: T) => x", true)).toBe(true);
    expect(yes('"a:b": (x) => x')).toBe(true);
  });
  test("anything else is not", () => {
    expect(yes("a: b ? () => 1 : 2")).toBe(false);
    expect(yes("get x(): () => void { return () => {}; }")).toBe(false);
    expect(yes("a: 1")).toBe(false);
    expect(yes("a")).toBe(false);
  });
});
