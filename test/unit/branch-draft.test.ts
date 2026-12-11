import type { IndexedItem, RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CiQueryLike } from "../../src/branch/ci.js";
import { readPrDraft } from "../../src/branch/draft.js";

const T = 1_700_000_000_000;

const pr: RefCandidate = {
  id: "github:acme/widgets#42",
  service: "github",
  type: "pr",
  title: "Add widgets",
  url: null,
  modified_at: T,
};

function item(key: string, rawMeta?: Record<string, unknown>): IndexedItem {
  return {
    id: key,
    indexPrimaryKey: key,
    service: "github",
    itemType: "pr",
    name: key,
    ...(rawMeta ? { rawMeta } : {}),
  } as IndexedItem;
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

describe("readPrDraft", () => {
  it("asks one page of pr items at exactly the PR's modified_at", async () => {
    const { client, calls } = fake([]);
    await readPrDraft(client, pr);
    expect(calls).toEqual([
      { services: ["github"], types: ["pr"], sinceMs: T, untilMs: T, limit: 50 },
    ]);
  });

  it("returns true / false from rawMeta.draft of the item whose indexPrimaryKey is pr.id", async () => {
    const other = item("github:acme/widgets#7", { draft: true });
    expect(await readPrDraft(fake([other, item(pr.id, { draft: false })]).client, pr)).toBe(false);
    expect(await readPrDraft(fake([item(pr.id, { draft: true })]).client, pr)).toBe(true);
  });

  it("undefined when rawMeta has no draft, a non-boolean draft, no rawMeta, or no matching item", async () => {
    expect(await readPrDraft(fake([item(pr.id, { state: "open" })]).client, pr)).toBeUndefined();
    expect(await readPrDraft(fake([item(pr.id, { draft: "true" })]).client, pr)).toBeUndefined();
    expect(await readPrDraft(fake([item(pr.id)]).client, pr)).toBeUndefined();
    expect(
      await readPrDraft(fake([item("github:acme/widgets#7", { draft: true })]).client, pr),
    ).toBeUndefined();
  });

  it("rejects when queryItems rejects", async () => {
    const client: CiQueryLike = {
      queryItems: async () => {
        throw new Error("socket closed");
      },
    };
    await expect(readPrDraft(client, pr)).rejects.toThrow("socket closed");
  });
});
