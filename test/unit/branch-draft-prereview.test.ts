import type { PrereviewBrief } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { type PreReviewDeps, runPreReview } from "../../src/branch/prereview-commands.js";
import type { BranchState } from "../../src/branch/state.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import type { GitRepositoryLike } from "../../src/scm/git-types.js";
import { type RepoOpts, ROOT, repoWith } from "./helpers/scm-pr-commands-harness.js";

const THIS_BRANCH = "Pre-review This Branch";
const SYNC = "Sync Branch Now";
const CHANGED = "Nimbus: the branch changed while reading — try again.";

const STATE: BranchState = {
  kind: "ready",
  repoRoot: ROOT,
  branch: "feat/x",
  forge: { service: "github", repo: "watched/repo", host: "github.com" },
  pr: undefined,
  prDraft: undefined,
  run: undefined,
  reviews: undefined,
  error: undefined,
  checkedAt: 1,
};

const BRIEF: PrereviewBrief = {
  kind: "pr_prereview",
  agentVersion: 1,
  generatedAt: 1000,
  latencyMs: 5,
  gaps: [],
  target: {
    itemId: "",
    service: "github",
    repo: "o/r",
    number: null,
    title: "feat/x",
    url: null,
    state: null,
    files: ["src/a.ts"],
    filesCovered: true,
    filesTruncated: false,
    apiFileCount: null,
    draft: true,
  },
  coChanges: [],
  reviewNotes: [],
  reviewTerms: [],
  size: null,
  counts: {
    historyUsed: 7,
    historyNoCoverage: 0,
    historyTruncated: 0,
    areasTotal: 1,
    areasCut: 0,
    areasThinHistory: 0,
    findingsCut: 0,
    reviewsMatched: 0,
  },
};

interface Opts {
  repo?: RepoOpts;
  repos?: GitRepositoryLike[];
  /** What each version check answers, in order; true once they run out. */
  modern?: boolean[];
  /** What each message is answered with, in order. */
  answers?: (string | undefined)[];
  over?: Partial<PreReviewDeps>;
}

function setup(o: Opts = {}) {
  const run = vi.fn(async (_p: unknown) => ({ brief: BRIEF }));
  const { repo } = repoWith(o.repo);
  const repos = o.repos ?? [repo];
  const modern = [...(o.modern ?? [])];
  const answers = [...(o.answers ?? [THIS_BRANCH])];
  const said: string[][] = [];
  const opened: string[][] = [];
  const say = async (m: string, ...items: string[]) => {
    said.push([m, ...items]);
    return items.length > 0 ? answers.shift() : undefined;
  };
  const windowSay = async (m: string) => {
    said.push([m]);
    return undefined;
  };
  const syncNow = vi.fn(async () => undefined);
  const client = { prreviewRun: run, diagGetVersion: async () => ({ version: "12.14.0" }) };
  const deps: PreReviewDeps = {
    client: () => client as never,
    atLeast: vi.fn(async () => modern.shift() ?? true),
    git: async () => ({
      repositories: () => repos,
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    }),
    forgeHosts: () => ({}),
    window: {
      showInformationMessage: windowSay,
      showErrorMessage: windowSay,
      showQuickPick: async (items: readonly unknown[]) => items[0],
    } as never,
    watcher: { tick: async () => undefined, fresh: () => STATE },
    latch: createUnsupportedLatch(),
    withProgress: async (_title, body) => body(),
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: say,
    error: say,
    syncNow,
    now: () => 1000,
    safeUrl: (u) => u,
    ...o.over,
  };
  return { deps, run, repo, said, opened, syncNow };
}

const rpcError = (message: string, data?: unknown) =>
  Object.assign(new Error(message), { code: -32602, ...(data === undefined ? {} : { data }) });

