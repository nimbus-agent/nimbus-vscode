import { beforeEach, describe, expect, test, vi } from "vitest";

const runPremortem = vi.hoisted(() => vi.fn(async () => undefined));
const showIacDrift = vi.hoisted(() => vi.fn(async () => undefined));
const scan = vi.hoisted(() => ({ scan: vi.fn(), goTo: vi.fn() }));
const createSecretScan = vi.hoisted(() => vi.fn(() => scan));
const openFileAt = vi.hoisted(() => vi.fn());
vi.mock("../../../src/briefs/premortem-command.js", () => ({ runPremortem }));
vi.mock("../../../src/iac/commands.js", () => ({ showIacDrift }));
vi.mock("../../../src/security/commands.js", () => ({ createSecretScan }));
vi.mock("../../../src/context/real-context-view.js", () => ({ openFileAt }));

import { registerIndexChecks } from "../../../src/activation/index-checks.js";
import { captured, fakeCore } from "./helpers.js";

const atLeast = vi.fn(async (_client: unknown, _floor: string) => true);

function setup(client?: unknown) {
  const f = fakeCore({ client, folders: ["/repo"] });
  const recollect = vi.fn();
  const open = vi.fn(async () => undefined);
  registerIndexChecks({
    core: f.core,
    caches: { latch: {}, iacDrift: {} } as never,
    contextPanel: { recollect } as never,
    egressGate: {} as never,
    runWithProgress: vi.fn() as never,
    versionGate: { atLeast } as never,
    openReadonlyJson: open,
  });
  return { ...f, recollect, open };
}

beforeEach(() => vi.clearAllMocks());

describe("index checks", () => {
  test("pre-mortem asks and reports through the window, and knows it is offline", async () => {
    const f = setup();
    await f.run("nimbus.premortem");
    const deps = captured(runPremortem);
    expect(deps["connected"]?.()).toBe(false);
    deps["input"]?.({ prompt: "p" });
    deps["error"]?.("broke", "Retry");
    deps["log"]?.("detail");
    expect(f.window.showInputBox).toHaveBeenCalledWith({ prompt: "p" });
    expect(f.window.showErrorMessage).toHaveBeenCalledWith("broke", {}, "Retry");
    expect(f.log.debug).toHaveBeenCalledWith("detail");
    expect(deps["now"]?.()).toBeGreaterThan(0);
  });

  test("IaC drift repaints the context panel and reports errors", async () => {
    const f = setup({});
    await f.run("nimbus.showIacDrift");
    const deps = captured(showIacDrift);
    deps["recollect"]?.();
    deps["error"]?.("no drift");
    expect(f.recollect).toHaveBeenCalledTimes(1);
    expect(f.window.showErrorMessage).toHaveBeenCalledWith("no drift", {});
    expect(deps["now"]?.()).toBeGreaterThan(0);
  });

  test("the secret scan's dialogs, progress and file access are the window's", async () => {
    const f = setup();
    await f.run("nimbus.scanSecrets");
    await f.run("nimbus.goToSecretFinding");
    expect(scan.scan).toHaveBeenCalledTimes(1);
    expect(scan.goTo).toHaveBeenCalledTimes(1);
    const deps = captured(createSecretScan);
    expect(deps["client"]?.()).toBeUndefined();
    const asked = {};
    expect(await deps["scansInBackground"]?.(asked)).toBe(true);
    expect(atLeast).toHaveBeenCalledWith(asked, "12.14.0");
    deps["modal"]?.("Scan?", "everything", "Go");
    expect(f.window.showWarningMessage).toHaveBeenCalledWith(
      "Scan?",
      { modal: true, detail: "everything" },
      "Go",
    );
    deps["pick"]?.([], { placeHolder: "which" });
    expect(f.window.showQuickPick).toHaveBeenCalledWith([], { placeHolder: "which" });
    await deps["withProgress"]?.("Scanning", async (report: (m: string) => void) => report("half"));
    await deps["withCancellableProgress"]?.(
      "Scanning",
      async (token: unknown, report: (m: string) => void) => report(String(token)),
    );
    expect(f.progress.report.mock.calls).toEqual([[{ message: "half" }], [{ message: "token" }]]);
    deps["info"]?.("done");
    deps["error"]?.("failed");
    deps["log"]?.("counts");
    deps["openFileAt"]?.("/repo/a.ts", 3);
    expect(openFileAt).toHaveBeenCalledWith("/repo/a.ts", 3);
    expect(f.window.showInformationMessage).toHaveBeenCalledWith("done", {});
    expect(deps["folders"]?.()).toEqual(["/repo"]);
    expect(await deps["realpath"]?.(process.cwd())).toBeTypeOf("string");
    expect(await deps["realpath"]?.("/no/such/path/here")).toBeUndefined();
    expect(deps["now"]?.()).toBeGreaterThan(0);
    await deps["macrotask"]?.();
    const timer = deps["timer"]?.(1) as { elapsed: Promise<void>; dispose(): void };
    await timer.elapsed;
    timer.dispose();
  });

  test("with no folder open the scan has no roots", () => {
    const f = fakeCore();
    registerIndexChecks({
      core: f.core,
      caches: {} as never,
      contextPanel: {} as never,
      egressGate: {} as never,
      runWithProgress: vi.fn() as never,
      versionGate: { atLeast } as never,
      openReadonlyJson: vi.fn(),
    });
    expect(captured(createSecretScan)["folders"]?.()).toEqual([]);
  });
});

test("only folders on this machine are offered to the secret scan", async () => {
  const f = setup();
  f.core.workspace.workspaceFolders = [
    { uri: { fsPath: "/repo", scheme: "file" } },
    { uri: { fsPath: "/remote", scheme: "vscode-vfs" } },
  ] as never;
  await f.run("nimbus.scanSecrets");
  expect(captured(createSecretScan)["folders"]?.()).toEqual(["/repo"]);
});
