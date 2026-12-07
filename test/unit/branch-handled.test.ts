import { describe, expect, it } from "vitest";
import { createHandledStore, handledState, prKeyOf } from "../../src/branch/handled.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import type { MementoLike } from "../../src/vscode-shim.js";

function memento(initial: Record<string, unknown> = {}): MementoLike & {
  data: Record<string, unknown>;
} {
  const data = { ...initial };
  return {
    data,
    get: <T>(key: string, def?: T) => (key in data ? (data[key] as T) : def),
    update: async (key, value) => {
      data[key] = value;
    },
  };
}

function thread(lastActivityAt: number): ReviewThread {
  return {
    key: "t1",
    root: {} as ReviewThread["root"],
    replies: [],
    path: null,
    line: null,
    lastActivityAt,
  };
}

describe("handledState", () => {
  it("is open without a mark", () => {
    expect(handledState(thread(10), new Map())).toBe("open");
  });
  it("is handled when activity does not exceed the mark", () => {
    expect(handledState(thread(10), new Map([["t1", 10]]))).toBe("handled");
  });
  it("is reopened when activity is newer than the mark", () => {
    expect(handledState(thread(11), new Map([["t1", 10]]))).toBe("reopened");
  });
});

describe("createHandledStore", () => {
  const pr = prKeyOf("github", "42");

  it("builds the pr key", () => {
    expect(pr).toBe("github:42");
  });

  it("round-trips a mark and unmarks only that key", async () => {
    const store = createHandledStore(memento());
    await store.mark(pr, "a", 1);
    await store.mark(pr, "b", 2);
    expect([...store.marks(pr)]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
    await store.unmark(pr, "a");
    expect([...store.marks(pr)]).toEqual([["b", 2]]);
  });

  it("keeps PRs independent", async () => {
    const store = createHandledStore(memento());
    await store.mark("s:1", "a", 1);
    expect(store.marks("s:2").size).toBe(0);
  });

  it("fails closed on malformed stored values", () => {
    const key = `nimbus.branch.handled:${pr}`;
    for (const bad of ["x", null, []]) {
      expect(createHandledStore(memento({ [key]: bad })).marks(pr).size).toBe(0);
    }
    const mixed = { a: "y", b: Number.NaN, c: Number.POSITIVE_INFINITY, d: 5 };
    expect([...createHandledStore(memento({ [key]: mixed })).marks(pr)]).toEqual([["d", 5]]);
  });

  it("treats prototype-ish thread keys as ordinary keys", async () => {
    const store = createHandledStore(memento());
    for (const [i, k] of ["__proto__", "constructor", "toString"].entries()) {
      await store.mark(pr, k, i + 1);
    }
    const marks = store.marks(pr);
    expect(marks.get("__proto__")).toBe(1);
    expect(marks.get("constructor")).toBe(2);
    expect(marks.get("toString")).toBe(3);
  });
});
