/**
 * The egress preview's two commands, New Conversation, the agent rows, and starting
 * and reconnecting the Gateway.
 */

import type { AutoStarter } from "../connection/auto-start.js";
import type { createEgressGate } from "../egress/gate.js";
import { renderFullEgress } from "../egress/preflight.js";
import type { createPreflightSkipStore } from "../egress/skip-store.js";
import { parseAgents } from "../sidebar/agents.js";
import type { ChatAttachments } from "./chat-attachments.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { Openers } from "./openers.js";

const INSTALL_GUIDE = "Install Guide";
const INSTALL_GUIDE_URL = "https://nimbus-agent.dev/user-guide/install/";

/** Node's wording for a command that is not on the PATH: `spawn nimbus ENOENT`. */
function isCommandNotFound(message: string): boolean {
  return message.includes("ENOENT");
}

export function registerConnectionCommands(deps: {
  core: Core;
  session: ChatSession;
  attachments: ChatAttachments;
  egressGate: ReturnType<typeof createEgressGate>;
  preflightSkips: ReturnType<typeof createPreflightSkipStore>;
  agentsView: { refresh(): void };
  autoStart: AutoStarter;
  openReadonlyJson: Openers["openReadonlyJson"];
}): void {
  const { core, egressGate, preflightSkips, agentsView, autoStart, openReadonlyJson } = deps;
  const { window, connection, register, openExternalUrl } = core;

  /** Says how an explicit start or reconnect ended; the status bar alone is easy to miss. */
  const reportConnection = (connected: string): void => {
    const now = connection.current();
    if (now.kind === "connected") {
      void window.showInformationMessage(connected, {});
    } else if (now.kind === "permission-denied") {
      void window.showWarningMessage(
        `Nimbus: the Gateway socket at ${now.socketPath} refused this user.`,
      );
    } else {
      void window.showWarningMessage(
        'Nimbus: could not connect to the Gateway. Is it running? Try "Nimbus: Start Gateway".',
      );
    }
  };
  const { panels: chatPanelFactory, ensure: ensureChatController, resetChat } = deps.session;
  const { attachEntry } = deps.attachments;

  // The before-the-fact view's counterpart to the egress ledger: what the LAST
  // send actually carried. In-memory only — the signed ledger is the durable
  // record, and this must not become a second one.
  register("nimbus.showLastOutbound", async () => {
    const payload = egressGate.lastPayload();
    if (payload === undefined) {
      void window.showInformationMessage(
        "Nimbus: nothing has been sent to the agent in this window yet.",
        {},
      );
      return;
    }
    await openReadonlyJson("Nimbus outbound.md", renderFullEgress(payload), "source");
  });

  // The way back from an over-eager "Always send …".
  register("nimbus.resetPreflightPrompts", async () => {
    await preflightSkips.clearAll();
    void window.showInformationMessage(
      "Nimbus: the send preview will be shown again in this workspace.",
      {},
    );
  });

  register("nimbus.newConversation", async () => {
    // ensureChatController() first, so New Conversation still opens the panel
    // (or says it is not connected) before resetting it.
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    await resetChat(ctl);
  });

  register("nimbus.openAgentChat", async (...args) => {
    // Primary-click command: args[0] is the Agent we put in the row's
    // command.arguments (see agentsToRows). Re-validate defensively via
    // parseAgents (single-element array), mirroring openIndexItem.
    const [agent] = parseAgents([args[0]]);
    if (agent === undefined) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    // Set the override only once we know a chat will actually start, so a
    // disconnected click can't silently pin activeAgent for the next chat.
    deps.session.pinAgent(agent.id);
    attachEntry.reset();
    // ensureChatController() creates+reveals the panel on first use; for an
    // already-open panel it returns early, so current()?.reveal() reveals it.
    await ctl.newConversation();
    chatPanelFactory.current()?.reveal();
    agentsView.refresh();
  });

  register("nimbus.startGateway", async () => {
    const cur = connection.current();
    if (cur.kind === "connected") {
      void window.showInformationMessage(
        "Nimbus: the Gateway is already running and connected.",
        {},
      );
      return;
    }
    const target = cur.kind === "idle" ? "" : ((cur as { socketPath?: string }).socketPath ?? "");
    const r = await autoStart.spawn(target);
    if (r.kind === "ok") {
      await connection.reconnectNow();
      reportConnection("Nimbus: the Gateway is started and connected.");
    } else if (r.kind === "spawn-error" && isCommandNotFound(r.message)) {
      const choice = await window.showErrorMessage(
        "Nimbus is not installed, or the nimbus command is not on your PATH.",
        {},
        INSTALL_GUIDE,
      );
      if (choice === INSTALL_GUIDE) await openExternalUrl(INSTALL_GUIDE_URL);
    } else if (r.kind === "spawn-error") {
      void window.showErrorMessage(`Could not start Nimbus Gateway: ${r.message}`);
    } else {
      void window.showErrorMessage(
        `Timed out waiting for Nimbus Gateway socket at ${r.socketPath}.`,
      );
    }
  });

  register("nimbus.reconnect", async () => {
    await connection.reconnectNow();
    reportConnection("Nimbus: connected to the Gateway.");
  });
}
