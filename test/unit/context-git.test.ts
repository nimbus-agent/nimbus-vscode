// The context panel's git: one repository's summary, and hearing that a repository changed.

import { describe, expect, test, vi } from "vitest";
import { gitSummaryFor, watchRepositories } from "../../src/context/real-context-view/git.js";
import type { GitApiLike, GitRepositoryLike } from "../../src/scm/git-types.js";
import { deferred } from "./helpers/deferred.js";
import { nextTurn } from "./helpers/next-turn.js";
import { ROOT, recordingLog } from "./helpers/real-git-fakes.js";

function repository(over: Partial<GitRepositoryLike> = {}) {
  const listeners = new Set<() => void>();
  const repo = {
    rootPath: ROOT,
    branch: () => "main",
    changedPathsNow: () => [],
    stagedPathsNow: () => [],
    onDidChange: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    ...over,
  } as unknown as GitRepositoryLike;
  return {
    repo,
    listeners,
    change: () => {
      for (const l of [...listeners]) l();
    },
  };
}

describe("gitSummaryFor", () => {
  test("no repository, no summary", () => {
    expect(gitSummaryFor(undefined, recordingLog())).toBeUndefined();
  });

  test("a file counts once, whether staged, changed or both", () => {
    const { repo } = repository({
      changedPathsNow: () => ["a.ts", "b.ts"],
      stagedPathsNow: () => ["b.ts", "c.ts"],
    });
    expect(gitSummaryFor(repo, recordingLog())).toEqual({
      branch: "main",
      changedPaths: ["a.ts", "b.ts", "c.ts"],
      repoRoot: ROOT,
    });
  });

  test("changed files that cannot be read leave the branch, and no count", () => {
    const log = recordingLog();
    const { repo } = repository({
      changedPathsNow: () => {
        throw new Error("no state yet");
      },
    });
    expect(gitSummaryFor(repo, log)).toStrictEqual({
      branch: "main",
      changedPaths: undefined,
      repoRoot: ROOT,
    });
    expect(log.warnings).toEqual(["context panel could not read changed files: no state yet"]);
  });
});

describe("watchRepositories", () => {
  /** A git extension whose repositories come and go; `failFrom` makes a later read of it fail. */
  function extension(first: GitRepositoryLike[], failFrom = Number.POSITIVE_INFINITY) {
    const repos = [...first];
    const opened = new Set<() => void>();
    const api: GitApiLike = {
      repositories: () => repos,
      onDidOpenRepository: (listener) => {
        opened.add(listener);
        return { dispose: () => void opened.delete(listener) };
      },
    };
    let reads = 0;
    return {
      api,
      opened,
      git: async () => {
        reads++;
        if (reads >= failFrom) throw new Error("extension gone");
        return api;
      },
      open: async (repo: GitRepositoryLike) => {
        repos.push(repo);
        for (const l of [...opened]) l();
        await nextTurn();
      },
    };
  }

  test("hears a repository it knew and one opened later, each once", async () => {
    const [known, later] = [repository(), repository()];
    const ext = extension([known.repo]);
    const changed = vi.fn();
    watchRepositories(ext.git, recordingLog(), changed);
    await nextTurn();
    known.change();
    expect(changed).toHaveBeenCalledTimes(1);

    await ext.open(later.repo);
    expect(changed).toHaveBeenCalledTimes(2); // a repository that appears is itself a change
    known.change();
    later.change();
    expect(changed).toHaveBeenCalledTimes(4);
  });

  test("after dispose nothing is heard and nothing stays attached", async () => {
    const known = repository();
    const ext = extension([known.repo]);
    const changed = vi.fn();
    const watch = watchRepositories(ext.git, recordingLog(), changed);
    await nextTurn();
    watch.dispose();
    expect(known.listeners.size).toBe(0);
    expect(ext.opened.size).toBe(0);
  });

  test("a git extension that answers after dispose is not listened to", async () => {
    const known = repository();
    const ext = extension([known.repo]);
    const answer = deferred<GitApiLike>();
    const watch = watchRepositories(() => answer.promise, recordingLog(), vi.fn());
    watch.dispose();
    answer.resolve(ext.api);
    await nextTurn();
    expect(known.listeners.size).toBe(0);
    expect(ext.opened.size).toBe(0);
  });

  // The first two reads belong to the start: one to subscribe, one to attach.
  test.each([
    [1, "context panel git init failed: extension gone"],
    [2, "context panel git listeners failed: extension gone"],
    [3, "context panel git re-attach failed: extension gone"],
  ])("a read that fails (the %dth) is logged and reports no change", async (failFrom, line) => {
    const log = recordingLog();
    const ext = extension([repository().repo], failFrom);
    const changed = vi.fn();
    watchRepositories(ext.git, log, changed);
    await nextTurn();
    await ext.open(repository().repo);
    expect(log.warnings).toContain(line);
    expect(changed).not.toHaveBeenCalled();
  });
});
