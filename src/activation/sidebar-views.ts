/**
 * The data behind the Audit, Sessions, Index, Agents and Workflows views.
 */

import { errMsg } from "../logging.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";
import { type Agent, parseAgents } from "../sidebar/agents.js";
import { createAgentsView } from "../sidebar/agents-view.js";
import { createAuditView } from "../sidebar/audit-view.js";
import type { createEgressView } from "../sidebar/egress-view.js";
import { createIndexView } from "../sidebar/index-view.js";
import type { SessionSummary } from "../sidebar/sessions.js";
import { createSessionsView } from "../sidebar/sessions-view.js";
import { createWorkflowsView } from "../sidebar/workflows-view.js";

import type { Core } from "./core.js";
import { createIndexPageLoader } from "./index-page-loader.js";

// Newest-N indexed items pulled for the Index view. The Gateway returns them
// already ordered; we cap to keep the tree responsive (cf. the search handler).
const INDEX_LIMIT = 100;

export function createSidebarViews(deps: {
  core: Core;
  egressView: ReturnType<typeof createEgressView>;
  pollEgressBadge: () => Promise<void>;
  activeAgent: () => string | undefined;
  latch: ReturnType<typeof createUnsupportedLatch>;
}) {
  const { core, egressView, pollEgressBadge, latch: unsupportedLatch } = deps;
  const { commands, settings, log, connection, nimbus, connectedClient } = core;

  // Sidebar tree views (design surfaces #1/#3/#5/#6). All four are live (Audit,
  // Agents, Index, Sessions). Each refreshes off connection state and degrades
  // gracefully when the Gateway is unreachable.
  const auditView = createAuditView({
    connection,
    getClient: () => nimbus(),
    log,
  });
  const refreshEgress = (): void => {
    egressView.refresh();
    void pollEgressBadge();
  };
  // The bare read: throws on failure and reports nothing, so a caller with its
  // own error mapping (Show Tool Calls) reports a failure exactly once.
  const readSessions = async (): Promise<SessionSummary[]> => {
    const client = nimbus();
    if (client === undefined) return [];
    const { sessions } = await client.sessionList();
    return sessions.map((s) => ({
      sessionId: s.sessionId,
      lastWriteAt: s.lastWriteAt,
      chunkCount: s.chunkCount,
      title: s.title ?? null,
      pinned: s.pinned ?? false,
      pinnedAt: s.pinnedAt ?? null,
    }));
  };
  const loadSessions = async (): Promise<SessionSummary[]> => {
    try {
      return await readSessions();
    } catch (e) {
      // e.g. an older Gateway without session.list. Log a trail, then rethrow
      // so the view renders its "Failed to load sessions" row.
      log.warn(`loadSessions sessionList failed: ${errMsg(e)}`);
      connection.noteTransportFailure(e);
      throw e;
    }
  };
  const sessionsView = createSessionsView({ connection, loadSessions });
  // Indexed items come from the Gateway via the public queryItems IPC, a page
  // at a time; the schema coupling (field names) stays here so the view is pure.
  const loadPage = createIndexPageLoader({
    client: nimbus,
    limit: INDEX_LIMIT,
    log,
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
  });
  // The view reports its state on every reset and settle, often unchanged;
  // only a change reaches setContext. Both keys start false at activation.
  const indexContext = { filtered: false, hasMore: false };
  const setIndexContext = (key: "filtered" | "hasMore", value: boolean): void => {
    indexContext[key] = value;
    const name = key === "filtered" ? "nimbus.indexFiltered" : "nimbus.indexHasMore";
    void commands.executeCommand("setContext", name, value);
  };
  setIndexContext("filtered", false);
  setIndexContext("hasMore", false);
  const indexView = createIndexView({
    connection,
    loadPage,
    limit: INDEX_LIMIT,
    now: Date.now,
    onState: ({ filtered, hasMore }) => {
      if (filtered !== indexContext.filtered) setIndexContext("filtered", filtered);
      if (hasMore !== indexContext.hasMore) setIndexContext("hasMore", hasMore);
    },
  });
  const loadAgents = (): Agent[] => parseAgents(settings.agents());
  const agentsView = createAgentsView({
    connection,
    loadAgents,
    activeAgentId: deps.activeAgent,
  });

  // Read-only: workflowList / workflowListRuns reach no model, so this view
  // stays clear of the egress pre-flight gate by construction.
  // The standing-approval reads (standing.list / show / fires / suggestions)
  // and the schedules read also reach no model and write nothing; the latch is
  // the per-connection one.
  const workflowsView = createWorkflowsView({
    connection,
    getClient: connectedClient,
    standing: connectedClient,
    schedules: connectedClient,
    latch: unsupportedLatch,
  });

  return {
    auditView,
    refreshEgress,
    readSessions,
    sessionsView,
    indexView,
    agentsView,
    workflowsView,
  };
}

export type SidebarViews = ReturnType<typeof createSidebarViews>;
