import { describe, expect, test } from "vitest";
import {
  type PackageEditor,
  suggestedPackage,
  validatePackageName,
} from "../../src/deps/package-name.js";

const MANIFEST = [
  "{",
  '  "name": "app",',
  '  "version": "1.0.0",',
  '  "scripts": {',
  '    "build": "tsc"',
  "  },",
  '  "dependencies": {',
  '    "lodash": "^4.17.21",',
  '    "@acme/ui": "1.2.0"',
  "  },",
  '  "main": "dist/index.js"',
  "}",
];

const at = (line: number, over: Partial<PackageEditor> = {}): PackageEditor => ({
  fileName: "C:\\w\\pay\\package.json",
  selectionText: "",
  line,
  lineAt: (i) => MANIFEST[i] ?? "",
  ...over,
});

describe("validatePackageName", () => {
  test("accepts names from any ecosystem, trimmed, up to 214 characters", () => {
    for (const ok of ["lodash", "@acme/ui", " org.acme:pay ", "a".repeat(214)]) {
      expect(validatePackageName(ok)).toBeUndefined();
    }
  });

  test("refuses an empty, overlong or spaced name, and an invisible character", () => {
    for (const bad of ["", "  ", "a".repeat(215), "two words", "a\nb", "a\u200bb"]) {
      expect(validatePackageName(bad)).toBeTypeOf("string");
    }
  });
});

describe("suggestedPackage", () => {
  test("a dependency line gives its key, with or without a trailing comma", () => {
    expect(suggestedPackage(at(7))).toBe("lodash");
    expect(suggestedPackage(at(8))).toBe("@acme/ui");
    expect(suggestedPackage(at(7, { fileName: "/w/pay/package.json" }))).toBe("lodash");
  });

  test("a script, a top-level field, a section's own line and a brace give nothing", () => {
    for (const line of [0, 1, 2, 4, 6, 9, 10, 11]) expect(suggestedPackage(at(line))).toBe("");
  });

  test("a line outside every object gives nothing", () => {
    expect(suggestedPackage(at(0, { lineAt: () => '"lodash": "1"' }))).toBe("");
  });

  test("a valid selection wins in any file; an invalid one is ignored", () => {
    expect(suggestedPackage(at(7, { fileName: "a.ts", selectionText: " react " }))).toBe("react");
    expect(suggestedPackage(at(7, { selectionText: "two words" }))).toBe("lodash");
    expect(suggestedPackage(at(7, { fileName: "a.ts", selectionText: "two words" }))).toBe("");
  });

  const entry = (line: string): string =>
    suggestedPackage(at(1, { lineAt: (i) => (i === 0 ? '"dependencies": {' : line) }));

  test("an entry line may have space and one comma around its end, and nothing else", () => {
    for (const ok of [
      '"a":"1"',
      ' "a" : "" , ',
      '"a": "1"   ',
      '"a": "1",\t\r',
      '"a": "1" \u00a0,',
    ]) {
      expect(entry(ok)).toBe("a");
    }
    for (const bad of [
      "",
      "   ",
      '"a": "1",,',
      '"a": "1" , ,',
      '"a": "1" x',
      '"a": "1", x',
      '"a": "1',
      '"a": 1,',
      '"": "1"',
      '"a\\b": "1"',
    ]) {
      expect(entry(bad)).toBe("");
    }
  });

  test("a very long entry line is read, and a near miss of one is refused without stalling", () => {
    const gap = " ".repeat(100_000);
    expect(entry(`${gap}"a"${gap}:${gap}"1"${gap},${gap}`)).toBe("a");
    expect(entry(`"a": "1"${gap}x`)).toBe("");
    expect(entry(`"a": "1",${gap}x`)).toBe("");
  });

  test("another JSON file and no editor give nothing", () => {
    expect(suggestedPackage(at(7, { fileName: "/w/my-package.json" }))).toBe("");
    expect(suggestedPackage(undefined)).toBe("");
  });
});
