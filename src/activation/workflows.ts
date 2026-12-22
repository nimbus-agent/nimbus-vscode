/**
 * Running, dry-running and authoring saved workflows.
 */

import type { CommandUi } from "../command-ui.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateRawWorkflowRun } from "../egress/gated-client.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";
import type { CancellationTokenLike } from "../vscode-shim.js";
import { createWorkflowAuthoringCommands } from "../workflows/authoring-commands.js";
import { createWorkflowCommands, type WorkflowRunTarget } from "../workflows/commands.js";

import type { Core } from "./core.js";
import type { Openers } from "./openers.js";

// A view/item/context command receives the tree NODE, not command.arguments,
// and its payload is untyped by design (SidebarItem is generic across views).
// Coerced defensively here: anything else means the command was invoked from
// the palette, so the run surface falls back to its own picker.
function workflowTargetFrom(arg: unknown): WorkflowRunTarget | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const payload = (arg as { payload?: unknown }).payload;
  if (typeof payload !== "object" || payload === null) return undefined;
  const name = (payload as { workflowName?: unknown }).workflowName;
  return typeof name === "string" && name.length > 0 ? { workflowName: name } : undefined;
}

export function createWorkflowRuns(deps: {
  core: Core;
  egressGate: ReturnType<typeof createEgressGate>;
  openReadonlyJson: Openers["openReadonlyJson"];
  runWithCancellableProgress: <R>(
    title: string,
    body: (token: CancellationTokenLike) => Promise<R>,
  ) => Promise<R>;
}) {
  const { core, egressGate, openReadonlyJson, runWithCancellableProgress } = deps;
  const { ctx, window, log, nimbus } = core;

  // A workflow run is agent-bound — the Gateway expands saved steps into model
  // prompts — so it goes through the same choke point as every other send. The
  // gate is awaited BEFORE the stream starts: a run that has begun has already
  // reached the model, and cancelling it only takes effect at the next step
  // boundary. workflowList / workflowCancel are not gated (read-only, and
  // stopping egress respectively).
  const workflowOutput = window.createOutputChannel("Nimbus Workflow Runs");
  ctx.subscriptions.push(workflowOutput);
  const workflowCommands = createWorkflowCommands({
    listWorkflows: async () => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      const { workflows } = await client.workflowList();
      return workflows;
    },
    runWorkflow: async (params, manifest, meta) => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      return gateRawWorkflowRun(client, egressGate)(params, manifest, meta);
    },
    output: workflowOutput,
    openReadonly: openReadonlyJson,
    withCancellableProgress: runWithCancellableProgress,
    window: window,
    log,
  });

  return workflowCommands;
}

export function registerWorkflowCommands(deps: {
  core: Core;
  runs: ReturnType<typeof createWorkflowRuns>;
  view: { refresh(): void };
  commandUi: CommandUi;
  latch: ReturnType<typeof createUnsupportedLatch>;
  openUntitled: Openers["openUntitled"];
}): void {
  const { core, commandUi, latch: unsupportedLatch, openUntitled } = deps;
  const { window, workspace, register, connectedClient } = core;
  const workflowCommands = deps.runs;
  const workflowsView = deps.view;

  register("nimbus.refreshWorkflows", () => {
    workflowsView.refresh();
  });

  // args[0] is the SidebarItem VS Code passes for a view/item/context command;
  // its payload carries the workflow name. Absent (palette invocation), the
  // command falls back to its own picker.
  register("nimbus.runWorkflow", async (...args) => {
    await workflowCommands.run(workflowTargetFrom(args[0]));
    workflowsView.refresh();
  });

  register("nimbus.dryRunWorkflow", async (...args) => {
    await workflowCommands.dryRun(workflowTargetFrom(args[0]));
    workflowsView.refresh();
  });

  const workflowAuthoring = createWorkflowAuthoringCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    activeDocument: () => {
      const doc = window.activeTextEditor?.document;
      return doc === undefined ? undefined : { text: doc.getText(), scheme: doc.uri.scheme };
    },
    isTrusted: () => workspace.isTrusted,
    openUntitled: (fileName, content) => openUntitled({ fileName, content }),
    confirm: async (message, detail, button) =>
      (await window.showWarningMessage(message, { modal: true, detail }, button)) === button,
    refreshView: () => workflowsView.refresh(),
  });
  register("nimbus.openWorkflowAsJson", (...args) =>
    workflowAuthoring.open(workflowTargetFrom(args[0])),
  );
  register("nimbus.saveWorkflowFromEditor", () => workflowAuthoring.save());
  register("nimbus.deleteWorkflow", (...args) =>
    workflowAuthoring.remove(workflowTargetFrom(args[0])),
  );
}
