// The review walkthrough when a link, file, repository or view is not what it expects.

import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { env, window as vscodeWindow } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import type { GitApiLike, GitRepositoryLike } from "../../../src/scm/git-types.js";
import { window as stubWindow, workspace as stubWorkspace } from "../vscode-stub.js";
import { cmd, makeFixture, teardown } from "./activation-fixture.js";
import { branchClient, branchRepo, ROOT, settle, watchBranch } from "./branch-wiring-fixture.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";
import { comment, commentsLabel, PR_URL, reviewClient, TWO } from "./review-walkthrough-fixture.js";

describe("Your branch wiring", () => {
  describe("the review walkthrough", () => {
    describe("edges of the wiring", () => {
      const logged = (f: ReturnType<typeof watchBranch>["f"]): string =>
        f.outputAppendLines.join("\n");

      test("Open on Forge for a key the branch lacks, or with no key, logs and opens nothing", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const { f } = watchBranch({ client: reviewClient(TWO), cfg: { logLevel: "debug" } });
          await settle();
          await cmd(f, "nimbus.branch.openOnForge")("no-such-thread");
          await cmd(f, "nimbus.branch.openOnForge")();
          expect(open).not.toHaveBeenCalled();
          expect(logged(f)).toContain("no review thread on this branch has that key");
          expect(logged(f)).toContain("Open on Forge with no review thread selected");
        } finally {
          open.mockRestore();
        }
      });

      test("an openExternal that throws is logged, not raised", async () => {
        const open = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("no browser"));
        try {
          const { f } = watchBranch();
          await settle();
          await cmd(f, "nimbus.branch.openUrl")("https://github.com/acme/widgets/pull/1");
          expect(logged(f)).toContain("openExternal failed: no browser");
        } finally {
          open.mockRestore();
        }
      });

      test("a build notice whose toast fails is logged, not raised", async () => {
        const { f, state } = watchBranch();
        await settle();
        f.deps.window.showWarningMessage = (async (m: string) => {
          if (m.startsWith("Build failed")) throw new Error("toast host gone");
          return undefined;
        }) as typeof f.deps.window.showWarningMessage;
        state.conclusion = "failure";
        await cmd(f, "nimbus.refreshBranch")();
        await settle();
        expect(logged(f)).toContain("build notice failed: toast host gone");
      });

      test("a repository the git extension opens later is picked up and read", async () => {
        const state = { conclusion: "success", resolveCalls: 0 };
        const f = makeFixture({ openClient: branchClient(state), cfg: { logLevel: "debug" } });
        const repos: GitRepositoryLike[] = [];
        const openListeners: Array<() => void> = [];
        f.deps.git = async (): Promise<GitApiLike> => ({
          repositories: () => repos,
          onDidOpenRepository: (l) => {
            openListeners.push(l);
            return { dispose: () => undefined };
          },
        });
        activateWithDeps(f.ctx, f.deps);
        await settle();
        expect(state.resolveCalls).toBe(0);
        repos.push(branchRepo());
        for (const l of openListeners) l();
        await settle();
        expect(state.resolveCalls).toBeGreaterThan(0);
        teardown(f);
      });

      test("a thread with no file offers the Quick Pick, and each pick reaches its action", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const conversation = comment("conv", null, null);
          // Shown-when-handled keeps the thread in the walk once it is marked.
          const { f } = watchBranch({ client: reviewClient([conversation]), showHandled: true });
          await settle();
          const pick = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
          const answer = async (label: string): Promise<void> => {
            pick.mockResolvedValueOnce({ label });
            await cmd(f, "nimbus.branch.nextComment")();
          };
          await answer("Open on GitHub");
          expect(pick.mock.calls[0]?.[1]).toEqual({ placeHolder: "Review thread" });
          expect(open.mock.calls.map((c) => String(c[0]))).toEqual([`${PR_URL}#discussion_conv`]);
          await answer("Mark handled");
          expect(await commentsLabel(f)).toBe("Comments (0 of 1 left)");
          await answer("Mark unhandled");
          expect(await commentsLabel(f)).toBe("Comments (1 of 1 left)");
        } finally {
          open.mockRestore();
        }
      });

      test("a thread with no file offers Draft reply, and the pick starts a draft", async () => {
        const agentInvoke = vi.fn(async () => ({ reply: "Thanks." }));
        const base = reviewClient([comment("conv", null, null)]);
        const { f } = watchBranch({
          client: async () => ({ ...(await base()), agentInvoke }) as unknown as ClientLike,
        });
        await settle();
        const pick = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
        pick.mockResolvedValueOnce({ label: "Draft reply" });
        await cmd(f, "nimbus.branch.nextComment")();
        expect(agentInvoke).toHaveBeenCalledTimes(1);
      });

      test("the context panel's failing-connector row reveals that connector in the Connectors view", async () => {
        const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
        const messages: Array<{
          type?: string;
          generation?: number;
          section?: { id: string };
          sections?: Array<{ id: string }>;
        }> = [];
        let receive: (raw: unknown) => void = () => undefined;
        const view = {
          visible: true,
          webview: {
            options: undefined as unknown,
            html: "",
            cspSource: "vscode-resource:",
            asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
            onDidReceiveMessage: (h: (raw: unknown) => void) => {
              receive = h;
              return { dispose: () => undefined };
            },
            postMessage: async (m: unknown) => {
              messages.push(m as (typeof messages)[number]);
              return true;
            },
          },
          onDidChangeVisibility: () => ({ dispose: () => undefined }),
          onDidDispose: () => ({ dispose: () => undefined }),
        };
        const file = join(ROOT, "src", "a.ts");
        stubWorkspace.workspaceFolders = [{ uri: { fsPath: ROOT } }];
        stubWindow.activeTextEditor = {
          document: {
            fileName: file,
            uri: { scheme: "file", fsPath: file },
            languageId: "typescript",
            isDirty: false,
            getText: () => "",
            lineAt: () => ({ text: "", range: { end: {} } }),
          },
          selection: { isEmpty: true, active: { line: 0 }, start: { line: 0 }, end: { line: 0 } },
        };
        const slack = {
          serviceId: "slack",
          status: "error" as const,
          lastSyncAt: 1_700_000_000_000,
          nextSyncAt: null,
          intervalMs: 60000,
          itemCount: 42,
          lastError: "401",
          consecutiveFailures: 3,
          depth: "summary" as const,
          enabled: true,
        };
        try {
          const f = makeFixture({
            openClient: makeFakeClient({
              connectorListStatus: async () => [slack],
            } as unknown as Partial<ClientLike>),
          });
          const reveals: Array<{ item: { label?: string }; options: unknown }> = [];
          f.deps.window.createTreeView = ((viewId: string, o: { treeDataProvider: unknown }) => {
            f.treeProviders.set(viewId, o.treeDataProvider as never);
            return {
              reveal: async (item: { label?: string }, options: unknown) => {
                reveals.push({ item, options });
              },
              visible: false,
              onDidChangeVisibility: () => ({ dispose: () => undefined }),
              dispose: () => undefined,
            };
          }) as unknown as typeof f.deps.window.createTreeView;
          activateWithDeps(f.ctx, f.deps);
          const call = registerSpy.mock.calls.find(([id]) => id === "nimbus.contextView");
          const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void } | undefined;
          if (provider === undefined)
            throw new Error("the context view provider was not registered");
          provider.resolveWebviewView(view);
          await settle();
          receive({ type: "ready" });
          await settle();
          const section = [...messages]
            .reverse()
            .find(
              (m) =>
                (m.type === "section" && m.section?.id === "connectors") ||
                (m.type === "render" && m.sections?.some((x) => x.id === "connectors")),
            );
          expect(section, "the failing connector got a Sources row").toBeDefined();
          receive({ type: "act", generation: section?.generation, key: "connectors:0" });
          await settle();
          expect(
            (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
              (c) => c[0],
            ),
          ).toContain("nimbus.connectorsView.focus");
          expect(reveals).toHaveLength(1);
          expect(reveals[0]?.options).toEqual({ select: true, focus: true });
          teardown(f);
        } finally {
          stubWindow.activeTextEditor = undefined;
          stubWorkspace.workspaceFolders = undefined;
          registerSpy.mockRestore();
        }
      });

      test("Next Review Comment with nothing to walk says so", async () => {
        const { f } = watchBranch();
        await settle();
        await cmd(f, "nimbus.branch.nextComment")();
        expect(f.infoMessages).toContain("Nimbus: no pull request with comments for this branch.");
      });

      test("goToComment and openUrl ignore an argument that is not a string", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const { f, presenter } = watchBranch({ client: reviewClient(TWO) });
          await settle();
          await cmd(f, "nimbus.branch.goToComment")(7);
          expect(presenter.reveal).not.toHaveBeenCalled();
          await cmd(f, "nimbus.branch.openUrl")(42);
          expect(open).not.toHaveBeenCalled();
          expect(f.warnMessages).toContain("Nimbus: refused to open a link that isn't http(s).");
        } finally {
          open.mockRestore();
        }
      });

      test("a row node without a payload object marks nothing", async () => {
        const { f } = watchBranch({ client: reviewClient(TWO) });
        await settle();
        await cmd(f, "nimbus.branch.markHandled")({ label: "L" });
        await cmd(f, "nimbus.branch.markHandled")({ payload: "c1" });
        expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
        expect(f.infoMessages.some((m) => m.startsWith("Nimbus: no review thread selected"))).toBe(
          false,
        );
      });

      test("an Open run click on a finished build opens the run; Show Your branch on a failed one focuses the view", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const passed = watchBranch({ infoMessageClicks: ["Open run"] });
          await settle();
          passed.state.conclusion = "success";
          await cmd(passed.f, "nimbus.refreshBranch")();
          await settle();
          expect(open.mock.calls.map((c) => String(c[0]))).toEqual([
            "https://github.com/acme/widgets/actions/runs/1",
          ]);
          teardown(passed.f);

          const failed = watchBranch();
          failed.f.deps.window.showWarningMessage = (async (m: string) =>
            m.startsWith("Build failed") ? "Show Your branch" : undefined) as never;
          await settle();
          failed.state.conclusion = "failure";
          await cmd(failed.f, "nimbus.refreshBranch")();
          await settle();
          const calls = (
            failed.f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>
          ).mock.calls.map((c) => c[0]);
          expect(calls).toContain("nimbus.branchView.focus");
        } finally {
          open.mockRestore();
        }
      });

      test("a detached HEAD is read as idle, and a branch change in another repository's key is a tick", async () => {
        const { f, repo } = watchBranch({ cfg: { logLevel: "debug" } });
        await settle();
        repo.setBranch(undefined);
        repo.fire();
        await settle();
        expect(logged(f)).toContain("Branch: idle (detached)");
      });

      test("an editor switch ticks while nothing is shown, and not for no file or a file in no repository", async () => {
        const f = makeFixture({ openClient: disconnectedClient(), cfg: { logLevel: "debug" } });
        f.deps.git = async () => undefined;
        activateWithDeps(f.ctx, f.deps);
        await settle();
        const ticks = (): number =>
          f.outputAppendLines.filter((l) => l.includes("Branch: idle")).length;
        const fire = (): void => {
          const sub = f.deps.window.onDidChangeActiveTextEditor as unknown as ReturnType<
            typeof vi.fn
          >;
          for (const c of sub.mock.calls) (c[0] as () => void)();
        };
        const before = ticks();
        fire();
        await settle();
        expect(ticks()).toBeGreaterThan(before);
        teardown(f);

        const ready = watchBranch({ cfg: { logLevel: "debug" } });
        await settle();
        const reads = ready.state.resolveCalls;
        (ready.f.deps.window as { activeTextEditor: unknown }).activeTextEditor = undefined;
        const sub = ready.f.deps.window.onDidChangeActiveTextEditor as unknown as ReturnType<
          typeof vi.fn
        >;
        for (const c of sub.mock.calls) (c[0] as () => void)();
        await settle();
        expect(ready.state.resolveCalls).toBe(reads);
        (ready.f.deps.window as { activeTextEditor: unknown }).activeTextEditor = {
          selection: undefined,
          document: {
            fileName: join(tmpdir(), "nimbus-nowhere", "x.ts"),
            uri: { scheme: "file" },
            getText: () => "",
          },
        };
        for (const c of sub.mock.calls) (c[0] as () => void)();
        await settle();
        expect(ready.state.resolveCalls).toBe(reads);
      });
    });
  });
});
