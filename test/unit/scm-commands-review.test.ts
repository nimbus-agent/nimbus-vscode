// Review Changes.

import { describe, expect, test } from "vitest";
import { createScmCommands, type ScmCommandDeps } from "../../src/scm/commands.js";
import type { GitRepositoryLike } from "../../src/scm/git-types.js";
import { fakeRepo, harness } from "./helpers/scm-commands-harness.js";

describe("reviewChanges", () => {
  test("given a file inside one of several repositories, reviews that one with no Quick Pick", async () => {
    const a = fakeRepo({ rootPath: "/w/a" });
    const b = fakeRepo({ rootPath: "/w/b" });
    const reviewed: string[] = [];
    const watch = (repo: GitRepositoryLike): GitRepositoryLike => ({
      ...repo,
      changedFiles: async (scope) => {
        reviewed.push(repo.rootPath);
        return repo.changedFiles(scope);
      },
    });
    let picks = 0;
    const invoked: string[] = [];
    const h = harness(
      {
        window: {
          showQuickPick: async () => {
            picks += 1;
            return undefined;
          },
        } as unknown as ScmCommandDeps["window"],
        client: () => ({
          agentInvoke: async (input: string) => {
            invoked.push(input);
            return { reply: "ok" };
          },
        }),
      },
      [watch(a), watch(b)],
    );
    await createScmCommands(h.deps).reviewChanges("/w/b/src/x.ts");
    expect(picks).toBe(0);
    expect(reviewed).toEqual(["/w/b"]);
    expect(invoked).toHaveLength(1);
  });

  test.each([
    ["a file in no repository", "/elsewhere/loose.ts"],
    ["no file", undefined],
  ])("given %s, several repositories still prompt for a pick", async (_name, file) => {
    let picks = 0;
    const h = harness(
      {
        window: {
          showQuickPick: async () => {
            picks += 1;
            return undefined;
          },
        } as unknown as ScmCommandDeps["window"],
      },
      [fakeRepo({ rootPath: "/w/a" }), fakeRepo({ rootPath: "/w/b" })],
    );
    await createScmCommands(h.deps).reviewChanges(file);
    expect(picks).toBe(1);
  });

  test("a git API that rejects is still reported when a file is given", async () => {
    const h = harness({
      git: async () => {
        throw new Error("git gone");
      },
    });
    await expect(createScmCommands(h.deps).reviewChanges("/w/a/x.ts")).resolves.toBeUndefined();
    expect(h.errors[0]).toContain("git gone");
  });

  test("opens findings in a read-only tab", async () => {
    const h = harness({ client: () => ({ agentInvoke: async () => ({ reply: "Looks fine." }) }) });
    await createScmCommands(h.deps).reviewChanges();
    expect(h.opened[0]?.title).toBe("Nimbus review.md");
    expect(h.opened[0]?.content).toContain("Looks fine.");
  });

  test("reviews staged and unstaged changes together", async () => {
    const scopes: string[] = [];
    const repo = fakeRepo();
    const watched: GitRepositoryLike = {
      ...repo,
      changedFiles: async (scope) => {
        scopes.push(scope);
        return [{ path: "src/a.ts", status: "modified" }];
      },
    };
    const h = harness({}, [watched]);
    await createScmCommands(h.deps).reviewChanges();
    expect(scopes).toEqual(["all"]);
  });

  test("names untracked files in the header so they are not mistaken for reviewed", async () => {
    const h = harness({}, [fakeRepo({ untracked: ["src/brand-new.ts"] })]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.opened[0]?.content).toContain("Not reviewed — untracked");
    expect(h.opened[0]?.content).toContain("src/brand-new.ts");
  });

  test("names binary changes as non-textual, not as too-large", async () => {
    const binary =
      "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
    const h = harness({}, [
      fakeRepo({
        files: [
          { path: "src/a.ts", status: "modified" },
          { path: "logo.png", status: "modified" },
        ],
        diffs: { "src/a.ts": "@@ -1 +1 @@\n+a\n", "logo.png": binary },
      }),
    ]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.opened[0]?.content).toContain("Not reviewed — binary or non-textual changes");
    expect(h.opened[0]?.content).toContain("logo.png");
    expect(h.invoked[0]).not.toContain("logo.png");
  });

  test("names secret-skipped files in the header", async () => {
    const h = harness({}, [
      fakeRepo({
        files: [
          { path: "src/a.ts", status: "modified" },
          { path: ".env", status: "modified" },
        ],
        diffs: { "src/a.ts": "@@ -1 +1 @@\n+a\n", ".env": "@@ -1 +1 @@\n+K=1\n" },
      }),
    ]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.opened[0]?.content).toContain("Not reviewed — possible secrets");
    expect(h.opened[0]?.content).toContain(".env");
  });

  test("never sends untracked file names to the agent", async () => {
    const h = harness({}, [fakeRepo({ untracked: ["src/brand-new.ts"] })]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.invoked[0]).not.toContain("brand-new");
  });

  test("shows the repo basename, never the absolute root", async () => {
    const h = harness({}, [fakeRepo({ rootPath: "/home/alice/secret-client/proj" })]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.opened[0]?.content).toContain("proj");
    expect(h.opened[0]?.content).not.toContain("/home/alice");
  });

  test("reports when there is nothing to review", async () => {
    const h = harness({}, [fakeRepo({ files: [] })]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.infos.some((i) => i.includes("no local changes"))).toBe(true);
    expect(h.opened).toEqual([]);
  });

  test("names untracked files when they are the only changes", async () => {
    const h = harness({}, [fakeRepo({ files: [], untracked: ["src/brand-new.ts"] })]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.infos).toEqual([
      "Nimbus: nothing to review — 1 untracked file isn't in the diff. Stage it to make it eligible for review.",
    ]);
    expect(h.opened).toEqual([]);
    expect(h.invoked).toEqual([]);
  });

  test("counts several untracked files in the plural", async () => {
    const h = harness({}, [fakeRepo({ files: [], untracked: ["a.ts", "b.ts"] })]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.infos).toEqual([
      "Nimbus: nothing to review — 2 untracked files aren't in the diff. Stage them to make them eligible for review.",
    ]);
  });

  test("errors when disconnected, before reading any diff", async () => {
    let read = false;
    const repo = fakeRepo();
    const watched: GitRepositoryLike = {
      ...repo,
      changedFiles: async () => {
        read = true;
        return [];
      },
    };
    const h = harness({ client: () => undefined }, [watched]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.errors[0]).toContain("not connected");
    expect(read).toBe(false);
  });

  test("reports an agent failure without throwing", async () => {
    const h = harness({
      client: () => ({
        agentInvoke: async () => {
          throw new Error("boom");
        },
      }),
    });
    await expect(createScmCommands(h.deps).reviewChanges()).resolves.toBeUndefined();
    expect(h.errors[0]).toContain("boom");
  });

  test("reports a git-extension failure without throwing", async () => {
    const h = harness({
      git: async () => {
        throw new Error("git extension boom");
      },
    });
    await expect(createScmCommands(h.deps).reviewChanges()).resolves.toBeUndefined();
    expect(h.errors[0]).toContain("git extension boom");
  });

  test("reports a client-resolution failure without throwing", async () => {
    const h = harness({
      client: () => {
        throw new Error("client boom");
      },
    });
    await expect(createScmCommands(h.deps).reviewChanges()).resolves.toBeUndefined();
    expect(h.errors[0]).toContain("client boom");
  });

  test("names the secret reason when every changed file was secret-skipped", async () => {
    const h = harness({}, [
      fakeRepo({ files: [{ path: ".env", status: "modified" }], diffs: { ".env": "@@\n+K=1\n" } }),
    ]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.errors[0]).toContain("secret");
    expect(h.opened).toEqual([]);
  });

  test("names the non-textual reason when every changed file is binary", async () => {
    const binary =
      "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
    const h = harness({}, [
      fakeRepo({
        files: [{ path: "logo.png", status: "modified" }],
        diffs: { "logo.png": binary },
      }),
    ]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.errors[0]).toContain("binary");
    expect(h.opened).toEqual([]);
  });

  test("names the size reason when the only changed file is too large to review", async () => {
    const big = "@@ -1 +1 @@\n+".concat("x".repeat(60_000), "\n");
    const h = harness({}, [
      fakeRepo({
        files: [{ path: "src/big.ts", status: "modified" }],
        diffs: { "src/big.ts": big },
      }),
    ]);
    await createScmCommands(h.deps).reviewChanges();
    expect(h.errors).toEqual([
      "Nimbus: nothing reviewable — the changed diff is too large to review.",
    ]);
    expect(h.invoked).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("opens no findings tab when the agent returns no reply, and says so", async () => {
    const h = harness({ client: () => ({ agentInvoke: async () => ({ reply: "" }) }) });
    await createScmCommands(h.deps).reviewChanges();
    expect(h.opened).toEqual([]);
    expect(h.infos).toEqual(["Nimbus: the agent returned no reply."]);
    expect(h.errors).toEqual([]);
  });

  test("errors when the git extension is unavailable, sending nothing", async () => {
    const h = harness({ git: async () => undefined });
    await createScmCommands(h.deps).reviewChanges();
    expect(h.errors).toEqual([
      "Nimbus: the built-in Git extension is disabled — enable it to use this command.",
    ]);
    expect(h.invoked).toEqual([]);
    expect(h.opened).toEqual([]);
  });
});
