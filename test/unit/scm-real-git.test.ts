import { afterEach, describe, expect, test, vi } from "vitest";

import type { Logger } from "../../src/logging.js";
import { GitVerbMissing } from "../../src/scm/git-types.js";
import { createRealGitApi } from "../../src/scm/real-git.js";
import { GIT_STATUS_UNTRACKED } from "../../src/scm/untracked.js";
import { extensions } from "./vscode-stub.js";

// real-git.ts is the one file that touches VS Code's built-in git extension.
// Its API is untyped on our side, so what is worth pinning here is the ADAPTER:
// resolving the API degrades to "git unavailable" instead of throwing, every
// path it hands on is repo-relative (never the absolute root), and each verb
// reads the git extension member it claims to.

function recordingLog(): Logger & { warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    error: () => undefined,
    warn: (m: string) => warnings.push(m),
    info: () => undefined,
    debug: () => undefined,
  };
}

interface FakeChange {
  uri: { fsPath: string };
  status: number;
}

const ROOT = "/work/repo";
const change = (rel: string, status = 5): FakeChange => ({
  uri: { fsPath: `${ROOT}/${rel}` },
  status,
});

// The structural subset of the git extension's Repository that real-git.ts reads.
function fakeRepository(
  over: {
    head?: { name?: string; upstream?: { remote: string; name: string } };
    remotes?: Array<{ name: string; fetchUrl?: string }>;
    untrackedChanges?: FakeChange[];
    workingTreeChanges?: FakeChange[];
    indexChanges?: FakeChange[];
  } = {},
) {
  const calls: Array<[string, ...unknown[]]> = [];
  const changeListeners: Array<() => void> = [];
  const repo = {
    rootUri: { fsPath: ROOT },
    inputBox: { value: "" },
    state: {
      ...(over.head === undefined ? {} : { HEAD: over.head }),
      ...(over.remotes === undefined ? {} : { remotes: over.remotes }),
      ...(over.untrackedChanges === undefined ? {} : { untrackedChanges: over.untrackedChanges }),
      ...(over.workingTreeChanges === undefined
        ? {}
        : { workingTreeChanges: over.workingTreeChanges }),
      ...(over.indexChanges === undefined ? {} : { indexChanges: over.indexChanges }),
      onDidChange: (listener: () => void) => {
        changeListeners.push(listener);
        return { dispose: () => undefined };
      },
    },
    diffIndexWithHEAD: async (path?: string): Promise<unknown> => {
      calls.push(["diffIndexWithHEAD", path]);
      return path === undefined ? [change("src/staged.ts", 0)] : `index diff of ${path}`;
    },
    diffWithHEAD: async (path?: string): Promise<unknown> => {
      calls.push(["diffWithHEAD", path]);
      return path === undefined ? [change("src/edited.ts", 5)] : `worktree diff of ${path}`;
    },
    log: async (opts: { maxEntries: number }) => {
      calls.push(["log", opts]);
      return [{ message: "feat: newest" }, { message: "fix: older" }];
    },
  };
  return { repo, calls, changeListeners };
}

function fakeApi(repositories: unknown[]) {
  const openListeners: Array<() => void> = [];
  return {
    api: {
      repositories,
      onDidOpenRepository: (listener: () => void) => {
        openListeners.push(listener);
        return { dispose: () => undefined };
      },
    },
    openListeners,
  };
}

// An extension whose exports carry getAPI(1) → `api`, recording how it was called.
function fakeExtension(api: unknown, opts: { active?: boolean } = {}) {
  const getApiCalls: Array<{ self: unknown; version: unknown }> = [];
  const exports = {
    getAPI(this: unknown, version: unknown): unknown {
      getApiCalls.push({ self: this, version });
      return api;
    },
  };
  const activate = vi.fn(async () => exports);
  return {
    ext: {
      isActive: opts.active ?? true,
      exports: opts.active === false ? undefined : exports,
      activate,
    },
    exports,
    activate,
    getApiCalls,
  };
}

