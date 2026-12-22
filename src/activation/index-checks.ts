/**
 * Pre-mortem, IaC drift and the index secret scan.
 */
import { realpath as nodeRealpath } from "node:fs/promises";

import { safeExternalUrl } from "../branch/safety.js";
import { runPremortem } from "../briefs/premortem-command.js";
import { openFileAt } from "../context/real-context-view.js";
import type { createEgressGate } from "../egress/gate.js";
import { gatePremortem, type ProgressRunner } from "../egress/gated-client.js";
import { type createVersionGate, FOLDER_SCAN_VERSION } from "../gateway-version.js";
import { showIacDrift } from "../iac/commands.js";
import { createSecretScan } from "../security/commands.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "../vscode-shim.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";
import type { Openers } from "./openers.js";
import type { ServiceCaches } from "./service-caches.js";

export function registerIndexChecks(deps: {
  core: Core;
  caches: ServiceCaches;
  contextPanel: ContextSlot;
  egressGate: ReturnType<typeof createEgressGate>;
  runWithProgress: ProgressRunner;
  versionGate: ReturnType<typeof createVersionGate>;
  openReadonlyJson: Openers["openReadonlyJson"];
}): void {
  const { core, caches, contextPanel, egressGate, runWithProgress, versionGate, openReadonlyJson } =
    deps;
  const { ctx, window, workspace, log, nimbus, register, openExternalUrl } = core;
  const { latch: unsupportedLatch, iacDrift: iacDriftCache } = caches;

  register("nimbus.premortem", () =>
    runPremortem({
      gated: gatePremortem(() => nimbus(), egressGate, runWithProgress),
      connected: () => nimbus() !== undefined,
      latch: unsupportedLatch,
      input: (opts) => window.showInputBox(opts),
      memento: ctx.workspaceState,
      open: openReadonlyJson,
      error: (m, ...items) => window.showErrorMessage(m, {}, ...items),
      now: () => Date.now(),
      log: (m) => log.debug(m),
    }),
  );

  register("nimbus.showIacDrift", () =>
    showIacDrift({
      cache: iacDriftCache,
      open: openReadonlyJson,
      error: (m, ...items) => window.showErrorMessage(m, {}, ...items),
      recollect: () => contextPanel.recollect(),
      now: () => Date.now(),
    }),
  );

  // The index secret scan: ungated (no model, nothing leaves the machine), one
  // per window, the last result held in memory only. The log gets counts only.
  const secretScan = createSecretScan({
    client: () => nimbus(),
    latch: unsupportedLatch,
    scansInBackground: (client) => versionGate.atLeast(client, FOLDER_SCAN_VERSION),
    modal: (message, detail, ...items) =>
      window.showWarningMessage(message, { modal: true, detail }, ...items),
    pick: (items, opts) => window.showQuickPick(items, opts),
    withProgress: (title, body) =>
      Promise.resolve(
        window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, (progress) =>
          body((message) => progress.report({ message })),
        ),
      ),
    withCancellableProgress: (title, body) =>
      Promise.resolve(
        window.withProgress(
          { location: PROGRESS_LOCATION_NOTIFICATION, title, cancellable: true },
          (progress, token) => body(token, (message) => progress.report({ message })),
        ),
      ),
    open: openReadonlyJson,
    info: (m, ...items) => window.showInformationMessage(m, {}, ...items),
    error: (m, ...items) => window.showErrorMessage(m, {}, ...items),
    openFileAt: (path, line) => openFileAt(path, line),
    openExternal: openExternalUrl,
    folders: () =>
      (workspace.workspaceFolders ?? [])
        // A virtual folder has no path on this machine to scan or open.
        .filter((f) => (f.uri.scheme ?? "file") === "file")
        .map((f) => f.uri.fsPath),
    realpath: async (p) => {
      try {
        return await nodeRealpath(p);
      } catch {
        return undefined;
      }
    },
    safeUrl: safeExternalUrl,
    now: () => Date.now(),
    log: (m) => log.debug(m),
    macrotask: () => new Promise((resolve) => setTimeout(resolve, 0)),
    timer: (ms) => {
      let handle: ReturnType<typeof setTimeout> | undefined;
      const elapsed = new Promise<void>((resolve) => {
        handle = setTimeout(resolve, ms);
      });
      return { elapsed, dispose: () => clearTimeout(handle) };
    },
  });
  register("nimbus.scanSecrets", () => secretScan.scan());
  register("nimbus.goToSecretFinding", () => secretScan.goTo());
}
