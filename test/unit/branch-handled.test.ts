import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  createHandledStore,
  type HandledMark,
  handledState,
  MAX_MARK_IDS,
  markOf,
  prKeyOf,
} from "../../src/branch/handled.js";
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

const entry = (id: string): ReviewEntry => ({ id }) as ReviewEntry;

function thread(lastActivityAt: number, ids: readonly string[] = ["r"]): ReviewThread {
  const [root = "r", ...replies] = ids;
  return {
    key: "t1",
    root: entry(root),
    replies: replies.map(entry),
    path: null,
    line: null,
    lastActivityAt,
  };
}

const marks = (m: HandledMark) => new Map([["t1", m]]);

describe("handledState", () => {
  it("is open without a mark", () => {
    expect(handledState(thread(10), new Map())).toBe("open");
  });

  describe("a legacy mark (no ids)", () => {
    it("is handled when activity does not exceed the mark", () => {
      expect(handledState(thread(10), marks({ at: 10 }))).toBe("handled");
    });
    it("is reopened when activity is newer than the mark", () => {
      expect(handledState(thread(11), marks({ at: 10 }))).toBe("reopened");
    });
  });

  describe("an id-set mark", () => {
    it("a new entry id re-opens even when its timestamp is older than the mark", () => {
      const m = markOf(thread(10, ["r", "a"]));
      expect(handledState(thread(5, ["r", "a", "late"]), marks(m))).toBe("reopened");
    });
    it("a removed entry id does not re-open", () => {
      const m = markOf(thread(10, ["r", "a", "b"]));
      expect(handledState(thread(10, ["r", "b"]), marks(m))).toBe("handled");
    });
    it("same ids are handled regardless of lastActivityAt", () => {
      const m = markOf(thread(10, ["r", "a"]));
      expect(handledState(thread(99, ["r", "a"]), marks(m))).toBe("handled");
    });
  });
});

describe("markOf", () => {
  it("records the last activity and the root and reply ids", () => {
    expect(markOf(thread(7, ["r", "a", "b"]))).toEqual({ at: 7, ids: ["r", "a", "b"] });
  });
});

describe("createHandledStore", () => {
  const pr = prKeyOf("github", "42");
  const key = `nimbus.branch.handled:${pr}`;

  it("builds the pr key", () => {
    expect(pr).toBe("github:42");
  });

  it("stores a new mark as { at, ids } and unmarks only that key", async () => {
    const m = memento();
    const store = createHandledStore(m);
    await store.mark(pr, "a", { at: 1, ids: ["x"] });
    await store.mark(pr, "b", { at: 2, ids: ["y", "z"] });
    expect(m.data[key]).toEqual({ a: { at: 1, ids: ["x"] }, b: { at: 2, ids: ["y", "z"] } });
    await store.unmark(pr, "a");
    expect([...store.marks(pr)]).toEqual([["b", { at: 2, ids: ["y", "z"] }]]);
  });

  it("reads a legacy numeric mark as { at } with no ids key", () => {
    const read = createHandledStore(memento({ [key]: { a: 5 } }))
      .marks(pr)
      .get("a");
    expect(read).toEqual({ at: 5 });
    expect(read).not.toHaveProperty("ids");
  });

  it("marking thread B leaves thread A's legacy mark stored as a bare number", async () => {
    const m = memento({ [key]: { a: 5 } });
    await createHandledStore(m).mark(pr, "b", { at: 9, ids: ["q"] });
    expect(m.data[key]).toEqual({ a: 5, b: { at: 9, ids: ["q"] } });
  });

  it("unmarking B leaves A's legacy number intact", async () => {
    const m = memento({ [key]: { a: 5, b: { at: 9, ids: ["q"] } } });
    await createHandledStore(m).unmark(pr, "b");
    expect(m.data[key]).toEqual({ a: 5 });
  });

  it("keeps PRs independent", async () => {
    const store = createHandledStore(memento());
    await store.mark("s:1", "a", { at: 1, ids: ["x"] });
    expect(store.marks("s:2").size).toBe(0);
  });

  it("fails closed on malformed stored values", () => {
    for (const bad of ["x", null, []]) {
      expect(createHandledStore(memento({ [key]: bad })).marks(pr).size).toBe(0);
    }
    const mixed = {
      a: "y",
      b: Number.NaN,
      c: Number.POSITIVE_INFINITY,
      d: 5,
      e: { at: 1, ids: [] },
      f: { at: 1, ids: [1] },
      g: { at: 1, ids: Array(MAX_MARK_IDS + 1).fill("x") },
      h: { at: Number.NaN, ids: ["a"] },
      i: { ids: ["a"] },
      j: [1],
      k: "5",
      l: { at: 3, ids: ["ok"] },
    };
    expect([...createHandledStore(memento({ [key]: mixed })).marks(pr)]).toEqual([
      ["d", { at: 5 }],
      ["l", { at: 3, ids: ["ok"] }],
    ]);
  });

  it("treats prototype-ish thread keys as ordinary keys", async () => {
    const store = createHandledStore(memento());
    for (const [i, k] of ["__proto__", "constructor", "toString"].entries()) {
      await store.mark(pr, k, { at: i + 1, ids: ["x"] });
    }
    const read = store.marks(pr);
    expect(read.get("__proto__")?.at).toBe(1);
    expect(read.get("constructor")?.at).toBe(2);
    expect(read.get("toString")?.at).toBe(3);
  });
});
