// Invalidating the cache: by path, by signal, while a collection is in flight, and after dispose.

import { describe, expect, test } from "vitest";
import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { createController } from "../../src/context/controller.js";
import type { SignalSection, SignalSpec } from "../../src/context/signals.js";
import { buildSnapshot, type ContextSnapshot } from "../../src/context/snapshot.js";
import { editor, harness, section, silentLog, snap } from "./helpers/context-controller-harness.js";

describe("createController", () => {
  test("does not cache a transient section — a caught Gateway hiccup must not pin itself in place", async () => {
    let calls = 0;
    const h = harness({
      collect: async () => {
        calls += 1;
        return {
          id: "blame",
          title: "History",
          rows: [{ label: "Blame unavailable: ECONNRESET", iconId: "error" }],
          transient: true,
        };
      },
    });
    await h.controller.collect(snap(1));
    await h.controller.collect(snap(2));
    expect(calls).toBe(2);
  });

  test("invalidating mid-flight means the next collection refetches, and the stale answer never lands in the cache", async () => {
    let calls = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      collect: async () => {
        calls += 1;
        if (calls === 1) await gate;
        return section(1);
      },
    });
    const first = h.controller.collect(snap(1));
    // Give runOne a turn to register its in-flight entry before invalidating.
    await Promise.resolve();
    h.controller.invalidatePath("src/a.ts");
    release?.();
    await first;
    // If the stale answer had landed in the cache despite the invalidation,
    // this second collection (same key) would be served from cache and
    // `calls` would stay at 1.
    await h.controller.collect(snap(2));
    expect(calls).toBe(2);
  });

  test("invalidatePath drops a related-shaped entry whose key never mentions the path", async () => {
    let calls = 0;
    const spec: SignalSpec = {
      id: "related",
      needsGateway: true,
      collect: async () => {
        calls += 1;
        return { id: "related", title: "Related", rows: [] };
      },
      // Keyed purely on the selected text — e.g. "parseWidget" — exactly like
      // relatedSection's real key once a selection is active: a key that
      // never contains "src/a.ts" anywhere in its text.
      cacheKey: () => "parseWidget",
    };
    const controller = createController({
      signals: [spec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: () => undefined,
      isVisible: () => true,
      log: silentLog as never,
    });
    await controller.collect(snap(1)); // snapshot path is "src/a.ts"
    controller.invalidatePath("src/a.ts");
    await controller.collect(snap(2));
    expect(calls).toBe(2);
  });

  test("evicts the oldest cache entry once the per-signal limit is exceeded", async () => {
    const calls: string[] = [];
    const spec: SignalSpec = {
      id: "blame",
      needsGateway: true,
      collect: async (s) => {
        calls.push(`${s.path}:${s.line}`);
        return section(1);
      },
      cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
    };
    const controller = createController({
      signals: [spec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: () => undefined,
      isVisible: () => true,
      log: silentLog as never,
      cacheLimit: 2,
    });
    await controller.collect(snap(1, 1));
    await controller.collect(snap(2, 2));
    await controller.collect(snap(3, 3)); // evicts line 1's entry (limit 2)
    await controller.collect(snap(4, 1)); // line 1 again: must recollect
    expect(calls).toEqual(["src/a.ts:1", "src/a.ts:2", "src/a.ts:3", "src/a.ts:1"]);
  });

  test("dispose tears down the connection subscription", () => {
    let subDisposed = false;
    const controller = createController({
      signals: [],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({
          dispose: () => {
            subDisposed = true;
          },
        }),
      },
      post: () => undefined,
      isVisible: () => true,
      log: silentLog as never,
    });
    controller.dispose();
    expect(subDisposed).toBe(true);
  });

  test("dispose fences a still-running collection's post — nothing reaches a torn-down view", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      collect: async () => {
        await gate;
        return section(1);
      },
    });
    const inFlightCollect = h.controller.collect(snap(1));
    h.controller.dispose();
    release?.();
    await inFlightCollect;
    const sections = h.posted.filter((p) => p.type === "section");
    expect(sections).toHaveLength(0);
  });

  test("a signal with no cache key is recollected every time, unlike a keyed one", async () => {
    let localCalls = 0;
    let gatewayCalls = 0;
    const localSpec: SignalSpec = {
      id: "problems",
      needsGateway: false,
      collect: async () => {
        localCalls += 1;
        return { id: "problems", title: "Problems", rows: [] };
      },
      cacheKey: () => undefined,
    };
    const gatewaySpec: SignalSpec = {
      id: "blame",
      needsGateway: true,
      collect: async () => {
        gatewayCalls += 1;
        return section(1);
      },
      cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
    };
    const controller = createController({
      signals: [localSpec, gatewaySpec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: () => undefined,
      isVisible: () => true,
      log: silentLog as never,
    });
    await controller.collect(snap(1));
    await controller.collect(snap(2));
    expect(localCalls).toBe(2);
    expect(gatewayCalls).toBe(1);
  });

  test("invalidateSignal clears only that signal's cache, leaving others intact", async () => {
    let blameCalls = 0;
    let relatedCalls = 0;
    const blameSpec: SignalSpec = {
      id: "blame",
      needsGateway: true,
      collect: async () => {
        blameCalls += 1;
        return section(1);
      },
      cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
    };
    const relatedSpec: SignalSpec = {
      id: "related",
      needsGateway: true,
      collect: async () => {
        relatedCalls += 1;
        return { id: "related", title: "Related", rows: [] };
      },
      cacheKey: (s) => s.path,
    };
    const controller = createController({
      signals: [blameSpec, relatedSpec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: () => undefined,
      isVisible: () => true,
      log: silentLog as never,
    });
    await controller.collect(snap(1));
    controller.invalidateSignal("blame");
    await controller.collect(snap(2));
    expect(blameCalls).toBe(2);
    expect(relatedCalls).toBe(1);
  });

  // The epoch is per signal, not one global counter. With a single counter, the
  // glue's per-repository-event invalidation of `git` also refused to cache —
  // and refused to coalesce — every in-flight `blame` and `related`, so under a
  // burst of git events the caches never filled at all.
  describe("per-signal invalidation epochs", () => {
    function twoGatewaySignals(collectBlame: () => Promise<SignalSection>) {
      let relatedCalls = 0;
      const blameSpec: SignalSpec = {
        id: "blame",
        needsGateway: true,
        collect: () => collectBlame(),
        cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
      };
      const relatedSpec: SignalSpec = {
        id: "related",
        needsGateway: true,
        collect: async () => {
          relatedCalls += 1;
          return { id: "related", title: "Related", rows: [] };
        },
        cacheKey: (s) => s.path,
      };
      const controller = createController({
        signals: [blameSpec, relatedSpec],
        signalDeps: {
          client: () => undefined,
          now: () => 0,
          searchLimit: () => 20,
          connectorHealth: () => ({ count: 0, names: [] }),
        },
        connection: {
          current: () => ({ kind: "connected" }) as ConnectionState,
          onState: () => ({ dispose: () => undefined }),
        },
        post: () => undefined,
        isVisible: () => true,
        log: silentLog as never,
      });
      return { controller, relatedCalls: () => relatedCalls };
    }

    test("invalidating one signal mid-flight still lets another's answer be cached", async () => {
      let blameCalls = 0;
      let release: (() => void) | undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const h = twoGatewaySignals(async () => {
        blameCalls += 1;
        if (blameCalls === 1) await gate;
        return section(1);
      });
      const first = h.controller.collect(snap(1));
      h.controller.invalidateSignal("related");
      release?.();
      await first;
      await h.controller.collect(snap(2));
      // 1, not 2: `related`'s invalidation says nothing about `blame`, so
      // blame's in-flight answer still landed in blame's cache.
      expect(blameCalls).toBe(1);
    });

    test("invalidating one signal does not break another's in-flight coalescing", async () => {
      let blameCalls = 0;
      let release: (() => void) | undefined;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const h = twoGatewaySignals(async () => {
        blameCalls += 1;
        await gate;
        return section(1);
      });
      const first = h.controller.collect(snap(1));
      h.controller.invalidateSignal("related");
      const second = h.controller.collect(snap(2));
      release?.();
      await Promise.all([first, second]);
      expect(blameCalls).toBe(1);
    });

    test("invalidating one signal still forces that signal to recollect", async () => {
      let blameCalls = 0;
      const h = twoGatewaySignals(async () => {
        blameCalls += 1;
        return section(1);
      });
      await h.controller.collect(snap(1));
      h.controller.invalidateSignal("blame");
      await h.controller.collect(snap(2));
      expect(blameCalls).toBe(2);
      expect(h.relatedCalls()).toBe(1);
    });
  });

  test("invalidateAll clears every signal's cache", async () => {
    let blameCalls = 0;
    let relatedCalls = 0;
    const blameSpec: SignalSpec = {
      id: "blame",
      needsGateway: true,
      collect: async () => {
        blameCalls += 1;
        return section(1);
      },
      cacheKey: (s) => (s.line === undefined ? undefined : `${s.path}:${s.line}`),
    };
    const relatedSpec: SignalSpec = {
      id: "related",
      needsGateway: true,
      collect: async () => {
        relatedCalls += 1;
        return { id: "related", title: "Related", rows: [] };
      },
      cacheKey: (s) => s.path,
    };
    const controller = createController({
      signals: [blameSpec, relatedSpec],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: () => undefined,
      isVisible: () => true,
      log: silentLog as never,
    });
    await controller.collect(snap(1));
    controller.invalidateAll();
    await controller.collect(snap(2));
    expect(blameCalls).toBe(2);
    expect(relatedCalls).toBe(2);
  });
});

