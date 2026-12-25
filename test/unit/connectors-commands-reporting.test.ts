// What a command reports, when it calls nothing, and waiting for consent.

import { describe, expect, test, vi } from "vitest";
import { harness, node } from "./helpers/connectors-commands-harness.js";

describe("reporting", () => {
  test("a failure is an error dialog, not an information one", async () => {
    const h = harness({
      ops: { pause: vi.fn(async () => ({ kind: "failed", message: "socket hang up" }) as const) },
    });
    await h.commands["nimbus.pauseConnector"]!(node());
    expect(h.window.showErrorMessage).toHaveBeenCalledWith("Pausing github failed: socket hang up");
    expect(h.window.showInformationMessage).not.toHaveBeenCalled();
    // A failure still refreshes: the row's state may have moved anyway.
    expect(h.refresh).toHaveBeenCalled();
  });

  test("the palette picker labels a connector that is not enabled as paused, not by its stale status", async () => {
    const h = harness({
      ops: {
        list: vi.fn(async () => [
          {
            serviceId: "github",
            status: "ok" as const,
            lastSyncAt: null,
            nextSyncAt: null,
            intervalMs: 60_000,
            itemCount: 1204,
            lastError: null,
            consecutiveFailures: 0,
            depth: "summary" as const,
            enabled: false,
          },
        ]),
      },
    });
    await h.commands["nimbus.pauseConnector"]!(undefined);
    const items = h.window.showQuickPick.mock.calls[0]?.[0] as Array<{ description: string }>;
    expect(items[0]?.description).toBe("paused · 1,204 items");
  });
});
describe("no target, no call", () => {
  // Every one of these is palette-visible, so each can be invoked with no row
  // and each then opens the picker. Dismissing it must abandon that command —
  // proceeding with an undefined target would build "Syncing undefined" at best.
  test.each([
    ["nimbus.syncConnector", "sync"],
    ["nimbus.fullResyncConnector", "fullSync"],
    ["nimbus.pauseConnector", "pause"],
    ["nimbus.resumeConnector", "resume"],
    ["nimbus.configureConnector", "setConfig"],
    ["nimbus.reindexConnector", "reindex"],
    ["nimbus.authenticateConnector", "auth"],
    ["nimbus.removeConnector", "remove"],
  ] as const)("%s calls nothing when the picker is dismissed", async (commandId, op) => {
    const h = harness({ window: { showQuickPick: vi.fn(async () => undefined) } });
    await h.commands[commandId]!(undefined);
    expect(h.ops[op]).not.toHaveBeenCalled();
  });

  // A row from another view, or one of our own non-connector rows: it IS an
  // object, so the typeof guard passes, but it carries no serviceId. Falling
  // through to the picker beats acting on a connector called "undefined".
  test("a row whose payload is not a connector falls through to the picker", async () => {
    const h = harness({ window: { showQuickPick: vi.fn(async () => undefined) } });
    await h.commands["nimbus.pauseConnector"]!({ label: "some row", payload: { name: "x" } });
    expect(h.window.showQuickPick).toHaveBeenCalled();
    expect(h.ops.pause).not.toHaveBeenCalled();
  });
});

describe("confirmations that are declined", () => {
  test("declining the full-depth re-index warning never reaches the consent wait", async () => {
    const h = harness({
      window: {
        showQuickPick: vi.fn(async () => ({ label: "full" })),
        showWarningMessage: vi.fn(async () => undefined),
      },
    });
    await h.commands["nimbus.reindexConnector"]!(node());
    expect(h.ops.reindex).not.toHaveBeenCalled();
    expect(h.window.withProgress).not.toHaveBeenCalled();
  });

  test("dismissing the connector-id prompt never asks for a command line", async () => {
    const h = harness({ window: { showInputBox: vi.fn(async () => undefined) } });
    await h.commands["nimbus.addMcpConnector"]!(undefined);
    expect(h.window.showInputBox).toHaveBeenCalledTimes(1);
    expect(h.ops.addMcp).not.toHaveBeenCalled();
  });
});

// --- Finding 1: consent that never arrives ---------------------------------
describe("waiting for consent", () => {
  test("cancelling stops the wait and says the request may still be open", async () => {
    const h = harness({
      // A consent call that never settles: exactly what Gateway 7.1.0 does when
      // the request is raised as `consent.request` and nothing in the editor is
      // listening for it.
      ops: { remove: vi.fn(() => new Promise<never>(() => {})) },
      window: {
        showWarningMessage: vi.fn(async (..._args: unknown[]) => "Remove"),
        withProgress: vi.fn(
          async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) =>
            await task(
              { report: () => {} },
              // Cancel as soon as the task registers its listener.
              {
                onCancellationRequested: (cb: () => void) => {
                  cb();
                  return { dispose: () => {} };
                },
              },
            ),
        ),
      },
    });
    await h.commands["nimbus.removeConnector"]!(node());
    const text = String(h.window.showInformationMessage.mock.calls[0]?.[0] ?? "");
    expect(text).toContain("stopped waiting");
    expect(text).toContain("still be open");
    // Never claims the removal was called off — the Gateway's request survives.
    expect(text).not.toContain("failed");
  });

  test("an unanswered gated call warns, and never blames the Gateway", async () => {
    const h = harness({
      ops: { addMcp: vi.fn(async () => ({ kind: "unreachable" }) as const) },
      window: { showInputBox: vi.fn(async (..._args: unknown[]) => "mcp_acme") },
    });
    await h.commands["nimbus.addMcpConnector"]!();
    const text = String(h.window.showWarningMessage.mock.calls[0]?.[0] ?? "");
    expect(text).toContain("Nimbus CLI");
    expect(h.window.showErrorMessage).not.toHaveBeenCalled();
  });

  test("a gated op that rejects outright is reported as a failure, not left waiting", async () => {
    const h = harness({
      ops: {
        remove: vi.fn(async () => {
          throw new Error("pipe closed");
        }),
      },
    });
    await h.commands["nimbus.removeConnector"]!(node());
    expect(h.window.showErrorMessage).toHaveBeenCalledTimes(1);
    expect(h.window.showErrorMessage).toHaveBeenCalledWith("Removing github failed: pipe closed");
    expect(h.window.showInformationMessage).not.toHaveBeenCalled();
    expect(h.refresh).toHaveBeenCalledTimes(1);
  });

  test("an answer arriving after the user stopped waiting is not reported a second time", async () => {
    let answer: (o: { kind: "applied" }) => void = () => undefined;
    const dispose = vi.fn();
    const h = harness({
      ops: {
        remove: vi.fn(
          () =>
            new Promise<{ kind: "applied" }>((resolve) => {
              answer = resolve;
            }),
        ),
      },
      window: {
        showWarningMessage: vi.fn(async (..._args: unknown[]) => "Remove"),
        withProgress: vi.fn(
          async (_o: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) =>
            await task(
              { report: () => {} },
              {
                onCancellationRequested: (cb: () => void) => {
                  cb();
                  return { dispose };
                },
              },
            ),
        ),
      },
    });
    await h.commands["nimbus.removeConnector"]!(node());
    // The owner approves elsewhere, after this editor gave up waiting.
    answer({ kind: "applied" });
    await new Promise((r) => setTimeout(r, 0));
    expect(h.window.showInformationMessage).toHaveBeenCalledTimes(1);
    expect(String(h.window.showInformationMessage.mock.calls[0]?.[0])).toContain("stopped waiting");
    expect(h.refresh).toHaveBeenCalledTimes(1);
    // The wait settled once; the late answer must not tear down its listener again.
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
