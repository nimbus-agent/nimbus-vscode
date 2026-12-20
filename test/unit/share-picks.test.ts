import { describe, expect, it } from "vitest";
import { inboxItems, shareItems } from "../../src/share/picks.js";
import { inboxRow, NOW, record, shareFile } from "./share-fixtures.js";

const UNESCAPED = /(?<!\\)\$\(/;

describe("shareItems", () => {
  it("kind · sink · created · expires", () => {
    const [item] = shareItems([record()], NOW);
    expect(item?.label).toContain("transcript");
    expect(item?.description).toContain("file");
    expect(item?.detail).toContain("expires");
    const [never] = shareItems([record({ expiresAt: null, kind: "$(zap)" })], NOW);
    expect(never?.detail).toContain("never expires");
    expect(never?.label).not.toMatch(UNESCAPED);
  });
});

describe("inboxItems", () => {
  it("origin, hops, kind, received; an address hidden", () => {
    const [item] = inboxItems([inboxRow({ hops: 2 })], NOW);
    expect(item?.label).toBe("alice-gw");
    expect(item?.description).toContain("2 hops");
    expect(item?.description).toContain("transcript");
    expect(item?.detail).toContain("received");
    const [hidden] = inboxItems(
      [inboxRow({ originLabel: "dana@example.com", share: shareFile() })],
      NOW,
    );
    expect(hidden?.label).not.toContain("dana@example.com");
  });
});
