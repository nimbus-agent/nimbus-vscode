import type { PrereviewBrief, RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { type PreReviewDeps, runPreReview } from "../../src/branch/prereview-commands.js";
import type { BranchState } from "../../src/branch/state.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

function pr(n: number, o: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: `p${n}`,
    service: "github",
    type: "pr",
    title: `PR ${n}`,
    url: `https://github.com/o/r/pull/${n}`,
    modified_at: 1,
    number: n,
    state: "open",
    ...o,
  };
}

function ready(branch: string, p: RefCandidate | undefined): BranchState {
  return {
    kind: "ready",
    repoRoot: "/repo",
    branch,
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: p,
    prDraft: undefined,
    run: undefined,
    reviews: undefined,
    error: undefined,
    checkedAt: 1,
  };
}

const BRIEF: PrereviewBrief = {
  kind: "pr_prereview",
  agentVersion: 1,
  generatedAt: 1000,
  latencyMs: 5,
  gaps: [],
  target: {
    itemId: "i1",
    service: "github",
    repo: "acme/pay",
    number: 142,
    title: "Fix pay",
    url: "https://github.com/acme/pay/pull/142",
    state: "open",
    files: ["a.ts"],
    filesCovered: true,
    filesTruncated: false,
    apiFileCount: null,
  },
  coChanges: [],
  reviewNotes: [],
  reviewTerms: [],
  size: null,
  counts: {
    historyUsed: 7,
    historyNoCoverage: 2,
    historyTruncated: 0,
    areasTotal: 4,
    areasCut: 1,
    areasThinHistory: 0,
    findingsCut: 3,
    reviewsMatched: 5,
  },
};

