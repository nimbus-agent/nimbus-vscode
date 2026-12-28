import { describe, expect, it } from "vitest";
import { flattenSql, SQL_MAX, wrapWithLimit } from "../../src/sql/query.js";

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

describe("review fixes", () => {
  it("refuses an unclosed comment, quote or bracket (it would swallow the row cap)", () => {
    for (const s of [
      "SELECT 1) UNION ALL SELECT * FROM item /*",
      "SELECT 'abc",
      'SELECT "a',
      "SELECT [x",
      "SELECT `x",
    ]) {
      expect(refused(s)).toContain("not closed");
    }
  });

  it("a query opening with a quoted token gets the SELECT rule, not 'no SQL'", () => {
    expect(refused("'abc'")).toContain("SELECT");
    expect(refused('"col"')).toContain("SELECT");
  });
});

describe("flattenSql", () => {
  it("turns a multi-line query into one line that still means the same", () => {
    expect(flattenSql("-- daily counts\nSELECT source, count(*) FROM item\nGROUP BY source")).toBe(
      "/* daily counts */ SELECT source, count(*) FROM item GROUP BY source",
    );
    expect(flattenSql("SELECT id\r\nFROM item -- a */ b")).toBe(
      "SELECT id FROM item /* a * / b */",
    );
    expect(flattenSql("SELECT ';--' AS a")).toBe("SELECT ';--' AS a");
    expect(wrapWithLimit(flattenSql("-- c\nSELECT 1\n-- d")).ok).toBe(true);
  });
});

describe("a doubled quote is part of the text, not its end", () => {
  it.each(["SELECT 'it''s; one'", 'SELECT 1 AS "a"";b"', "SELECT 1 AS `a``;b`"])(
    "%s is one statement",
    (sql) => {
      expect(wrapped(sql)).toBe(`SELECT * FROM (\n${sql}\n) LIMIT 501`);
      expect(flattenSql(sql)).toBe(sql);
    },
  );

  it("so a text that ends in one is still open", () => {
    expect(refused("SELECT 'it''")).toContain("not closed");
  });

  it("but a bracketed name ends at the first ]", () => {
    expect(refused("SELECT 1 AS [a]]; SELECT 2")).toContain("one statement");
  });
});
