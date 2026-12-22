/**
 * The diagnostic lightbulb actions and their commands.
 */

import { DIAGNOSTIC_COMMANDS, diagnosticActionsFor } from "../diagnostics/actions.js";
import { createDiagnosticCommands } from "../diagnostics/commands.js";
import { buildDiagnosticContext } from "../diagnostics/context.js";
import { normalizeDiagnosticMessage } from "../diagnostics/normalize.js";
import { registerDiagnosticCodeActions } from "../diagnostics/real-provider.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateRawAgentInvoke, type ProgressRunner } from "../egress/gated-client.js";

import type { Core } from "./core.js";
import type { Openers } from "./openers.js";

export function registerDiagnostics(deps: {
  core: Core;
  egressGate: ReturnType<typeof createEgressGate>;
  runWithProgress: ProgressRunner;
  openers: Openers;
  /** Search, seeded with a diagnostic's words. */
  runSearch: (query: string, opts: { placeholder: string; emptyText: string }) => void;
}): void {
  const { core, egressGate, runWithProgress, runSearch } = deps;
  const { ctx, window, workspace, settings, log, nimbus, register } = core;
  const { openReadonlyJson, openDiff } = deps.openers;

  // Wired here rather than beside the other seams above because it is the one
  // surface that reuses runSearch, which is defined just above this point.
  const diagnosticCommands = createDiagnosticCommands({
    client: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : { agentInvoke: gateRawAgentInvoke(client, egressGate, "diagnostic", runWithProgress) };
    },
    window: window,
    agent: () => settings.askAgent(),
    openReadonly: openReadonlyJson,
    openDiff,
    // Every OPEN document, not the focused one: the user is free to move around
    // while a fix is being generated, and focus must not decide whether the
    // staleness check can run. The path stays here — it is never put in a
    // payload.
    textOfDocument: (path) =>
      workspace.textDocuments.find((doc) => doc.uri.fsPath === path)?.getText(),
    search: (query) =>
      runSearch(query, {
        placeholder: "Prior occurrences of this error",
        emptyText: "Nimbus: nothing in the local index matches this error.",
      }),
    log,
  });

  register(DIAGNOSTIC_COMMANDS.explain, (arg) => diagnosticCommands.explain(arg));
  register(DIAGNOSTIC_COMMANDS.fix, (arg) => diagnosticCommands.fix(arg));
  register(DIAGNOSTIC_COMMANDS.priorOccurrences, (arg) => diagnosticCommands.priorOccurrences(arg));

  ctx.subscriptions.push(
    registerDiagnosticCodeActions({
      offer: (diagnostics) =>
        diagnosticActionsFor({
          diagnostics,
          connected: nimbus() !== undefined,
          enabled: settings.showDiagnosticCodeActions(),
        }),
      buildArg: (document, diagnostic) => {
        const fullText = document.getText();
        return {
          context: buildDiagnosticContext({
            fullText,
            fileName: document.fileName,
            languageId: document.languageId,
            diagnostic,
          }),
          // `documentPath` is stamped by real-provider.ts, the one place
          // holding the real TextDocument — see the note there.
          fullText,
          query: normalizeDiagnosticMessage(diagnostic),
        };
      },
    }),
  );
}
