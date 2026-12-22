// When the watcher ticks, what a stale or failed tick does, and its listeners.

import type { ItemsResolveRefResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { BranchState } from "../../src/branch/state.js";
import { createBranchWatcher, IDLE_POLL_MS, RUNNING_POLL_MS } from "../../src/branch/watcher.js";
import {
  client,
  deferred,
  found,
  harness,
  liveTimers,
  pr,
  ready,
  repo,
  run,
} from "./helpers/branch-watcher-harness.js";

// ---- tests -----------------------------------------------------------------

describe("createBranchWatcher", () => {
  it("coalesces ticks for the same repository and branch", async () => {
    const c = client();
    const h = harness(c);
    const slow = deferred<ItemsResolveRefResult>();
    let first = true;
    c.resolve = (p) => {
      if (first) {
        first = false;
        return slow.promise;
      }
      return Promise.resolve(found("type" in p && p.type === "ci_run" ? run() : pr()));
    };
    const w = createBranchWatcher(h.deps);
    const t1 = w.tick();
    const t2 = w.tick();
    slow.resolve(found(pr()));
    await Promise.all([t1, t2]);
    expect(c.resolveCalls).toHaveLength(2);
  });

  it("stops polling on method-not-found until reconnect", async () => {
    const c = client();
    c.resolve = async () => Promise.reject({ code: -32601, message: "Method not found" });
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "gateway-too-old" } });
    expect(liveTimers(h)).toEqual([]);
    expect(h.warns).toHaveLength(1);
    const callsWhenLatched = c.resolveCalls.length;
    await w.tick();
    expect(c.resolveCalls).toHaveLength(callsWhenLatched);
    expect(h.warns).toHaveLength(1);

    c.resolve = async (p) => found("type" in p && p.type === "ci_run" ? run() : pr());
    w.reset();
    await w.tick();
    expect(c.resolveCalls.length).toBeGreaterThan(callsWhenLatched);
    expect(w.current().kind).toBe("ready");
  });

  it("treats a 'Method not found' message without a code as too old", async () => {
    const c = client();
    c.resolve = async () => Promise.reject(new Error("RPC error: Method not found"));
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "gateway-too-old" } });
  });

  it("keeps the last matched repository even when its state was idle", async () => {
    const c = client();
    const a = repo("/w/a", "on-a");
    const b = repo("/w/b", "on-b");
    b.branchName = undefined;
    const h = harness(c, [a, b]);
    h.setFile("/w/b/src/y.ts");
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "detached" } });
    h.setFile(undefined);
    b.branchName = "on-b";
    await w.tick();
    expect(ready(w.current()).repoRoot).toBe("/w/b");
  });

  it("reset fences out a tick still running on the old connection", async () => {
    const c = client();
    const h = harness(c);
    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = () => slow.promise;
    const w = createBranchWatcher(h.deps);
    const seen: BranchState[] = [];
    w.onChange((s) => seen.push(s));
    const t1 = w.tick();
    const callsBefore = c.resolveCalls.length;
    w.reset();
    c.resolve = async (p) => found("type" in p && p.type === "ci_run" ? run() : pr());
    await w.tick();
    expect(c.resolveCalls.length).toBeGreaterThan(callsBefore);
    const after = w.current();
    const notified = seen.length;
    const timersAfter = h.timers.length;
    // The dead connection now answers -32601: it must neither publish nor latch.
    slow.reject({ code: -32601 });
    await t1;
    expect(w.current()).toBe(after);
    expect(seen).toHaveLength(notified);
    expect(h.timers).toHaveLength(timersAfter);
    expect(h.warns).toEqual([]);
  });

  it("a throwing subscriber is isolated from the Gateway read", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    w.onChange(() => {
      throw new Error("listener bug");
    });
    const others: BranchState[] = [];
    w.onChange((s) => others.push(s));
    await expect(w.tick()).resolves.toBeUndefined();
    const s = ready(w.current());
    expect(s.error).toBeUndefined();
    expect(others).toHaveLength(1);
    expect(liveTimers(h)).toEqual([IDLE_POLL_MS]);
    expect(h.warns.some((m) => m.includes("listener bug"))).toBe(true);
    c.conclusion = "failure";
    await expect(w.tick()).resolves.toBeUndefined();
    expect(ready(w.current()).error).toBeUndefined();
    expect(liveTimers(h)).toEqual([IDLE_POLL_MS]);
  });

  it("reviews forbidden", async () => {
    const c = client();
    c.reviews = async () =>
      Promise.reject(new Error("ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT: declare editor"));
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "reviews-forbidden" } });
    expect(h.warns).toHaveLength(1);
    expect(liveTimers(h)).toEqual([]);
  });

  it("a transient error keeps the last good PR and run and sets error", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    const good = ready(w.current());
    c.resolve = async () => Promise.reject(new Error("socket hiccup"));
    await w.tick();
    const s = ready(w.current());
    expect(s.pr).toEqual(good.pr);
    expect(s.run).toEqual(good.run);
    expect(s.reviews).toEqual(good.reviews);
    expect(s.error).toContain("socket hiccup");
    expect(liveTimers(h)).toEqual([IDLE_POLL_MS]);
  });

  it("re-arms 60 s while running, 5 min otherwise", async () => {
    const c = client();
    c.conclusion = "running";
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(liveTimers(h)).toEqual([RUNNING_POLL_MS]);
    c.conclusion = "success";
    const timer = h.timers.at(-1);
    timer?.fn();
    await w.tick(); // coalesces with the timer's tick
    expect(liveTimers(h)).toEqual([IDLE_POLL_MS]);
    expect(RUNNING_POLL_MS).toBe(60_000);
    expect(IDLE_POLL_MS).toBe(300_000);
  });

  it("notifies the subscribers present when the change began", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    const calls: string[] = [];
    let second: { dispose: () => void } | undefined;
    w.onChange(() => {
      calls.push("first");
      second?.dispose();
      w.onChange(() => calls.push("late"));
    });
    second = w.onChange(() => calls.push("second"));
    await w.tick();
    expect(calls).toEqual(["first", "second"]);
  });

  it("onChange fires only when the state changed", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    const seen: BranchState[] = [];
    w.onChange((s) => seen.push(s));
    await w.tick();
    await w.tick();
    expect(seen).toHaveLength(1);
    c.conclusion = "failure";
    await w.tick();
    expect(seen).toHaveLength(2);
    expect(ready(seen[1] as BranchState).run?.conclusion).toBe("failure");
  });

  it("onTick fires after every completed tick, changed or not, with the current state", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    const ticks: BranchState[] = [];
    const changes: BranchState[] = [];
    w.onTick((s) => ticks.push(s));
    w.onChange((s) => changes.push(s));
    await w.tick();
    await w.tick();
    expect(changes).toHaveLength(1);
    expect(ticks).toHaveLength(2);
    expect(ticks[1]).toBe(w.current());
    c.resolve = async () => Promise.reject(new Error("socket hiccup"));
    await w.tick();
    expect(ticks).toHaveLength(3);
    h.setClient(undefined);
    await w.tick();
    expect(ticks).toHaveLength(4);
    expect(ticks[3]).toMatchObject({ kind: "idle", reason: { kind: "disconnected" } });
  });

  it("onTick does not fire for a stale tick, and a throwing tick listener is isolated", async () => {
    const c = client();
    const h = harness(c);
    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = () => slow.promise;
    const w = createBranchWatcher(h.deps);
    w.onTick(() => {
      throw new Error("tick listener bug");
    });
    const ticks: BranchState[] = [];
    w.onTick((s) => ticks.push(s));
    const t1 = w.tick();
    w.reset();
    c.resolve = async (p) => found("type" in p && p.type === "ci_run" ? run() : pr());
    await w.tick();
    expect(ticks).toHaveLength(1);
    slow.resolve(found(pr()));
    await t1;
    expect(ticks).toHaveLength(1);
    expect(h.warns.some((m) => m.includes("tick listener bug"))).toBe(true);
    expect(ready(w.current()).error).toBeUndefined();
  });

  it("onReadError hears a non-stale read failure, and not a stale one", async () => {
    const c = client();
    const h = harness(c);
    const errors: unknown[] = [];
    const w = createBranchWatcher({ ...h.deps, onReadError: (e) => errors.push(e) });
    const boom = new Error("socket hiccup");
    c.resolve = async () => Promise.reject(boom);
    await w.tick();
    expect(errors).toEqual([boom]);

    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = () => slow.promise;
    const t1 = w.tick();
    w.reset();
    c.resolve = async (p) => found("type" in p && p.type === "ci_run" ? run() : pr());
    await w.tick();
    slow.reject(new Error("dead connection"));
    await t1;
    expect(errors).toEqual([boom]);
  });

  it("reports a thrown non-Error by its message, or its string form", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher({
      ...h.deps,
      onReadError: () => {
        throw "hook failed as a string";
      },
    });
    w.onTick(() => {
      throw { message: "plain object message" };
    });
    c.resolve = async () => Promise.reject(new Error("read failed"));
    await w.tick();
    expect(h.warns.some((m) => m.includes("hook failed as a string"))).toBe(true);
    expect(h.warns.some((m) => m.includes("plain object message"))).toBe(true);
  });

  it("dispose cancels the timer and stops notifying", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    const seen: BranchState[] = [];
    w.onChange((s) => seen.push(s));
    await w.tick();
    w.dispose();
    expect(liveTimers(h)).toEqual([]);
    c.conclusion = "failure";
    await w.tick();
    expect(seen).toHaveLength(1);
  });

  it("logs one debug line per tick", async () => {
    const h = harness(client());
    const w = createBranchWatcher(h.deps);
    await w.tick();
    await w.tick();
    expect(h.debugs).toHaveLength(2);
  });
});
