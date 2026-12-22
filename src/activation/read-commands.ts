/**
 * Commands that read the Gateway's local database and show the result: standing
 * approvals, schedules, memory, repeated questions, extensions, SQL and Compare
 * Agents (the one here that reaches a model, through the gate).
 */

import type { CommandUi } from "../command-ui.js";
import { createCompareCommands } from "../compare/commands.js";
import type { createEgressGate } from "../egress/gate.js";
import { cancellableRunnerFrom, gateRawFanOut } from "../egress/gated-client.js";
import { createExtensionsCommands } from "../extensions/commands.js";
import { createMemoryCommands } from "../memory/commands.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";
import type { createWorkflowsView } from "../sidebar/workflows-view.js";
import { createIndexSqlCommands } from "../sql/commands.js";
import { createStandingCommands } from "../standing/commands.js";
import { createTribalCommands } from "../tribal/commands.js";
import type { CancellationTokenLike } from "../vscode-shim.js";
import { createScheduleCommands } from "../workflows/schedule-commands.js";

import type { Core } from "./core.js";
import type { Openers } from "./openers.js";

export function registerReadCommands(deps: {
  core: Core;
  commandUi: CommandUi;
  latch: ReturnType<typeof createUnsupportedLatch>;
  workflowsView: ReturnType<typeof createWorkflowsView>;
  egressGate: ReturnType<typeof createEgressGate>;
  runWithCancellableProgress: <R>(
    title: string,
    body: (token: CancellationTokenLike) => Promise<R>,
  ) => Promise<R>;
  openDiff: Openers["openDiff"];
}): void {
  const { core, commandUi, latch: unsupportedLatch, workflowsView, egressGate } = deps;
  const { window, workspace, commands, settings, connection, nimbus, register, connectedClient } =
    core;
  const { runWithCancellableProgress, openDiff } = deps;

  // Standing approvals: the four reads only, no model, so outside the gate.
  const standingCommands = createStandingCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    resolve: (key) => workflowsView.resolveStandingRule(key),
    refreshView: () => workflowsView.refresh(),
  });
  register("nimbus.showStandingApprovals", () => standingCommands.showAll());
  register("nimbus.showStandingApproval", (arg) => standingCommands.showOne(arg));
  // Workflow schedules: one read, no model, so outside the gate. Unscheduling
  // and resuming a blocked run stay at the terminal.
  const scheduleCommands = createScheduleCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showWorkflowSchedules", () => scheduleCommands.show());
  const memoryCommands = createMemoryCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showMemory", () => memoryCommands.show());
  const tribalCommands = createTribalCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showTribal", () => tribalCommands.show());
  const extensionsCommands = createExtensionsCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.searchExtensions", () => extensionsCommands.search());
  register("nimbus.showExtensionRegistries", () => extensionsCommands.showRegistries());
  const indexSqlCommands = createIndexSqlCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    editorSql: () => {
      const editor = window.activeTextEditor;
      if (editor === undefined) return undefined;
      const selectionText = editor.selection.isEmpty
        ? ""
        : editor.document.getText(editor.selection);
      return {
        languageId: editor.document.languageId,
        selectionText,
        text: editor.document.getText(),
      };
    },
    isTrusted: () => workspace.isTrusted,
  });
  register("nimbus.runIndexSql", () => indexSqlCommands.run());
  const compareCommands = createCompareCommands({
    ...commandUi,
    connected: () => connection.current().kind === "connected",
    agents: () => settings.agents(),
    selection: () => {
      const editor = window.activeTextEditor;
      if (editor === undefined || editor.selection.isEmpty) return undefined;
      return editor.document.getText(editor.selection);
    },
    pickMany: async (items, placeHolder) => {
      const picked = await window.showQuickPick(items, { placeHolder, canPickMany: true });
      return picked === undefined ? undefined : [...picked];
    },
    fanOut: gateRawFanOut(
      () => nimbus(),
      egressGate,
      cancellableRunnerFrom(runWithCancellableProgress),
      () => Date.now(),
    ),
    openSettings: () => {
      void commands.executeCommand("workbench.action.openSettings", "nimbus.agents");
    },
    openDiff: (title, left, right) => openDiff({ title, left, right, fileName: "answer.md" }),
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
  });
  register("nimbus.compareAgents", () => compareCommands.compare());
}
