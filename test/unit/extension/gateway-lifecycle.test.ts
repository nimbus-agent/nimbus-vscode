// Starting and reaching the Gateway: start, auto-start, reconnect, the troubleshooter and settings changes.

import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, expect, test, vi } from "vitest";
import { env } from "vscode";
import type { AutoStartResult } from "../../../src/connection/auto-start.js";
import { activateWithDeps } from "../../../src/extension.js";
import {
  cmd,
  flush,
  makeFixture,
  TEST_SOCKET_PATH,
  teardown,
  waitForConnect,
} from "./activation-fixture.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";
import { onViewChange } from "./wiring-probes.js";

describe("activateWithDeps", () => {
  test("nimbus.startGateway starts a Gateway that is not running, connects, and says so", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    let attempts = 0;
    const openClient: () => Promise<ClientLike> = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("ECONNREFUSED"); // not running yet
      return makeFakeClient()(); // reachable once started
    };
    const f = makeFixture({ openClient, autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const handler = f.commandHandlers.get("nimbus.startGateway");
    if (handler === undefined) throw new Error("startGateway handler not registered");
    await expect(handler()).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(f.infoMessages).toContain("Nimbus: the Gateway is started and connected.");
    expect(f.ctx.subscriptions.length).toBeGreaterThan(0);
  });

  test("nimbus.startGateway with the Gateway already connected says so and starts nothing", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    const f = makeFixture({ autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.startGateway")();
    expect(spawn).not.toHaveBeenCalled();
    expect(f.infoMessages).toEqual(["Nimbus: the Gateway is already running and connected."]);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.startGateway that starts a Gateway it still cannot reach warns instead of claiming success", async () => {
    const f = makeFixture({
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "ok" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.startGateway")();
    expect(f.infoMessages).toEqual([]);
    expect(f.warnMessages.some((m) => m.includes("could not connect to the Gateway"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.startGateway without nimbus on the PATH says it is not installed and offers the install guide", async () => {
    const open = vi.spyOn(env, "openExternal");
    try {
      const f = makeFixture({
        openClient: disconnectedClient(),
        errorMessageClicks: ["Install Guide"],
        autoStarter: {
          spawn: async () => ({ kind: "spawn-error", message: "spawn nimbus ENOENT" }),
        },
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.startGateway")();
      expect(f.errorMessages).toEqual([
        "Nimbus is not installed, or the nimbus command is not on your PATH.",
      ]);
      expect(f.errorMessages.join()).not.toContain("ENOENT");
      expect(open).toHaveBeenCalledTimes(1);
      expect(String(open.mock.calls[0]?.[0])).toBe("https://nimbus-agent.dev/user-guide/install/");
      for (const s of f.ctx.subscriptions) s.dispose();
    } finally {
      open.mockRestore();
    }
  });

  test("nimbus.reconnect says whether it reached the Gateway", async () => {
    const up = makeFixture({});
    activateWithDeps(up.ctx, up.deps);
    await waitForConnect();
    await cmd(up, "nimbus.reconnect")();
    expect(up.infoMessages).toEqual(["Nimbus: connected to the Gateway."]);
    for (const s of up.ctx.subscriptions) s.dispose();

    const down = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(down.ctx, down.deps);
    await waitForConnect();
    await cmd(down, "nimbus.reconnect")();
    expect(down.infoMessages).toEqual([]);
    expect(down.warnMessages).toEqual([
      'Nimbus: could not connect to the Gateway. Is it running? Try "Nimbus: Start Gateway".',
    ]);
    for (const s of down.ctx.subscriptions) s.dispose();
  });

  test("auto-starts the Gateway when a disconnect occurs and autoStartGateway is on", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    let attempts = 0;
    const openClient: () => Promise<ClientLike> = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("ECONNREFUSED"); // first connect → disconnected
      return makeFakeClient()(); // reconnect after the spawn succeeds
    };
    const f = makeFixture({ cfg: { autoStartGateway: true }, openClient, autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Let the disconnected-branch auto-start IIFE (spawn → reconnectNow) settle.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(spawn).toHaveBeenCalledTimes(1);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("without an injected auto-starter, nimbus start is launched detached and hidden, and its spawn error is reported", async () => {
    const spawned: Array<{ cmd: string; args: string[]; options: unknown }> = [];
    const f = makeFixture({ cfg: { autoStartGateway: true }, openClient: disconnectedClient() });
    delete f.deps.autoStarter;
    f.deps.spawnProcess = (cmd, args, options) => {
      spawned.push({ cmd, args, options });
      const proc = Object.assign(new EventEmitter(), { unref: () => undefined });
      setTimeout(() => proc.emit("error", new Error("spawn nimbus ENOENT")), 0);
      return proc as unknown as ChildProcess;
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(spawned).toEqual([
      {
        cmd: "nimbus",
        args: ["start"],
        // `windowsHide`: on Windows the started `nimbus` must not show a window of its own.
        options: { detached: true, stdio: "ignore", windowsHide: true },
      },
    ]);
    expect(f.outputAppendLines.join("\n")).toContain(
      "nimbus start spawn error: spawn nimbus ENOENT",
    );
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.reconnect opens a fresh connection while already connected", async () => {
    const openClient = vi.fn(makeFakeClient());
    const f = makeFixture({ openClient });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(openClient).toHaveBeenCalledTimes(1);
    await cmd(f, "nimbus.reconnect")();
    expect(openClient).toHaveBeenCalledTimes(2);
  });

  test.each([
    "subscribeHitl",
    "subscribeConnectorConfigChanged",
    "subscribeEgressAppended",
    "subscribeApprovalsChanged",
    "subscribeIncidentAssembled",
    "subscribeBriefingReady",
  ] as const)("a reconnect moves %s to the new client", async (method) => {
    // Each connection is its own client, so a push left on the old one is seen.
    const pushes: string[] = [];
    let opened = 0;
    const openClient = async () => {
      opened += 1;
      const name = `client ${opened}`;
      return await makeFakeClient({
        [method]: () => {
          pushes.push(`${name} attached`);
          return { dispose: () => pushes.push(`${name} dropped`) };
        },
      })();
    };
    const f = makeFixture({ openClient });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(pushes).toEqual(["client 1 attached"]);
    await cmd(f, "nimbus.reconnect")();
    expect([...pushes].sort()).toEqual([
      "client 1 attached",
      "client 1 dropped",
      "client 2 attached",
    ]);
    for (const s of f.ctx.subscriptions) s.dispose();
    expect(pushes.slice(3)).toEqual(["client 2 dropped"]);
  });

  test("an old push that cannot be dropped does not keep the others off the new client", async () => {
    const attached: string[] = [];
    let opened = 0;
    const openClient = async () => {
      const name = `client ${++opened}`;
      return await makeFakeClient({
        subscribeHitl: () => ({
          dispose: () => {
            throw new Error("the connection is gone");
          },
        }),
        subscribeBriefingReady: () => {
          attached.push(name);
          return { dispose: () => undefined };
        },
      })();
    };
    const f = makeFixture({ openClient });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.reconnect")();
    expect(attached).toEqual(["client 1", "client 2"]);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.startGateway surfaces a spawn error", async () => {
    const f = makeFixture({
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "spawn-error", message: "no nimbus binary" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.startGateway")();
    expect(f.errorMessages.some((m) => m.includes("no nimbus binary"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.startGateway surfaces a socket timeout", async () => {
    const f = makeFixture({
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "timeout", socketPath: "/tmp/nimbus.sock" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.startGateway")();
    expect(f.errorMessages.some((m) => m.includes("Timed out"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("auto-start logs a spawn error on a disconnect", async () => {
    const f = makeFixture({
      cfg: { autoStartGateway: true },
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "spawn-error", message: "boom" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(f.outputAppendLines.some((l) => l.includes("Auto-start failed"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("auto-start warns on a socket timeout during a disconnect", async () => {
    const f = makeFixture({
      cfg: { autoStartGateway: true },
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "timeout", socketPath: "/tmp/y.sock" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(f.outputAppendLines.some((l) => l.includes("Auto-start timeout"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.startGateway before any connection attempt spawns for an empty socket path", async () => {
    const spawn = vi.fn(async (_socketPath: string): Promise<AutoStartResult> => ({ kind: "ok" }));
    const f = makeFixture({ autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await cmd(f, "nimbus.startGateway")();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toBe("");
    for (const sub of f.ctx.subscriptions) sub.dispose();
  });

  test("nimbus.troubleshootConnection runs the chosen action's command", async () => {
    const f = makeFixture({ infoMessageClicks: ["Open Logs"] });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith("nimbus.openLogs");
  });

  test("nimbus.troubleshootConnection shows an error modal when disconnected (autoStart off)", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.deps.window.showErrorMessage).toHaveBeenCalled();
    expect(f.deps.window.showWarningMessage).not.toHaveBeenCalled();
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    expect(f.errorMessages.some((m) => m.includes("can't reach the Gateway"))).toBe(true);
  });

  test("nimbus.troubleshootConnection shows a warning modal when disconnected (autoStart on)", async () => {
    const f = makeFixture({ openClient: disconnectedClient(), cfg: { autoStartGateway: true } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.deps.window.showWarningMessage).toHaveBeenCalled();
    expect(f.deps.window.showErrorMessage).not.toHaveBeenCalled();
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    expect(f.warnMessages.some((m) => m.includes("Waiting for the Gateway to start"))).toBe(true);
  });
});

describe("gateway lifecycle and settings wiring", () => {
  test("Start Gateway before the first connection attempt starts it with no socket yet", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    const f = makeFixture({ autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    // Not awaited: the connection manager is still idle — discovery has not
    // answered yet — so there is no socket path to pass along.
    await cmd(f, "nimbus.startGateway")();
    expect(spawn).toHaveBeenCalledWith("");
  });

  test("the troubleshooter reports a connected socket whose Gateway does not answer ping", async () => {
    const f = makeFixture({
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        gatewayPing: async () => {
          throw new Error("ping timed out");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.warnMessages).toEqual([
      `Socket ${TEST_SOCKET_PATH} is connected, but the Gateway is not responding to ping: ping timed out.`,
    ]);
    expect(f.deps.window.showErrorMessage).not.toHaveBeenCalled();
  });

  test("a troubleshooter ping that never answers times out after 3 s and still opens the modal", async () => {
    const f = makeFixture({
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        gatewayPing: () => new Promise<never>(() => undefined),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    vi.useFakeTimers();
    let run: Promise<void>;
    try {
      run = cmd(f, "nimbus.troubleshootConnection")() as Promise<void>;
      await vi.advanceTimersByTimeAsync(3000);
    } finally {
      vi.useRealTimers();
    }
    await run;
    expect(f.warnMessages).toEqual([
      `Socket ${TEST_SOCKET_PATH} is connected, but the Gateway is not responding to ping: timed out after 3 s.`,
    ]);
  });

  test("the troubleshooter carries the index health as the modal's detail", async () => {
    const index = {
      itemCountByService: {},
      totalItems: 0,
      indexSizeBytes: 0,
      embeddingCoveragePercent: 0,
      lastSuccessfulSyncByConnector: {},
      queryLatencyP50Ms: 0,
      queryLatencyP95Ms: 0,
      queryLatencyP99Ms: 0,
    };
    const indexMetrics = vi.fn(async () => index);
    const f = makeFixture({
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        diagSnapshot: async () => ({ index, hitl: { pendingConsentRequests: 0 } }),
        diagGetVersion: async () => ({
          version: "0.0.0-test",
          commit: "abcdef123",
          buildId: null,
          uptimeMs: 0,
        }),
        indexMetrics,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    const call = vi.mocked(f.deps.window.showWarningMessage).mock.calls[0];
    expect(call?.[0]).toContain("v0.0.0-test (abcdef1)");
    const opts = call?.[1] as { modal?: boolean; detail?: string } | undefined;
    expect(opts?.modal).toBe(true);
    expect(opts?.detail).toContain("The index is empty");
    expect(call?.slice(2)).toEqual(["Show Connectors", "Open Logs"]);
    expect(indexMetrics).not.toHaveBeenCalled();
  });

  test("the troubleshooter falls back to indexMetrics when the snapshot fails", async () => {
    const index = {
      itemCountByService: { github: 3 },
      totalItems: 3,
      indexSizeBytes: 2048,
      embeddingCoveragePercent: 100,
      lastSuccessfulSyncByConnector: {},
      queryLatencyP50Ms: 0,
      queryLatencyP95Ms: 0,
      queryLatencyP99Ms: 0,
    };
    const f = makeFixture({
      openClient: makeFakeClient({
        diagSnapshot: async () => {
          throw new Error("no snapshot");
        },
        indexMetrics: async () => index,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    const call = vi.mocked(f.deps.window.showInformationMessage).mock.calls[0];
    expect((call?.[1] as { detail?: string } | undefined)?.detail).toBe(
      "Index: 3 items from 1 source · 100% with embeddings · 2.0 KB",
    );
  });

  test("a diag read that never answers is skipped after 3 s; the ping's answer still shows", async () => {
    const never = () => new Promise<never>(() => undefined);
    const f = makeFixture({
      cfg: { logLevel: "debug" },
      openClient: makeFakeClient({
        diagSnapshot: never,
        diagGetVersion: never,
        indexMetrics: never,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    vi.useFakeTimers();
    let run: Promise<void>;
    try {
      run = cmd(f, "nimbus.troubleshootConnection")() as Promise<void>;
      await vi.advanceTimersByTimeAsync(6000);
    } finally {
      vi.useRealTimers();
    }
    await run;
    const call = vi.mocked(f.deps.window.showInformationMessage).mock.calls[0];
    expect(call?.[1]).toEqual({ modal: true });
    for (const read of ["diagSnapshot", "diagGetVersion", "indexMetrics"]) {
      expect(
        f.outputAppendLines.some((l) => l.includes(`${read} took over 3000 ms; skipped`)),
      ).toBe(true);
    }
  });

  test("the troubleshooter passes no detail when the Gateway offers no diag reads", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    const call = vi.mocked(f.deps.window.showInformationMessage).mock.calls[0];
    expect(call?.[1]).toEqual({ modal: true });
  });

  test("the Workflows view loads through the live client, and Refresh Workflows repaints it", async () => {
    const workflowList = vi.fn(async () => ({ workflows: [] }));
    const f = makeFixture({ openClient: makeFakeClient({ workflowList } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const rows = (await f.treeProviders.get("nimbus.workflowsView")?.getChildren()) as Array<{
      label: string;
    }>;
    expect(workflowList).toHaveBeenCalledTimes(1);
    expect(rows.map((r) => r.label)).toEqual([
      "No saved workflows",
      "Standing approvals",
      "Suggestions",
      "Schedules",
    ]);
    const changed = onViewChange(f, "nimbus.workflowsView");
    cmd(f, "nimbus.refreshWorkflows")();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("a settings change outside nimbus.* does not re-poll; nimbus.agents repaints the Agents view", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const agentsChanged = onViewChange(f, "nimbus.agentsView");
    egressHead.mockClear();
    for (const h of f.configChangeHandlers)
      h({ affectsConfiguration: (s) => s === "editor.fontSize" });
    await flush();
    expect(egressHead).not.toHaveBeenCalled();
    expect(agentsChanged).not.toHaveBeenCalled();
    for (const h of f.configChangeHandlers) {
      h({ affectsConfiguration: (s) => s === "nimbus" || s === "nimbus.agents" });
    }
    await flush();
    expect(agentsChanged).toHaveBeenCalledTimes(1);
    expect(egressHead).toHaveBeenCalledTimes(1);
  });

  test("changing nimbus.statusBarPollMs re-arms the poll at the new period", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    try {
      f.cfgValues["statusBarPollMs"] = 5_000;
      for (const h of f.configChangeHandlers) {
        h({ affectsConfiguration: (s) => s === "nimbus" || s === "nimbus.statusBarPollMs" });
      }
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy.mock.calls[0]?.[1]).toBe(5_000);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
      teardown(f);
    }
  });

  test("a broken egress chain with no row or reason still says it broke, without inventing either", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({ egressVerify: async () => ({ ok: false }) } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.errorMessages).toEqual(["Egress chain broke at row ?."]);
  });
});
