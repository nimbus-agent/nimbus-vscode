import { describe, expect, test } from "vitest";

import {
  type ContextClientLike,
  relatedSection,
  type SignalDeps,
} from "../../src/context/signals.js";
import { buildSnapshot } from "../../src/context/snapshot.js";

const editor = {
  path: "src/a.ts",
  scheme: "file",
  languageId: "typescript",
  line: 0,
  selection: "",
  isDirty: false,
};

type Item = Awaited<ReturnType<ContextClientLike["searchRanked"]>>[number];

const item = (name: string, service: string): Item =>
  ({ name, service, indexPrimaryKey: `${service}:${name}`, score: 1 }) as unknown as Item;

const itemInFile = (name: string, service: string, file: string): Item =>
  ({
    name,
    service,
    indexPrimaryKey: `${service}:${name}:${file}`,
    score: 1,
    rawMeta: { file },
  }) as unknown as Item;

function deps(client: ContextClientLike | undefined, limit = 5): SignalDeps {
  return {
    client: () => client,
    now: () => 0,
    searchLimit: () => limit,
    connectorHealth: () => ({ count: 0, names: [] }),
  };
}

const stub = (
  items: readonly Item[],
  seen?: Array<Record<string, unknown>>,
): ContextClientLike => ({
  agentsWhyPeek: async () => ({}) as Awaited<ReturnType<ContextClientLike["agentsWhyPeek"]>>,
  searchRanked: async (params) => {
    if (seen !== undefined && params !== undefined) seen.push(params);
    return items;
  },
});

