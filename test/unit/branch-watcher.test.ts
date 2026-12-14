import type {
  IndexedItem,
  ItemsResolveRefParams,
  ItemsResolveRefResult,
  ItemsReviewsResult,
  RefCandidate,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { BranchState } from "../../src/branch/state.js";
import {
  type BranchClientLike,
  type BranchWatcherDeps,
  createBranchWatcher,
  IDLE_POLL_MS,
  RUNNING_POLL_MS,
} from "../../src/branch/watcher.js";
import type { GitRepositoryLike, RemoteLike } from "../../src/scm/git-types.js";
import { NO_RANGE_VERBS } from "./helpers/range-verbs.js";

// ---- fakes -----------------------------------------------------------------

interface FakeRepo extends GitRepositoryLike {
  branchName: string | undefined;
  remoteList: RemoteLike[];
}

function repo(rootPath: string, branchName: string | undefined = "feat/x"): FakeRepo {
  const r: FakeRepo = {
    rootPath,
    branchName,
    remoteList: [{ name: "origin", fetchUrl: "git@github.com:acme/widgets.git" }],
    changedFiles: async () => [],
    changedPathsNow: () => [],
    stagedPathsNow: () => [],
    fileDiff: async () => "",
    untrackedPaths: () => [],
    log: async () => [],
    inputBox: { value: "" },
    branch: () => r.branchName,
    remotes: () => r.remoteList,
    upstreamRemote: () => undefined,
    ...NO_RANGE_VERBS,
    onDidChange: () => ({ dispose: () => undefined }),
  };
  return r;
}

function pr(over: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: "github:pr-1",
    service: "github",
    type: "pr",
    title: "Add widgets",
    url: "https://github.com/acme/widgets/pull/1",
    modified_at: 1000,
    number: 1,
    state: "open",
    ...over,
  };
}

function run(over: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: "github:run-1",
    service: "github",
    type: "ci_run",
    title: "CI",
    url: "https://github.com/acme/widgets/actions/runs/1",
    modified_at: 2000,
    ...over,
  };
}

const NO_REVIEWS: ItemsReviewsResult = {
  found: true,
  pr: { id: "github:pr-1", service: "github", title: "Add widgets", url: null },
  reviews: [],
  reviewsTruncated: false,
  comments: [],
  truncated: false,
};

interface FakeClient extends BranchClientLike {
  resolveCalls: ItemsResolveRefParams[];
  reviewCalls: string[];
  resolve: (p: ItemsResolveRefParams) => Promise<ItemsResolveRefResult>;
  reviews: (id: string) => Promise<ItemsReviewsResult>;
  conclusion: string;
  /** rawMeta.draft of the PR's own item; undefined ⇒ the key is absent. */
  draft: unknown;
  /** When set, a `pr`-typed queryItems rejects with it. */
  draftError: Error | undefined;
  prQueries: number;
}

function found(match: RefCandidate): ItemsResolveRefResult {
  return { found: true, match, candidates: [match] };
}

function client(): FakeClient {
  const c: FakeClient = {
    resolveCalls: [],
    reviewCalls: [],
    conclusion: "success",
    draft: undefined,
    draftError: undefined,
    prQueries: 0,
    resolve: async (p) => found("type" in p && p.type === "ci_run" ? run() : pr()),
    reviews: async () => NO_REVIEWS,
    itemsResolveRef: (p) => {
      c.resolveCalls.push(p);
      return c.resolve(p);
    },
    itemsReviews: (id) => {
      c.reviewCalls.push(id);
      return c.reviews(id);
    },
    queryItems: async (p) => {
      if (p.types?.includes("pr")) {
        c.prQueries++;
        if (c.draftError !== undefined) throw c.draftError;
        return {
          items: [
            {
              id: "pr-1",
              indexPrimaryKey: "github:pr-1",
              rawMeta: c.draft === undefined ? {} : { draft: c.draft },
            } as unknown as IndexedItem,
          ],
        };
      }
      return {
        items: [
          {
            id: "run-1",
            indexPrimaryKey: "github:run-1",
            rawMeta: { conclusion: c.conclusion },
          } as unknown as IndexedItem,
        ],
      };
    },
  };
  return c;
}

interface Harness {
  deps: BranchWatcherDeps;
  timers: { ms: number; fn: () => void; disposed: boolean }[];
  warns: string[];
  debugs: string[];
  repos: FakeRepo[];
  setClient(c: FakeClient | undefined): void;
  setFile(f: string | undefined): void;
  setForgeHosts(h: Record<string, unknown>): void;
}

