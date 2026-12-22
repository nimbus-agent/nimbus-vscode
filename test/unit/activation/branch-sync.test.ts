import { beforeEach, describe, expect, test, vi } from "vitest";

const syncNow = vi.hoisted(() => vi.fn());
const servicesToSync = vi.hoisted(() => vi.fn((): string[] => ["github"]));
const runPreReview = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../../src/branch/sync-now.js", () => ({ syncNow, servicesToSync }));
vi.mock("../../../src/branch/prereview-commands.js", () => ({ runPreReview }));

import { registerBranchSyncCommands } from "../../../src/activation/branch-sync-commands.js";
import { captured, fakeCore } from "./helpers.js";

function setup(state: unknown = { kind: "ready", branch: "main" }) {
  const f = fakeCore();
  const tick = vi.fn(async () => undefined);
  const invalidate = vi.fn();
  const list = vi.fn(async (): Promise<unknown[]> => []);
  const drop = vi.fn();
  const recollect = vi.fn();
  const refresh = vi.fn();
  const atLeast = vi.fn(async () => true);
  registerBranchSyncCommands({
    core: f.core,
    branch: { watcher: { current: () => state, tick }, view: { refresh } } as never,
    caches: { latch: {}, deployCheck: { invalidate }, drop } as never,
    contextPanel: { recollect } as never,
    connectorOps: { list } as never,
    openReadonlyJson: vi.fn(),
    gitApi: async () => undefined,
    versionGate: { atLeast },
  });
  return { ...f, atLeast, tick, invalidate, list, drop, recollect, refresh };
}

beforeEach(() => {
  vi.clearAllMocks();
  syncNow.mockResolvedValue({ outcomes: [], stillRunning: [] });
  servicesToSync.mockReturnValue(["github"]);
});

describe("refresh commands", () => {
  test("Refresh Services drops the caches and repaints", async () => {
    const f = setup();
    await f.run("nimbus.refreshServices");
    expect(f.drop).toHaveBeenCalled();
    expect(f.refresh).toHaveBeenCalled();
    expect(f.recollect).toHaveBeenCalled();
  });

  test("Refresh Branch invalidates that branch's deploy check", async () => {
    const f = setup();
    await f.run("nimbus.refreshBranch");
    expect(f.invalidate).toHaveBeenCalledWith("main");
    const idle = setup({ kind: "idle", reason: { kind: "disconnected" } });
    await idle.run("nimbus.refreshBranch");
    expect(idle.invalidate).toHaveBeenCalledWith(undefined);
  });
});

describe("Sync Branch Now", () => {
  test("says each sync that did not apply, at its own severity", async () => {
    syncNow.mockResolvedValue({
      outcomes: [
        { service: "a", outcome: { kind: "applied" } },
        { service: "b", outcome: { kind: "failed", message: "no" } },
        { service: "c", outcome: { kind: "unreachable", message: "gone" } },
        { service: "d", outcome: { kind: "unsupported" } },
      ],
      stillRunning: ["a"],
    });
    const f = setup();
    await f.run("nimbus.branch.syncNow");
    expect(f.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(f.window.showWarningMessage).toHaveBeenCalledTimes(1);
    expect(f.window.showInformationMessage).toHaveBeenCalledTimes(2);
    expect(f.tick).toHaveBeenCalled();
    const deps = captured(syncNow);
    expect(deps["now"]?.()).toBeGreaterThan(0);
    await deps["sleep"]?.(0);
  });

  test("a failed connector list is logged and still syncs", async () => {
    const f = setup({ kind: "idle", reason: { kind: "noRepo" } });
    f.list.mockRejectedValue(new Error("boom"));
    await f.run("nimbus.branch.syncNow");
    expect(f.log.warn).toHaveBeenCalledWith("Your branch: connectorListStatus failed: boom");
    expect(f.invalidate).toHaveBeenCalledWith(undefined);
  });

  test("nothing to sync says which reason", async () => {
    servicesToSync.mockReturnValue([]);
    for (const [reason, words] of [
      ["disconnected", "not connected"],
      ["noRepo", "no forge repository"],
    ]) {
      const f = setup({ kind: "idle", reason: { kind: reason } });
      await f.run("nimbus.branch.syncNow");
      expect(f.window.showInformationMessage).toHaveBeenCalledWith(
        expect.stringContaining(words as string),
        {},
      );
    }
    expect(syncNow).not.toHaveBeenCalled();
  });

  test("a second run while one is in flight is refused", async () => {
    let finish: (v: unknown) => void = () => {};
    syncNow.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const f = setup();
    const first = f.run("nimbus.branch.syncNow");
    await f.run("nimbus.branch.syncNow");
    expect(f.window.showInformationMessage).toHaveBeenCalledWith(
      "Nimbus: Sync Branch Now is already running.",
      {},
    );
    await vi.waitFor(() => expect(syncNow).toHaveBeenCalled());
    finish({ outcomes: [], stillRunning: [] });
    await first;
  });
});

describe("Pre-review", () => {
  test("reports through the window and syncs through the command", async () => {
    const f = setup();
    await f.run("nimbus.preReview");
    const deps = captured(runPreReview);
    expect(deps["client"]?.()).toBeUndefined();
    await deps["withProgress"]?.("Reviewing", async () => "done");
    expect(deps["atLeast"]).toBe(f.atLeast);
    expect(await deps["git"]?.()).toBeUndefined();
    expect(deps["forgeHosts"]?.()).toEqual(f.core.settings.branchForgeHosts());
    deps["info"]?.("i", "a");
    deps["error"]?.("e");
    await deps["syncNow"]?.();
    expect(f.window.showInformationMessage).toHaveBeenCalledWith("i", {}, "a");
    expect(f.window.showErrorMessage).toHaveBeenCalledWith("e", {});
    expect(f.commands.executeCommand).toHaveBeenCalledWith("nimbus.branch.syncNow");
    expect(deps["now"]?.()).toBeGreaterThan(0);
  });
});
