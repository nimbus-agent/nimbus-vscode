// The connection troubleshooter: which modal it opens, what it says, and the reads it gives up on.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, makeFixture, TEST_SOCKET_PATH, waitForConnect } from "./activation-fixture.js";
import { disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("nimbus.troubleshootConnection", () => {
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
});
