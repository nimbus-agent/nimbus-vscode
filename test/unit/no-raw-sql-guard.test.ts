import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";

// Stage 1 exposed typed methods for what the extension used to reach via raw
// SQL. Guard the call shape (`querySql(`), not the bare identifier, so a
// leftover import alone cannot satisfy the test in reverse.
function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(p));
    else if (entry.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

// The one deliberate exception is the Raw SQL panel: the user writes the SQL,
// and src/sql/client.ts is its only call site. No extension feature may build
// on the index's schema, so nothing else may call it, or import that file.
const ROOT = join(__dirname, "..", "..");
const rel = (f: string): string => relative(ROOT, f).split(sep).join("/");

describe("raw SQL only in the SQL panel's client", () => {
  test("querySql( appears only in src/sql/client.ts", () => {
    const offenders = listTsFiles(join(ROOT, "src"))
      .filter((f) => readFileSync(f, "utf8").includes("querySql("))
      .map(rel);
    expect(offenders).toEqual(["src/sql/client.ts"]);
  });

  test("only the SQL command and extension.ts import it", () => {
    const importers = listTsFiles(join(ROOT, "src"))
      .filter(
        (f) =>
          /from "\.{1,2}\/(sql\/)?client\.js"/.test(readFileSync(f, "utf8")) &&
          readFileSync(f, "utf8").includes("runIndexSql"),
      )
      .map(rel)
      .sort();
    expect(importers).toEqual(["src/extension.ts", "src/sql/commands.ts"]);
  });
});
