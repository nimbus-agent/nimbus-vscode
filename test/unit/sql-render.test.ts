import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { cellText, errorText, renderRows, sqlTitle } from "../../src/sql/render.js";

describe("cellText", () => {
  it("values", () => {
    expect(cellText(null)).toBe("null");
    expect(cellText(3)).toBe("3");
    expect(cellText(true)).toBe("true");
    expect(cellText({ 0: 1, 1: 2 })).toBe("(blob)");
    expect(cellText("Ann <ann@x.io>")).toBe("Ann (an address)");
    expect(cellText("a|b")).toContain("\\|");
    const long = cellText(`x\ny${"z".repeat(300)}`);
    expect(long).not.toContain("\n");
    expect(long.length).toBeLessThan(215);
  });
});

describe("renderRows", () => {
  it("the note, the SQL fenced, the table", () => {
    const out = renderRows("SELECT ``` AS a", [{ a: 1, "x@y.io": "b" }]);
    expect(out).toContain("reads the local database directly");
    expect(out).toContain("````\nSELECT ``` AS a\n````");
    expect(out).toContain("| a | (an address) |");
    expect(out).toContain("1 row");
  });

  it("none, more than 500, more than 50 columns", () => {
    expect(renderRows("SELECT 1", [])).toContain("No rows.");
    const many = renderRows(
      "SELECT 1",
      Array.from({ length: 501 }, (_, i) => ({ i })),
    );
    expect(many).toContain("more than 500 rows");
    expect(
      many
        .split("\n")
        .filter((l) => l.startsWith("| ") && !l.startsWith("| i") && !l.startsWith("| ---")),
    ).toHaveLength(500);
    const wide = renderRows("SELECT 1", [
      Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`c${i}`, i])),
    ]);
    expect(wide).toContain("10 more columns");
  });
});

describe("sqlTitle and errorText", () => {
  it("titles", () => {
    expect(sqlTitle("SELECT count(*) FROM item\nWHERE x")).toBe(
      "Index SQL — SELECT count(*) FROM item.md",
    );
    expect(sqlTitle("???")).toBe("Index SQL.md");
  });

  it("errors", () => {
    const forbidden = errorText(
      new JsonRpcError("Statement contains a forbidden keyword", -32602, undefined),
    );
    expect(forbidden).toContain("forbidden keyword");
    expect(forbidden).toContain("anywhere");
    expect(errorText(new JsonRpcError("no such table: $(x)", -32603, undefined))).toContain(
      String.raw`\$(x)`,
    );
    expect(errorText(new Error("socket"))).not.toContain("socket");
    expect(
      errorText(
        new JsonRpcError("Disallowed PRAGMA in statement: journal_mode", -32602, undefined),
      ),
    ).toContain("anywhere");
  });
});