describe("pre-review without a pull request", () => {
  test("offers this branch first, then the sync", async () => {
    const t = setup({ answers: [SYNC] });
    await runPreReview(t.deps);
    expect(t.said).toEqual([
      [
        "No pull request is indexed for `feat/x` yet. Pre-review its committed changes now, or sync if one is already open.",
        THIS_BRANCH,
        SYNC,
      ],
    ]);
    expect(t.syncNow).toHaveBeenCalledTimes(1);
    expect(t.run).not.toHaveBeenCalled();
  });

  test("an older Gateway offers only the sync, as before", async () => {
    const t = setup({ modern: [false], answers: [undefined] });
    await runPreReview(t.deps);
    expect(t.said).toEqual([
      [
        "No pull request is indexed for `feat/x` yet. Pre-review needs the pull request to be open and synced.",
        SYNC,
      ],
    ]);
    expect(t.deps.atLeast).toHaveBeenCalledWith(expect.anything(), "12.14.0");
  });

  test("sends the committed changes against the base, and says so in the tab", async () => {
    const t = setup({ repo: { unstaged: ["b.ts"] } });
    await runPreReview(t.deps);
    expect(t.run.mock.calls).toEqual([
      [
        {
          draft: {
            service: "github",
            repo: "o/r",
            files: ["src/a.ts"],
            title: "feat/x",
            additions: 1,
            deletions: 0,
          },
        },
      ],
    ]);
    const [title, md] = t.opened[0] ?? [];
    expect(title).toBe("Pre-review — your branch.md");
    expect(md).toContain("# feat/x");
    expect(md).toContain("its committed changes against `origin/main`.");
    expect(md).toContain("Uncommitted changes not included.");
    expect(md).toContain("None of your indexed reviews bear on this branch.");
  });

  test("a clean tree gets no note about uncommitted changes", async () => {
    const t = setup();
    await runPreReview(t.deps);
    expect(t.opened[0]?.[1]).not.toContain("Uncommitted");
  });

  test("a base with no forge of its own uses the watched repository", async () => {
    const t = setup({ repo: { remotes: [], remoteBranches: {}, upstream: undefined } });
    await runPreReview(t.deps);
    expect(t.run.mock.calls[0]?.[0]).toMatchObject({ draft: { repo: "watched/repo" } });
  });

  test("a rename sends both paths and no size", async () => {
    const t = setup({ repo: { files: [{ path: "b.ts", originalPath: "a.ts", status: "3" }] } });
    await runPreReview(t.deps);
    expect(t.run.mock.calls[0]?.[0]).toEqual({
      draft: { service: "github", repo: "o/r", files: ["a.ts", "b.ts"], title: "feat/x" },
    });
  });

  test("a failed line count leaves the size out, not the pre-review", async () => {
    const t = setup();
    t.repo.rangeFileDiff = async () => {
      throw new Error("git died");
    };
    await runPreReview(t.deps);
    expect(t.run.mock.calls[0]?.[0]).not.toHaveProperty("draft.additions");
    expect(t.opened).toHaveLength(1);
  });

  test.each<[string, RepoOpts, string]>([
    ["no files", { files: [] }, "Nimbus: feat/x changes no files relative to origin/main."],
    [
      "too many files",
      { files: Array.from({ length: 301 }, (_, i) => ({ path: `f${i}`, status: "5" })) },
      "Nimbus: feat/x changes more files than a pre-review can take (300).",
    ],
    ["no commits", { mergeBase: "head" }, "Nimbus: feat/x has no commits ahead of origin/main."],
    [
      "no shared history",
      { mergeBase: undefined },
      "Nimbus: feat/x shares no history with origin/main.",
    ],
    ["another branch checked out", { branch: "other" }, CHANGED],
    [
      "an old Git extension",
      { missing: "rangeFiles" },
      "Nimbus: this needs a newer VS Code Git extension.",
    ],
  ])("%s: says so and sends nothing", async (_n, repo, message) => {
    const t = setup({ repo });
    await runPreReview(t.deps);
    expect(t.said.at(-1)).toEqual([message]);
    expect(t.run).not.toHaveBeenCalled();
  });

  test("a repository the git extension no longer has sends nothing", async () => {
    const t = setup({ repos: [] });
    await runPreReview(t.deps);
    expect(t.said.at(-1)).toEqual([CHANGED]);
  });

  test("a commit made while reading stops it", async () => {
    const t = setup();
    let head = "head";
    t.repo.headCommit = () => head;
    t.repo.rangeFiles = async () => {
      head = "next";
      return [{ path: "src/a.ts", status: "5" }];
    };
    await runPreReview(t.deps);
    expect(t.said.at(-1)).toEqual([CHANGED]);
    expect(t.run).not.toHaveBeenCalled();
  });

  test("a disconnect, or a reconnect to an older Gateway, sends nothing", async () => {
    const older = setup({ modern: [true, false] });
    await runPreReview(older.deps);
    expect(older.said.at(-1)?.[0]).toContain("only an indexed pull request");
    expect(older.run).not.toHaveBeenCalled();

    const gone = setup();
    let up = true;
    const live = gone.deps.client;
    gone.deps.client = () => (up ? live() : undefined);
    gone.repo.rangeFiles = async () => {
      up = false;
      return [{ path: "src/a.ts", status: "5" }];
    };
    await runPreReview(gone.deps);
    expect(gone.said.at(-1)).toEqual(["Nimbus: not connected to the Gateway."]);
  });

  test("an unindexed repository says there is no history, and offers the sync", async () => {
    const t = setup({ answers: [THIS_BRANCH, SYNC] });
    t.run.mockRejectedValue(rpcError("nope", { code: "ERR_PREREVIEW_REPO_NOT_INDEXED" }));
    await runPreReview(t.deps);
    expect(t.said.at(-1)).toEqual([
      "No pull request of this repository is in the local index, so there is no history to compare your branch with.",
      SYNC,
    ]);
    expect(t.syncNow).toHaveBeenCalledTimes(1);
  });

  test("any other refusal shows the Gateway's reason, with no sync", async () => {
    const t = setup();
    t.run.mockRejectedValue(rpcError("bad\nfile"));
    await runPreReview(t.deps);
    expect(t.said.at(-1)).toEqual(["The Gateway could not pre-review this branch: bad file"]);
  });

  test("Retry runs the branch again without asking what to pre-review", async () => {
    const t = setup({ answers: [THIS_BRANCH, "Retry"] });
    t.run.mockRejectedValueOnce(new Error("boom"));
    await runPreReview(t.deps);
    expect(t.said.map((s) => s[0])).toEqual([expect.stringContaining("No pull request"), "boom"]);
    expect(t.opened).toHaveLength(1);
  });
});
