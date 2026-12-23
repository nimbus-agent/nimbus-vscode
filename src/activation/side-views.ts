/**
 * Puts the sidebar on screen: the tree providers, the Connectors and Incidents
 * trees, and the context panel.
 */

import { branchRowInput } from "../branch/context-row.js";
import { createConnectorRevealer } from "../connectors/reveal.js";
import { registerContextView } from "../context/real-context-view.js";
import { createVersionGate } from "../gateway-version.js";
import { createIncidentsView, createVisibilityRefresh } from "../incidents/incidents-view.js";
import { repoUrn } from "../services/repo-urn.js";
import { applyThemeIcons, type SidebarView } from "../sidebar/tree-view.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";
import type { EditorHost } from "./editor-host.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { LiveFeeds } from "./live-feeds.js";
import type { ServiceCaches } from "./service-caches.js";
import type { SidebarViews } from "./sidebar-views.js";
import type { StatusPolling } from "./status-polling.js";
import type { YourBranch } from "./your-branch.js";

export function registerSideViews(deps: {
  core: Core;
  views: SidebarViews;
  feeds: LiveFeeds;
  branch: YourBranch;
  status: StatusPolling;
  caches: ServiceCaches;
  forge: ForgeLookup;
  contextPanel: ContextSlot;
  editor: EditorHost;
}) {
  const { core, status, caches, contextPanel, editor } = deps;
  const { ctx, window, commands, settings, log, connection, nimbus, connectedClient } = core;
  const { auditView, agentsView, indexView, sessionsView, workflowsView } = deps.views;
  const { egressView } = deps.feeds;
  const { view: branchView, watcher: branchWatcher, handledStore } = deps.branch;
  const { connectorsView } = status;
  const { gitApi, forgeForRoot } = deps.forge;
  const {
    latch: unsupportedLatch,
    catalog: catalogCache,
    deployCheck: deployCheckCache,
    iacDrift: iacDriftCache,
    oncallService: oncallServiceCache,
    cost: costCache,
  } = caches;

  const sidebarViews: ReadonlyArray<[string, SidebarView]> = [
    ["nimbus.auditView", auditView],
    ["nimbus.egressView", egressView],
    ["nimbus.agentsView", agentsView],
    ["nimbus.indexView", indexView],
    ["nimbus.branchView", branchView],
    ["nimbus.sessionsView", sessionsView],
    ["nimbus.workflowsView", workflowsView],
  ];
  for (const [viewId, view] of sidebarViews) {
    ctx.subscriptions.push(
      window.registerTreeDataProvider(
        viewId,
        applyThemeIcons(view, (id) => editor.themeIcon(id)),
      ),
      { dispose: () => view.dispose() },
    );
  }
  // Created rather than registered: the context panel's Sources row reveals a
  // connector's row in it, and only a TreeView can reveal.
  const connectorsTree = window.createTreeView("nimbus.connectorsView", {
    treeDataProvider: applyThemeIcons(connectorsView, (id) => editor.themeIcon(id)),
  });
  ctx.subscriptions.push(connectorsTree, { dispose: () => connectorsView.dispose() });

  // Incidents: the Gateway's local incident records, read through the raw
  // client — they reach no model, so the view and its commands are ungated.
  // The client is the connection's own (the same object for its life), which
  // is how the commands tell a reconnect from a retry. Its incident.* latches
  // are cleared on reconnect with the other service caches.
  // Which Gateway version each client object talks to, read once per client
  // (a reconnect is a new client); fronts the features that need 12.13.0.
  const versionGate = createVersionGate({ timeoutMs: 3_000, log });
  const incidents = createIncidentsView({
    connection,
    client: connectedClient,
    latch: unsupportedLatch,
    now: () => Date.now(),
    log,
  });
  // Created rather than registered: its visibility events drive the 5-minute
  // refresh, which runs only while the view is on screen.
  const incidentsTree = window.createTreeView("nimbus.incidentsView", {
    treeDataProvider: applyThemeIcons(incidents.view, (id) => editor.themeIcon(id)),
  });
  const incidentsRefresh = createVisibilityRefresh({
    refresh: () => incidents.refresh(),
    every: (ms, fn) => {
      const handle = setInterval(fn, ms);
      return { dispose: () => clearInterval(handle) };
    },
  });
  incidentsRefresh.visibilityChanged(incidentsTree.visible);
  ctx.subscriptions.push(
    incidentsTree,
    incidentsTree.onDidChangeVisibility((e) => incidentsRefresh.visibilityChanged(e.visible)),
    connection.onState(() => incidentsRefresh.reset()),
    { dispose: () => incidentsRefresh.dispose() },
    { dispose: () => incidents.dispose() },
  );
  const revealConnector = createConnectorRevealer({
    executeCommand: (id) => Promise.resolve(commands.executeCommand(id)),
    rowFor: (serviceId) => connectorsView.rowFor(serviceId),
    reveal: (item, options) => Promise.resolve(connectorsTree.reveal(item, options)),
  });
  const contextView = registerContextView({
    log,
    revealConnector,
    git: gitApi,
    // The panel's two calls reach no model, so they take the RAW client —
    // routing them through the egress gate would be wrong, and the
    // choke-point test allows both by name.
    client: () => {
      const client = nimbus();
      if (client === undefined) return undefined;
      return {
        agentsWhyPeek: (p) => client.agentsWhyPeek(p),
        searchRanked: (params) => client.searchRanked(params),
      };
    },
    connection,
    searchLimit: () => settings.searchLimit(),
    contextEnabled: () => settings.contextEnabled(),
    connectorHealth: status.connectorHealth,
    branch: () => branchRowInput(branchWatcher.current(), (prKey) => handledStore.marks(prKey)),
    iac: iacDriftCache,
    services: {
      catalog: catalogCache,
      deploy: deployCheckCache,
      oncall: { get: (service) => oncallServiceCache.get(service) },
      cost: { get: (service) => costCache.get(service, "14d") },
      repoUrn: async (repoRoot) => {
        const forge = await forgeForRoot(repoRoot);
        return forge === undefined ? undefined : repoUrn(forge);
      },
    },
  });
  contextPanel.set(contextView);
  ctx.subscriptions.push(contextView);

  return { incidents, incidentsChanged: () => incidentsRefresh.changed(), versionGate };
}
