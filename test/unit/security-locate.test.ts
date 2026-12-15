import type { IndexedItem } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  type LocateClientLike,
  locateFindings,
  type QueryItemsParams,
  type QueryItemsResult,
} from "../../src/security/locate.js";
import type { ScanFinding } from "../../src/security/scope.js";

function finding(over: Partial<ScanFinding> = {}): ScanFinding {
  return {
    item_id: "i",
    service: "filesystem",
    type: "code_symbol",
    title: "t",
    pattern_name: "AWS key",
    pattern_category: "api_key",
    match_redacted: "AKIA…WXYZ",
    match_offset: 0,
    modified_at_ms: 5000,
    url: null,
    fingerprint: "fp",
    external_id: "e1",
    blame: null,
    ...over,
  };
}

function item(key: string, rawMeta: unknown): IndexedItem {
  return { indexPrimaryKey: key, rawMeta } as unknown as IndexedItem;
}

function page(items: IndexedItem[], next?: boolean): QueryItemsResult {
  return {
    items,
    ...(next ? { hasMore: true, nextCursor: { modifiedAt: 1, indexPrimaryKey: "k" } } : {}),
  };
}

const GOOD = { repoRoot: "/r", file: "a.ts", excerptStartLine: 3 };

describe("locateFindings", () => {
  it("gives non-code findings none, with no call", async () => {
    const calls: QueryItemsParams[] = [];
    const client: LocateClientLike = {
      queryItems: async (p) => {
        calls.push(p);
        return page([]);
      },
    };
    const out = await locateFindings([finding({ type: "email" })], client);
    expect(out).toEqual([{ kind: "none" }]);
    expect(calls).toHaveLength(0);
  });

  it("shares one window and one call between findings with the same modified_at_ms", async () => {
    const calls: QueryItemsParams[] = [];
    const client: LocateClientLike = {
      queryItems: async (p) => {
        calls.push(p);
        return page([
          item("filesystem:e1", GOOD),
          item("filesystem:e2", { ...GOOD, file: "b.ts" }),
        ]);
      },
    };
    const out = await locateFindings([finding(), finding({ external_id: "e2" })], client);
    expect(calls).toEqual([
      {
        services: ["filesystem"],
        types: ["code_symbol"],
        sinceMs: 4000,
        untilMs: 6000,
        limit: 200,
      },
    ]);
    expect(out[0]).toEqual({ kind: "code", repoRoot: "/r", file: "a.ts", startLine: 3 });
    expect(out[1]).toEqual({ kind: "code", repoRoot: "/r", file: "b.ts", startLine: 3 });
  });

  it("reports no-metadata for a missing or mistyped field", async () => {
    const client: LocateClientLike = {
      queryItems: async () =>
        page([
          item("filesystem:e1", { ...GOOD, excerptStartLine: "3" }),
          item("filesystem:e2", {}),
        ]),
    };
    const out = await locateFindings([finding(), finding({ external_id: "e2" })], client);
    expect(out).toEqual([
      { kind: "unknown", reason: "no-metadata" },
      { kind: "unknown", reason: "no-metadata" },
    ]);
  });

  it("leaves a finding not-looked-up when the page cap stops the lookup with more to read", async () => {
    let n = 0;
    const client: LocateClientLike = {
      queryItems: async () => {
        n++;
        return page([item("filesystem:other", GOOD)], true);
      },
    };
    const out = await locateFindings([finding()], client);
    expect(n).toBe(5);
    expect(out).toEqual([{ kind: "unknown", reason: "not-looked-up" }]);
  });

  it("reports changed only once the results are exhausted", async () => {
    let n = 0;
    const client: LocateClientLike = {
      queryItems: async () => {
        n++;
        return page([item("filesystem:other", GOOD)], n < 5);
      },
    };
    const out = await locateFindings([finding()], client);
    expect(n).toBe(5);
    expect(out).toEqual([{ kind: "unknown", reason: "changed" }]);
  });

  it("stops at 50 calls and never runs more than 4 at once", async () => {
    let calls = 0;
    let inflight = 0;
    let peak = 0;
    const client: LocateClientLike = {
      queryItems: async () => {
        calls++;
        inflight++;
        peak = Math.max(peak, inflight);
        await new Promise((r) => setTimeout(r, 1));
        inflight--;
        return page([]);
      },
    };
    const fs = Array.from({ length: 60 }, (_, i) =>
      finding({ modified_at_ms: i * 10_000, external_id: `e${i}` }),
    );
    const out = await locateFindings(fs, client);
    expect(calls).toBe(50);
    expect(peak).toBeLessThanOrEqual(4);
    expect(out.filter((l) => l.kind === "unknown" && l.reason === "not-looked-up")).toHaveLength(
      10,
    );
    expect(out.filter((l) => l.kind === "unknown" && l.reason === "changed")).toHaveLength(50);
  });

  it("never rejects: a failed call leaves its findings not-looked-up", async () => {
    const client: LocateClientLike = {
      queryItems: async () => {
        throw new Error("boom");
      },
    };
    await expect(locateFindings([finding()], client)).resolves.toEqual([
      { kind: "unknown", reason: "not-looked-up" },
    ]);
  });
});
