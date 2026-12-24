/**
 * The read-only approvals queue: the status-bar item and notices, then the two
 * commands. Approving and declining stay at the terminal.
 */

import { createApprovalsCommands } from "../approvals/commands.js";
import { createApprovalsController } from "../approvals/controller.js";
import type { ApprovalsNotice } from "../approvals/notify.js";
import { createNotifyTracker } from "../approvals/notify.js";
import { createApprovalsQueueCache } from "../approvals/queue-cache.js";
import { toggleNimbusBooleanSetting } from "../codelens/real-code-lens.js";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { ServiceCaches } from "./service-caches.js";

export function createApprovals(core: Core, caches: ServiceCaches) {
  const { ctx, window, settings, log, connection, connectedClient } = core;
  const { latch: unsupportedLatch } = caches;

  // The approvals queue: approvals.list reads the Gateway's queue of writes
  // outside agents proposed, and reaches no model, so it sits outside the
  // egress gate. Read on connect, on focus, on approvals.changed and as a
  // proposal lapses, with a poll behind them; approving stays
  // at the terminal. Notices go to the commands, built further down.
  let announceApproval: (n: ApprovalsNotice) => void = () => {};
  const approvalsCache = createApprovalsQueueCache({
    client: connectedClient,
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  const approvals = createApprovalsController({
    item: window.createStatusBarItem(2, 96),
    cache: approvalsCache,
    tracker: createNotifyTracker(),
    showItem: () => settings.approvalsShowStatusBarItem(),
    notify: () => settings.approvalsNotify(),
    isConnected: () => connection.current().kind === "connected",
    now: () => Date.now(),
    every: (ms, fn) => {
      const handle = setInterval(fn, ms);
      return { dispose: () => clearInterval(handle) };
    },
    after: (ms, fn) => {
      const handle = setTimeout(fn, ms);
      return { dispose: () => clearTimeout(handle) };
    },
    announce: (n) => announceApproval(n),
  });
  ctx.subscriptions.push({ dispose: () => approvals.dispose() });

  return {
    controller: approvals,
    /** Where a new proposal's notice goes; dropped until this is called. */
    announceWith: (handler: (n: ApprovalsNotice) => void): void => {
      announceApproval = handler;
    },
  };
}

export type Approvals = ReturnType<typeof createApprovals>;

export function registerApprovalCommands(deps: {
  core: Core;
  approvals: Approvals;
  caches: ServiceCaches;
  commandUi: CommandUi;
  writeClipboard: NonNullable<ActivateDeps["writeClipboard"]>;
  openTerminalTyped: (cmd: string) => void;
}): void {
  const { core, commandUi, writeClipboard, openTerminalTyped } = deps;
  const { window, workspace, log, register, connectedClient } = core;
  const approvals = deps.approvals.controller;

  const approvalsCommands = createApprovalsCommands({
    ...commandUi,
    readNow: (opts) => approvals.readNow(opts),
    client: connectedClient,
    writeClipboard,
    openTerminalWithCommand: openTerminalTyped,
    isTrusted: () => workspace.isTrusted,
  });
  deps.approvals.announceWith((n) => {
    approvalsCommands
      .onNotice(n)
      .catch((e: unknown) => log.warn(`approvals notice failed: ${errMsg(e)}`));
  });
  register("nimbus.showApprovals", () => approvalsCommands.showApprovals());
  register("nimbus.toggleApprovalNotifications", async () => {
    // The setting changes nothing a person can see until the next proposal, so say it.
    const on = await toggleNimbusBooleanSetting("approvals.notify");
    void window.showInformationMessage(
      on ? "Nimbus: approval notifications are on." : "Nimbus: approval notifications are off.",
      {},
    );
  });
}
