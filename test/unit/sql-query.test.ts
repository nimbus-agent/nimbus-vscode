import { describe, expect, it } from "vitest";
import { SQL_MAX, wrapWithLimit } from "../../src/sql/query.js";

const wrapped = (s: string) => {
  const r = wrapWithLimit(s);
  if (!r.ok) throw new Error(r.message);
  return r.sql;
};
const refused = (s: string) => {
  const r = wrapWithLimit(s);
  if (r.ok) throw new Error("expected a refusal");
  return r.message;
};

describe("wrapWithLimit", () => {
  it("wraps one statement, dropping one trailing semicolon", () => {
    expect(wrapped("SELECT 1")).toBe("SELECT * FROM (\nSELECT 1\n) LIMIT 501");
    expect(wrapped("SELECT 1; -- note")).toBe("SELECT * FROM (\nSELECT 1 -- note\n) LIMIT 501");
    expect(wrapped("with x as (select 1) select * from x;")).toContain(
      "with x as (select 1) select * from x\n) LIMIT 501",
    );
  });

  it("refuses a second statement, but not a semicolon inside quotes or comments", () => {
    expect(refused("SELECT 1; SELECT 2")).toContain("one statement");
    for (const s of [
      "SELECT ';' AS a",
      'SELECT "a;b"',
      "SELECT [x;] FROM t",
      "SELECT `a;b` FROM t",
      "/* ; */ SELECT 1",
      "SELECT 1 -- ; x\n",
    ]) {
      expect(wrapWithLimit(s).ok).toBe(true);
    }
  });

  it("refuses empty, comment-only, non-SELECT and too long", () => {
    expect(refused("   ")).toBeDefined();
    expect(refused("-- only a comment")).toBeDefined();
    expect(refused("/* x */")).toBeDefined();
    expect(refused("PRAGMA table_info(item)")).toContain("SELECT");
    expect(refused("DELETE FROM item")).toContain("SELECT");
    expect(wrapWithLimit("-- lead\nSELECT 1").ok).toBe(true);
    expect(refused(`SELECT '${"a".repeat(SQL_MAX)}'`)).toContain("20,000");
  });
});