function rpcError(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function setup(
  state: BranchState | (() => BranchState | undefined),
  over: Partial<PreReviewDeps> = {},
): {
  deps: PreReviewDeps;
  run: ReturnType<typeof vi.fn>;
  opened: string[][];
  infos: string[];
  errors: string[];
  order: string[];
} {
  const run = vi.fn(async () => ({ brief: BRIEF }));
  const opened: string[][] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const order: string[] = [];
  const read = typeof state === "function" ? state : () => state;
  const deps: PreReviewDeps = {
    client: () => ({ prreviewRun: run }) as never,
    watcher: {
      tick: async () => {
        order.push("tick");
      },
      fresh: () => {
        order.push("fresh");
        return read();
      },
    },
    latch: createUnsupportedLatch(),
    atLeast: async () => false,
    git: async () => undefined,
    forgeHosts: () => ({}),
    window: {} as never,
    withProgress: async (title, body) => {
      order.push(`progress:${title}`);
      return body();
    },
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: async (m) => {
      infos.push(m);
      return undefined;
    },
    error: async (m) => {
      errors.push(m);
      return undefined;
    },
    syncNow: vi.fn(async () => undefined),
    now: () => 1000,
    safeUrl: (u) => u,
    ...over,
  };
  return { deps, run, opened, infos, errors, order };
}

describe("runPreReview", () => {
  it("awaits tick before reading the state, and sends the new branch's url", async () => {
    let cur = ready("a", pr(1));
    const t = setup(() => cur);
    t.deps.watcher.tick = async () => {
      cur = ready("b", pr(2));
    };
    await runPreReview(t.deps);
    expect(t.run).toHaveBeenCalledWith({ url: "https://github.com/o/r/pull/2" });
  });

  it("never uses a state published for a branch the user has since left", async () => {
    // The command's tick was superseded (the user switched again mid-read), so
    // the watcher still holds the old branch's state; fresh() withholds it.
    let ticks = 0;
    const t = setup(() => (ticks < 2 ? undefined : ready("c", pr(3))));
    t.deps.watcher.tick = async () => {
      ticks++;
    };
    await runPreReview(t.deps);
    expect(ticks).toBe(2);
    expect(t.run).toHaveBeenCalledWith({ url: "https://github.com/o/r/pull/3" });
  });

  it("gives up after three ticks that never settle on the current branch", async () => {
    let ticks = 0;
    const t = setup(() => undefined);
    t.deps.watcher.tick = async () => {
      ticks++;
    };
    await runPreReview(t.deps);
    expect(ticks).toBe(3);
    expect(t.infos).toEqual(["Nimbus: the branch changed while reading — try again."]);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("sends exactly { url } under the progress title and opens the tab", async () => {
    const t = setup(ready("a", pr(142)));
    await runPreReview(t.deps);
    expect(t.run.mock.calls[0]).toEqual([{ url: "https://github.com/o/r/pull/142" }]);
    expect(t.order).toContain("progress:Pre-reviewing #142…");
    expect(t.opened[0]?.[0]).toBe("Pre-review — PR 142.md");
  });

  it("says disconnected when there is no client, before ticking", async () => {
    const t = setup(ready("a", pr(1)), { client: () => undefined });
    await runPreReview(t.deps);
    expect(t.infos).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(t.run).not.toHaveBeenCalled();
    expect(t.order).not.toContain("tick");
  });

  it("says disconnected when the client goes away during tick", async () => {
    let up = true;
    const t = setup(ready("a", pr(1)));
    t.deps.client = () => (up ? ({ prreviewRun: t.run } as never) : undefined);
    t.deps.watcher.tick = async () => {
      up = false;
    };
    await runPreReview(t.deps);
    expect(t.infos).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("treats an idle state with reason disconnected as disconnected", async () => {
    const t = setup({ kind: "idle", reason: { kind: "disconnected" }, checkedAt: 1 });
    await runPreReview(t.deps);
    expect(t.infos).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("explains an idle state with the watcher's reason", async () => {
    const t = setup({ kind: "idle", reason: { kind: "detached" }, checkedAt: 1 });
    await runPreReview(t.deps);
    expect(t.infos).toEqual([
      "Nimbus: no branch to pre-review — Detached HEAD — check out a branch.",
    ]);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("offers Sync Branch Now when no PR is indexed, and runs it on choice", async () => {
    const t = setup(ready("feat/x", undefined));
    const seen: string[][] = [];
    t.deps.info = async (m, ...items) => {
      seen.push([m, ...items]);
      return "Sync Branch Now";
    };
    await runPreReview(t.deps);
    expect(seen).toEqual([
      [
        "No pull request is indexed for `feat/x` yet. Pre-review needs the pull request to be open and synced.",
        "Sync Branch Now",
      ],
    ]);
    expect(t.deps.syncNow).toHaveBeenCalledTimes(1);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("does not sync when the offer is dismissed", async () => {
    const t = setup(ready("feat/x", undefined));
    await runPreReview(t.deps);
    expect(t.deps.syncNow).not.toHaveBeenCalled();
  });

  it("refuses a PR with no usable URL", async () => {
    const t = setup(ready("a", pr(1, { url: null as unknown as string })));
    await runPreReview(t.deps);
    expect(t.infos).toEqual(["The indexed pull request has no usable URL."]);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("maps -32602 to the index message with Sync Branch Now", async () => {
    const t = setup(ready("a", pr(1)));
    t.run.mockRejectedValue(rpcError(-32602, "ERR_PREREVIEW_UNRESOLVED: not_indexed"));
    const seen: string[][] = [];
    t.deps.error = async (m, ...items) => {
      seen.push([m, ...items]);
      return "Sync Branch Now";
    };
    await runPreReview(t.deps);
    expect(seen).toEqual([
      [
        "The Gateway couldn't find this pull request in its index: ERR_PREREVIEW_UNRESOLVED: not_indexed",
        "Sync Branch Now",
      ],
    ]);
    expect(t.deps.syncNow).toHaveBeenCalledTimes(1);
  });

  it("latches a forbidden client", async () => {
    const t = setup(ready("a", pr(1)));
    t.run.mockRejectedValue(rpcError(-32000, "ERR_PREREVIEW_FORBIDDEN_CLIENT: nope"));
    await runPreReview(t.deps);
    const text =
      "This Gateway does not serve pre-review to the editor — update the Nimbus Gateway.";
    expect(t.errors).toEqual([text]);
    t.order.length = 0;
    await runPreReview(t.deps);
    expect(t.order).not.toContain("tick");
    expect(t.run).toHaveBeenCalledTimes(1);
    expect(t.errors).toEqual([text, text]);
  });

  it("latches method-not-found", async () => {
    const t = setup(ready("a", pr(1)));
    t.run.mockRejectedValue(rpcError(-32601, "Method not found"));
    await runPreReview(t.deps);
    t.order.length = 0;
    await runPreReview(t.deps);
    expect(t.order).not.toContain("tick");
    expect(t.run).toHaveBeenCalledTimes(1);
    expect(t.errors).toEqual([
      "This Gateway has no pre-review.",
      "This Gateway has no pre-review.",
    ]);
  });

  it("shows an unknown -32000 with Retry, unlatched, and retries on choice", async () => {
    const t = setup(ready("a", pr(1)));
    t.run.mockRejectedValueOnce(rpcError(-32000, "boom\nline"));
    const seen: string[][] = [];
    t.deps.error = async (m, ...items) => {
      seen.push([m, ...items]);
      return seen.length === 1 ? "Retry" : undefined;
    };
    await runPreReview(t.deps);
    expect(seen).toEqual([["boom line", "Retry"]]);
    expect(t.run).toHaveBeenCalledTimes(2);
    expect(t.opened).toHaveLength(1);
  });
});
