// The SCM commands: commit message, review, tests, docstrings and the pull request draft.

import { describe, expect, test, vi } from "vitest";
import { env, workspace as vscodeWorkspace } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import type { GitApiLike, GitRepositoryLike } from "../../../src/scm/git-types.js";
import { NO_RANGE_VERBS } from "../helpers/range-verbs.js";
import { window as stubWindow } from "../vscode-stub.js";
import { cmd, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("SCM command wiring", () => {
  function fakeGitRepo(diffs: Record<string, string>): GitRepositoryLike {
    const paths = Object.keys(diffs);
    return {
      rootPath: "/home/dev/proj",
      changedFiles: async () => paths.map((path) => ({ path, status: "5" })),
      changedPathsNow: () => paths,
      stagedPathsNow: () => [],
      remotes: () => [],
      upstreamRemote: () => undefined,
      ...NO_RANGE_VERBS,
      fileDiff: async (_scope, path) => diffs[path] ?? "",
      untrackedPaths: () => [],
      log: async () => ["feat: earlier change"],
      inputBox: { value: "" },
      branch: () => "main",
      onDidChange: () => ({ dispose: () => undefined }),
    };
  }
  const gitWith =
    (repo: GitRepositoryLike): (() => Promise<GitApiLike>) =>
    async () => ({
      repositories: () => [repo],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });

  test("the commit message honours both SCM settings: secret files and the signed trailer", async () => {
    const repo = fakeGitRepo({
      "src/a.ts": "@@ -1 +1 @@\n+const a = 1;\n",
      ".env": "@@ -1 +1 @@\n+API_URL=https://staging.example\n",
    });
    const prompts: string[] = [];
    const egressProveWindow = vi.fn(async () => ({
      receipt: { digest: "d1", sigB64: "s1", pubkeyB64: "p1" },
    }));
    const f = makeFixture({
      cfg: { "scm.egressProofTrailer": true, "scm.skipSecretFiles": false },
      openClient: makeFakeClient({
        agentInvoke: async (input: string) => {
          prompts.push(input);
          return { reply: "feat: add a" };
        },
        egressProveWindow,
      } as never),
    });
    f.deps.git = gitWith(repo);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.generateCommitMessage")();
    // skipSecretFiles=false: the .env diff was sent, not skipped.
    expect(prompts[0]).toContain("API_URL=https://staging.example");
    expect(egressProveWindow).toHaveBeenCalledWith({ since: expect.any(Number), sign: true });
    expect(repo.inputBox.value).toBe("feat: add a\n\nNimbus-Egress-Proof: d1 sig=s1 pubkey=p1");
  });

  test("Draft Pull Request Description gates under its own kind, apart from the SCM trio's", async () => {
    const repo: GitRepositoryLike = {
      ...fakeGitRepo({}),
      branch: () => "feat/x",
      remotes: () => [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
      upstreamRemote: () => "origin",
      upstream: () => ({ remote: "origin", name: "feat/x" }),
      headCommit: () => "head",
      remoteBranches: async () => ["main", "feat/x"],
      mergeBase: async () => "mb",
      rangeFiles: async () => [{ path: "src/a.ts", status: "5" }],
      rangeFileDiff: async () => "@@ -1 +1 @@\n+const a = 2;\n",
      rangeLog: async () => [{ hash: "c1", message: "feat: a" }],
    };
    const agentInvoke = vi.fn(async () => ({ reply: "Add a\n\nIt adds a." }));
    const f = makeFixture({
      openClient: makeFakeClient({ agentInvoke } as never),
      warnMessageClicks: ["Always send PR Descriptions here"],
    });
    f.deps.git = gitWith(repo);
    // The SCM trio's skip must not cover this command.
    await f.ctx.workspaceState.update("nimbus.preflight.skip.scm", true);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const openTextDocument = vi.spyOn(vscodeWorkspace, "openTextDocument");
    try {
      await cmd(f, "nimbus.draftPrDescription")();
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      expect(warn.mock.calls.some((c) => c.includes("Always send PR Descriptions here"))).toBe(
        true,
      );
      expect(f.ctx.workspaceState.get("nimbus.preflight.skip.prDescription")).toBe(true);
      expect(agentInvoke).toHaveBeenCalledTimes(1);
      expect(openTextDocument).toHaveBeenCalled();
    } finally {
      openTextDocument.mockRestore();
      teardown(f);
    }
  });

  test("Draft Pull Request Description opens the compare URL as the exact string built", async () => {
    // Uri.parse would decode %26 back to "&", and the opener re-encodes
    // without it, cutting the title at the ampersand.
    const repo: GitRepositoryLike = {
      ...fakeGitRepo({}),
      branch: () => "feat/x",
      remotes: () => [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
      upstreamRemote: () => "origin",
      upstream: () => ({ remote: "origin", name: "feat/x" }),
      headCommit: () => "head",
      remoteBranches: async () => ["main", "feat/x"],
      mergeBase: async () => "mb",
      rangeFiles: async () => [{ path: "src/a.ts", status: "5" }],
      rangeFileDiff: async () => "@@ -1 +1 @@\n+const a = 2;\n",
      rangeLog: async () => [{ hash: "c1", message: "feat: a" }],
    };
    const f = makeFixture({
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "Fix a & b #1 C++\n\nBody" }),
      } as never),
      infoMessageClicks: ["Copy and open on GitHub"],
    });
    f.deps.git = gitWith(repo);
    const copied: string[] = [];
    f.deps.writeClipboard = async (t) => {
      copied.push(t);
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const openExternal = vi.spyOn(env, "openExternal");
    // The stub's document has no text; stand in the buffer as the user left it.
    const openDoc = vi
      .spyOn(vscodeWorkspace, "openTextDocument")
      .mockResolvedValue({ getText: () => "Fix a & b #1 C++\n\nBody" } as never);
    try {
      await cmd(f, "nimbus.draftPrDescription")();
      expect(openExternal).toHaveBeenCalledWith(
        "https://github.com/o/r/compare/main...feat/x?expand=1&title=Fix+a+%26+b+%231+C%2B%2B",
      );
      expect(copied).toEqual(["Body"]);
    } finally {
      openExternal.mockRestore();
      openDoc.mockRestore();
      teardown(f);
    }
  });

  const prDisconnectedRepo = (): GitRepositoryLike => ({
    ...fakeGitRepo({}),
    branch: () => "feat/x",
  });

  test("Draft Pull Request Description while disconnected reports it before reading any git state", async () => {
    const repo = prDisconnectedRepo();
    const f = makeFixture({ openClient: disconnectedClient() });
    f.deps.git = gitWith(repo);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.draftPrDescription")();
    expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
    teardown(f);
  });

  describe("Draft Pull Request Description hand-off edges", () => {
    const prRepo = (): GitRepositoryLike => ({
      ...fakeGitRepo({}),
      branch: () => "feat/x",
      remotes: () => [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
      upstreamRemote: () => "origin",
      upstream: () => ({ remote: "origin", name: "feat/x" }),
      headCommit: () => "head",
      remoteBranches: async () => ["main", "feat/x"],
      mergeBase: async () => "mb",
      rangeFiles: async () => [{ path: "src/a.ts", status: "5" }],
      rangeFileDiff: async () => "@@ -1 +1 @@\n+const a = 2;\n",
      rangeLog: async () => [{ hash: "c1", message: "feat: a" }],
    });

    test("a browser that throws is logged and the draft stays on the clipboard", async () => {
      const f = makeFixture({
        openClient: makeFakeClient({
          agentInvoke: async () => ({ reply: "Add a thing\n\nBody" }),
        } as never),
        infoMessageClicks: ["Copy and open on GitHub"],
      });
      f.deps.git = gitWith(prRepo());
      const writeText = vi.spyOn(env.clipboard, "writeText");
      const openExternal = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("no browser"));
      const openDoc = vi
        .spyOn(vscodeWorkspace, "openTextDocument")
        .mockResolvedValue({ getText: () => "Add a thing\n\nBody" } as never);
      try {
        activateWithDeps(f.ctx, f.deps);
        await waitForConnect();
        await cmd(f, "nimbus.draftPrDescription")();
        expect(writeText).toHaveBeenLastCalledWith("Add a thing\n\nBody");
        expect(f.outputAppendLines.join("\n")).toContain("openExternal failed: no browser");
        expect(f.warnMessages).toContain(
          "Nimbus: the draft is on the clipboard, but the browser could not be opened.",
        );
      } finally {
        writeText.mockRestore();
        openExternal.mockRestore();
        openDoc.mockRestore();
        teardown(f);
      }
    });

    test("an injected untitled opener gets the draft, and with no live buffer nothing is offered", async () => {
      const f = makeFixture({
        openClient: makeFakeClient({
          agentInvoke: async () => ({ reply: "Add a thing\n\nBody" }),
        } as never),
      });
      f.deps.git = gitWith(prRepo());
      const opened: Array<{ fileName: string; content: string }> = [];
      f.deps.openUntitled = async (o) => {
        opened.push(o);
      };
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.draftPrDescription")();
      expect(opened).toEqual([
        { fileName: "Pull request description.md", content: "Add a thing\n\nBody" },
      ]);
      expect(f.infoMessages.some((m) => m.startsWith("Nimbus: drafted"))).toBe(false);
      teardown(f);
    });
  });

  test("the commit message while disconnected reports it before reading any diff", async () => {
    const repo = fakeGitRepo({ "src/a.ts": "@@ -1 +1 @@\n+a\n" });
    const changedFiles = vi.spyOn(repo, "changedFiles");
    const f = makeFixture({ openClient: disconnectedClient() });
    f.deps.git = gitWith(repo);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.generateCommitMessage")();
    expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
    expect(changedFiles).not.toHaveBeenCalled();
    teardown(f);
  });

  test("docstrings splice a selection rewrite at the offsets the real editor reports", async () => {
    const diffs: Array<{ left: string; right: string }> = [];
    const f = makeFixture({
      activeEditor: {
        text: "AAA\nBBB\nCCC\n",
        selectionText: "BBB",
        empty: false,
        fileName: "a.ts",
      },
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "```ts\n// doc\nBBB\n```" }),
      } as never),
    });
    f.deps.openDiff = async (o) => {
      diffs.push({ left: o.left, right: o.right });
    };
    // No injected selectionOffsets: activate() falls back to the real editor's
    // Position → offset mapping, which the stub editor stands in for.
    stubWindow.activeTextEditor = {
      selection: {
        isEmpty: false,
        start: { line: 1, character: 0 },
        end: { line: 1, character: 3 },
      },
      document: { offsetAt: (p: { line: number; character: number }) => p.line * 4 + p.character },
    } as unknown as typeof stubWindow.activeTextEditor;
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.generateDocstrings")();
    } finally {
      stubWindow.activeTextEditor = undefined;
    }
    expect(diffs).toEqual([{ left: "AAA\nBBB\nCCC\n", right: "AAA\n// doc\nBBB\nCCC\n" }]);
  });

  test("the context panel's Review Changes reviews the repository holding the active file", async () => {
    const a = { ...fakeGitRepo({ "src/a.ts": "@@ -1 +1 @@\n+repo a\n" }), rootPath: "/w/a" };
    const b = { ...fakeGitRepo({ "src/b.ts": "@@ -1 +1 @@\n+repo b\n" }), rootPath: "/w/b" };
    const prompts: string[] = [];
    const f = makeFixture({
      activeEditor: { text: "x", selectionText: "", empty: true, fileName: "/w/b/src/b.ts" },
      openClient: makeFakeClient({
        agentInvoke: async (input: string) => {
          prompts.push(input);
          return { reply: "Looks fine." };
        },
      } as never),
    });
    f.deps.git = async () => ({
      repositories: () => [a, b],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.context.reviewChanges")();
    expect(f.deps.window.showQuickPick).not.toHaveBeenCalled();
    expect(prompts[0]).toContain("repo b");
    expect(prompts[0]).not.toContain("repo a");
  });

  test.each([
    ["a valid { ref }", { ref: "feat/x" }, "feat/x"],
    ["a numeric ref", { ref: 5 }, undefined],
    ["a bare string", "feat/x", undefined],
  ])("Safe to deploy? given %s pre-fills only a valid ref", async (_name, arg, expected) => {
    const f = makeFixture({ inputBoxAnswers: [undefined] });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.preflight")(arg);
    const prompts = (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect((prompts[0]?.[0] as { value?: string } | undefined)?.value).toBe(expected);
  });

  test("docstrings with no real editor to measure fall back to a read-only tab", async () => {
    const diffs: unknown[] = [];
    const f = makeFixture({
      activeEditor: { text: "AAA\nBBB\n", selectionText: "BBB", empty: false, fileName: "a.ts" },
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "```ts\n// doc\nBBB\n```" }),
      } as never),
    });
    f.deps.openDiff = async (o) => {
      diffs.push(o);
    };
    activateWithDeps(f.ctx, f.deps); // the stub's own activeTextEditor stays undefined
    await waitForConnect();
    await cmd(f, "nimbus.generateDocstrings")();
    expect(diffs).toEqual([]);
    expect(f.openedDocs).toEqual([{ title: "Nimbus docstrings.md", content: "// doc\nBBB" }]);
  });
});
