import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, test, vi } from "vitest";

const kit = vi.hoisted(() => ({ maybeHint: vi.fn(async () => undefined) }));
const createAgentKit = vi.hoisted(() => vi.fn(() => kit));
const authoring = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn(), remove: vi.fn() }));
const createWorkflowAuthoringCommands = vi.hoisted(() => vi.fn(() => authoring));
const createWorkflowCommands = vi.hoisted(() => vi.fn(() => ({})));
const approvalsCommands = vi.hoisted(() => ({
  onNotice: vi.fn(async (): Promise<void> => undefined),
  showApprovals: vi.fn(),
}));
const createApprovalsCommands = vi.hoisted(() => vi.fn(() => approvalsCommands));
const toggle = vi.hoisted(() => vi.fn());
const createApprovalsController = vi.hoisted(() =>
  vi.fn(() => ({ readNow: vi.fn(), dispose: vi.fn() })),
);
vi.mock("../../../src/agent-kit-commands.js", () => ({ createAgentKit }));
vi.mock("../../../src/workflows/authoring-commands.js", () => ({
  createWorkflowAuthoringCommands,
}));
vi.mock("../../../src/workflows/commands.js", () => ({ createWorkflowCommands }));
vi.mock("../../../src/approvals/commands.js", () => ({ createApprovalsCommands }));
vi.mock("../../../src/approvals/controller.js", () => ({ createApprovalsController }));
vi.mock("../../../src/codelens/real-code-lens.js", () => ({
  toggleNimbusBooleanSetting: toggle,
}));

import { createAgentKitHint } from "../../../src/activation/agent-kit-hint.js";
import { createApprovals, registerApprovalCommands } from "../../../src/activation/approvals.js";
import { defaultAttachFs } from "../../../src/activation/attach-fs.js";
import { createCommandUi } from "../../../src/activation/command-ui-host.js";
import { createForgeLookup } from "../../../src/activation/forge-lookup.js";
import { createWorkflowRuns, registerWorkflowCommands } from "../../../src/activation/workflows.js";
import { captured, fakeCore } from "./helpers.js";

beforeEach(() => vi.clearAllMocks());

describe("attach disk checks", () => {
  test("answer for a real path and stay quiet about a missing one", async () => {
    const file = fileURLToPath(import.meta.url);
    expect(await defaultAttachFs.realpath(file)).toBeTypeOf("string");
    expect(await defaultAttachFs.isDirectory(file)).toBe(false);
    expect(await defaultAttachFs.realpath(`${file}.missing`)).toBeUndefined();
    expect(await defaultAttachFs.isDirectory(`${file}.missing`)).toBe(false);
  });
});

describe("agent kit hint", () => {
  const editor = () => {
    const terminal = { sendText: vi.fn(), show: vi.fn() };
    return { terminal, createTerminal: vi.fn(() => terminal) };
  };

  test("types the command into a terminal in folder 0 without running it", () => {
    const f = fakeCore({ folders: ["/repo"] });
    const host = editor();
    const { openTerminalTyped } = createAgentKitHint(f.core, {}, host as never);
    openTerminalTyped("nimbus check");
    expect(host.createTerminal).toHaveBeenCalledWith({ name: "Nimbus", cwd: "/repo" });
    expect(host.terminal.sendText).toHaveBeenCalledWith("nimbus check", false);
    expect(host.terminal.show).toHaveBeenCalled();
  });

  test("with no folder the terminal has no cwd and the kit reads nothing", async () => {
    const f = fakeCore();
    const host = editor();
    createAgentKitHint(f.core, {}, host as never).openTerminalTyped("x");
    expect(host.createTerminal).toHaveBeenCalledWith({ name: "Nimbus" });
    const deps = captured(createAgentKit);
    expect(await deps["readMcpJson"]?.()).toEqual({ kind: "unreadable" });
    expect(deps["folder"]?.()).toBeUndefined();
    expect(deps["isTrusted"]?.()).toBe(true);
    expect(deps["isConnected"]?.()).toBe(false);
  });

  test("describes folder 0, reads its mcp.json and hints again on a trust grant", async () => {
    const f = fakeCore({ folders: ["/work/repo", "/other"] });
    createAgentKitHint(f.core, {}, editor() as never);
    const deps = captured(createAgentKit);
    expect(deps["folder"]?.()).toEqual({ name: "repo", multiRoot: true });
    expect(await deps["readMcpJson"]?.()).toHaveProperty("kind");
    const calls = f.workspace.onDidGrantWorkspaceTrust.mock.calls as unknown as [() => void][];
    calls[0]?.[0]();
    expect(kit.maybeHint).toHaveBeenCalledTimes(1);
  });

  test("an injected reader and terminal opener win", async () => {
    const f = fakeCore({ folders: ["/repo"] });
    const openTerminalWithCommand = vi.fn();
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as never);
    const made = createAgentKitHint(
      f.core,
      { openTerminalWithCommand, readMcpJson },
      editor() as never,
    );
    expect(made.openTerminalTyped).toBe(openTerminalWithCommand);
    await captured(createAgentKit)["readMcpJson"]?.();
    expect(readMcpJson).toHaveBeenCalled();
  });
});

