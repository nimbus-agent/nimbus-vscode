// The connection status bar: connector health, polls that race, and the context keys.

import { describe, expect, test, vi } from "vitest";
import { window as vscodeWindow } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import {
  type Captured,
  cmd,
  deferred,
  flush,
  makeFixture,
  waitForConnect,
} from "./activation-fixture.js";
import { type ActivateDeps, type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("connecting paints the status bar with the connected text", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(f.statusItem.text).toMatch(/Nimbus:/);
  });

  test("a nimbus.* configuration change re-renders the status bar", async () => {
    const f = makeFixture({});
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const before = f.statusItem.text;
    f.statusItem.text = "(reset)";
    for (const h of f.configChangeHandlers) h({ affectsConfiguration: () => true });
    expect(f.statusItem.text).not.toBe("(reset)");
    expect(handle.fireConnectionState).toBeTypeOf("function");
    expect(typeof before).toBe("string");
  });

  test("degraded connectors reach the status bar text", async () => {
    const connectorListStatus = vi.fn(async () => [
      {
        serviceId: "slack",
        status: "error" as const,
        // Has synced before and holds indexed items: a connector that WAS
        // working and broke. One that never synced and indexed nothing was
        // never configured, and no longer counts as degraded — see
        // summarizeConnectorHealth.
        lastSyncAt: 1_700_000_000_000,
        nextSyncAt: null,
        intervalMs: 60000,
        itemCount: 42,
        lastError: "401",
        consecutiveFailures: 3,
        depth: "summary" as const,
        enabled: true,
      },
    ]);
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    expect(connectorListStatus).toHaveBeenCalled();
    expect(f.statusItem.text).toContain("1 degraded");
    expect(f.statusItem.tooltip).toContain("slack");
  });

  test("a connector-health poll failure renders as zero degraded, not a crash", async () => {
    const connectorListStatus = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    expect(() => activateWithDeps(f.ctx, f.deps)).not.toThrow();
    await waitForConnect();
    await flush();
    expect(connectorListStatus).toHaveBeenCalled();
    expect(f.statusItem.text).not.toContain("degraded");
  });

  test("a connector health change recollects the context panel, not just the Connectors view", async () => {
    // Captures the WebviewViewProvider real-context-view.ts hands to
    // vscode.window.registerWebviewViewProvider — real-context-view.ts talks
    // to the raw "vscode" module directly, not deps.window, so this is the
    // only seam that can resolve the view the way VS Code itself would.
    const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
    const posted: unknown[] = [];
    const fakeWebviewView = {
      visible: true,
      webview: {
        options: undefined as unknown,
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
        onDidReceiveMessage: (_h: (raw: unknown) => void) => ({ dispose: () => undefined }),
        postMessage: vi.fn(async (msg: unknown) => {
          posted.push(msg);
          return true;
        }),
      },
      onDidChangeVisibility: (_h: () => void) => ({ dispose: () => undefined }),
      onDidDispose: (_h: () => void) => ({ dispose: () => undefined }),
    };

    const connectorListStatus = vi.fn(async () => [
      {
        serviceId: "github",
        status: "error" as const,
        lastSyncAt: null,
        nextSyncAt: null,
        intervalMs: 60000,
        itemCount: 0,
        lastError: "401",
        consecutiveFailures: 3,
        depth: "summary" as const,
        enabled: true,
      },
    ]);
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);

    const call = registerSpy.mock.calls.find(([viewId]) => viewId === "nimbus.contextView");
    const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void };
    provider.resolveWebviewView(fakeWebviewView);
    expect(posted).toHaveLength(0); // resolving the view alone must not collect

    await waitForConnect();
    await flush();

    expect(connectorListStatus).toHaveBeenCalled();
    // The health-change branch called the recollect handle, which ran a real
    // collection and posted its render — proof the handle is wired, not just
    // that connectorsView.refresh() fired.
    expect(fakeWebviewView.webview.postMessage).toHaveBeenCalled();
    expect(posted.some((m) => (m as { type?: string }).type === "render")).toBe(true);
  });

  test("sets nimbus.connected=true once the Gateway connects", async () => {
    const f = makeFixture({}); // default openClient resolves → connected
    activateWithDeps(f.ctx, f.deps);
    await flush();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith(
      "setContext",
      "nimbus.connected",
      true,
    );
  });

  test("sets nimbus.connected=false when the Gateway is unreachable", async () => {
    const f = makeFixture({
      openClient: async () => {
        throw new Error("no gateway");
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await flush();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith(
      "setContext",
      "nimbus.connected",
      false,
    );
    expect(f.deps.commands.executeCommand).not.toHaveBeenCalledWith(
      "setContext",
      "nimbus.connected",
      true,
    );
  });

  test("fireConnectionState re-renders the status bar from an externally supplied state", async () => {
    const f = makeFixture({});
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireConnectionState({
      kind: "disconnected",
      socketPath: "/tmp/x.sock",
      reason: "manual",
    });
    expect(f.statusItem.text).toMatch(/Gateway not running/);
  });
});

describe("status-bar polls that race", () => {
  // The connector poll runs on every status-bar render; a nimbus.* settings
  // change is the simplest way to trigger one.
  const pollAgain = (f: Captured): void => {
    for (const h of f.configChangeHandlers) h({ affectsConfiguration: (s) => s === "nimbus" });
  };
  // Every value the extension has set `nimbus.connected` to, in order. It starts
  // with the replay of the initial idle state (false), then true on connect.
  const connectedFlags = (f: Captured & { deps: ActivateDeps }): unknown[] =>
    (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => c[0] === "setContext" && c[1] === "nimbus.connected")
      .map((c) => c[2]);

  test("an egress poll that FAILS after a newer poll succeeded neither logs nor tears down", async () => {
    // A transport-shaped error: honoured, it would mark the connection dead.
    const first = deferred<never>();
    let call = 0;
    const egressHead = vi.fn(async () => {
      call += 1;
      if (call === 1) return await first.promise;
      return { head: "freshhead00", count: 99 };
    });
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    call = 0;
    cmd(f, "nimbus.refreshEgress")(); // poll #1: pending
    await Promise.resolve();
    cmd(f, "nimbus.refreshEgress")(); // poll #2: supersedes #1
    await flush();
    let rejectFirst = (_e: Error): void => undefined;
    const late = new Promise<never>((_r, reject) => {
      rejectFirst = reject;
    });
    const flagsBefore = connectedFlags(f);
    first.resolve(late as never);
    rejectFirst(new Error("socket hang up"));
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("egressHead poll failed"))).toBe(false);
    // Still connected: the stale failure did not mark the transport dead.
    expect(flagsBefore.at(-1)).toBe(true);
    expect(connectedFlags(f)).toEqual(flagsBefore);
    expect(f.egressStatusItem.text).toContain("99");
  });

  test("a superseded connector poll's late answer does not repaint the status bar", async () => {
    const degraded = [
      {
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
      },
    ];
    const slow = deferred<typeof degraded>();
    let call = 0;
    const connectorListStatus = vi.fn(async () => {
      call += 1;
      return call === 2 ? await slow.promise : [];
    });
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    expect(call).toBe(1);
    pollAgain(f); // #2: pending, will answer "slack is degraded"
    pollAgain(f); // #3: answers healthy, first
    await flush();
    slow.resolve(degraded);
    await flush();
    expect(call).toBe(3);
    expect(f.statusItem.tooltip ?? "").not.toContain("slack");
    expect(f.statusItem.text).not.toContain("degraded");
  });

  test("a superseded connector poll's late FAILURE neither logs nor tears down", async () => {
    let failSlow = (_e: Error): void => undefined;
    const slow = new Promise<never>((_r, reject) => {
      failSlow = reject;
    });
    let call = 0;
    const connectorListStatus = vi.fn(async () => {
      call += 1;
      return call === 2 ? await slow : [];
    });
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    pollAgain(f);
    pollAgain(f);
    await flush();
    const flagsBefore = connectedFlags(f);
    failSlow(new Error("socket hang up"));
    await flush();
    expect(call).toBe(3);
    expect(f.outputAppendLines.some((l) => l.includes("connectorListStatus poll failed"))).toBe(
      false,
    );
    expect(flagsBefore.at(-1)).toBe(true);
    expect(connectedFlags(f)).toEqual(flagsBefore);
  });
});
