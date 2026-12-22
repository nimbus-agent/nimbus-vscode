/**
 * Commands over the Gateway's own stores: connectors, sessions and the audit log.
 * None reaches a model.
 */

import { activeFileIn } from "../audit/active-file.js";
import { createAuditCommands } from "../audit/commands.js";
import type { createSessionStore } from "../chat/session-store.js";
import { createConnectorCommands } from "../connectors/commands.js";
import { createSessionCommands } from "../sessions/commands.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { Openers } from "./openers.js";
import type { SidebarViews } from "./sidebar-views.js";
import type { StatusPolling } from "./status-polling.js";

export function registerStoreCommands(deps: {
  core: Core;
  status: StatusPolling;
  session: ChatSession;
  sessionStore: ReturnType<typeof createSessionStore>;
  views: SidebarViews;
  openers: Openers;
  workspaceRoot: () => string | undefined;
}): void {
  const { core, session, sessionStore, workspaceRoot } = deps;
  const { ctx, window, commands, log, connection, nimbus, register } = core;
  const { connectorOps, connectorsView } = deps.status;
  const { sessionsView, readSessions } = deps.views;
  const { openReadonlyJson, openUntitled } = deps.openers;
  const { openSession } = session;

  // Every connector RPC reaches no model (sync/config/auth/reindex control
  // plumbing, not agent invocation), so this surface sits outside the egress
  // gate exactly as the sidebar's other read-only views do.
  const connectorCommands = createConnectorCommands({
    window: window,
    ops: connectorOps,
    refresh: () => connectorsView.refresh(),
    log,
  });
  for (const [id, handler] of Object.entries(connectorCommands)) {
    ctx.subscriptions.push(commands.registerCommand(id, (node?: unknown) => void handler(node)));
  }
  ctx.subscriptions.push(
    commands.registerCommand("nimbus.refreshConnectors", () => connectorsView.refresh()),
  );

  // Session management (rename, pin, search, export, clear) reaches no model:
  // every RPC is the Gateway's own session store, so none of it is gated.
  const sessionCommands = createSessionCommands({
    window: window,
    client: () => nimbus(),
    currentSessionId: () => sessionStore.get(),
    isReplying: () => session.current()?.isStreaming() ?? false,
    resetConversation: session.resetConversation,
    openSession,
    openMarkdown: (fileName, content) => openUntitled({ fileName, content }),
    refresh: () => sessionsView.refresh(),
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
    log,
    now: () => Date.now(),
  });
  for (const [id, handler] of Object.entries(sessionCommands)) {
    // Returned, not voided, so a caller (and a test) can await the command.
    register(id, (node?: unknown) => handler(node));
  }

  // Approval history, tool calls and the audit verify read the Gateway's audit
  // store and reach no model, so none of them is gated. The file scope's path
  // match folds case where the file system does.
  const caseInsensitivePaths = process.platform === "win32" || process.platform === "darwin";
  const auditCommands = createAuditCommands({
    window: window,
    client: () => nimbus(),
    currentSessionId: () => sessionStore.get(),
    activeFile: () => {
      const editor = window.activeTextEditor;
      return editor === undefined
        ? undefined
        : activeFileIn(workspaceRoot(), editor.document, caseInsensitivePaths);
    },
    // Not loadSessions: that one logs and notes a transport failure itself,
    // and the audit command's own error mapping would report it a second time.
    listSessions: readSessions,
    openMarkdown: openReadonlyJson,
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
    log,
    now: () => Date.now(),
    caseInsensitivePaths,
  });
  for (const [id, handler] of Object.entries(auditCommands)) {
    register(id, (node?: unknown) => handler(node));
  }
}