function useExtension(ext: unknown): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(extensions, "getExtension").mockReturnValue(ext);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createRealGitApi — resolving the git extension", () => {
  test("no git extension installed resolves to no API, quietly", async () => {
    const getExtension = useExtension(undefined);
    const log = recordingLog();
    expect(await createRealGitApi(log)()).toBeUndefined();
    expect(getExtension).toHaveBeenCalledWith("vscode.git");
    expect(log.warnings).toEqual([]);
  });

  test("an active extension's exports are used as-is, asking for API version 1", async () => {
    const { api } = fakeApi([]);
    const f = fakeExtension(api);
    useExtension(f.ext);
    const resolved = await createRealGitApi(recordingLog())();
    expect(resolved?.repositories()).toEqual([]);
    expect(f.activate).not.toHaveBeenCalled();
    // `this` must be the exports object: getAPI is a method, not a free function.
    expect(f.getApiCalls).toEqual([{ self: f.exports, version: 1 }]);
  });

  test("an inactive extension is activated first, and the activated exports are used", async () => {
    const { api } = fakeApi([]);
    const f = fakeExtension(api, { active: false });
    useExtension(f.ext);
    const resolved = await createRealGitApi(recordingLog())();
    expect(f.activate).toHaveBeenCalledTimes(1);
    expect(resolved).toBeDefined();
    expect(f.getApiCalls).toHaveLength(1);
  });

  test.each([
    ["exports that are not an object", "not-an-object"],
    ["null exports", null],
    ["exports with no getAPI", {}],
    ["a getAPI that is not a function", { getAPI: "1" }],
  ])("%s degrade to no API", async (_label, exports) => {
    useExtension({ isActive: true, exports, activate: async () => exports });
    const log = recordingLog();
    expect(await createRealGitApi(log)()).toBeUndefined();
    expect(log.warnings).toEqual([]);
  });

  test.each([
    ["getAPI returning nothing", undefined],
    ["an API with no repository list", { repositories: "not-a-list" }],
  ])("%s degrades to no API", async (_label, api) => {
    useExtension(fakeExtension(api).ext);
    expect(await createRealGitApi(recordingLog())()).toBeUndefined();
  });

  test("a throwing extension host degrades to no API, and the log says why", async () => {
    vi.spyOn(extensions, "getExtension").mockImplementation(() => {
      throw new Error("extension host restarting");
    });
    const log = recordingLog();
    expect(await createRealGitApi(log)()).toBeUndefined();
    expect(log.warnings).toEqual(["scm: git extension unavailable: extension host restarting"]);
  });

  test("an activation that rejects is reported the same way", async () => {
    useExtension({
      isActive: false,
      exports: undefined,
      activate: async () => {
        throw new Error("git: not found");
      },
    });
    const log = recordingLog();
    expect(await createRealGitApi(log)()).toBeUndefined();
    expect(log.warnings).toEqual(["scm: git extension unavailable: git: not found"]);
  });

  test("onDidOpenRepository forwards to the git extension's own event", async () => {
    const { api, openListeners } = fakeApi([]);
    useExtension(fakeExtension(api).ext);
    const resolved = await createRealGitApi(recordingLog())();
    const listener = vi.fn();
    resolved?.onDidOpenRepository(listener);
    expect(openListeners).toHaveLength(1);
    openListeners[0]?.();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("createRealGitApi — the adapted repository", () => {
  async function adapted(repo: unknown) {
    const { api } = fakeApi([repo]);
    useExtension(fakeExtension(api).ext);
    const resolved = await createRealGitApi(recordingLog())();
    const first = resolved?.repositories()[0];
    if (first === undefined) throw new Error("no repository was adapted");
    return first;
  }

  test("exposes the root, the branch, and the very input box the SCM view shows", async () => {
    const { repo } = fakeRepository({ head: { name: "main" } });
    const r = await adapted(repo);
    expect(r.rootPath).toBe(ROOT);
    expect(r.branch()).toBe("main");
    // The same object, not a copy: writing it is what fills the SCM message box.
    r.inputBox.value = "feat: drafted";
    expect(repo.inputBox.value).toBe("feat: drafted");
  });

  test("a detached HEAD has no branch name", async () => {
    const { repo } = fakeRepository();
    expect((await adapted(repo)).branch()).toBeUndefined();
  });

  test("changedFiles reads the index for staged and the working tree for all, repo-relative", async () => {
    const { repo, calls } = fakeRepository();
    const r = await adapted(repo);
    expect(await r.changedFiles("staged")).toEqual([{ path: "src/staged.ts", status: "0" }]);
    expect(await r.changedFiles("all")).toEqual([{ path: "src/edited.ts", status: "5" }]);
    expect(calls).toEqual([
      ["diffIndexWithHEAD", undefined],
      ["diffWithHEAD", undefined],
    ]);
  });

  test("fileDiff asks for the matching side of the diff, per scope", async () => {
    const { repo, calls } = fakeRepository();
    const r = await adapted(repo);
    expect(await r.fileDiff("staged", "src/a.ts")).toBe("index diff of src/a.ts");
    expect(await r.fileDiff("all", "src/a.ts")).toBe("worktree diff of src/a.ts");
    expect(calls).toEqual([
      ["diffIndexWithHEAD", "src/a.ts"],
      ["diffWithHEAD", "src/a.ts"],
    ]);
  });

  test("changedPathsNow is the working tree plus the untracked group; stagedPathsNow is the index", async () => {
    const { repo } = fakeRepository({
      workingTreeChanges: [change("src/a.ts")],
      untrackedChanges: [change("notes.md", GIT_STATUS_UNTRACKED)],
      indexChanges: [change("src/c.ts")],
    });
    const r = await adapted(repo);
    expect(r.changedPathsNow()).toEqual(["src/a.ts", "notes.md"]);
    expect(r.stagedPathsNow()).toEqual(["src/c.ts"]);
  });

  test("remotes() and upstreamRemote() read the materialised state", async () => {
    const { repo } = fakeRepository({
      remotes: [{ name: "origin", fetchUrl: "git@github.com:a/b.git" }],
      head: { name: "main", upstream: { remote: "origin", name: "main" } },
    });
    const r = await adapted(repo);
    expect(r.remotes()).toEqual([{ name: "origin", fetchUrl: "git@github.com:a/b.git" }]);
    expect(r.upstreamRemote()).toBe("origin");
  });

  test("no remotes and no upstream read as [] and undefined", async () => {
    const { repo } = fakeRepository();
    const r = await adapted(repo);
    expect(r.remotes()).toEqual([]);
    expect(r.upstreamRemote()).toBeUndefined();
  });

  test("absent change groups read as empty, not as a crash", async () => {
    const { repo } = fakeRepository();
    const r = await adapted(repo);
    expect(r.changedPathsNow()).toEqual([]);
    expect(r.stagedPathsNow()).toEqual([]);
    expect(r.untrackedPaths()).toEqual([]);
  });

  test("untrackedPaths merges the dedicated group with untracked working-tree entries", async () => {
    // Under the default git.untrackedChanges: "mixed", untracked files sit in
    // the working-tree group next to real modifications.
    const { repo } = fakeRepository({
      untrackedChanges: [change("new-a.ts", GIT_STATUS_UNTRACKED)],
      workingTreeChanges: [
        change("src/modified.ts", 5),
        change("new-b.ts", GIT_STATUS_UNTRACKED),
        change("new-a.ts", GIT_STATUS_UNTRACKED),
      ],
    });
    expect((await adapted(repo)).untrackedPaths()).toEqual(["new-a.ts", "new-b.ts"]);
  });

  test("a file outside the repository root is reduced to its basename, never sent absolute", async () => {
    const { repo } = fakeRepository({
      workingTreeChanges: [{ uri: { fsPath: "/home/someone/secret/x.ts" }, status: 5 }],
    });
    const paths = (await adapted(repo)).changedPathsNow();
    expect(paths).toEqual(["x.ts"]);
    expect(paths.join()).not.toContain("/home/someone");
  });

  test("log asks for the requested count and returns just the messages, newest first", async () => {
    const { repo, calls } = fakeRepository();
    expect(await (await adapted(repo)).log(20)).toEqual(["feat: newest", "fix: older"]);
    expect(calls).toEqual([["log", { maxEntries: 20 }]]);
  });

  test("onDidChange forwards to the repository state's own event", async () => {
    const { repo, changeListeners } = fakeRepository();
    const listener = vi.fn();
    (await adapted(repo)).onDidChange(listener);
    expect(changeListeners).toHaveLength(1);
    changeListeners[0]?.();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("branch-range verbs", () => {
  async function adapted(extra: Record<string, unknown>, head?: Record<string, unknown>) {
    const base = fakeRepository(head === undefined ? {} : { head: head as { name?: string } });
    const raw = { ...base.repo, ...extra };
    useExtension(fakeExtension(fakeApi([raw]).api).ext);
    const api = await createRealGitApi(recordingLog())();
    const repo = api?.repositories()[0];
    if (repo === undefined) throw new Error("no repo");
    return { repo, calls: base.calls };
  }

  test("remoteBranches lists one remote's branches without its prefix, keeping slashes, dropping HEAD", async () => {
    const queries: unknown[] = [];
    const { repo } = await adapted({
      getRefs: async (q: unknown) => {
        queries.push(q);
        return [
          { type: 1, name: "origin/HEAD" },
          { type: 1, name: "origin/main" },
          { type: 1, name: "origin/feat/a/b" },
        ];
      },
    });
    expect(await repo.remoteBranches("origin")).toEqual(["main", "feat/a/b"]);
    expect(queries).toEqual([{ pattern: "refs/remotes/origin/" }]);
  });

  test("a staged rename keeps its old name, so the secret check sees both", async () => {
    const renamed = {
      uri: { fsPath: "/home/dev/proj/config.txt" },
      originalUri: { fsPath: "/home/dev/proj/.env" },
      renameUri: { fsPath: "/home/dev/proj/config.txt" },
      status: 3,
    };
    const { repo } = await adapted({
      diffIndexWithHEAD: async (path?: string) => (path === undefined ? [renamed] : ""),
      diffWithHEAD: async (path?: string) => (path === undefined ? [renamed] : ""),
    });
    for (const scope of ["staged", "all"] as const) {
      expect(await repo.changedFiles(scope)).toEqual([
        { path: "config.txt", status: "3", originalPath: ".env" },
      ]);
    }
  });

  test("localBranches lists heads only", async () => {
    const queries: unknown[] = [];
    const { repo } = await adapted({
      getRefs: async (q: unknown) => {
        queries.push(q);
        return [
          { type: 0, name: "main" },
          { type: 0, name: "feat/x" },
        ];
      },
    });
    expect(await repo.localBranches()).toEqual(["main", "feat/x"]);
    expect(queries).toEqual([{ pattern: "refs/heads/" }]);
  });

  test("mergeBase asks git for the merge base with HEAD", async () => {
    const seen: unknown[] = [];
    const { repo } = await adapted({
      getMergeBase: async (a: string, b: string) => {
        seen.push([a, b]);
        return "abc123";
      },
    });
    expect(await repo.mergeBase("refs/remotes/origin/main")).toBe("abc123");
    expect(seen).toEqual([["refs/remotes/origin/main", "HEAD"]]);
  });

  test("rangeFiles maps diffBetween changes, a rename to its new path with the old one kept", async () => {
    const seen: unknown[] = [];
    const { repo } = await adapted({
      diffBetween: async (...a: unknown[]) => {
        seen.push(a);
        return [
          {
            uri: { fsPath: `${ROOT}/src/a.ts` },
            originalUri: { fsPath: `${ROOT}/src/a.ts` },
            status: 5,
          },
          {
            uri: { fsPath: `${ROOT}/config.txt` },
            originalUri: { fsPath: `${ROOT}/.env` },
            renameUri: { fsPath: `${ROOT}/config.txt` },
            status: 3,
          },
        ];
      },
    });
    expect(await repo.rangeFiles("mb")).toEqual([
      { path: "src/a.ts", status: "5" },
      { path: "config.txt", status: "3", originalPath: ".env" },
    ]);
    expect(seen).toEqual([["mb", "HEAD"]]);
  });

  test("rangeFileDiff diffs one path between the merge base and HEAD", async () => {
    const seen: unknown[] = [];
    const { repo } = await adapted({
      diffBetween: async (...a: unknown[]) => {
        seen.push(a);
        return "the diff";
      },
    });
    expect(await repo.rangeFileDiff("mb", "src/a.ts")).toBe("the diff");
    expect(seen).toEqual([["mb", "HEAD", "src/a.ts"]]);
  });

  test("rangeLog asks for git's own range and maps hash and message", async () => {
    const { repo, calls } = await adapted({
      log: async (opts: unknown) => {
        calls.push(["log", opts]);
        return [
          { hash: "h2", message: "feat: two" },
          { hash: "h1", message: "fix: one" },
        ];
      },
    });
    expect(await repo.rangeLog("mb", 51)).toEqual([
      { hash: "h2", message: "feat: two" },
      { hash: "h1", message: "fix: one" },
    ]);
    expect(calls).toContainEqual(["log", { range: "mb..HEAD", maxEntries: 51 }]);
  });

  test("a branch with no upstream reads as undefined", async () => {
    const { repo } = await adapted({}, { name: "feat/x" });
    expect(repo.upstream()).toBeUndefined();
  });

  test("a ref without a name is dropped from the remote and local branch lists", async () => {
    const { repo } = await adapted({
      getRefs: async () => [{ type: 1 }, { type: 1, name: "origin/main" }, { type: 0 }],
    });
    expect(await repo.remoteBranches("origin")).toEqual(["main"]);
    expect(await repo.localBranches()).toEqual(["origin/main"]);
  });

  test("rangeFiles reads a non-list diffBetween answer as no files", async () => {
    const { repo } = await adapted({ diffBetween: async () => "not a list" });
    expect(await repo.rangeFiles("mb")).toEqual([]);
  });

  test("rangeFileDiff reads a non-text diffBetween answer as an empty diff", async () => {
    const { repo } = await adapted({ diffBetween: async () => [{ status: 5 }] });
    expect(await repo.rangeFileDiff("mb", "src/a.ts")).toBe("");
  });

  test("rangeLog gives a commit without a hash an empty hash", async () => {
    const { repo } = await adapted({ log: async () => [{ message: "feat: one" }] });
    expect(await repo.rangeLog("mb", 5)).toEqual([{ hash: "", message: "feat: one" }]);
  });

  test("upstream and headCommit read HEAD's state", async () => {
    const { repo } = await adapted(
      {},
      {
        name: "feat/x",
        commit: "c0ffee",
        upstream: { remote: "origin", name: "feat-x" },
      },
    );
    expect(repo.upstream()).toEqual({ remote: "origin", name: "feat-x" });
    expect(repo.headCommit()).toBe("c0ffee");
  });

  test("a missing git-API method is reported by name", async () => {
    const { repo } = await adapted({});
    await expect(repo.mergeBase("refs/heads/main")).rejects.toBeInstanceOf(GitVerbMissing);
    await expect(repo.mergeBase("refs/heads/main")).rejects.toMatchObject({
      method: "getMergeBase",
    });
  });
});