describe("relatedSection", () => {
  test("lists ranked neighbours with their service", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 1, editor }),
      deps(stub([item("b.ts", "github")])),
    );
    expect(section.rows[0]?.label).toBe("b.ts");
    expect(section.rows[0]?.detail).toBe("github");
  });

  test("excludes the file itself — it is not its own neighbour", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 2, editor }),
      deps(stub([item("src/a.ts", "github"), item("b.ts", "github")])),
    );
    expect(section.rows.map((r) => r.label)).toEqual(["b.ts"]);
  });

  test("queries the selection when there is one, the path otherwise", async () => {
    const seen: Array<Record<string, unknown>> = [];
    await relatedSection(buildSnapshot({ generation: 3, editor }), deps(stub([], seen)));
    await relatedSection(
      buildSnapshot({ generation: 4, editor: { ...editor, selection: "parseWidget" } }),
      deps(stub([], seen)),
    );
    expect(seen[0]?.["name"]).toBe("src/a.ts");
    expect(seen[1]?.["name"]).toBe("parseWidget");
  });

  test("passes the configured limit through", async () => {
    const seen: Array<Record<string, unknown>> = [];
    await relatedSection(buildSnapshot({ generation: 5, editor }), deps(stub([], seen), 3));
    expect(seen[0]?.["limit"]).toBe(3);
  });

  test("sits out while disconnected", async () => {
    const section = await relatedSection(buildSnapshot({ generation: 6, editor }), deps(undefined));
    expect(section.empty).toBe("Needs the Nimbus Gateway.");
    // And transient, so a socket that dropped mid-collection is not cached as
    // this file's answer.
    expect(section.transient).toBe(true);
  });

  // The mirror of blameSection's identical branch: with no editor there is
  // neither a selection nor a path to query, so the collector must say so
  // rather than searching for "undefined" or asking with no name at all.
  test("says so when there is no file", async () => {
    const section = await relatedSection(buildSnapshot({ generation: 10 }), deps(stub([])));
    expect(section.rows).toEqual([]);
    expect(section.empty).toBe("No file open.");
  });

  test("says so when the index has nothing", async () => {
    const section = await relatedSection(buildSnapshot({ generation: 7, editor }), deps(stub([])));
    expect(section.empty).toBe("Nothing else in the local index looks related.");
  });

  test("reports a failed search as an error row rather than throwing", async () => {
    const client: ContextClientLike = {
      agentsWhyPeek: async () => ({}) as Awaited<ReturnType<ContextClientLike["agentsWhyPeek"]>>,
      searchRanked: async () => {
        throw new Error("socket closed");
      },
    };
    const section = await relatedSection(buildSnapshot({ generation: 8, editor }), deps(client));
    expect(section.rows[0]?.label).toContain("socket closed");
  });

  test("marks a failed search transient, so the controller does not cache it", async () => {
    const client: ContextClientLike = {
      agentsWhyPeek: async () => ({}) as Awaited<ReturnType<ContextClientLike["agentsWhyPeek"]>>,
      searchRanked: async () => {
        throw new Error("socket closed");
      },
    };
    const section = await relatedSection(buildSnapshot({ generation: 9, editor }), deps(client));
    expect(section.transient).toBe(true);
  });

  test("excludes items whose rawMeta.file is the open file", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 10, editor }),
      deps(
        stub([
          itemInFile("aThing (function)", "filesystem", "src/a.ts"),
          itemInFile("bThing (function)", "filesystem", "src/b.ts"),
        ]),
      ),
    );
    expect(section.rows.map((r) => r.label)).toEqual(["bThing (function)"]);
  });

  test("collapses duplicate rows for the same symbol in the same file", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 11, editor }),
      deps(
        stub([
          itemInFile("bThing (function)", "filesystem", "src/b.ts"),
          itemInFile("bThing (function)", "filesystem", "src/b.ts"),
          itemInFile("bThing (function)", "filesystem", "src/c.ts"),
        ]),
      ),
    );
    expect(section.rows.map((r) => r.label)).toEqual(["bThing (function)", "bThing (function)"]);
    expect(section.rows.map((r) => r.detail)).toEqual(["filesystem", "filesystem"]);
  });

  test("excludes the open file via its repo-relative path when it differs from the workspace-relative one", async () => {
    // The live index stores rawMeta.file repo-root-relative, so a file
    // indexed while it sat in a git worktree carries that prefix, while
    // snapshot.path stays workspace-root-relative. snapshot.repoPath is the
    // projection that lines up with what the index stored.
    const section = await relatedSection(
      buildSnapshot({
        generation: 14,
        editor: { ...editor, repoPath: ".claude/worktrees/wt/src/a.ts" },
      }),
      deps(
        stub([
          itemInFile("aThing (function)", "filesystem", ".claude/worktrees/wt/src/a.ts"),
          itemInFile("bThing (function)", "filesystem", "src/b.ts"),
        ]),
      ),
    );
    expect(section.rows.map((r) => r.label)).toEqual(["bThing (function)"]);
  });

  // Regression test for a suffix-match design this collector used to have:
  // matching "file.endsWith('/'+path)" also matches two genuinely different
  // files that merely share a directory-boundary-aligned tail.
  test("keeps a different file whose path merely ends with the open file's path", async () => {
    const section = await relatedSection(
      buildSnapshot({
        generation: 17,
        editor: { ...editor, path: "src/a.ts", repoPath: "src/a.ts" },
      }),
      deps(stub([itemInFile("index (function)", "filesystem", "packages/service-b/src/a.ts")])),
    );
    expect(section.rows.map((r) => r.label)).toEqual(["index (function)"]);
  });

  test("does not collapse same-named items from different services", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 15, editor }),
      deps(stub([item("deploy failed", "jira"), item("deploy failed", "slack")])),
    );
    expect(section.rows.map((r) => r.detail)).toEqual(["jira", "slack"]);
  });

  test("collapses same-named items from one service that carry no file", async () => {
    // Five github_actions rows for one commit's re-runs differ only by run id.
    const section = await relatedSection(
      buildSnapshot({ generation: 16, editor }),
      deps(
        stub([
          item("nightly — success", "github_actions"),
          item("nightly — success", "github_actions"),
        ]),
      ),
    );
    expect(section.rows).toHaveLength(1);
  });

  test("keeps an item whose rawMeta carries no usable file", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 12, editor }),
      deps(stub([item("an-incident", "pagerduty")])),
    );
    expect(section.rows.map((r) => r.label)).toEqual(["an-incident"]);
  });

  test("an item with no service carries no detail, rather than an empty one", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 14, editor }),
      deps(stub([item("orphan.ts", ""), item("b.ts", "github")])),
    );
    expect(section.rows).toEqual([
      { label: "orphan.ts", iconId: "file" },
      { label: "b.ts", detail: "github", iconId: "file" },
    ]);
  });

  test("says the file has no neighbours when every hit is from the file itself", async () => {
    const section = await relatedSection(
      buildSnapshot({ generation: 13, editor }),
      deps(stub([itemInFile("aThing (function)", "filesystem", "src/a.ts")])),
    );
    expect(section.rows).toEqual([]);
    expect(section.empty).toBe("Nothing else in the local index looks related.");
  });
});