describe("invalidation scope and the render fence", () => {
  const atPath = (generation: number, path: string): ContextSnapshot =>
    buildSnapshot({ generation, editor: { ...editor, path } });

  test("invalidatePath drops only that path's cached entries; another file's survive", async () => {
    const seen: string[] = [];
    const h = harness({
      collect: async (s) => {
        seen.push(s.path ?? "");
        return section(1);
      },
    });
    await h.controller.collect(atPath(1, "src/a.ts"));
    await h.controller.collect(atPath(2, "src/b.ts"));
    h.controller.invalidatePath("src/a.ts");
    await h.controller.collect(atPath(3, "src/b.ts")); // still cached
    await h.controller.collect(atPath(4, "src/a.ts")); // dropped, so fetched again
    expect(seen).toEqual(["src/a.ts", "src/b.ts", "src/a.ts"]);
  });

  test("another path's in-flight answer still posts, but an invalidation mid-flight keeps it out of the cache", async () => {
    // invalidatePath deletes only matching in-flight entries, yet it moves
    // EVERY signal's epoch — so b's answer, already on its way, reaches the
    // view but is not trusted enough to cache.
    const seen: string[] = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const h = harness({
      collect: async (s) => {
        seen.push(s.path ?? "");
        if (seen.length === 1) await gate;
        return section(seen.length);
      },
    });
    const first = h.controller.collect(atPath(1, "src/b.ts"));
    await Promise.resolve();
    h.controller.invalidatePath("src/a.ts");
    release?.();
    await first;
    const sections = h.posted.filter((m) => m.type === "section");
    expect(sections.map((m) => m.section?.rows.length)).toEqual([1]);
    await h.controller.collect(atPath(2, "src/b.ts"));
    expect(seen).toEqual(["src/b.ts", "src/b.ts"]);
  });

  test("a render overtaken while its local reads resolve is never posted", async () => {
    // Collection 1's local read is slow; collection 2 starts and renders first.
    // When collection 1 finally resumes, its snapshot is no longer the current
    // one — posting it would repaint the panel with the line the user left.
    const posted: Array<{ type: string; generation?: number }> = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let calls = 0;
    const controller = createController({
      signals: [
        {
          id: "problems",
          needsGateway: false,
          collect: async () => {
            calls += 1;
            if (calls === 1) await gate;
            return { id: "problems", title: "Problems", rows: [] };
          },
          cacheKey: () => undefined,
        },
      ],
      signalDeps: {
        client: () => undefined,
        now: () => 0,
        searchLimit: () => 20,
        connectorHealth: () => ({ count: 0, names: [] }),
      },
      connection: {
        current: () => ({ kind: "connected" }) as ConnectionState,
        onState: () => ({ dispose: () => undefined }),
      },
      post: (m) => posted.push(m as { type: string; generation?: number }),
      isVisible: () => true,
      log: silentLog as never,
    });
    const first = controller.collect(snap(1, 1));
    await controller.collect(snap(2, 2));
    release?.();
    await first;
    expect(calls).toBe(2);
    expect(posted.map((m) => [m.type, m.generation])).toEqual([["render", 2]]);
  });
});