describe("approvals", () => {
  test("a failed notice is logged, and the commands reach their features", async () => {
    const f = fakeCore({ client: {} });
    const approvals = createApprovals(f.core, { latch: {} } as never);
    registerApprovalCommands({
      core: f.core,
      approvals,
      caches: {} as never,
      commandUi: {} as never,
      writeClipboard: vi.fn(),
      openTerminalTyped: vi.fn(),
    });
    const controller = captured(createApprovalsController);
    expect(controller["showItem"]?.()).toBe(true);
    expect(controller["notify"]?.()).toBe(true);
    expect(controller["isConnected"]?.()).toBe(true);
    expect(controller["now"]?.()).toBeGreaterThan(0);
    const every = controller["every"]?.(1_000_000, () => {}) as { dispose(): void };
    every.dispose();
    approvalsCommands.onNotice.mockRejectedValueOnce(new Error("boom"));
    controller["announce"]?.({});
    await vi.waitFor(() =>
      expect(f.log.warn).toHaveBeenCalledWith("approvals notice failed: boom"),
    );
    await f.run("nimbus.showApprovals");
    // The toggle says what the setting is now: nothing else on screen changes.
    toggle.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await f.run("nimbus.toggleApprovalNotifications");
    await f.run("nimbus.toggleApprovalNotifications");
    expect(f.window.showInformationMessage.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "Nimbus: approval notifications are off.",
      "Nimbus: approval notifications are on.",
    ]);
    expect(approvalsCommands.showApprovals).toHaveBeenCalled();
    expect(toggle).toHaveBeenCalledWith("approvals.notify");
    expect(captured(createApprovalsCommands)["isTrusted"]?.()).toBe(true);
    captured(createApprovalsCommands)["readNow"]?.({});
  });

  test("the queue's poll repeats and its lapse timer fires once, until disposed", () => {
    vi.useFakeTimers();
    try {
      createApprovals(fakeCore({ client: {} }).core, {} as never);
      const start = (timer: "every" | "after", ms: number, fn: () => void) => {
        const started = captured(createApprovalsController)[timer]?.(ms, fn);
        if (started === undefined) throw new Error(`no ${timer} timer`);
        return started as { dispose(): void };
      };
      const [poll, lapse, cancelled] = [vi.fn(), vi.fn(), vi.fn()];
      const polling = start("every", 1000, poll);
      start("after", 1500, lapse);
      start("after", 1500, cancelled).dispose();
      vi.advanceTimersByTime(2500);
      polling.dispose();
      vi.advanceTimersByTime(5000);
      expect(poll).toHaveBeenCalledTimes(2);
      expect(lapse).toHaveBeenCalledTimes(1);
      expect(cancelled).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("workflows", () => {
  function setup() {
    const f = fakeCore();
    const view = { refresh: vi.fn() };
    const openUntitled = vi.fn(async () => undefined);
    registerWorkflowCommands({
      core: f.core,
      runs: {} as never,
      view,
      commandUi: {} as never,
      latch: {} as never,
      openUntitled,
    });
    return { ...f, view, openUntitled };
  }

  test("open, save and delete reach the authoring commands", async () => {
    const f = setup();
    await f.run("nimbus.openWorkflowAsJson");
    await f.run("nimbus.saveWorkflowFromEditor");
    await f.run("nimbus.deleteWorkflow");
    expect(authoring.open).toHaveBeenCalled();
    expect(authoring.save).toHaveBeenCalled();
    expect(authoring.remove).toHaveBeenCalled();
  });

  test("authoring reads the active document and confirms in a modal", async () => {
    const f = setup();
    const deps = captured(createWorkflowAuthoringCommands);
    expect(deps["activeDocument"]?.()).toBeUndefined();
    f.window.activeTextEditor = {
      document: { getText: () => "{}", uri: { scheme: "untitled" } },
    };
    expect(deps["activeDocument"]?.()).toEqual({ text: "{}", scheme: "untitled" });
    expect(deps["isTrusted"]?.()).toBe(true);
    await deps["openUntitled"]?.("w.json", "{}");
    expect(f.openUntitled).toHaveBeenCalledWith({ fileName: "w.json", content: "{}" });
    f.window.showWarningMessage.mockResolvedValueOnce("Delete");
    expect(await deps["confirm"]?.("Delete w?", "gone for good", "Delete")).toBe(true);
    expect(await deps["confirm"]?.("Delete w?", "gone for good", "Delete")).toBe(false);
    deps["refreshView"]?.();
    expect(f.view.refresh).toHaveBeenCalled();
  });

  test("a run without a Gateway says so instead of calling one", async () => {
    const f = fakeCore();
    createWorkflowRuns({
      core: f.core,
      egressGate: {} as never,
      openReadonlyJson: vi.fn(),
      runWithCancellableProgress: vi.fn() as never,
    });
    const deps = captured(createWorkflowCommands);
    await expect(deps["listWorkflows"]?.()).rejects.toThrow("not connected");
    await expect(deps["runWorkflow"]?.({}, [], {})).rejects.toThrow("not connected");
    expect(f.ctx.subscriptions).toHaveLength(1);
  });
});

describe("command UI", () => {
  test("messages, pickers and input go to the window", () => {
    const f = fakeCore();
    const ui = createCommandUi(f.core, vi.fn() as never, vi.fn());
    ui.pick([], { placeHolder: "p" });
    ui.input({ prompt: "p", value: "v", validateInput: () => undefined });
    ui.info("i", "a");
    ui.warn("w");
    ui.error("e");
    expect(f.window.showQuickPick).toHaveBeenCalled();
    expect(f.window.showInputBox).toHaveBeenCalled();
    expect(f.window.showInformationMessage).toHaveBeenCalledWith("i", {}, "a");
    expect(f.window.showWarningMessage).toHaveBeenCalledWith("w", {});
    expect(f.window.showErrorMessage).toHaveBeenCalledWith("e", {});
    expect(ui.now()).toBeGreaterThan(0);
  });
});

describe("forge lookup", () => {
  const repo = {
    rootPath: "/repo",
    branch: () => "main",
    remotes: () => [{ name: "origin", fetchUrl: "https://github.com/acme/api.git" }],
    upstreamRemote: () => "origin",
  };

  test("reads the forge of the repository a path or a root belongs to", async () => {
    const git = async () => ({ repositories: () => [repo] });
    const forge = createForgeLookup(fakeCore().core, git as never);
    expect(await forge.forgeForRoot("/repo")).toMatchObject({ repo: "acme/api" });
    expect(await forge.forgeForPath("/repo/src/a.ts")).toMatchObject({ repo: "acme/api" });
  });

  test("answers nothing without a git extension", async () => {
    const forge = createForgeLookup(fakeCore().core, (async () => undefined) as never);
    expect(await forge.forgeForRoot("/repo")).toBeUndefined();
    expect(await forge.forgeForPath("/repo/a.ts")).toBeUndefined();
  });
});
