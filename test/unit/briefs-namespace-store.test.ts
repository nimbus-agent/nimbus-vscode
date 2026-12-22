import { describe, expect, test } from "vitest";

import { createNamespaceStore, memoryFolder } from "../../src/briefs/namespace-store.js";
import { FakeMemento } from "./helpers/fake-memento.js";

describe("memoryFolder", () => {
  test("the sole root is used when there is no editor", () => {
    expect(memoryFolder(undefined, ["/home/dev/a"])).toBe("/home/dev/a");
  });

  test("the active editor picks its own root out of several", () => {
    expect(memoryFolder("/home/dev/b/src/x.ts", ["/home/dev/a", "/home/dev/b"])).toBe(
      "/home/dev/b",
    );
  });

  // The whole point of keying per folder: with no editor and several roots
  // there is no unambiguous project, so nothing is recalled and the prefill
  // falls through to the setting. A namespace from another project is a guess.
  test("no editor and several roots yields no folder", () => {
    expect(memoryFolder(undefined, ["/home/dev/a", "/home/dev/b"])).toBeUndefined();
  });

  test("no roots at all yields no folder", () => {
    expect(memoryFolder("/tmp/scratch.ts", [])).toBeUndefined();
  });
});

describe("namespace store", () => {
  test("a namespace remembered for one folder is not recalled for another", async () => {
    const store = createNamespaceStore(new FakeMemento());
    await store.remember("/home/dev/a", "billing");
    expect(store.recall("/home/dev/a")).toBe("billing");
    expect(store.recall("/home/dev/b")).toBeUndefined();
  });

  test("an unknown folder recalls nothing", () => {
    expect(createNamespaceStore(new FakeMemento()).recall(undefined)).toBeUndefined();
  });

  test("nothing is written without a folder", async () => {
    const m = new FakeMemento();
    await createNamespaceStore(m).remember(undefined, "billing");
    expect(m.store.size).toBe(0);
  });

  test("an empty namespace is never remembered", async () => {
    const m = new FakeMemento();
    await createNamespaceStore(m).remember("/home/dev/a", "");
    expect(m.store.size).toBe(0);
  });

  // Stored state is external data, exactly as skip-store treats it.
  test("a non-string stored value is ignored rather than returned", () => {
    const m = new FakeMemento();
    m.store.set("nimbus.briefs.namespace:/home/dev/a", 42);
    expect(createNamespaceStore(m).recall("/home/dev/a")).toBeUndefined();
  });
});
