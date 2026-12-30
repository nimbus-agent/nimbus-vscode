/**
 * The connection status bar and egress badge, the poll that feeds them, and the
 * connector health that poll keeps.
 */

import type { ConnectionState } from "../connection/connection-manager.js";
import { createConnectorOps } from "../connectors/connector-client.js";
import { createConnectorsView } from "../connectors/connectors-view.js";
import { connectorStatusFingerprint, summarizeConnectorHealth } from "../connectors/health.js";
import { errMsg } from "../logging.js";
import {
  createEgressStatusBarController,
  type EgressBadgeInputs,
} from "../status-bar/egress-status-bar-item.js";
import { createStatusBarController, type StatusBarInputs } from "../status-bar/status-bar-item.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";

export function createStatusPolling(core: Core, contextPanel: ContextSlot) {
  const { ctx, window, settings, log, connection, startFailure, nimbus } = core;

  // Constructed here, well before pollConnectorHealth is DEFINED below, so
  // its closure over connectorsView never risks a temporal-dead-zone
  // ReferenceError — pollStatusBar() runs synchronously during activation,
  // and only an await inside the poll currently defers the reference past
  // that point. Depends only on connection/nimbus, both already bound above.
  const connectorOps = createConnectorOps(() => nimbus());
  const connectorsView = createConnectorsView({
    connection,
    ops: connectorOps,
    showUnconfigured: () => settings.showUnconfiguredConnectors(),
  });

  const statusItem = window.createStatusBarItem(2, 100);
  ctx.subscriptions.push(statusItem);
  const statusBar = createStatusBarController(statusItem);
  ctx.subscriptions.push(statusBar);

  const egressStatusItem = window.createStatusBarItem(2, 99);
  ctx.subscriptions.push(egressStatusItem);
  const egressBadge = createEgressStatusBarController(egressStatusItem);
  ctx.subscriptions.push(egressBadge);
  let egressLastKnownCount: number | undefined;
  let egressPollSeq = 0;

  const pollEgressBadge = async (): Promise<void> => {
    const mine = ++egressPollSeq;
    const connected = connection.current().kind === "connected";
    const showBadge = settings.showEgressStatusBarBadge();
    const base: EgressBadgeInputs = {
      head: undefined,
      lastKnownCount: egressLastKnownCount,
      error: undefined,
      connected,
      showBadge,
    };
    if (!connected || !showBadge) {
      egressBadge.update(base);
      return;
    }
    const client = nimbus();
    if (client === undefined) {
      egressBadge.update({ ...base, connected: false });
      return;
    }
    try {
      const head = await client.egressHead();
      if (mine !== egressPollSeq) return; // a newer poll superseded this one
      egressLastKnownCount = head.count;
      egressBadge.update({ ...base, head, lastKnownCount: head.count });
    } catch (e) {
      if (mine !== egressPollSeq) return;
      log.warn(`egressHead poll failed: ${errMsg(e)}`);
      // A restarted Gateway leaves this client bound to a dead pipe. Report it
      // so the connection manager tears down and reconnects; otherwise every
      // surface fails forever and only a window reload recovers (issue #82).
      connection.noteTransportFailure(e);
      egressBadge.update({ ...base, error: errMsg(e) });
    }
  };

  let pendingHitlCount = 0;
  let connectorHealth: { count: number; names: string[] } = { count: 0, names: [] };
  // A fingerprint of the WHOLE status list, not just the degraded subset
  // connectorHealth carries — a finished sync, a changed itemCount, or an
  // ok→syncing→ok transition all move this even though none of them changes
  // the degraded summary, and the Connectors view (unlike the status bar
  // badge) renders all of that. Reset to "" whenever the poll cannot reach
  // the Gateway, so the next successful poll after a reconnect always counts
  // as a change even if it happens to answer with the exact same statuses.
  let connectorStatusFp = "";
  let connectorPollSeq = 0;
  const statusInputs = (s: ConnectionState): StatusBarInputs => ({
    connection: s,
    profile: "",
    degradedConnectorCount: connectorHealth.count,
    degradedConnectorNames: connectorHealth.names,
    pendingHitlCount,
    autoStartGateway: settings.autoStartGateway(),
    startFailure: startFailure.current(),
  });
  // The status bar can be rendered from an externally supplied state (see
  // fireConnectionState), so the async poll re-renders from the last state the
  // bar actually showed — never from connection.current(), which may disagree.
  let lastRenderedConnection: ConnectionState = connection.current();
  const pollConnectorHealth = async (): Promise<void> => {
    const mine = ++connectorPollSeq;
    const client = nimbus();
    if (lastRenderedConnection.kind !== "connected" || client === undefined) {
      connectorHealth = { count: 0, names: [] };
      connectorStatusFp = "";
      return;
    }
    try {
      const statuses = await client.connectorListStatus();
      if (mine !== connectorPollSeq) return; // a newer poll superseded this one
      connectorHealth = summarizeConnectorHealth(statuses);
      const fingerprint = connectorStatusFingerprint(statuses);
      if (fingerprint !== connectorStatusFp) {
        connectorStatusFp = fingerprint;
        connectorsView.refresh();
        // The context panel's Sources row reads this same connectorHealth
        // through its own getter — nothing tells it to repaint on its own,
        // so without this it would keep showing a connector as broken (or
        // never show it at all) long after the poll above already knew
        // better. recollect() still no-ops while hidden/disabled/disposed.
        contextPanel.recollect();
      }
    } catch (e) {
      if (mine !== connectorPollSeq) return;
      connectorStatusFp = "";
      log.warn(`connectorListStatus poll failed: ${errMsg(e)}`);
      // See the egress poll above — this one still runs when the egress badge
      // is switched off, so it is the detection path that always exists.
      connection.noteTransportFailure(e);
      connectorHealth = { count: 0, names: [] };
    }
    statusBar.update(statusInputs(lastRenderedConnection));
  };

  const pollStatusBar = (): void => {
    void pollEgressBadge();
    void pollConnectorHealth();
  };
  let egressTimer = setInterval(pollStatusBar, settings.statusBarPollMs());
  ctx.subscriptions.push({ dispose: () => clearInterval(egressTimer) });
  pollStatusBar();

  const renderStatusBar = (s: ConnectionState): void => {
    lastRenderedConnection = s;
    statusBar.update(statusInputs(s));
    pollStatusBar();
  };

  return {
    connectorOps,
    connectorsView,
    pollEgressBadge,
    render: renderStatusBar,
    connectorHealth: () => connectorHealth,
    setPendingHitl: (count: number): void => {
      pendingHitlCount = count;
    },
    restartPollTimer: (): void => {
      clearInterval(egressTimer);
      egressTimer = setInterval(pollStatusBar, settings.statusBarPollMs());
    },
  };
}

export type StatusPolling = ReturnType<typeof createStatusPolling>;
