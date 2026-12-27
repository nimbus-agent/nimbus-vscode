import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { describe, expect, test } from "vitest";
import { listTsFiles, SRC } from "./helpers/source-scan.js";

// A fully trusted MarkdownString runs any command its text links to. A hover that
// needs a link names the commands it allows (`enabledCommands`).
describe("no fully trusted Markdown", () => {
  test("isTrusted is set to true nowhere in src/", () => {
    const offenders = listTsFiles(SRC)
      .filter((f) => /\bisTrusted\s*[=:]\s*true\b/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f).split(sep).join("/"));
    expect(offenders).toEqual([]);
  });
});
