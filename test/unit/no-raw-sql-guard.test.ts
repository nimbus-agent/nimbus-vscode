import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";
import { listTsFiles } from "./helpers/source-scan.js";

// The one deliberate exception is the Raw SQL panel: the user writes the SQL,
// and src/sql/client.ts is its only call site. No extension feature may build
// on the index's schema, so nothing else may call it, or import that file.
const ROOT = join(__dirname, "..", "..");
const rel = (f: string): string => relative(ROOT, f).split(sep).join("/");

describe("raw SQL only in the SQL panel's client", () => {
  // Guard the call shape (`querySql(`), not the bare identifier, so a leftover
  // import alone cannot satisfy the test in reverse.
  test("querySql( appears only in src/sql/client.ts", () => {
    const offenders = listTsFiles(join(ROOT, "src"))
      .filter((f) => readFileSync(f, "utf8").includes("querySql("))
      .map(rel);
    expect(offenders).toEqual(["src/sql/client.ts"]);
  });

  test("only the SQL command imports it", () => {
    const importers = listTsFiles(join(ROOT, "src"))
      .filter((f) =>
        [...readFileSync(f, "utf8").matchAll(/from "(\.{1,2}\/[^"]+)\.js"/g)].some(
          (m) => rel(join(dirname(f), `${m[1]}.ts`)) === "src/sql/client.ts",
        ),
      )
      .map(rel)
      .sort();
    expect(importers).toEqual(["src/sql/commands.ts"]);
  });
});
