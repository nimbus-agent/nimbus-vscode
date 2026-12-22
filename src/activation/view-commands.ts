/**
 * The status-bar quick menu, the sidebar's refresh and filter commands, and what
 * clicking a row opens.
 */

import { errMsg } from "../logging.js";
import { formatAuditDetail } from "../sidebar/audit.js";
import { formatEgressDetail } from "../sidebar/egress.js";
import { buildAskPrompt, parseIndexRow } from "../sidebar/index.js";
import { nodePayload } from "../sidebar/parse-helpers.js";
import { createQuickActions } from "../sidebar/quick-actions.js";
import type { ChatAttachments } from "./chat-attachments.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { Openers } from "./openers.js";
import type { SidebarViews } from "./sidebar-views.js";

export function createStatusQuickActions(core: Core) {
  const { window, commands, settings } = core;

  const quickActions = createQuickActions({
    window: window,
    commands: commands,
    codeLensEnabled: settings.codeLensEnabled,
    approvalsNotify: settings.approvalsNotify,
  });

  return quickActions;
}

export function registerViewCommands(deps: {
  core: Core;
  out: { show(preserveFocus?: boolean): void };
  quickActions: ReturnType<typeof createQuickActions>;
  views: SidebarViews;
  chooseFilter: (
    value: string,
    seen: { services: string[]; types: string[] },
    opts: { noun: "index" },
  ) => Promise<string>;
}): void {
  const { core, out, quickActions, chooseFilter } = deps;
  const { window, commands, log, nimbus, register } = core;
  const { auditView, refreshEgress, sessionsView, indexView } = deps.views;

  register("nimbus.openLogs", () => {
    out.show(true);
  });

  register("nimbus.openWalkthrough", async () => {
    await commands.executeCommand(
      "workbench.action.openWalkthrough",
      "nimbus-agent.nimbus-vscode#nimbusGettingStarted",
    );
  });

  register("nimbus.quickActions", async () => {
    await quickActions.show();
  });

  register("nimbus.refreshAudit", () => {
    auditView.refresh();
  });

  register("nimbus.refreshEgress", () => {
    refreshEgress();
  });

  register("nimbus.refreshSessions", () => {
    sessionsView.refresh();
  });

  register("nimbus.refreshIndex", () => {
    indexView.refresh();
  });

  // The facet picker Search uses, worded for the index. An unchanged filter
  // (Esc anywhere included) is a no-op in the view, so the loaded pages stay.
  register("nimbus.filterIndex", async () => {
    if (nimbus() === undefined) {
      void window.showErrorMessage("Nimbus: not connected to Gateway.");
      return;
    }
    const current = indexView.filter();
    const next = await chooseFilter(current, indexView.seen(), { noun: "index" }).catch(
      (e: unknown) => {
        log.warn(`index filter failed: ${errMsg(e)}`);
        return current;
      },
    );
    indexView.setFilter(next);
  });

  register("nimbus.clearIndexFilter", () => {
    indexView.setFilter("");
  });

  register("nimbus.indexLoadMore", async () => {
    await indexView.loadMore();
  });
}

export function registerRowCommands(deps: {
  core: Core;
  session: ChatSession;
  attachments: ChatAttachments;
  openers: Openers;
}): void {
  const { window, register } = deps.core;
  const { ensure: ensureChatController, openSession } = deps.session;
  const { primeAttachments } = deps.attachments;
  const { openSource, openReadonlyJson } = deps.openers;

  register("nimbus.openIndexItem", async (...args) => {
    // Primary-click command: args[0] is the IndexItem we put in the row's
    // command.arguments. Re-validate it defensively through parseIndexRow.
    const item = parseIndexRow(args[0]);
    if (item?.url === undefined) return;
    try {
      await openSource(item);
    } catch (e) {
      void window.showWarningMessage(`Couldn't open ${item.name}: ${errMsg(e)}`);
    }
  });

  register("nimbus.askAboutIndexItem", async (...args) => {
    // A view/item/context command receives the tree NODE element (a SidebarItem),
    // NOT the row's command.arguments. The IndexItem rides along on node.payload
    // (see itemToRow). openIndexItem differs: it's the row's primary command, so
    // it gets command.arguments[0] (the IndexItem) directly.
    const item = parseIndexRow(nodePayload(args[0]));
    if (item === undefined) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    await primeAttachments(ctl);
    await ctl.start(buildAskPrompt(item));
  });

  register("nimbus.openSession", async (...args) => {
    const sessionId = typeof args[0] === "string" ? args[0] : "";
    if (sessionId.length === 0) return;
    await openSession(sessionId);
  });

  register("nimbus.openAuditEntry", async (...args) => {
    const detail = formatAuditDetail(args[0]);
    if (detail === undefined) return;
    await openReadonlyJson(detail.title, detail.content);
  });

  register("nimbus.openEgressEntry", async (...args) => {
    const detail = formatEgressDetail(args[0]);
    if (detail === undefined) return;
    await openReadonlyJson(detail.title, detail.content);
  });
}
