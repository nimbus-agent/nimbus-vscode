// Running and dry-running a workflow from the palette and from a tree row.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import {
  type ClientLike,
  connectsOnce,
  disconnectedClient,
  makeFakeClient,
} from "./fake-gateway-client.js";

describe("workflow run wiring", () => {
  const WF_ROW = {
    id: "wf-1",
    name: "nightly-sync",
    description: "Sync everything overnight",
    steps_json: JSON.stringify([{ label: "collect", run: "gather" }]),
    created_at: 1,
    updated_at: 2,
  };

  const RUN_RESULT = {
    runId: "run-1",
    status: "done",
    dryRun: false,
    stepResults: [{ label: "collect", status: "done", output: "ok" }],
  };

  // The fixture's showQuickPick returns a canned answer rather than echoing an
  // item, so the answer must carry the `row` the command reads back off it.
  function pickWorkflow(): Array<{ label: string }> {
    return [{ label: "nightly-sync", row: WF_ROW }] as unknown as Array<{ label: string }>;
  }

  function runHandle(): Record<string, unknown> {
    return {
      streamId: "sid-1",
      result: Promise.resolve(RUN_RESULT),
      cancel: async () => ({ cancelled: true }),
      [Symbol.asyncIterator]: () => {
        let sent = false;
        return {
          next: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            return { value: { type: "done", result: RUN_RESULT }, done: false };
          },
        };
      },
    };
  }

  test("nimbus.runWorkflow lists workflows and streams the chosen one", async () => {
    const workflowList = vi.fn(async () => ({ workflows: [WF_ROW] }));
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      // Approve the pre-flight — the run is a gated, prompting surface.
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList,
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();
    expect(workflowList).toHaveBeenCalled();
    expect(workflowRunStream).toHaveBeenCalledWith(
      expect.objectContaining({ name: "nightly-sync", dryRun: false }),
    );
    expect(f.openedDocs[0]?.title).toContain("run-1");
  });

  // Regression: activate() bridges vscode.window to WindowApi with an `unknown`
  // cast, so nothing but the seam's own types stands between the run surface and
  // the wrong argument. Real withProgress calls `task(progress, token)`;
  // runWithCancellableProgress must forward the SECOND. It forwarded the first
  // for four releases — every run died on
  // "o.onCancellationRequested is not a function", so no report, no outcome, and
  // a Cancel button that sent nothing. This pins the WIRING, not the seam: the
  // suite was green (1119 tests) throughout.
  test("a cancellable run hands its body the token, not the progress reporter", async () => {
    const cancelSubscribers: Array<() => void> = [];
    const handleCancel = vi.fn(async () => ({ cancelled: true }));
    const workflowRunStream = vi.fn(() => ({
      streamId: "sid-1",
      result: Promise.resolve({ ...RUN_RESULT, status: "cancelled" }),
      cancel: handleCancel,
      [Symbol.asyncIterator]: () => {
        let sent = false;
        return {
          next: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            // Mid-run, the user hits Cancel on the progress notification.
            for (const cb of cancelSubscribers) cb();
            return { value: { type: "chunk", text: "collect: ok" }, done: false };
          },
        };
      },
    }));
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      cancelSubscribers,
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();

    // The body subscribed on the object that HAS onCancellationRequested — the
    // token. Handed the progress reporter instead, the run throws before this.
    expect(cancelSubscribers).toHaveLength(1);
    // And the subscription is live: firing it reaches workflow.cancel.
    expect(handleCancel).toHaveBeenCalled();
    expect(f.errorMessages).toEqual([]);
    // The run still settles: report tab and outcome, not a dead notification.
    expect(f.openedDocs[0]?.title).toContain("run-1");
  });

  test("nimbus.dryRunWorkflow asks the Gateway for a dry run", async () => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.dryRunWorkflow")();
    expect(workflowRunStream).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
  });

  test("a run invoked from a tree row uses that row's workflow, skipping the picker", async () => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      // Deliberately empty: if the picker were consulted this would run nothing.
      quickPickAnswers: [],
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload: { workflowName: "nightly-sync" } });
    expect(workflowRunStream).toHaveBeenCalledWith(
      expect.objectContaining({ name: "nightly-sync" }),
    );
  });

  test("a tree argument with no usable payload falls back to the picker", async () => {
    // VS Code hands the node itself; a malformed or foreign one must not be
    // trusted into a run.
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload: { workflowName: 42 } });
    expect(workflowRunStream).toHaveBeenCalled();
    expect(
      (f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(0);
  });

  test("declining the pre-flight starts no run", async () => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      // Dismissed — the gate fails closed.
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();
    expect(workflowRunStream).not.toHaveBeenCalled();
    expect(f.openedDocs).toEqual([]);
    expect(f.errorMessages).toEqual([]);
  });

  test("running while disconnected reports it instead of throwing", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();
    expect(f.errorMessages.join(" ")).toMatch(/not connected/i);
  });

  test.each([
    ["a string", "nightly-sync"],
    ["null", null],
  ])("a tree argument whose payload is %s falls back to the picker", async (_label, payload) => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload });
    expect(f.deps.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(workflowRunStream).toHaveBeenCalledWith(
      expect.objectContaining({ name: "nightly-sync" }),
    );
  });

  test("a Gateway that drops between listing and running reports the run as not connected", async () => {
    // The listing succeeded on a live client; by the time the run is started
    // the connection has gone. The run must refuse rather than reach for a
    // client that no longer exists.
    let f: ReturnType<typeof makeFixture> | undefined;
    const workflowRunStream = vi.fn(() => runHandle());
    const workflowList = vi.fn(async () => {
      // Drops the live client synchronously; the re-dial then fails.
      if (f !== undefined) void cmd(f, "nimbus.reconnect")();
      return { workflows: [WF_ROW] };
    });
    f = makeFixture({
      openClient: connectsOnce(
        makeFakeClient({ workflowList, workflowRunStream } as unknown as Partial<ClientLike>),
      ),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload: { workflowName: "nightly-sync" } });
    expect(workflowList).toHaveBeenCalledTimes(1);
    expect(workflowRunStream).not.toHaveBeenCalled();
    expect(f.errorMessages).toContain(
      "Nimbus: workflow nightly-sync failed — Nimbus: not connected to the Gateway.",
    );
    teardown(f);
  });
});
