import type { IndexedItem, RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  type CiConclusion,
  type CiQueryLike,
  isFinal,
  readConclusion,
} from "../../src/branch/ci.js";

const run: RefCandidate = {
  id: "run-1",
  service: "github",
  type: "ci_run",
  title: "CI",
  url: null,
  modified_at: 1_700_000_000_000,
};

function item(key: string, rawMeta?: Record<string, unknown>): IndexedItem {
  return {
    id: run.id,
    indexPrimaryKey: key,
    ...(rawMeta ? { rawMeta } : {}),
  } as unknown as IndexedItem;
}

function fake(items: IndexedItem[]): { client: CiQueryLike; calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    client: {
      queryItems: async (p) => {
        calls.push(p);
        return { items };
      },
    },
  };
}

describe("readConclusion", () => {
  it("queries one service, one type, the candidate's exact time, limit 50", async () => {
    const { client, calls } = fake([]);
    await readConclusion(client, run);
    expect(calls).toEqual([
      {
        services: [run.service],
        types: ["ci_run"],
        sinceMs: run.modified_at,
        untilMs: run.modified_at,
        limit: 50,
      },
    ]);
  });

  it("matches on indexPrimaryKey, not id", async () => {
    const { client } = fake([
      item("other:run-1", { conclusion: "success" }),
      item(run.id, { conclusion: "failure" }),
    ]);
    expect(await readConclusion(client, run)).toBe("failure");
  });

  it('an unrecognised or missing conclusion is "unknown"', async () => {
    expect(await readConclusion(fake([item(run.id, { conclusion: "skipped" })]).client, run)).toBe(
      "unknown",
    );
    expect(await readConclusion(fake([item(run.id)]).client, run)).toBe("unknown");
    expect(await readConclusion(fake([]).client, run)).toBe("unknown");
  });
});

describe("isFinal", () => {
  it("is true for exactly success, failure, cancelled", () => {
    const all: CiConclusion[] = ["success", "failure", "cancelled", "running", "unknown"];
    expect(all.filter(isFinal)).toEqual(["success", "failure", "cancelled"]);
  });
});
