// The branch watcher: turns "the branch the user is on" into one immutable
// BranchState, read from the LOCAL Nimbus index only (items.resolve,
// items.reviews, index.queryItems) — no forge request, no model call. The
// "Your branch" view, the status-bar item and the CI notifier subscribe to it.
//
// Pure: everything it touches arrives through BranchWatcherDeps, so the
// adapter (real-branch.ts) owns the vscode side.

import type { GitRepositoryLike } from "../scm/git-types.js";
import { repoLabel } from "../scm/repo-select.js";
import type { BranchIdle, BranchState } from "./state.js";
import { errorText, isMethodNotFound, isReviewsForbidden } from "./watcher/errors.js";
import { type BranchClientLike, createBranchReader, type Fetched } from "./watcher/read.js";
import { createTargetResolver, type Target, targetKey } from "./watcher/target.js";

export type { BranchClientLike } from "./watcher/read.js";

export interface BranchWatcherDeps {
  /** undefined ⇒ disconnected. */
  client(): BranchClientLike | undefined;
  /** activation/your-branch.ts caches the resolved GitApiLike; [] until it resolves. */
  repositories(): readonly GitRepositoryLike[];
  /** undefined for untitled/virtual/no editor. */
  activeFileName(): string | undefined;
  forgeHosts(): Readonly<Record<string, unknown>>;
  now(): number;
  setTimer(fn: () => void, ms: number): { dispose(): void };
  log: { debug(m: string): void; warn(m: string): void };
  /**
   * Hears every Gateway read failure that was not superseded, after the state
   * has been published. activation/your-branch.ts hands it to the connection manager, which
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

/** The state minus `checkedAt`, for "did anything a subscriber cares about change". */
function fingerprint(s: BranchState): string {
  return JSON.stringify({ ...s, checkedAt: 0 });
}

/**
 * A subscriber's failure is its own: it must not be reported as a Gateway
 * error, stop the timer, or keep the other subscribers from hearing.
 */
function createSubscribers(log: { warn(m: string): void }) {
  const listeners = new Set<(s: BranchState) => void>();
  return {
    add(l: (s: BranchState) => void): { dispose(): void } {
      listeners.add(l);
      return { dispose: () => listeners.delete(l) };
    },
    notify(s: BranchState): void {
      for (const l of new Set(listeners)) {
        try {
          l(s);
        } catch (e) {
          log.warn(`Your branch: a subscriber failed: ${errorText(e)}`);
        }
      }
    },
    clear: () => listeners.clear(),
  };
}

export function createBranchWatcher(deps: BranchWatcherDeps): BranchWatcher {
  // Before the first tick nothing has been read; "disconnected" is what the
  // watcher can honestly say until a client and a repository are in hand.
  let state: BranchState = { kind: "idle", reason: { kind: "disconnected" }, checkedAt: 0 };
  const listeners = createSubscribers(deps.log);
  const tickListeners = createSubscribers(deps.log);
  let timer: { dispose(): void } | undefined;
  let latched: Latch | undefined;
  let disposed = false;
  let generation = 0;
  let inflight: { key: string; gen: number; promise: Promise<void> } | undefined;
  const resolveTarget = createTargetResolver<BranchClientLike>(deps);
  const reader = createBranchReader(deps.log);

  function publish(next: BranchState): void {
    const changed = fingerprint(next) !== fingerprint(state);
    state = next;
    if (changed) listeners.notify(next);
  }

  function ticked(): void {
    tickListeners.notify(state);
  }

  function arm(ms: number): void {
    timer?.dispose();
    timer = undefined;
    if (disposed || latched !== undefined) return;
    timer = deps.setTimer(() => {
      void tick();
    }, ms);
  }

  function currentKey(): string | undefined {
    const t = resolveTarget();
    return t.kind === "ready" ? targetKey(t.repo.rootPath, t.branch) : undefined;
  }

  function latch(reason: Latch, message: string): void {
    latched = reason;
    timer?.dispose();
    timer = undefined;
    publish({ kind: "idle", reason, checkedAt: deps.now() });
    deps.log.warn(message);
    deps.log.debug(`Branch: idle (${reason.kind}); polling stopped until reconnect`);
  }

  async function runTick(
    target: Extract<Target<BranchClientLike>, { kind: "ready" }>,
    gen: number,
  ): Promise<void> {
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
      fetched = await reader.fetch(client, branch, forge, () => gen === generation);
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

  function onFailure(
    target: Extract<Target<BranchClientLike>, { kind: "ready" }>,
    label: string,
    e: unknown,
  ): void {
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
    onChange: (l) => listeners.add(l),
    onTick: (l) => tickListeners.add(l),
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
      reader.forget();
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
