// The branch watcher: turns "the branch the user is on" into one immutable
// BranchState, read from the LOCAL Nimbus index only (items.resolve,
// items.reviews, index.queryItems) — no forge request, no model call. The
// "Your branch" view, the status-bar item and the CI notifier subscribe to it.
//
// Pure: everything it touches arrives through BranchWatcherDeps, so the
// adapter (real-branch.ts) owns the vscode side.

import type {
  ItemsResolveRefParams,
  ItemsResolveRefResult,
  ItemsReviewsResult,
  RefCandidate,
} from "@nimbus-dev/client";
import type { GitRepositoryLike } from "../scm/git-types.js";
import { findRepoByRoot, repoContaining, repoLabel } from "../scm/repo-select.js";
import { type CiQueryLike, chooseRun } from "./ci.js";
import { readPrDraft } from "./draft.js";
import { chooseRemote, type ForgeRepo, parseRemote } from "./remote.js";
import type { BranchIdle, BranchReviews, BranchRun, BranchState } from "./state.js";
import { buildThreads } from "./threads.js";

/** Structural: the real `NimbusClient` satisfies it. */
export interface BranchClientLike extends CiQueryLike {
  itemsResolveRef(p: ItemsResolveRefParams): Promise<ItemsResolveRefResult>;
  itemsReviews(id: string): Promise<ItemsReviewsResult>;
}

export interface BranchWatcherDeps {
  /** undefined ⇒ disconnected. */
  client(): BranchClientLike | undefined;
  /** extension.ts caches the resolved GitApiLike; [] until it resolves. */
  repositories(): readonly GitRepositoryLike[];
  /** undefined for untitled/virtual/no editor. */
  activeFileName(): string | undefined;
  forgeHosts(): Readonly<Record<string, unknown>>;
  now(): number;
  setTimer(fn: () => void, ms: number): { dispose(): void };
  log: { debug(m: string): void; warn(m: string): void };
  /**
   * Hears every Gateway read failure that was not superseded, after the state
   * has been published. extension.ts hands it to the connection manager, which
   * tells a dead transport from a call that merely failed.
   */
  onReadError?(e: unknown): void;
}

export interface BranchWatcher {
  current(): BranchState;
  onChange(l: (s: BranchState) => void): { dispose(): void };
  /**
   * Fires after every completed, non-stale tick — whether or not the state
   * changed — so a subscriber can re-render what depends on the clock (the
   * "checked" and "updated" ages). Listeners are isolated like onChange's.
   */
  onTick(l: (s: BranchState) => void): { dispose(): void };
  /**
   * Coalesced only for the SAME (repoRoot, branch); a tick for a different
   * target starts at once and supersedes the older one via a generation fence.
   */
  tick(): Promise<void>;
  /**
   * The published state only if it was read for the target the watcher would
   * read now (or a latch holds); undefined while that target is unread — e.g.
   * after a tick superseded by a further branch change, which resolves without
   * publishing. For a caller that must not act on another branch's state.
   */
  fresh(): BranchState | undefined;
  /** On reconnect: clears the too-old / forbidden latch. */
  reset(): void;
  dispose(): void;
}

export const RUNNING_POLL_MS = 60_000;
export const IDLE_POLL_MS = 300_000;

type Latch = Extract<BranchIdle, { kind: "gateway-too-old" | "reviews-forbidden" }>;

type Target =
  | { kind: "idle"; reason: BranchIdle }
  | {
      kind: "ready";
      client: BranchClientLike;
      repo: GitRepositoryLike;
      branch: string;
      forge: ForgeRepo;
    };

interface Fetched {
  readonly pr: RefCandidate | undefined;
  readonly prDraft: boolean | undefined;
  readonly run: BranchRun | undefined;
  readonly reviews: BranchReviews | undefined;
}