describe("relatedSection row actions", () => {
  const norm = (p: string) => p.replaceAll("\\", "/");
  // Identity realpath over a set of paths that exist; gitDirs are the
  // directories holding a `.git` (a nested checkout).
  const files = (exists: string[], gitDirs: string[] = [], links: Record<string, string> = {}) => ({
    realpath: async (p: string) => {
      const n = norm(p);
      if (links[n] !== undefined) return links[n];
      return exists.includes(n) ? p : undefined;
    },
    hasGitDir: async (dir: string) => gitDirs.includes(norm(dir)),
  });
  const withFiles = (
    items: readonly Item[],
    f: ReturnType<typeof files> | undefined,
  ): SignalDeps => ({ ...deps(stub(items)), ...(f === undefined ? {} : { files: f }) });
  const snapIn = (repoRoot: string | undefined) =>
    buildSnapshot({
      generation: 1,
      editor: { ...editor, path: "src/open.ts", repoPath: "src/open.ts" },
      ...(repoRoot === undefined ? {} : { git: { branch: "main", changedPaths: [], repoRoot } }),
    });
  const code = (name: string, file: string, extra: Record<string, unknown> = {}): Item =>
    ({
      name,
      service: "filesystem",
      indexPrimaryKey: `filesystem:${name}`,
      score: 1,
      rawMeta: { file, repoRoot: "/repo", ...extra },
    }) as unknown as Item;

  test("a code item opens in this repository at its one-based line", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("a", "src/a.ts", { excerptStartLine: 12, name: "a" })],
        files(["/repo", "/repo/src/a.ts"]),
      ),
    );
    expect(s.rows[0]?.action).toEqual({
      kind: "file",
      root: "/repo",
      relPath: "src/a.ts",
      line: 11,
      symbol: "a",
    });
  });

  test("another worktree's copy is not listed", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("a", ".claude/worktrees/wt/src/a.ts"), code("b", "src/b.ts")],
        files(
          ["/repo", "/repo/.claude/worktrees/wt/src/a.ts", "/repo/src/b.ts"],
          ["/repo/.claude/worktrees/wt"],
        ),
      ),
    );
    expect(s.rows.map((r) => r.label)).toEqual(["b"]);
  });

  test("a file no longer on disk is not listed, and counts as not listed", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("gone", ".claude/worktrees/removed/src/a.ts"), code("b", "src/b.ts")],
        files(["/repo", "/repo/src/b.ts"]),
      ),
    );
    expect(s.rows.map((r) => r.label)).toEqual(["b"]);
    const only = await relatedSection(
      snapIn("/repo"),
      withFiles([code("gone", "src/deleted.ts")], files(["/repo"])),
    );
    expect(only.rows).toEqual([]);
    expect(only.empty).toContain("no longer on disk");
  });

  test("a symlink into a nested checkout is not listed", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("a", "link/a.ts")],
        files(["/repo"], ["/repo/.claude/worktrees/wt"], {
          "/repo/link/a.ts": "/repo/.claude/worktrees/wt/a.ts",
        }),
      ),
    );
    expect(s.rows).toEqual([]);
  });

  test("a code item that does not name its repository is listed but never joined onto this one", async () => {
    const bare = {
      name: "a",
      service: "filesystem",
      indexPrimaryKey: "filesystem:a",
      score: 1,
      rawMeta: { file: "src/a.ts" },
    } as unknown as Item;
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles([bare], files(["/repo", "/repo/src/a.ts"])),
    );
    expect(s.rows.map((r) => [r.label, r.action])).toEqual([["a", undefined]]);
  });

  test("when every hit is in another checkout, the empty text says so", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("a", "src/a.ts", { repoRoot: "/other" })],
        files(["/repo", "/other", "/repo/src/a.ts"]),
      ),
    );
    expect(s.rows).toEqual([]);
    expect(s.empty).toBe(
      "The related items in the local index are in another checkout or repository, or no longer on disk, so they are not listed.",
    );
  });

  test("an item from another repository is not listed", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("a", "src/a.ts", { repoRoot: "/other" })],
        files(["/repo", "/other", "/repo/src/a.ts"]),
      ),
    );
    expect(s.rows).toEqual([]);
  });

  test("the same repository in another case is still this one", async () => {
    const item = code("a", "src/a.ts", { repoRoot: "C:\\Repo" });
    const s = await relatedSection(
      snapIn("c:\\repo"),
      withFiles([item], files(["C:/Repo", "c:/repo", "c:/repo/src/a.ts"])),
    );
    expect(s.rows[0]?.action).toMatchObject({ kind: "file", relPath: "src/a.ts" });
  });

  test("a path escaping the repository is not listed", async () => {
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles(
        [code("a", "../etc/passwd"), code("b", "src/b.ts")],
        files(["/repo", "/repo/src/b.ts"], [], { "/repo/src/b.ts": "/outside/b.ts" }),
      ),
    );
    expect(s.rows).toEqual([]);
  });

  test("a secret file is listed without an action, never falling back to its link", async () => {
    const item = code("env", ".env", { url: "https://example.test/env" });
    const s = await relatedSection(
      snapIn("/repo"),
      withFiles([item], files(["/repo", "/repo/.env"])),
    );
    expect(s.rows.map((r) => r.label)).toEqual(["env"]);
    expect(s.rows[0]?.action).toBeUndefined();
  });

  test("an item with no file opens its canonical link, else its link", async () => {
    const pr = {
      ...item("PR #3", "github"),
      canonicalUrl: "https://github.com/o/r/pull/3",
      url: "https://x.test",
    } as unknown as Item;
    const issue = { ...item("Issue", "jira"), url: "https://jira.test/1" } as unknown as Item;
    const bad = { ...item("Bad", "slack"), url: "javascript:alert(1)" } as unknown as Item;
    const s = await relatedSection(snapIn("/repo"), withFiles([pr, issue, bad], files(["/repo"])));
    expect(s.rows.map((r) => r.action)).toEqual([
      { kind: "url", url: "https://github.com/o/r/pull/3" },
      { kind: "url", url: "https://jira.test/1" },
      undefined,
    ]);
  });

  test("without the filesystem or a repository, a code item is listed with no action", async () => {
    const a = await relatedSection(snapIn("/repo"), withFiles([code("a", "src/a.ts")], undefined));
    const b = await relatedSection(
      snapIn(undefined),
      withFiles([code("a", "src/a.ts")], files(["/repo"])),
    );
    expect(a.rows.map((r) => [r.label, r.action])).toEqual([["a", undefined]]);
    expect(b.rows.map((r) => [r.label, r.action])).toEqual([["a", undefined]]);
  });
});
