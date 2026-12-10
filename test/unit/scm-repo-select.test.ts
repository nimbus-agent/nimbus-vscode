import { describe, expect, test } from "vitest";
import type { GitRepositoryLike } from "../../src/scm/git-types.js";
import {
  classifyRepositories,
  findRepoByRoot,
  repoContaining,
  repoLabel,
  resolveRepository,
} from "../../src/scm/repo-select.js";
import type { WindowApi } from "../../src/vscode-shim.js";
import { NO_RANGE_VERBS } from "./helpers/range-verbs.js";

function fakeRepo(rootPath: string): GitRepositoryLike {
  return {
    rootPath,
    changedFiles: async () => [],
    changedPathsNow: () => [],
    stagedPathsNow: () => [],
    remotes: () => [],
    upstreamRemote: () => undefined,
    ...NO_RANGE_VERBS,
    fileDiff: async () => "",
    untrackedPaths: () => [],
    log: async () => [],
    inputBox: { value: "" },
    branch: () => "main",
    onDidChange: () => ({ dispose: () => undefined }),
  };
}

describe("classifyRepositories", () => {
  test("reports none for an empty list", () => {
    expect(classifyRepositories([])).toEqual({ kind: "none" });
  });
  test("reports the single repo directly", () => {
    const repo = fakeRepo("/home/dev/proj");
    expect(classifyRepositories([repo])).toEqual({ kind: "one", repo });
  });
  test("reports many so the caller can prompt", () => {
    const a = fakeRepo("/home/dev/a");
    const b = fakeRepo("/home/dev/b");
    expect(classifyRepositories([a, b])).toEqual({ kind: "many", repos: [a, b] });
  });
});

describe("repoLabel", () => {
  test("is the basename, never the absolute path", () => {
    expect(repoLabel(fakeRepo("/home/dev/nimbus-vscode"))).toBe("nimbus-vscode");
    expect(repoLabel(fakeRepo("C:\\gitrep\\nimbus-vscode"))).toBe("nimbus-vscode");
  });
  test("ignores a trailing separator", () => {
    expect(repoLabel(fakeRepo("/home/dev/proj/"))).toBe("proj");
    expect(repoLabel(fakeRepo("C:\\gitrep\\proj\\"))).toBe("proj");
  });
  test("falls back to the raw root when there is no separator", () => {
    expect(repoLabel(fakeRepo("proj"))).toBe("proj");
  });
  test("a repository at the filesystem root is labelled by the root, never an empty string", () => {
    // `git init /` in a container: every segment is empty once the
    // separators are stripped, so there is no basename to take.
    expect(repoLabel(fakeRepo("/"))).toBe("/");
  });
});

describe("findRepoByRoot", () => {
  test("finds a still-open repository", () => {
    const a = fakeRepo("/a");
    const b = fakeRepo("/b");
    expect(findRepoByRoot([a, b], "/b")).toBe(b);
  });
  test("returns undefined when the repository closed", () => {
    expect(findRepoByRoot([fakeRepo("/a")], "/b")).toBeUndefined();
  });
});

describe("repoContaining", () => {
  test("chooses the containing repo among several", () => {
    const a = fakeRepo("/home/dev/a");
    const b = fakeRepo("/home/dev/b");
    expect(repoContaining([a, b], "/home/dev/b/src/file.ts")).toBe(b);
  });

  test("the innermost repo wins when one root nests inside another", () => {
    const outer = fakeRepo("/home/dev/proj");
    const inner = fakeRepo("/home/dev/proj/vendor/lib");
    expect(repoContaining([outer, inner], "/home/dev/proj/vendor/lib/src/file.ts")).toBe(inner);
  });

  test("returns undefined when no root matches", () => {
    const a = fakeRepo("/home/dev/a");
    expect(repoContaining([a], "/home/dev/elsewhere/file.ts")).toBeUndefined();
  });

  test("returns the sole repository when fileName is undefined", () => {
    const a = fakeRepo("/home/dev/a");
    expect(repoContaining([a], undefined)).toBe(a);
  });

  test("returns undefined when fileName is undefined and several repos exist", () => {
    const a = fakeRepo("/home/dev/a");
    const b = fakeRepo("/home/dev/b");
    expect(repoContaining([a, b], undefined)).toBeUndefined();
  });
});

describe("resolveRepository", () => {
  const api = (repos: GitRepositoryLike[]) => ({
    repositories: () => repos,
    onDidOpenRepository: () => ({ dispose: () => undefined }),
  });
  function deps(repos: GitRepositoryLike[], picked?: GitRepositoryLike) {
    const errors: string[] = [];
    const picks: unknown[] = [];
    return {
      errors,
      picks,
      deps: {
        git: async () => api(repos),
        window: {
          showErrorMessage: async (m: string) => {
            errors.push(m);
            return undefined;
          },
          showQuickPick: async (items: readonly { repo: GitRepositoryLike }[]) => {
            picks.push(items);
            return items.find((i) => i.repo === picked);
          },
        } as unknown as WindowApi,
      },
    };
  }

  test("a root given by the caller wins over the active file, matched by sameFile", async () => {
    const a = fakeRepo("C:\\gitrep\\a");
    const b = fakeRepo("C:\\gitrep\\b");
    const h = deps([a, b]);
    expect(
      await resolveRepository(h.deps, { root: "c:\\gitrep\\B", file: "C:\\gitrep\\a\\x.ts" }),
    ).toBe(b);
  });

  test("else the repository containing the file", async () => {
    const a = fakeRepo("/w/a");
    const b = fakeRepo("/w/b");
    expect(await resolveRepository(deps([a, b]).deps, { file: "/w/b/src/x.ts" })).toBe(b);
  });

  test("else the only repository, or a Quick Pick among several", async () => {
    const a = fakeRepo("/w/a");
    const b = fakeRepo("/w/b");
    expect(await resolveRepository(deps([a]).deps)).toBe(a);
    const h = deps([a, b], b);
    expect(await resolveRepository(h.deps)).toBe(b);
    expect(h.picks).toHaveLength(1);
  });

  test("no git extension and no repository report the existing messages", async () => {
    const none = deps([]);
    expect(await resolveRepository(none.deps)).toBeUndefined();
    expect(none.errors).toEqual(["Nimbus: no Git repository in this workspace."]);
    const errors: string[] = [];
    const off = {
      git: async () => undefined,
      window: {
        showErrorMessage: async (m: string) => {
          errors.push(m);
          return undefined;
        },
      } as unknown as WindowApi,
    };
    expect(await resolveRepository(off)).toBeUndefined();
    expect(errors).toEqual([
      "Nimbus: the built-in Git extension is disabled — enable it to use this command.",
    ]);
  });
});
