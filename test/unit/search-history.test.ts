import { describe, expect, test } from "vitest";
import { createSearchHistory } from "../../src/search-history.js";
import type { MementoLike } from "../../src/vscode-shim.js";

function memento(): MementoLike & { data: Map<string, unknown>; failNext: boolean } {
  const data = new Map<string, unknown>();
  const m = {
    data,
    failNext: false,
    get<T>(key: string, defaultValue?: T): T | undefined {
      return data.has(key) ? (data.get(key) as T) : defaultValue;
    },
    update(key: string, value: unknown): Thenable<void> {
      if (m.failNext) return Promise.reject(new Error("boom"));
      data.set(key, value);
      return Promise.resolve();
    },
  };
  return m;
}

describe("createSearchHistory", () => {
  test("record caps at 20, newest first", async () => {
    const h = createSearchHistory(memento());
    for (let i = 0; i < 25; i++) await h.record(`query ${i}`);
    expect(h.recent()).toHaveLength(20);
    expect(h.recent()[0]).toBe("query 24");
    expect(h.recent()[19]).toBe("query 5");
  });

  test("record dedupes case-insensitively, keeping the newest text", async () => {
    const h = createSearchHistory(memento());
    await h.record("Foo ");
    await h.record("foo");
    expect(h.recent()).toEqual(["foo"]);
  });

  test("save limit and duplicates", async () => {
    const h = createSearchHistory(memento());
    for (let i = 0; i < 50; i++) expect(await h.save(`q${i}`)).toBe("saved");
    expect(await h.save("one more")).toBe("limit");
    expect(await h.save("Q3")).toBe("already-saved");
    expect(h.saved()).toHaveLength(50);
    expect(h.saved()[0]).toBe("q0");
  });

  test("forget, unsave, clearRecent", async () => {
    const h = createSearchHistory(memento());
    await h.record("a1");
    await h.record("b1");
    await h.save("s1");
    await h.forget("A1");
    expect(h.recent()).toEqual(["b1"]);
    await h.unsave(" S1 ");
    expect(h.saved()).toEqual([]);
    await h.save("s2");
    await h.clearRecent();
    expect(h.recent()).toEqual([]);
    expect(h.saved()).toEqual(["s2"]);
  });

  test("update rejections propagate", async () => {
    const m = memento();
    const h = createSearchHistory(m);
    m.failNext = true;
    await expect(h.record("abc")).rejects.toThrow("boom");
    await expect(h.save("abc")).rejects.toThrow("boom");
  });

  test("sees writes from another window", async () => {
    const m = memento();
    const h = createSearchHistory(m);
    expect(h.recent()).toEqual([]);
    m.data.set("nimbus.search.recent", ["elsewhere"]);
    expect(h.recent()).toEqual(["elsewhere"]);
    await h.record("here");
    expect(h.recent()).toEqual(["here", "elsewhere"]);
  });

  test("invalid stored entries are dropped", () => {
    const m = memento();
    m.data.set("nimbus.search.recent", ["a", 3, null]);
    m.data.set("nimbus.search.saved", "not an array");
    const h = createSearchHistory(m);
    expect(h.recent()).toEqual(["a"]);
    expect(h.saved()).toEqual([]);
  });

  test("empty queries are ignored", async () => {
    const h = createSearchHistory(memento());
    await h.record("   ");
    await h.save("");
    expect(h.recent()).toEqual([]);
    expect(h.saved()).toEqual([]);
  });
});
