// Your branch: the build status-bar item, notices, what makes it re-read, and Sync Branch Now.

import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { env, window as vscodeWindow } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import { window as stubWindow, workspace as stubWorkspace } from "../vscode-stub.js";
import { cmd, makeFixture, teardown } from "./activation-fixture.js";
import {
  affects,
  branchClient,
  OTHER_ROOT,
  ROOT,
  settle,
  watchBranch,
} from "./branch-wiring-fixture.js";
import { type ClientLike, disconnectedClient } from "./fake-gateway-client.js";

describe("Your branch wiring", () => {
  test("the build status-bar item sits at priority 98 and shows the branch's running run", async () => {
    const { items } = watchBranch();
    await settle();
    const item = items.get(98);
    expect(item?.visible).toBe(true);
    expect(item?.text).toBe("$(sync~spin) CI");
    expect(item?.command).toBe("nimbus.branchView.focus");
  });

  test("nimbus.branch.showStatusBarItem hides it as soon as the setting changes", async () => {
    const { f, items } = watchBranch();
    await settle();
    f.cfgValues["branch.showStatusBarItem"] = false;
    for (const h of f.configChangeHandlers) {
      h({ affectsConfiguration: affects("nimbus.branch.showStatusBarItem") });
    }
    expect(items.get(98)?.visible).toBe(false);
  });

  // The context panel's Your-branch row reads the same watcher, with no Gateway
  // call of its own, and repaints when the watcher's state changes.
  test("the context panel shows the branch's build and follows it as it changes", async () => {
    const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
    const renders: Array<{ sections: Array<{ id: string; rows: Array<{ label: string }> }> }> = [];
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
          const msg = m as { type?: string };
          if (msg.type === "render") renders.push(m as (typeof renders)[number]);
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
    const gitRows = (): string[] =>
      renders
        .at(-1)
        ?.sections.find((sec) => sec.id === "git")
        ?.rows.map((r) => r.label) ?? [];
    try {
      const { f, state } = watchBranch({ activeFile: file });
      const call = registerSpy.mock.calls.find(([viewId]) => viewId === "nimbus.contextView");
      const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void } | undefined;
      if (provider === undefined) throw new Error("the context view provider was not registered");
      provider.resolveWebviewView(view);
      await settle();
      receive({ type: "ready" });
      await settle();
      expect(gitRows()).toEqual(["feat/x", "PR · CI running"]);

      state.conclusion = "success";
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      // branchChanged() is debounced at the editor tier (150 ms).
      await new Promise((r) => setTimeout(r, 250));
      await settle();
      expect(gitRows()).toEqual(["feat/x", "PR · CI ✓"]);
      teardown(f);
    } finally {
      stubWindow.activeTextEditor = undefined;
      stubWorkspace.workspaceFolders = undefined;
      registerSpy.mockRestore();
    }
  });

  test("a run that finishes while watched raises a failure notice with both actions", async () => {
    const { f, state } = watchBranch();
    await settle();
    state.conclusion = "failure";
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
    const call = warn.mock.calls.find((c) => String(c[0]).startsWith("Build failed on feat/x"));
    expect(call?.slice(2)).toEqual(["Open run", "Show Your branch"]);
  });

  test("a passing run is an information message with Open run only", async () => {
    const { f, state } = watchBranch();
    await settle();
    state.conclusion = "success";
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    const info = f.deps.window.showInformationMessage as unknown as ReturnType<typeof vi.fn>;
    const call = info.mock.calls.find((c) => String(c[0]).startsWith("Build passed on feat/x"));
    expect(call?.slice(2)).toEqual(["Open run"]);
  });

  test("no notice when nimbus.branch.notifyBuildFinished is off", async () => {
    const { f, state } = watchBranch({ cfg: { "branch.notifyBuildFinished": false } });
    await settle();
    state.conclusion = "failure";
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    expect(f.warnMessages.some((m) => m.startsWith("Build failed"))).toBe(false);
  });

  test("a run already finished when the branch is first seen never notifies", async () => {
    const state = { conclusion: "failure", resolveCalls: 0 };
    const { f } = watchBranch({ client: branchClient(state) });
    await settle();
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    expect(f.warnMessages.some((m) => m.startsWith("Build failed"))).toBe(false);
  });

  test("a repository change ticks only when the branch moved, not on every working-tree update", async () => {
    const { state, repo } = watchBranch();
    await settle();
    const before = state.resolveCalls;
    repo.fire();
    await settle();
    expect(state.resolveCalls).toBe(before);
    repo.setBranch("feat/y");
    repo.fire();
    await settle();
    expect(state.resolveCalls).toBeGreaterThan(before);
  });

  // Points the fixture's active editor at `fileName` and fires the change.
  function switchEditor(f: ReturnType<typeof watchBranch>["f"], fileName: string): void {
    const win = f.deps.window as { activeTextEditor: unknown };
    win.activeTextEditor = {
      selection: undefined,
      document: { fileName, uri: { scheme: "file" }, getText: () => "" },
    };
    const sub = f.deps.window.onDidChangeActiveTextEditor as unknown as ReturnType<typeof vi.fn>;
    for (const c of sub.mock.calls) (c[0] as () => void)();
  }

  test("an active-editor change within the same repository re-reads nothing", async () => {
    const { f, state } = watchBranch({ secondRepo: true, activeFile: join(ROOT, "src", "a.ts") });
    await settle();
    const before = state.resolveCalls;
    expect(before).toBeGreaterThan(0);
    switchEditor(f, join(ROOT, "src", "b.ts"));
    await settle();
    expect(state.resolveCalls).toBe(before);
  });

  test("an active-editor change into another repository ticks the watcher", async () => {
    const { f, state } = watchBranch({ secondRepo: true, activeFile: join(ROOT, "src", "a.ts") });
    await settle();
    const before = state.resolveCalls;
    switchEditor(f, join(OTHER_ROOT, "src", "c.ts"));
    await settle();
    expect(state.resolveCalls).toBeGreaterThan(before);
  });

  test("every completed tick re-renders the status bar, so its age moves without a change", async () => {
    const { f, items, state } = watchBranch();
    const t0 = Date.now();
    state.modifiedAt = t0;
    const clock = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      await settle();
      expect(items.get(98)?.tooltip).toContain("updated just now");
      clock.mockReturnValue(t0 + 5 * 60_000);
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      // The run's modified_at was fixed at read time, so the state is the same
      // but the tick re-rendered the age.
      expect(items.get(98)?.tooltip).toContain("updated 5m ago");
    } finally {
      clock.mockRestore();
    }
  });

  test("a dead-transport read failure is handed to the connection manager", async () => {
    const { f, state } = watchBranch();
    await settle();
    const flags = (): unknown[] =>
      (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === "setContext" && c[1] === "nimbus.connected")
        .map((c) => c[2]);
    expect(flags().at(-1)).toBe(true);
    state.resolveError = new Error("socket hang up");
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    expect(flags().at(-1)).toBe(false);
  });

  test("openUrl opens an http(s) link and refuses anything else", async () => {
    const open = vi.spyOn(env, "openExternal");
    try {
      const { f } = watchBranch();
      await settle();
      await cmd(f, "nimbus.branch.openUrl")("javascript:alert(1)");
      expect(open).not.toHaveBeenCalled();
      expect(f.warnMessages).toContain("Nimbus: refused to open a link that isn't http(s).");
      await cmd(f, "nimbus.branch.openUrl")("https://github.com/acme/widgets/pull/1");
      expect(String(open.mock.calls[0]?.[0])).toBe("https://github.com/acme/widgets/pull/1");
    } finally {
      open.mockRestore();
    }
  });

  test("Sync Branch Now syncs the PR's and the run's connectors and reports a failure in the Connectors wording", async () => {
    const state = { conclusion: "running", resolveCalls: 0 };
    const base = branchClient(state);
    const synced: string[] = [];
    const client = async (): Promise<ClientLike> => {
      const c = (await base()) as unknown as Record<string, unknown>;
      c["connectorStatus"] = async () => ({ status: "ok", lastSyncAt: 1 });
      c["connectorSync"] = async (p: { serviceId: string }) => {
        synced.push(p.serviceId);
        throw new Error("boom");
      };
      return c as unknown as ClientLike;
    };
    const { f } = watchBranch({ client });
    const titles: string[] = [];
    const inner = f.deps.window.withProgress;
    f.deps.window.withProgress = ((opts: { title?: string }, task: never) => {
      titles.push(opts.title ?? "");
      return inner(opts as never, task);
    }) as typeof inner;
    await settle();
    const before = state.resolveCalls;
    await cmd(f, "nimbus.branch.syncNow")();
    expect(titles).toContain("Syncing github, github_actions…");
    expect(synced.sort()).toEqual(["github", "github_actions"]);
    expect(f.errorMessages).toEqual(
      expect.arrayContaining([
        "Syncing github failed: boom",
        "Syncing github_actions failed: boom",
      ]),
    );
    expect(state.resolveCalls).toBeGreaterThan(before);
  });

  test("Sync Branch Now with nothing to sync says so and calls nothing", async () => {
    const f = makeFixture({});
    f.deps.git = async () => undefined;
    activateWithDeps(f.ctx, f.deps);
    await settle();
    await cmd(f, "nimbus.branch.syncNow")();
    expect(f.infoMessages.some((m) => m.startsWith("Nimbus: nothing to sync"))).toBe(true);
  });

  test("Sync Branch Now while disconnected says it is not connected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    f.deps.git = async () => undefined;
    activateWithDeps(f.ctx, f.deps);
    await settle();
    await cmd(f, "nimbus.branch.syncNow")();
    expect(f.infoMessages).toContain("Nimbus: not connected to the Gateway — nothing to sync.");
    expect(f.infoMessages.some((m) => m.startsWith("Nimbus: nothing to sync"))).toBe(false);
  });
});
