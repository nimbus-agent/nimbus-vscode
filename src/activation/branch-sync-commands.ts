/**
 * The commands that re-read what the sidebar shows: Refresh Services, Refresh
 * Branch, Sync Branch Now and Pre-review.
 */

import { runPreReview } from "../branch/prereview-commands.js";
import { safeExternalUrl } from "../branch/safety.js";
import { servicesToSync, syncNow } from "../branch/sync-now.js";
import { describeOutcome } from "../connectors/outcome.js";
import { isUnconfigured } from "../connectors/rows.js";
import type { createVersionGate } from "../gateway-version.js";
import { errMsg } from "../logging.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "../vscode-shim.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { Openers } from "./openers.js";
import type { ServiceCaches } from "./service-caches.js";
import type { StatusPolling } from "./status-polling.js";
import type { YourBranch } from "./your-branch.js";

// The Connectors view's wording and severity, so a sync reads the same
// wherever it was started.
function reportOutcomes(
  window: Core["window"],
  outcomes: Awaited<ReturnType<typeof syncNow>>["outcomes"],
): void {
  for (const { service, outcome } of outcomes) {
    if (outcome.kind === "applied") continue;
    const text = describeOutcome("Syncing", service, outcome);
    if (outcome.kind === "failed") void window.showErrorMessage(text);
    else if (outcome.kind === "unreachable") void window.showWarningMessage(text);
    else void window.showInformationMessage(text, {});
  }
}

export function registerBranchSyncCommands(deps: {
  core: Core;
  branch: YourBranch;
  caches: ServiceCaches;
  contextPanel: ContextSlot;
  connectorOps: StatusPolling["connectorOps"];
  openReadonlyJson: Openers["openReadonlyJson"];
  gitApi: ForgeLookup["gitApi"];
  versionGate: ReturnType<typeof createVersionGate>;
}): void {
  const { core, branch, caches, contextPanel, connectorOps, openReadonlyJson } = deps;
  const { window, commands, log, nimbus, register, settings } = core;
  const { watcher: branchWatcher, view: branchView } = branch;
  const { latch: unsupportedLatch, deployCheck: deployCheckCache } = caches;
  const dropServiceCaches = caches.drop;

  register("nimbus.refreshServices", () => {
    dropServiceCaches();
    branchView.refresh();
    contextPanel.recollect();
  });
  register("nimbus.refreshBranch", async () => {
    const current = branchWatcher.current();
    deployCheckCache.invalidate(current.kind === "ready" ? current.branch : undefined);
    await branchWatcher.tick();
    // A completed tick refreshes the view through onTick; this covers the one
    // that does not complete — a latched watcher returns without ticking.
    branchView.refresh();
  });

  // Never automatic: a sync is the user's call. connectorSync resolves when a
  // sync STARTS, so syncNow polls each connector's status until it settles
  // (bounded), and only then is the watcher asked to re-read the index.
  let branchSyncInFlight = false;
  // connectorListStatus returns every service the Gateway knows, so the
  // unconfigured ones are dropped — otherwise github_actions would always
  // look configured.
  const configuredServices = async (): Promise<string[]> => {
    try {
      return (await connectorOps.list()).filter((c) => !isUnconfigured(c)).map((c) => c.serviceId);
    } catch (e) {
      log.warn(`Your branch: connectorListStatus failed: ${errMsg(e)}`);
      return [];
    }
  };
  register("nimbus.branch.syncNow", async () => {
    if (branchSyncInFlight) {
      void window.showInformationMessage("Nimbus: Sync Branch Now is already running.", {});
      return;
    }
    branchSyncInFlight = true;
    try {
      const configured = await configuredServices();
      const current = branchWatcher.current();
      const services = servicesToSync(current, configured);
      if (services.length === 0) {
        const disconnected = current.kind === "idle" && current.reason.kind === "disconnected";
        void window.showInformationMessage(
          disconnected
            ? "Nimbus: not connected to the Gateway — nothing to sync."
            : "Nimbus: nothing to sync — Your branch has no forge repository for the current branch.",
          {},
        );
        return;
      }
      const result = await window.withProgress(
        { location: PROGRESS_LOCATION_NOTIFICATION, title: `Syncing ${services.join(", ")}…` },
        () =>
          syncNow({
            ops: connectorOps,
            services,
            now: () => Date.now(),
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          }),
      );
      reportOutcomes(window, result.outcomes);
      const after = branchWatcher.current();
      deployCheckCache.invalidate(after.kind === "ready" ? after.branch : undefined);
      await branchWatcher.tick();
      branchView.refresh();
      if (result.stillRunning.length > 0) {
        void window.showInformationMessage(
          `${result.stillRunning.join(", ")} still syncing — Your branch will update when it finishes`,
          {},
        );
      }
    } finally {
      branchSyncInFlight = false;
    }
  });

  // The tree item VS Code passes from the row's action is dropped: the target
  // is read from the watcher, never from a row.
  register("nimbus.preReview", () =>
    runPreReview({
      client: () => nimbus(),
      atLeast: deps.versionGate.atLeast,
      git: deps.gitApi,
      forgeHosts: () => settings.branchForgeHosts(),
      window,
      watcher: branchWatcher,
      latch: unsupportedLatch,
      withProgress: (title, body) =>
        Promise.resolve(
          window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, () => body()),
        ),
      open: openReadonlyJson,
      info: (m, ...items) => window.showInformationMessage(m, {}, ...items),
      error: (m, ...items) => window.showErrorMessage(m, {}, ...items),
      syncNow: async () => {
        await commands.executeCommand("nimbus.branch.syncNow");
      },
      now: () => Date.now(),
      safeUrl: safeExternalUrl,
    }),
  );
}