/** Best effort: the text between `@` / `//` and the next `:` or `/`. */
function hostOf(url: string): string {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?([^/:]+)/i.exec(url.trim());
  return (m?.[1] ?? url).toLowerCase();
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const message: unknown = (e as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(e);
}

function isMethodNotFound(e: unknown): boolean {
  if (typeof e === "object" && e !== null && (e as { code?: unknown }).code === -32601) {
    return true;
  }
  return errorText(e).includes("Method not found");
}

function isReviewsForbidden(e: unknown): boolean {
  const code: unknown =
    typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  return (
    code === "ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT" ||
    errorText(e).includes("ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT")
  );
}

/** The state minus `checkedAt`, for "did anything a subscriber cares about change". */
function fingerprint(s: BranchState): string {
  return JSON.stringify({ ...s, checkedAt: 0 });
}

function targetKey(repoRoot: string, branch: string): string {
  return `${repoRoot}\u0000${branch}`;
}

export function createBranchWatcher(deps: BranchWatcherDeps): BranchWatcher {
  // Before the first tick nothing has been read; "disconnected" is what the
  // watcher can honestly say until a client and a repository are in hand.
  let state: BranchState = { kind: "idle", reason: { kind: "disconnected" }, checkedAt: 0 };
  const listeners = new Set<(s: BranchState) => void>();
  const tickListeners = new Set<(s: BranchState) => void>();
  let timer: { dispose(): void } | undefined;
  let latched: Latch | undefined;
  let disposed = false;
  let generation = 0;
  let inflight: { key: string; gen: number; promise: Promise<void> } | undefined;
  // The last repository resolved, kept when focus moves to an untitled,
  // virtual or diff editor (repoContaining cannot choose among several then).
  let lastRepoRoot: string | undefined;
  // One entry: there is one current PR at a time. Converting a draft to ready
  // updates the PR, so a changed modified_at reads again.
  let draftCache: { id: string; modifiedAt: number; value: boolean | undefined } | undefined;

  // A subscriber's failure is its own: it must not be reported as a Gateway
  // error, stop the timer, or keep the other subscribers from hearing.
  function notify(set: ReadonlySet<(s: BranchState) => void>, s: BranchState): void {
    for (const l of new Set(set)) {
      try {
        l(s);
      } catch (e) {
        deps.log.warn(`Your branch: a subscriber failed: ${errorText(e)}`);
      }
    }
  }

  function publish(next: BranchState): void {
    const changed = fingerprint(next) !== fingerprint(state);
    state = next;
    if (changed) notify(listeners, next);
  }

  function ticked(): void {
    notify(tickListeners, state);
  }

  function arm(ms: number): void {
    timer?.dispose();
    timer = undefined;
    if (disposed || latched !== undefined) return;
    timer = deps.setTimer(() => {
      void tick();
    }, ms);
  }

  function pickRepo(): GitRepositoryLike | undefined {
    const repos = deps.repositories();
    const file = deps.activeFileName();
    const containing = file === undefined ? undefined : repoContaining(repos, file);
    if (containing !== undefined) {
      // Remembered whether or not the target turns out ready (a detached
      // HEAD in repo B must still keep B when focus moves to an untitled tab).
      lastRepoRoot = containing.rootPath;
      return containing;
    }
    // The first repository is the fallback only when nothing was resolved yet
    // (or the last one has since closed).
    const last = lastRepoRoot === undefined ? undefined : findRepoByRoot(repos, lastRepoRoot);
    return last ?? repos[0];
  }

  function resolveTarget(): Target {
    const client = deps.client();
    if (client === undefined) return { kind: "idle", reason: { kind: "disconnected" } };
    const repo = pickRepo();
    if (repo === undefined) return { kind: "idle", reason: { kind: "no-repo" } };
    const branch = repo.branch();
    if (branch === undefined) return { kind: "idle", reason: { kind: "detached" } };
    const remote = chooseRemote(repo.remotes(), repo.upstreamRemote());
    if (remote?.fetchUrl === undefined) return { kind: "idle", reason: { kind: "no-remote" } };
    const forge = parseRemote(remote.fetchUrl, deps.forgeHosts());
    if (forge === undefined) {
      return { kind: "idle", reason: { kind: "unknown-host", host: hostOf(remote.fetchUrl) } };
    }
    return { kind: "ready", client, repo, branch, forge };
  }

  function currentKey(): string | undefined {
    const t = resolveTarget();
    return t.kind === "ready" ? targetKey(t.repo.rootPath, t.branch) : undefined;
  }

  // Read on every tick with a PR: review comments are separate child items in
  // the index, so a new comment need not touch the PR row's modified_at — a
  // cache keyed on it would leave the threads stale.
  async function loadReviews(
    client: BranchClientLike,
    pr: RefCandidate,
  ): Promise<BranchReviews | undefined> {
    const res = await client.itemsReviews(pr.id);
    if (!res.found) return undefined;
    return {
      reviews: res.reviews,
      reviewsTruncated: res.reviewsTruncated,
      threads: buildThreads(res.comments),
      truncated: res.truncated,
    };
  }

  // Its own failure is not the tick's: logged, unknown for this tick, and not
  // cached, so the next tick asks again.
  async function draftOf(
    client: BranchClientLike,
    pr: RefCandidate | undefined,
    forge: ForgeRepo,
    gen: number,
  ): Promise<boolean | undefined> {
    if (pr === undefined || forge.service !== "github") return undefined;
    if (draftCache?.id === pr.id && draftCache.modifiedAt === pr.modified_at) {
      return draftCache.value;
    }
    try {
      const value = await readPrDraft(client, pr);
      // Fenced by the tick's generation: a tick that reset() (or a newer tick)
      // superseded must not refill the cache — its read may even have started
      // after the reset, on the old connection.
      if (gen === generation) draftCache = { id: pr.id, modifiedAt: pr.modified_at, value };
      return value;
    } catch (e) {
      deps.log.debug(`Branch: draft read failed: ${errorText(e)}`);
      return undefined;
    }
  }

  async function fetchBranch(
    client: BranchClientLike,
    branch: string,
    forge: ForgeRepo,
    gen: number,
  ): Promise<Fetched> {
    const [prRes, runRes] = await Promise.all([
      client.itemsResolveRef({ branch, repo: forge.repo, service: forge.service, type: "pr" }),
      client.itemsResolveRef({ branch, repo: forge.repo, type: "ci_run" }),
    ]);
    const pr = prRes.found ? prRes.match : undefined;
    const [run, reviews, prDraft] = await Promise.all([
      runRes.found ? chooseRun(client, runRes.candidates) : undefined,
      pr === undefined ? undefined : loadReviews(client, pr),
      draftOf(client, pr, forge, gen),
    ]);
    return { pr, prDraft, run, reviews };
  }

  function latch(reason: Latch, message: string): void {
    latched = reason;
    timer?.dispose();
    timer = undefined;
    publish({ kind: "idle", reason, checkedAt: deps.now() });
    deps.log.warn(message);
    deps.log.debug(`Branch: idle (${reason.kind}); polling stopped until reconnect`);
  }

  async function runTick(target: Extract<Target, { kind: "ready" }>, gen: number): Promise<void> {
    const { client, repo, branch, forge } = target;
    const key = targetKey(repo.rootPath, branch);
    const label = `${repoLabel(repo)}@${branch}`;
    // A result is kept only if no newer tick superseded this one AND the user
    // is still on the (repoRoot, branch) it was read for.
    const isStale = (): boolean => {
      if (disposed || gen !== generation) return true;
      if (currentKey() === key) return false;
      deps.log.debug(`Branch: dropped the result for ${label}; the branch changed`);
      void tick();
      return true;
    };
    // Only the Gateway reads sit inside the try: what happens after (publish,
    // a subscriber, arm) must never be mistaken for a Gateway failure.
    let fetched: Fetched;
    try {
      fetched = await fetchBranch(client, branch, forge, gen);
    } catch (e) {
      if (isStale()) return;
      onFailure(target, label, e);
      return;
    }
    if (isStale()) return;
    const { pr, prDraft, run, reviews } = fetched;
    publish({
      kind: "ready",
      repoRoot: repo.rootPath,
      branch,
      forge,
      pr,
      prDraft,
      run,
      reviews,
      error: undefined,
      checkedAt: deps.now(),
    });
    deps.log.debug(
      `Branch: ${label} pr=${pr === undefined ? "none" : pr.id} draft=${prDraft ?? "-"} run=${run?.conclusion ?? "none"} threads=${reviews?.threads.length ?? "-"}`,
    );
    arm(run?.conclusion === "running" ? RUNNING_POLL_MS : IDLE_POLL_MS);
    ticked();
  }

  // Last, after the state is published: the connection manager may react to a
  // dead transport by disconnecting, which resets and re-ticks this watcher —
  // that nested tick's idle state must not be overwritten by this one's.
  function readFailed(e: unknown): void {
    ticked();
    try {
      deps.onReadError?.(e);
    } catch (err) {
      deps.log.warn(`Your branch: the read-error hook failed: ${errorText(err)}`);
    }
  }

  function onFailure(target: Extract<Target, { kind: "ready" }>, label: string, e: unknown): void {
    const { repo, branch, forge } = target;
    if (isMethodNotFound(e)) {
      latch(
        { kind: "gateway-too-old" },
        "Your branch: this Gateway does not serve items.resolve / items.reviews (too old); polling stopped until reconnect.",
      );
      readFailed(e);
      return;
    }
    if (isReviewsForbidden(e)) {
      latch(
        { kind: "reviews-forbidden" },
        "Your branch: the Gateway refused items.reviews for this connection (ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT); polling stopped until reconnect.",
      );
      readFailed(e);
      return;
    }
    const message = errorText(e);
    const prev =
      state.kind === "ready" && state.repoRoot === repo.rootPath && state.branch === branch
        ? state
        : undefined;
    publish({
      kind: "ready",
      repoRoot: repo.rootPath,
      branch,
      forge,
      pr: prev?.pr,
      prDraft: prev?.prDraft,
      run: prev?.run,
      reviews: prev?.reviews,
      error: message,
      checkedAt: deps.now(),
    });
    deps.log.debug(`Branch: ${label} read failed, kept the last result: ${message}`);
    arm(prev?.run?.conclusion === "running" ? RUNNING_POLL_MS : IDLE_POLL_MS);
    readFailed(e);
  }

  function tick(): Promise<void> {
    if (disposed || latched !== undefined) return Promise.resolve();
    const target = resolveTarget();
    if (target.kind === "idle") {
      generation++;
      inflight = undefined;
      publish({ kind: "idle", reason: target.reason, checkedAt: deps.now() });
      deps.log.debug(`Branch: idle (${target.reason.kind})`);
      arm(IDLE_POLL_MS);
      ticked();
      return Promise.resolve();
    }
    const key = targetKey(target.repo.rootPath, target.branch);
    if (inflight?.key === key) return inflight.promise;
    const gen = ++generation;
    const promise = runTick(target, gen).finally(() => {
      if (inflight?.gen === gen) inflight = undefined;
    });
    inflight = { key, gen, promise };
    return promise;
  }

  return {
    current: () => state,
    onChange(l) {
      listeners.add(l);
      return { dispose: () => listeners.delete(l) };
    },
    onTick(l) {
      tickListeners.add(l);
      return { dispose: () => tickListeners.delete(l) };
    },
    tick,
    fresh() {
      if (latched !== undefined) return state;
      const t = resolveTarget();
      if (t.kind === "idle") {
        return state.kind === "idle" && state.reason.kind === t.reason.kind ? state : undefined;
      }
      return state.kind === "ready" &&
        state.repoRoot === t.repo.rootPath &&
        state.branch === t.branch
        ? state
        : undefined;
    },
    reset() {
      latched = undefined;
      // Fence out a tick still running on the old connection: without this
      // the post-reconnect tick could coalesce onto it and publish (or
      // re-latch on) what the dead connection said.
      generation++;
      inflight = undefined;
      draftCache = undefined;
    },
    dispose() {
      disposed = true;
      generation++;
      inflight = undefined;
      timer?.dispose();
      timer = undefined;
      listeners.clear();
      tickListeners.clear();
    },
  };
}
