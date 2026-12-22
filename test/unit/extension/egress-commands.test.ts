// Verify, prove and open on the egress ledger, and the badge and view that follow it.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import {
  cmd,
  deferred,
  flush,
  makeFixture,
  teardown,
  waitForConnect,
} from "./activation-fixture.js";
import {
  type ClientLike,
  connectsOnce,
  disconnectedClient,
  makeFakeClient,
} from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("verifyEgress reports an intact ledger", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({
        egressVerify: async () => ({ ok: true, verifiedRows: 12 }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.infoMessages.some((m) => /intact — 12 rows/.test(m))).toBe(true);
  });

  test("verifyEgress reports a broken chain with the row and reason", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({
        egressVerify: async () => ({ ok: false, verifiedRows: 3, brokenAt: 4, reason: "hash" }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.errorMessages.some((m) => /broke at row 4: hash/.test(m))).toBe(true);
  });

  test("verifyEgress warns when disconnected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.warnMessages.some((m) => /not connected/i.test(m))).toBe(true);
  });

  test("verifyEgress surfaces an error toast when the RPC rejects", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({
        egressVerify: async () => {
          throw new Error("ipc down");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.errorMessages.some((m) => /egress verify failed: ipc down/.test(m))).toBe(true);
  });

  test("proveEgressWindow surfaces an error toast when the RPC rejects", async () => {
    const f = makeFixture({
      quickPickAnswers: [{ label: "All time" }],
      openClient: makeFakeClient({
        egressProveWindow: async () => {
          throw new Error("prove boom");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.errorMessages.some((m) => /egress prove failed: prove boom/.test(m))).toBe(true);
    expect(f.saveJsonCalls).toHaveLength(0);
  });

  test("proveEgressWindow saves a proof and offers to open it", async () => {
    const savedUri = { fsPath: "/tmp/egress-proof.json" };
    const f = makeFixture({
      quickPickAnswers: [{ label: "Last hour" }],
      infoMessageClicks: ["Open File"],
      saveJsonResult: savedUri,
      openClient: makeFakeClient({
        egressProveWindow: async (params: unknown) => ({ params, rows: [], verify: { ok: true } }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.saveJsonCalls).toHaveLength(1);
    expect(f.saveJsonCalls[0]?.defaultName).toMatch(/^egress-proof-\d+\.html$/);
    expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(true);
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    expect(exec).toHaveBeenCalledWith(
      "vscode.open",
      expect.objectContaining({ scheme: "file", fsPath: savedUri.fsPath }),
    );
  });

  test("proveEgressWindow does nothing when the picked label is not one of the windows", async () => {
    const egressProveWindow = vi.fn(async () => ({ rows: [] }));
    const f = makeFixture({
      quickPickAnswers: [{ label: "Last fortnight" }],
      openClient: makeFakeClient({ egressProveWindow } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(egressProveWindow).not.toHaveBeenCalled();
    expect(f.saveJsonCalls).toHaveLength(0);
  });

  test("proveEgressWindow does nothing when the window picker is cancelled", async () => {
    let proveCalls = 0;
    const f = makeFixture({
      quickPickAnswers: [undefined],
      openClient: makeFakeClient({
        egressProveWindow: async () => {
          proveCalls += 1;
          return { rows: [] };
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(proveCalls).toBe(0);
    expect(f.saveJsonCalls).toHaveLength(0);
  });

  test("proveEgressWindow is silent when the save dialog is cancelled", async () => {
    const f = makeFixture({
      quickPickAnswers: [{ label: "All time" }],
      saveJsonResult: undefined,
      openClient: makeFakeClient({
        egressProveWindow: async () => ({ rows: [] }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.saveJsonCalls).toHaveLength(1);
    expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(false);
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    expect(exec).not.toHaveBeenCalledWith("vscode.open", expect.anything());
  });

  test("openEgressEntry opens the row detail as read-only JSON", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await cmd(
      f,
      "nimbus.openEgressEntry",
    )({
      id: 9,
      timestamp: 0,
      destination: "gmail",
      method: "send",
      resultStatus: "authorized",
      hitlStatus: "approved",
    });
    expect(f.openedDocs.some((d) => d.title === "egress-9.json")).toBe(true);
  });

  test("the default proof saver writes through the save dialog", async () => {
    const f = makeFixture({
      realProofSave: true,
      quickPickAnswers: [{ label: "Last 7 days" }],
      infoMessageClicks: [undefined],
      openClient: makeFakeClient({
        egressProveWindow: async () => ({ rows: [], verify: { ok: true } }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    // The stub's showSaveDialog returns a fsPath, so a success toast is shown.
    expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(true);
  });

  test("nimbus.refreshEgress re-polls the egress badge alongside the view refresh", async () => {
    const egressHead = vi.fn(async () => ({ head: "abc123def", count: 7 }));
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    egressHead.mockClear();
    cmd(f, "nimbus.refreshEgress")();
    await flush();
    expect(egressHead).toHaveBeenCalled();
  });

  test("a superseded egress poll's late result does not clobber a newer poll's render", async () => {
    // First poll stays pending until we resolve it manually; the second poll
    // (triggered before the first settles) resolves immediately. If the race
    // guard were missing, the first poll's stale count would win because it
    // resolves chronologically last.
    const first = deferred<{ head: string; count: number }>();
    let call = 0;
    const egressHead = vi.fn(async () => {
      call += 1;
      if (call === 1) return first.promise;
      return { head: "freshhead00", count: 99 };
    });
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    egressHead.mockClear();
    call = 0;

    cmd(f, "nimbus.refreshEgress")(); // poll #1: stays pending
    await Promise.resolve();
    cmd(f, "nimbus.refreshEgress")(); // poll #2: resolves immediately, supersedes #1
    await flush();

    first.resolve({ head: "stalehead00", count: 1 }); // #1's late result arrives last
    await flush();

    expect(egressHead).toHaveBeenCalledTimes(2);
    expect(f.egressStatusItem.text).toContain("99");
    expect(f.egressStatusItem.text).not.toContain("$(shield) 1 ");
  });

  test("the egress poll error path hides the badge without throwing", async () => {
    const egressHead = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    expect(() => activateWithDeps(f.ctx, f.deps)).not.toThrow();
    await waitForConnect();
    await flush();
    expect(egressHead).toHaveBeenCalled();
  });

  test("the egress badge falls back to disconnected if the client drops while state stays connected", async () => {
    // connection.dispose() clears the client but does not itself transition
    // the manager's reported state away from "connected" — a real race if a
    // poll is in flight when the extension deactivates. Capture the command
    // handler before tearing down (disposing removes it from the registry),
    // then dispose everything and invoke the captured handler directly.
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const refreshEgress = cmd(f, "nimbus.refreshEgress");
    const hideSpy = vi.fn();
    f.egressStatusItem.hide = hideSpy;
    for (const s of f.ctx.subscriptions) s.dispose();
    refreshEgress();
    await flush();
    expect(hideSpy).toHaveBeenCalled();
  });

  test("proveEgressWindow warns when disconnected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.warnMessages.some((m) => /not connected/i.test(m))).toBe(true);
  });
});

describe("live egress ledger", () => {
  type Appended = (ev: { headId: number; rowCount: number; ts: number }) => void;

  // A client that hands out its egress.appended handler and counts how many
  // subscriptions are still live, so a test can push events and see teardown.
  function egressFeedClient(
    egressHead: () => Promise<{ head: string; count: number }>,
    egressList: (params?: unknown) => Promise<{ rows: unknown[] }> = async () => ({ rows: [] }),
  ): {
    client: Partial<ClientLike>;
    push: Appended;
    disposed: () => number;
    subscribed: () => number;
  } {
    let handler: Appended = () => undefined;
    let subscribed = 0;
    let disposed = 0;
    return {
      push: (ev) => handler(ev),
      subscribed: () => subscribed,
      disposed: () => disposed,
      client: {
        egressHead,
        egressList,
        subscribeEgressAppended: (cb: Appended) => {
          handler = cb;
          subscribed += 1;
          return {
            dispose: () => {
              disposed += 1;
            },
          };
        },
      } as unknown as Partial<ClientLike>,
    };
  }

  test("a burst of appended events polls the badge once, after the debounce", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const feed = egressFeedClient(egressHead);
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    egressHead.mockClear();
    vi.useFakeTimers();
    try {
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await vi.advanceTimersByTimeAsync(200);
      feed.push({ headId: 5, rowCount: 5, ts: 2 });
      await vi.advanceTimersByTimeAsync(499);
      expect(egressHead).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(egressHead).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("the Egress view's append receives the newest headId of a burst", async () => {
    const ledgerRow = (id: number): Record<string, unknown> => ({
      id,
      timestamp: id * 1_000,
      destination: "gmail",
      method: `m${id}`,
      resultStatus: "authorized",
      hitlStatus: "approved",
    });
    // A full load reads 5,000-row windows; an append reads 200.
    const isAppend = (params?: unknown): boolean =>
      (params as { limit?: number } | undefined)?.limit === 200;
    const egressList = vi.fn(async (params?: unknown) =>
      isAppend(params) ? { rows: [ledgerRow(5)] } : { rows: [ledgerRow(3)] },
    );
    const appends = (): unknown[] => egressList.mock.calls.filter(([p]) => isAppend(p));
    const feed = egressFeedClient(async () => ({ head: "h", count: 1 }), egressList);
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    vi.useFakeTimers();
    try {
      const provider = f.treeProviders.get("nimbus.egressView");
      if (!provider) throw new Error("egress view not registered");
      await provider.getChildren(undefined);
      const fullLoadCalls = egressList.mock.calls.length;
      expect(appends()).toHaveLength(0);
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await vi.advanceTimersByTimeAsync(100);
      feed.push({ headId: 5, rowCount: 5, ts: 2 });
      await vi.advanceTimersByTimeAsync(500);
      expect(appends()).toEqual([[{ since: 0, limit: 200 }]]);
      // An append handed 4 would miss it in the read and invalidate the view,
      // so the next render would reload in full; handed 5, it merged.
      const rows = (await provider.getChildren(undefined)) as Array<{ label: string }>;
      expect(rows).toHaveLength(2);
      expect(egressList).toHaveBeenCalledTimes(fullLoadCalls + 1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("a reconnect disposes the old egress subscription before subscribing again", async () => {
    const feed = egressFeedClient(async () => ({ head: "h", count: 1 }));
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      expect(feed.subscribed()).toBe(1);
      expect(feed.disposed()).toBe(0);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      expect(feed.subscribed()).toBe(2);
      expect(feed.disposed()).toBe(1);
    } finally {
      teardown(f);
    }
  });

  // The disconnect case below holds even without the cancel, since the badge
  // poll itself returns early while disconnected. A reconnect is the case only
  // the cancel catches: the old burst would otherwise fire against the new
  // connection, after its own connect-time poll.
  test("a reconnect before the debounce fires cancels the old burst", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const feed = egressFeedClient(egressHead);
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    vi.useFakeTimers();
    try {
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await cmd(f, "nimbus.reconnect")();
      await vi.advanceTimersByTimeAsync(0);
      egressHead.mockClear(); // the reconnect's own connect-time poll
      await vi.advanceTimersByTimeAsync(600);
      expect(egressHead).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  // Vacuous for the cancel on its own (see above): it pins only that nothing
  // reads the badge while disconnected.
  test("no badge read while disconnected", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const feed = egressFeedClient(egressHead);
    const f = makeFixture({ openClient: connectsOnce(makeFakeClient(feed.client)) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    egressHead.mockClear();
    vi.useFakeTimers();
    try {
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await cmd(f, "nimbus.reconnect")(); // the re-dial fails: disconnected
      await vi.advanceTimersByTimeAsync(600);
      expect(egressHead).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });
});
