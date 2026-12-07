import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { buildThreads, isBotThread } from "../../src/branch/threads.js";

function entry(o: {
  id: string;
  inReplyTo?: string | null;
  path?: string | null;
  line?: number | null;
  modifiedAt?: number;
  authorName?: string | null;
}): ReviewEntry {
  return {
    id: o.id,
    authorId: null,
    authorName: o.authorName ?? null,
    state: null,
    kind: null,
    path: o.path ?? null,
    line: o.line ?? null,
    inReplyTo: o.inReplyTo ?? null,
    body: null,
    url: null,
    modifiedAt: o.modifiedAt ?? 0,
  };
}

describe("buildThreads", () => {
  it("a reply to a reply nests under the root", () => {
    const threads = buildThreads([
      entry({ id: "c", inReplyTo: "b", modifiedAt: 3 }),
      entry({ id: "a", modifiedAt: 1 }),
      entry({ id: "b", inReplyTo: "a", modifiedAt: 2 }),
    ]);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.key).toBe("a");
    expect(threads[0]?.replies.map((r) => r.id)).toEqual(["b", "c"]);
  });

  it("an orphan reply becomes its own thread", () => {
    const threads = buildThreads([entry({ id: "x", inReplyTo: "missing" })]);
    expect(threads.map((t) => t.key)).toEqual(["x"]);
    expect(threads[0]?.replies).toEqual([]);
  });

  it("a cycle terminates", () => {
    const threads = buildThreads([
      entry({ id: "a", inReplyTo: "b" }),
      entry({ id: "b", inReplyTo: "a" }),
    ]);
    const total = threads.reduce((n, t) => n + 1 + t.replies.length, 0);
    expect(total).toBe(2);
  });

  it("orders by path then line, line-less last, ties oldest first", () => {
    const threads = buildThreads([
      entry({ id: "b5", path: "b.ts", line: 5 }),
      entry({ id: "a9", path: "a.ts", line: 9 }),
      entry({ id: "a2", path: "a.ts", line: 2, modifiedAt: 1 }),
      entry({ id: "none" }),
      entry({ id: "a2n", path: "a.ts", line: 2, modifiedAt: 5 }),
    ]);
    expect(threads.map((t) => t.key)).toEqual(["a2", "a2n", "a9", "b5", "none"]);
  });

  it("a line-less comment sorts after numbered lines in the same path", () => {
    const threads = buildThreads([
      entry({ id: "n", path: "a.ts" }),
      entry({ id: "l", path: "a.ts", line: 3 }),
    ]);
    expect(threads.map((t) => t.key)).toEqual(["l", "n"]);
  });

  it("puts every bot thread after every human one, each side in the usual order", () => {
    const threads = buildThreads([
      entry({ id: "bot-a1", path: "a.ts", line: 1, authorName: "coderabbitai[bot]" }),
      entry({ id: "conv", authorName: "ann" }),
      entry({ id: "bot-conv", authorName: "sonarqubecloud[bot]" }),
      entry({ id: "b9", path: "b.ts", line: 9, authorName: "bob" }),
    ]);
    expect(threads.map((t) => t.key)).toEqual(["b9", "conv", "bot-a1", "bot-conv"]);
  });

  it("isBotThread is the root author's [bot] suffix, any case; a bot reply does not count", () => {
    const [human] = buildThreads([
      entry({ id: "h", authorName: "ann" }),
      entry({ id: "r", inReplyTo: "h", authorName: "helper[bot]" }),
    ]);
    expect(human && isBotThread(human)).toBe(false);
    for (const name of ["renovate[bot]", "Dependabot[BOT]"]) {
      const [t] = buildThreads([entry({ id: "b", authorName: name })]);
      expect(t && isBotThread(t)).toBe(true);
    }
    for (const name of [null, "robot", "bot", "[bot]x"]) {
      const [t] = buildThreads([entry({ id: "n", authorName: name })]);
      expect(t && isBotThread(t)).toBe(false);
    }
  });

  it("lastActivityAt is the newest modifiedAt in the thread", () => {
    const threads = buildThreads([
      entry({ id: "a", modifiedAt: 1 }),
      entry({ id: "b", inReplyTo: "a", modifiedAt: 9 }),
    ]);
    expect(threads[0]?.lastActivityAt).toBe(9);
  });
});
