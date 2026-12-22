// The branch-range verbs.

import { afterEach, describe, expect, test, vi } from "vitest";
import { GitVerbMissing } from "../../src/scm/git-types.js";
import { createRealGitApi } from "../../src/scm/real-git.js";
import {
  fakeApi,
  fakeExtension,
  fakeRepository,
  ROOT,
  recordingLog,
  useExtension,
} from "./helpers/real-git-fakes.js";

afterEach(() => {
  vi.restoreAllMocks();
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
