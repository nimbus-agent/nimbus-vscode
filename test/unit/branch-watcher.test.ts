import type { IndexedItem, ItemsResolveRefResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createBranchWatcher, IDLE_POLL_MS } from "../../src/branch/watcher.js";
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
  it("reads every run candidate of the push, not just the match", async () => {
    const c = client();
    const cla = run({ id: "github:run-cla", title: "CLA" });
    const ci = run({ id: "github:run-ci", title: "CI" });
    c.resolve = async (p) =>
      "type" in p && p.type === "ci_run"
        ? { found: true, match: cla, candidates: [cla, ci] }
        : found(pr());
    c.queryItems = async () => ({
      items: [
        { indexPrimaryKey: cla.id, rawMeta: { conclusion: "success", headSha: "s" } },
        { indexPrimaryKey: ci.id, rawMeta: { conclusion: "failure", headSha: "s" } },
      ] as unknown as IndexedItem[],
    });
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(ready(w.current()).run).toEqual({ candidate: ci, conclusion: "failure" });
  });

  it("resolves the PR by branch, repo and service, and the run with no service", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(c.resolveCalls).toEqual([
      { branch: "feat/x", repo: "acme/widgets", service: "github", type: "pr" },
      { branch: "feat/x", repo: "acme/widgets", type: "ci_run" },
    ]);
    const s = ready(w.current());
    expect(s.repoRoot).toBe("/w/a");
    expect(s.branch).toBe("feat/x");
    expect(s.forge).toEqual({ service: "github", repo: "acme/widgets", host: "github.com" });
    expect(s.pr?.id).toBe("github:pr-1");
    expect(s.run).toEqual({ candidate: run(), conclusion: "success" });
    expect(s.reviews).toEqual({
      reviews: [],
      reviewsTruncated: false,
      threads: [],
      truncated: false,
    });
    expect(s.error).toBeUndefined();
  });

  it("reports no PR and no run when the index has neither", async () => {
    const c = client();
    c.resolve = async () => ({ found: false });
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    const s = ready(w.current());
    expect(s.pr).toBeUndefined();
    expect(s.run).toBeUndefined();
    expect(s.reviews).toBeUndefined();
    expect(c.reviewCalls).toEqual([]);
  });

  it("reloads reviews on every tick with a PR", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    await w.tick();
    expect(c.reviewCalls).toEqual(["github:pr-1", "github:pr-1"]);
    c.resolve = async () => ({ found: false });
    await w.tick();
    expect(c.reviewCalls).toHaveLength(2);
  });

  it("reloads reviews when the PR id changes", async () => {
    const c = client();
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    c.resolve = async (p) =>
      found("type" in p && p.type === "ci_run" ? run() : pr({ id: "github:pr-2" }));
    await w.tick();
    expect(c.reviewCalls).toEqual(["github:pr-1", "github:pr-2"]);
  });

  it("keeps the last resolved repository when the active file is untitled", async () => {
    const c = client();
    const a = repo("/w/a", "on-a");
    const b = repo("/w/b", "on-b");
    const h = harness(c, [a, b]);
    h.setFile("/w/b/src/y.ts");
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(ready(w.current()).repoRoot).toBe("/w/b");
    h.setFile(undefined);
    await w.tick();
    const s = ready(w.current());
    expect(s.repoRoot).toBe("/w/b");
    expect(s.branch).toBe("on-b");
  });

  it("falls back to the first repository at startup with no editor", async () => {
    const c = client();
    const h = harness(c, [repo("/w/a", "on-a"), repo("/w/b", "on-b")]);
    h.setFile(undefined);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(ready(w.current()).repoRoot).toBe("/w/a");
  });

  describe("idle reasons", () => {
    it("no repository", async () => {
      const h = harness(client(), []);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "no-repo" } });
    });

    it("detached HEAD", async () => {
      const r = repo("/w/a");
      r.branchName = undefined;
      const h = harness(client(), [r]);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "detached" } });
    });

    it("no remotes", async () => {
      const r = repo("/w/a");
      r.remoteList = [];
      const h = harness(client(), [r]);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "no-remote" } });
    });

    it("unknown host, scp form", async () => {
      const r = repo("/w/a");
      r.remoteList = [{ name: "origin", fetchUrl: "git@git.corp.example:team/app.git" }];
      const h = harness(client(), [r]);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(w.current()).toMatchObject({
        kind: "idle",
        reason: { kind: "unknown-host", host: "git.corp.example" },
      });
    });

    it("unknown host, https form with a port", async () => {
      const r = repo("/w/a");
      r.remoteList = [{ name: "origin", fetchUrl: "https://me@git.corp.example:8443/team/app" }];
      const h = harness(client(), [r]);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(w.current()).toMatchObject({
        kind: "idle",
        reason: { kind: "unknown-host", host: "git.corp.example" },
      });
    });

    it("a configured forge host is not unknown", async () => {
      const r = repo("/w/a");
      r.remoteList = [{ name: "origin", fetchUrl: "git@git.corp.example:team/app.git" }];
      const h = harness(client(), [r]);
      h.setForgeHosts({ "git.corp.example": "gitlab" });
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(ready(w.current()).forge).toEqual({
        service: "gitlab",
        repo: "team/app",
        host: "git.corp.example",
      });
    });

    it("no client", async () => {
      const h = harness(undefined);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "disconnected" } });
    });
  });

  it("drops a result for a branch the user has left", async () => {
    const c = client();
    const r = repo("/w/a", "a");
    const h = harness(c, [r]);
    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = (p) =>
      "branch" in p && p.branch === "a" ? slow.promise : Promise.resolve(found(pr({ title: "B" })));
    const w = createBranchWatcher(h.deps);
    const t1 = w.tick();
    r.branchName = "b";
    await w.tick();
    expect(ready(w.current()).branch).toBe("b");
    slow.resolve(found(pr({ title: "A" })));
    await t1;
    const s = ready(w.current());
    expect(s.branch).toBe("b");
    expect(s.pr?.title).toBe("B");
  });

  it("a branch change with no new tick yet drops the old result and reads the new branch", async () => {
    const c = client();
    const r = repo("/w/a", "a");
    const h = harness(c, [r]);
    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = (p) =>
      "branch" in p && p.branch === "a" ? slow.promise : Promise.resolve(found(pr({ title: "B" })));
    const w = createBranchWatcher(h.deps);
    const t1 = w.tick();
    r.branchName = "b"; // the user switched; nothing has ticked for it yet
    slow.resolve(found(pr({ title: "A" })));
    await t1;
    expect(h.debugs.some((m) => m.includes("dropped the result for") && m.includes("@a"))).toBe(
      true,
    );
    await w.tick();
    const s = ready(w.current());
    expect(s.branch).toBe("b");
    expect(s.pr?.title).toBe("B");
  });

  it("fresh() withholds a state published for a branch the user has since left", async () => {
    const c = client();
    const r = repo("/w/a", "a");
    const h = harness(c, [r]);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.fresh()).toMatchObject({ kind: "ready", branch: "a" });
    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = (p) =>
      "branch" in p && p.branch === "b" ? slow.promise : Promise.resolve(found(pr()));
    r.branchName = "b";
    const t = w.tick(); // a command's tick, for b
    r.branchName = "c"; // the user moves on while b is read
    slow.resolve(found(pr()));
    await t; // superseded: resolves without publishing anything for b or c
    expect(ready(w.current()).branch).toBe("a");
    expect(w.fresh()).toBeUndefined();
    await w.tick();
    expect(w.fresh()).toMatchObject({ kind: "ready", branch: "c" });
  });

  it("fresh() returns an idle state for an idle target, and a latched state", async () => {
    const r = repo("/w/a");
    r.branchName = undefined;
    const h = harness(client(), [r]);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.fresh()).toMatchObject({ kind: "idle", reason: { kind: "detached" } });
    const c = client();
    c.resolve = async () => Promise.reject({ code: -32601, message: "Method not found" });
    const h2 = harness(c);
    const w2 = createBranchWatcher(h2.deps);
    await w2.tick();
    expect(w2.fresh()).toMatchObject({ kind: "idle", reason: { kind: "gateway-too-old" } });
  });

  it("fresh() is undefined before the first read of a ready target", () => {
    const w = createBranchWatcher(harness(client()).deps);
    expect(w.fresh()).toBeUndefined();
  });

  it("a checkout to a detached HEAD during a read drops the result and goes idle", async () => {
    const c = client();
    const r = repo("/w/a", "a");
    const h = harness(c, [r]);
    const slow = deferred<ItemsResolveRefResult>();
    c.resolve = () => slow.promise;
    const w = createBranchWatcher(h.deps);
    const t1 = w.tick();
    r.branchName = undefined;
    slow.resolve(found(pr()));
    await t1;
    expect(w.current()).toMatchObject({ kind: "idle", reason: { kind: "detached" } });
  });

  it("a subscriber that disposes the watcher leaves no timer armed", async () => {
    const h = harness(client());
    const w = createBranchWatcher(h.deps);
    w.onChange(() => w.dispose());
    await w.tick();
    expect(liveTimers(h)).toEqual([]);
  });

  it("a read that rejects with a bare message object is reported by that message", async () => {
    const c = client();
    c.resolve = async () => Promise.reject({ message: "socket closed" });
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(ready(w.current()).error).toBe("socket closed");
  });

  it("a read that rejects with a bare string is a transient error, not a latch", async () => {
    const c = client();
    c.reviews = async () => Promise.reject("reviews hiccup");
    const h = harness(c);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(ready(w.current()).error).toBe("reviews hiccup");
    expect(liveTimers(h)).toEqual([IDLE_POLL_MS]);
  });

  it("an unparseable remote URL is reported whole as the unknown host", async () => {
    const r = repo("/w/a");
    r.remoteList = [{ name: "origin", fetchUrl: ":" }];
    const h = harness(client(), [r]);
    const w = createBranchWatcher(h.deps);
    await w.tick();
    expect(w.current()).toMatchObject({
      kind: "idle",
      reason: { kind: "unknown-host", host: ":" },
    });
  });
});