function harness(c: FakeClient | undefined, repos: FakeRepo[] = [repo("/w/a")]): Harness {
  let current: FakeClient | undefined = c;
  let file: string | undefined = repos[0] ? `${repos[0].rootPath}/src/x.ts` : undefined;
  let hosts: Record<string, unknown> = {};
  let clock = 0;
  const h: Harness = {
    timers: [],
    warns: [],
    debugs: [],
    repos,
    setClient: (n) => {
      current = n;
    },
    setFile: (f) => {
      file = f;
    },
    setForgeHosts: (n) => {
      hosts = n;
    },
    deps: {
      client: () => current,
      repositories: () => h.repos,
      activeFileName: () => file,
      forgeHosts: () => hosts,
      now: () => ++clock,
      setTimer: (fn, ms) => {
        const t = { ms, fn, disposed: false };
        h.timers.push(t);
        return {
          dispose: () => {
            t.disposed = true;
          },
        };
      },
      log: {
        debug: (m) => h.debugs.push(m),
        warn: (m) => h.warns.push(m),
      },
    },
  };
  return h;
}

function deferred<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } {
  let resolve: (v: T) => void = () => undefined;
  let reject: (e: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function ready(s: BranchState): Extract<BranchState, { kind: "ready" }> {
  if (s.kind !== "ready") throw new Error(`expected ready, got ${JSON.stringify(s)}`);
  return s;
}

function liveTimers(h: Harness): number[] {
  return h.timers.filter((t) => !t.disposed).map((t) => t.ms);
}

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

  describe("draft state", () => {
    it("publishes prDraft true for a GitHub PR whose indexed item is a draft", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      expect(ready(w.current()).prDraft).toBe(true);
    });

    it("reads the draft once per (pr.id, modified_at)", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      await w.tick();
      expect(c.prQueries).toBe(1);
      c.resolve = async (p) =>
        found("type" in p && p.type === "ci_run" ? run() : pr({ modified_at: 5000 }));
      await w.tick();
      expect(c.prQueries).toBe(2);
    });

    it("a draft converted to ready replaces the cached true", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      c.draft = false;
      c.resolve = async (p) =>
        found("type" in p && p.type === "ci_run" ? run() : pr({ modified_at: 5000 }));
      await w.tick();
      expect(ready(w.current()).prDraft).toBe(false);
    });

    it("a rejected draft read publishes ready with prDraft undefined and retries next tick", async () => {
      const c = client();
      c.draftError = new Error("socket closed");
      const h = harness(c);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      const s = ready(w.current());
      expect(s.prDraft).toBeUndefined();
      expect(s.pr?.id).toBe("github:pr-1");
      expect(s.error).toBeUndefined();
      expect(h.debugs.some((m) => m.includes("draft read failed: socket closed"))).toBe(true);
      c.draftError = undefined;
      c.draft = true;
      await w.tick();
      expect(c.prQueries).toBe(2);
      expect(ready(w.current()).prDraft).toBe(true);
    });

    it("onFailure keeps the previous prDraft", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      c.resolve = async () => {
        throw new Error("boom");
      };
      await w.tick();
      const s = ready(w.current());
      expect(s.error).toBe("boom");
      expect(s.prDraft).toBe(true);
    });

    it("onFailure after a branch switch does not carry the old branch's prDraft", async () => {
      const c = client();
      c.draft = true;
      const h = harness(c);
      const w = createBranchWatcher(h.deps);
      await w.tick();
      const r0 = h.repos[0];
      if (r0 === undefined) throw new Error("no repo");
      r0.branchName = "feat/y";
      c.resolve = async () => {
        throw new Error("boom");
      };
      await w.tick();
      const s = ready(w.current());
      expect(s.branch).toBe("feat/y");
      expect(s.prDraft).toBeUndefined();
    });

    it("reset() clears the draft cache", async () => {
      const c = client();
      c.draft = true;
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      w.reset();
      await w.tick();
      expect(c.prQueries).toBe(2);
    });

    it("no draft query without a PR, or for a gitlab remote", async () => {
      const c = client();
      c.resolve = async (p) =>
        "type" in p && p.type === "ci_run" ? found(run()) : { found: false };
      const w = createBranchWatcher(harness(c).deps);
      await w.tick();
      expect(c.prQueries).toBe(0);
      expect(ready(w.current()).prDraft).toBeUndefined();

      const g = client();
      g.draft = true;
      const r = repo("/w/g");
      r.remoteList = [{ name: "origin", fetchUrl: "git@gitlab.com:acme/widgets.git" }];
      const wg = createBranchWatcher(harness(g, [r]).deps);
      await wg.tick();
      expect(g.prQueries).toBe(0);
      expect(ready(wg.current()).prDraft).toBeUndefined();
    });
  });
  it("a draft read still pending at reset() does not refill the cache", async () => {
    const c = client();
    c.draft = true;
    const gate = deferred<void>();
    const base = c.queryItems;
    let hold = true;
    c.queryItems = async (p) => {
      if (hold && p.types?.includes("pr")) {
        hold = false;
        await gate.promise;
      }
      return base(p);
    };
    const w = createBranchWatcher(harness(c).deps);
    const first = w.tick();
    await Promise.resolve();
    w.reset();
    gate.resolve();
    await first;
    const before = c.prQueries;
    await w.tick();
    expect(c.prQueries).toBe(before + 1);
  });
});
