// Generate Commit Message.

import { describe, expect, test } from "vitest";
import type { Logger } from "../../src/logging.js";
import { createScmCommands, type ScmCommandDeps } from "../../src/scm/commands.js";
import type { GitApiLike, GitRepositoryLike } from "../../src/scm/git-types.js";
import { fakeRepo, harness, silentLog } from "./helpers/scm-commands-harness.js";

describe("generateCommitMessage", () => {
  test("writes the sanitized draft into an empty input box", async () => {
    const repo = fakeRepo();
    const h = harness({}, [repo]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("feat: add a");
    expect(h.errors).toEqual([]);
  });

  test("appends the signed egress trailer when the setting is on", async () => {
    const repo = fakeRepo();
    const h = harness(
      {
        egressProofTrailer: () => true,
        client: () => ({
          agentInvoke: async () => ({ reply: "feat: add a" }),
          egressProveWindow: async () => ({
            receipt: { digest: "d1", sigB64: "s1", pubkeyB64: "p1" },
          }),
        }),
      },
      [repo],
    );
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("feat: add a\n\nNimbus-Egress-Proof: d1 sig=s1 pubkey=p1");
  });

  test("no trailer by default, even when the client could prove", async () => {
    const repo = fakeRepo();
    const h = harness(
      {
        client: () => ({
          agentInvoke: async () => ({ reply: "feat: add a" }),
          egressProveWindow: async () => ({
            receipt: { digest: "d1", sigB64: "s1", pubkeyB64: "p1" },
          }),
        }),
      },
      [repo],
    );
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("feat: add a");
  });

  test("a failing prove (or missing receipt) never blocks the message", async () => {
    const repo = fakeRepo();
    const h = harness(
      {
        egressProofTrailer: () => true,
        client: () => ({
          agentInvoke: async () => ({ reply: "feat: add a" }),
          egressProveWindow: async () => {
            throw new Error("no signing key");
          },
        }),
      },
      [repo],
    );
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("feat: add a");
    expect(h.errors).toEqual([]);
  });

  test("sends the diff and the filtered style examples", async () => {
    const repo = fakeRepo({ log: ["Merge branch 'main'", "feat: earlier"] });
    const h = harness({}, [repo]);
    await createScmCommands(h.deps).generateCommitMessage();
    const prompt = h.invoked[0] ?? "";
    expect(prompt).toContain("+const a = 1;");
    expect(prompt).toContain("feat: earlier");
    expect(prompt).not.toContain("Merge branch");
  });

  test("never sends the absolute repo root", async () => {
    const repo = fakeRepo({ rootPath: "/home/alice/secret-client/proj" });
    const h = harness({}, [repo]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.invoked[0]).not.toContain("/home/alice");
  });

  test("errors when the git extension is unavailable", async () => {
    const h = harness({ git: async () => undefined });
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors[0]).toContain("Git extension");
    expect(h.invoked).toEqual([]);
  });

  test("errors when there is no repository", async () => {
    const h = harness({}, []);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors[0]).toContain("no Git repository");
  });

  test("prompts to pick when there are several repositories", async () => {
    const a = fakeRepo({ rootPath: "/w/a" });
    const b = fakeRepo({ rootPath: "/w/b" });
    const h = harness({}, [a, b]);
    await createScmCommands(h.deps).generateCommitMessage();
    // The harness quick pick returns the first item.
    expect(a.inputBox.value).toBe("feat: add a");
    expect(b.inputBox.value).toBe("");
  });

  test("aborts silently when the multi-repo quick pick is cancelled", async () => {
    const a = fakeRepo({ rootPath: "/w/a" });
    const b = fakeRepo({ rootPath: "/w/b" });
    const h = harness(
      { window: { showQuickPick: async () => undefined } as unknown as ScmCommandDeps["window"] },
      [a, b],
    );
    await createScmCommands(h.deps).generateCommitMessage();
    expect(a.inputBox.value).toBe("");
    expect(b.inputBox.value).toBe("");
    expect(h.errors).toEqual([]);
    expect(h.invoked).toEqual([]);
  });

  test("falls back to the Conventional Commits style when repo.log() rejects (no commits yet)", async () => {
    const repo = fakeRepo();
    const watched: GitRepositoryLike = {
      ...repo,
      log: async () => {
        throw new Error("fatal: your current branch does not have any commits yet");
      },
    };
    const h = harness({}, [watched]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors).toEqual([]);
    expect(h.invoked[0]).toContain("Conventional Commits");
    expect(repo.inputBox.value).toBe("feat: add a");
  });

  test("counts every considered file in the omission denominator, not just reviewed + too-large", async () => {
    const big = "@@ -1 +1 @@\n+".concat("x".repeat(60_000), "\n");
    const binary =
      "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
    const h = harness({}, [
      fakeRepo({
        files: [
          { path: "src/a.ts", status: "modified" },
          { path: "src/big.ts", status: "modified" },
          { path: ".env", status: "modified" },
          { path: "logo.png", status: "modified" },
        ],
        diffs: {
          "src/a.ts": "@@ -1 +1 @@\n+a\n",
          "src/big.ts": big,
          ".env": "@@ -1 +1 @@\n+K=1\n",
          "logo.png": binary,
        },
      }),
    ]);
    await createScmCommands(h.deps).generateCommitMessage();
    // 1 reviewed (a.ts) + 1 too-large (big.ts) + 1 secret (.env) + 1
    // non-textual (logo.png) = 4 considered — not just reviewed + too-large.
    expect(h.warns.some((w) => w.includes("1 of 4 files omitted"))).toBe(true);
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
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors[0]).toContain("not connected");
    expect(read).toBe(false);
  });

  test("errors when nothing is staged", async () => {
    const h = harness({}, [fakeRepo({ files: [] })]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors[0]).toContain("nothing staged");
    expect(h.invoked).toEqual([]);
  });

  test("errors when every staged file was skipped as secret-bearing", async () => {
    const h = harness({}, [
      fakeRepo({ files: [{ path: ".env", status: "modified" }], diffs: { ".env": "@@\n+K=1\n" } }),
    ]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors[0]).toContain("secret");
    expect(h.invoked).toEqual([]);
  });

  test("asks before overwriting a non-empty input box, and honours Replace", async () => {
    const repo = fakeRepo({ inputBoxValue: "wip" });
    const h = harness({}, [repo]);
    h.modalAnswers.push("Replace");
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("feat: add a");
  });

  test("honours Append", async () => {
    const repo = fakeRepo({ inputBoxValue: "wip" });
    const h = harness({}, [repo]);
    h.modalAnswers.push("Append");
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("wip\n\nfeat: add a");
  });

  test("leaves the input box untouched when the modal is cancelled", async () => {
    const repo = fakeRepo({ inputBoxValue: "wip" });
    const h = harness({}, [repo]);
    // No answer queued → showWarningMessage resolves undefined (dismissed).
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("wip");
  });

  test("falls back to a read-only tab when the repository closed mid-invoke", async () => {
    const repo = fakeRepo();
    const repos = [repo];
    const h = harness(
      {
        client: () => ({
          agentInvoke: async () => {
            // The folder closes while the (uncancellable) call is in flight.
            repos.length = 0;
            return { reply: "feat: add a" };
          },
        }),
      },
      repos,
    );
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("");
    expect(h.opened[0]?.content).toContain("feat: add a");
    expect(h.warns.some((w) => w.includes("closed"))).toBe(true);
  });

  test("reports an agent failure without throwing", async () => {
    const h = harness({
      client: () => ({
        agentInvoke: async () => {
          throw new Error("boom");
        },
      }),
    });
    await expect(createScmCommands(h.deps).generateCommitMessage()).resolves.toBeUndefined();
    expect(h.errors[0]).toContain("boom");
  });

  test("reports an empty reply", async () => {
    const h = harness({ client: () => ({ agentInvoke: async () => ({ reply: "   " }) }) });
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.infos.some((i) => i.includes("no reply"))).toBe(true);
  });

  test("reports a git-extension failure without throwing", async () => {
    const h = harness({
      git: async () => {
        throw new Error("git extension boom");
      },
    });
    await expect(createScmCommands(h.deps).generateCommitMessage()).resolves.toBeUndefined();
    expect(h.errors[0]).toContain("git extension boom");
  });

  test("warns when files were omitted for size", async () => {
    const big = "@@ -1 +1 @@\n+".concat("x".repeat(60_000), "\n");
    const h = harness({}, [
      fakeRepo({
        files: [
          { path: "src/a.ts", status: "modified" },
          { path: "src/big.ts", status: "modified" },
        ],
        diffs: { "src/a.ts": "@@ -1 +1 @@\n+a\n", "src/big.ts": big },
      }),
    ]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.warns.some((w) => w.includes("omitted"))).toBe(true);
  });

  test("a prove that returns no signed receipt leaves the draft as-is and logs why", async () => {
    const repo = fakeRepo();
    const warnings: string[] = [];
    const h = harness(
      {
        egressProofTrailer: () => true,
        client: () => ({
          agentInvoke: async () => ({ reply: "feat: add a" }),
          egressProveWindow: async () => ({}),
        }),
        log: { ...silentLog, warn: (m: string) => warnings.push(m) } as unknown as Logger,
      },
      [repo],
    );
    await createScmCommands(h.deps).generateCommitMessage();
    expect(repo.inputBox.value).toBe("feat: add a");
    expect(warnings).toEqual([
      "scm: egress trailer skipped — no signed receipt (signing key missing?)",
    ]);
    expect(h.errors).toEqual([]);
  });

  test("a reply that is only an empty code fence counts as no reply", async () => {
    const repo = fakeRepo();
    const h = harness({ client: () => ({ agentInvoke: async () => ({ reply: "```\n```" }) }) }, [
      repo,
    ]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.infos).toEqual(["Nimbus: the agent returned no reply."]);
    expect(repo.inputBox.value).toBe("");
  });

  test("names the size reason when the staged files were too large, even beside a binary", async () => {
    // Both buckets hold a file, so "non-textual" must NOT win: a diff that is
    // both huge and contains a binary is more actionably reported as too large.
    const big = "@@ -1 +1 @@\n+".concat("x".repeat(60_000), "\n");
    const binary =
      "diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n";
    const h = harness({}, [
      fakeRepo({
        files: [
          { path: "src/big.ts", status: "modified" },
          { path: "logo.png", status: "modified" },
        ],
        diffs: { "src/big.ts": big, "logo.png": binary },
      }),
    ]);
    await createScmCommands(h.deps).generateCommitMessage();
    expect(h.errors).toEqual(["Nimbus: the staged diff is too large to summarise."]);
    expect(h.invoked).toEqual([]);
  });

  test("keeps the draft in a read-only tab when the git extension itself went away mid-invoke", async () => {
    const repo = fakeRepo();
    let gitCalls = 0;
    const api: GitApiLike = {
      repositories: () => [repo],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    };
    const h = harness({
      // Present when the command starts, gone by the time it writes back.
      git: async () => (++gitCalls === 1 ? api : undefined),
    });
    await createScmCommands(h.deps).generateCommitMessage();
    expect(gitCalls).toBe(2);
    expect(repo.inputBox.value).toBe("");
    expect(h.opened).toEqual([{ title: "Nimbus commit message.md", content: "feat: add a" }]);
    expect(h.warns).toEqual([
      "Nimbus: that repository closed while the message was being drafted — showing the draft instead.",
    ]);
  });
});
