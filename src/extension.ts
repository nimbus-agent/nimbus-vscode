/**
 * The extension's composition root: builds the core objects, then wires one
 * feature after another. The order of the calls in `activateWithDeps` is part of
 * the behaviour — it fixes the order of registrations, of `ctx.subscriptions`
 * (which is the dispose order), of connection listeners and of the first reads.
 */
import type { HitlRequest } from "@nimbus-dev/client";
import * as vscode from "vscode";
import { createAgentKitHint } from "./activation/agent-kit-hint.js";
import { createApprovals, registerApprovalCommands } from "./activation/approvals.js";
import { registerAskCommands } from "./activation/ask-commands.js";
import { registerAttachCommands } from "./activation/attach-commands.js";
import { registerBranchCommands } from "./activation/branch-commands.js";
import { watchYourBranch } from "./activation/branch-live.js";
import { registerBranchSyncCommands } from "./activation/branch-sync-commands.js";
import { registerBriefingAndPeople } from "./activation/briefing-and-people.js";
import { createBriefs, registerBriefCommands, registerTeamDayBriefs } from "./activation/briefs.js";
import { createChatAttachments } from "./activation/chat-attachments.js";
import { createChatMessageHandler } from "./activation/chat-messages.js";
import { createChatSession } from "./activation/chat-session.js";
import { createCommandUi } from "./activation/command-ui-host.js";
import { registerConnectionCommands } from "./activation/connection-commands.js";
import { createGatewayStarter, watchConnection } from "./activation/connection-lifecycle.js";
import { createContextSlot } from "./activation/context-slot.js";
import { createCore } from "./activation/core.js";
import type { ActivateDeps, SearchPreview } from "./activation/deps.js";
import { registerDiagnostics } from "./activation/diagnostics.js";
import { createEditorCommands, registerScmCommands } from "./activation/editor-commands.js";
import type { EditorHost } from "./activation/editor-host.js";
import {
  diffOpener,
  proofSaver,
  readonlyJsonOpener,
  sourceOpener,
  untitledOpener,
} from "./activation/editor-tabs.js";
import { registerEgressCommands } from "./activation/egress-commands.js";
import { createForgeLookup } from "./activation/forge-lookup.js";
import { createHitl } from "./activation/hitl.js";
import { registerHovers } from "./activation/hovers.js";
import { registerIncidentCommands } from "./activation/incident-commands.js";
import { registerIndexChecks } from "./activation/index-checks.js";
import { createLiveFeeds } from "./activation/live-feeds.js";
import {
  closeLostReports,
  forgetClosedReports,
  rememberReport,
} from "./activation/lost-reports.js";
import { createOncallChip } from "./activation/oncall-chip.js";
import { createOpeners } from "./activation/openers.js";
import { registerParticipantAndTools } from "./activation/participant.js";
import { registerQuickAsk } from "./activation/quick-ask/command.js";
import { registerReadCommands } from "./activation/read-commands.js";
import { registerSearchCommands } from "./activation/search/commands.js";
import { createSearchFilters } from "./activation/search/filters.js";
import { createSearchRunner } from "./activation/search/picker.js";
import { searchPreviewTab } from "./activation/search-preview-tab.js";
import { selectionReader } from "./activation/selection.js";
import { createServiceCaches } from "./activation/service-caches.js";
import { registerHandoffCommands, registerServiceCommands } from "./activation/service-commands.js";
import { registerShareCommands } from "./activation/share-commands.js";
import { registerSideViews } from "./activation/side-views.js";
import { createSidebarViews } from "./activation/sidebar-views.js";
import { createStatusPolling } from "./activation/status-polling.js";
import { registerStoreCommands } from "./activation/store-commands.js";
import { registerTroubleshooter } from "./activation/troubleshoot-command.js";
import { registerRowCommands, registerViewCommands } from "./activation/view-commands.js";
import { watchWindowFocus } from "./activation/window-focus.js";
import { createWorkflowRuns, registerWorkflowCommands } from "./activation/workflows.js";
import { createYourBranch } from "./activation/your-branch.js";
import type { ConnectionState } from "./connection/connection-manager.js";
import type { Logger } from "./logging.js";
import { createSearchHistory } from "./search-history.js";
import type { DisposableLike, ExtensionContextLike, WindowApi } from "./vscode-shim.js";

export type { ActivateDeps, SearchPreview } from "./activation/deps.js";
export { createInlineHitlSurface, type InlineHitlReq } from "./activation/hitl.js";
export { createIndexPageLoader } from "./activation/index-page-loader.js";
export { readWorkspaceMcpJson } from "./activation/workspace-mcp-json.js";

export function activateWithDeps(
  ctx: ExtensionContextLike,
  deps: ActivateDeps,
): {
  fireConnectionState: (s: ConnectionState) => void;
  fireHitl: (req: HitlRequest) => void;
} {
  const editor = createEditorHost();
  const {
    core,
    out,
    sessionStore,
    egressRoots,
    preflightSkips,
    egressGate,
    runWithProgress,
    runWithCancellableProgress,
  } = createCore(ctx, deps, editor);
  const { log, connection } = core;
  // Nothing has opened a report yet: what is there is left from before a reload.
  void closeLostReports(vscode, ctx.workspaceState, log);
  ctx.subscriptions.push(forgetClosedReports(vscode, ctx.workspaceState, log));
  const contextPanel = createContextSlot();
  const status = createStatusPolling(core, contextPanel);

  // Chat: the session, the attach path and the webview's messages lean on each
  // other, so the session reaches the later two through closures.
  const session = createChatSession({
    core,
    sessionStore,
    egressGate,
    chatPanelFactory: deps.chatPanelFactory,
    readAttachment: (path) => attachments.readAttachment(path),
    attachments: () => attachments.attachEntry,
    handleMessage: (type, msg) => handleMessage(type, msg),
    refreshSessionsView: () => views.sessionsView.refresh(),
    refreshAgentsView: () => views.agentsView.refresh(),
  });
  const attachments = createChatAttachments(core, session, deps.fs);
  const handleMessage = createChatMessageHandler({ core, session, attachments, out, editor });

  // Approvals and the on-call chip, then what reacts to the connection.
  const openers = createOpeners(core, deps, editor);
  const hitlRouter = createHitl(core, session, status, openers.openReadonlyJson);
  const feeds = createLiveFeeds(core, status);
  const caches = createServiceCaches(core);
  const oncallChip = createOncallChip(core, caches);
  const approvals = createApprovals(core, caches);
  watchWindowFocus(core, oncallChip, approvals.controller);
  const { agentKit, openTerminalTyped } = createAgentKitHint(core, deps, editor);
  const autoStart = createGatewayStarter(log, deps);
  watchConnection({
    core,
    autoStart,
    status,
    feeds,
    caches,
    approvals,
    oncallChip,
    hitlRouter,
    agentKit,
    refreshAgentsView: () => views.agentsView.refresh(),
    incidentsChanged: () => incidentsChanged(),
    briefingReady: () => briefingReady(),
  });

  // The sidebar, *Your branch* and the context panel.
  const views = createSidebarViews({
    core,
    egressView: feeds.egressView,
    pollEgressBadge: status.pollEgressBadge,
    activeAgent: session.activeAgent,
    latch: caches.latch,
  });
  const forge = createForgeLookup(core, deps.git);
  const branch = createYourBranch({
    core,
    caches,
    contextPanel,
    overrides: deps,
    draftReply: (key) => editorCommands.reviewCommands.draftReply(key),
  });
  watchYourBranch({ core, branch, gitApi: forge.gitApi, contextPanel });
  const { incidents, incidentsChanged, versionGate } = registerSideViews({
    core,
    views,
    feeds,
    branch,
    status,
    caches,
    forge,
    contextPanel,
    editor,
  });

  const { openReadonlyJson, openUntitled, openDiff } = openers;
  const editorCommands = createEditorCommands({
    core,
    egressGate,
    runWithProgress,
    branch,
    forge,
    openers,
    editor,
    overrides: deps,
  });
  const briefs = createBriefs({
    core,
    egressRoots,
    egressGate,
    runWithProgress,
    caches,
    forge,
    openReadonlyJson,
    wordAtCursor: editor.wordAtCursor,
  });
  const workflowRuns = createWorkflowRuns({
    core,
    egressGate,
    openReadonlyJson,
    runWithCancellableProgress,
  });
  registerHovers({ core, egressRoots, branch, forge, caches, overrides: deps });

  // Commands.
  registerStoreCommands({
    core,
    status,
    session,
    sessionStore,
    views,
    openers,
    workspaceRoot: attachments.workspaceRoot,
  });
  registerBranchCommands({
    core,
    branch,
    reviewCommands: editorCommands.reviewCommands,
    caches,
    openReadonlyJson,
  });
  const commandUi = createCommandUi(core, runWithProgress, openReadonlyJson);
  const serviceCommands = registerServiceCommands({
    core,
    commandUi,
    openReadonlyJson,
    caches,
    branch,
    forge,
    servicePickCatalog: briefs.servicePickCatalog,
    oncallChip,
    incidentRow: (arg) => incidents.resolve(arg),
  });
  const latch = caches.latch;
  registerReadCommands({
    core,
    commandUi,
    latch,
    workflowsView: views.workflowsView,
    egressGate,
    runWithCancellableProgress,
    openDiff,
  });
  registerShareCommands({ core, commandUi, latch, versionGate, editor });
  registerHandoffCommands(core, serviceCommands);
  registerApprovalCommands({
    core,
    approvals,
    caches,
    commandUi,
    writeClipboard: openers.writeClipboard,
    openTerminalTyped,
  });
  registerIncidentCommands({
    core,
    commandUi,
    latch,
    incidents,
    versionGate,
    egressGate,
    runWithProgress,
    firstDeclaredService: serviceCommands.firstDeclaredService,
  });
  registerTeamDayBriefs({ core, briefs, caches, commandUi, egressGate, runWithProgress });
  const { briefingReady } = registerBriefingAndPeople({ core, commandUi, caches, branch });
  registerBranchSyncCommands({
    core,
    branch,
    caches,
    contextPanel,
    connectorOps: status.connectorOps,
    openReadonlyJson,
    gitApi: forge.gitApi,
    versionGate,
  });
  registerIndexChecks({
    core,
    caches,
    contextPanel,
    egressGate,
    runWithProgress,
    versionGate,
    openReadonlyJson,
  });

  // Ask, search, attach and the other editor features.
  const selectionEditor = selectionReader(core);
  registerAskCommands({ core, session, attachments, selectionEditor });
  const searchPreview = deps.searchPreview ?? createSearchPreview(ctx, log);
  const searchHistory = createSearchHistory(ctx.globalState);
  const chooseFilter = createSearchFilters(core, status.connectorOps);
  const runSearch = createSearchRunner({
    core,
    session,
    attachments,
    openSource: openers.openSource,
    searchPreview,
    searchHistory,
    chooseFilter,
    themeIcon: editor.themeIcon,
    debounceMs: deps.searchDebounceMs,
  });
  registerSearchCommands({ core, runSearch, searchHistory, selectionEditor });
  registerAttachCommands({ core, session, attachments, selectionEditor });
  registerDiagnostics({ core, egressGate, runWithProgress, openers, runSearch });
  registerQuickAsk({ core, egressGate, openDiff, overrides: deps });
  registerConnectionCommands({
    core,
    session,
    attachments,
    egressGate,
    preflightSkips,
    agentsView: views.agentsView,
    autoStart,
    openReadonlyJson,
  });
  registerTroubleshooter(core);
  registerViewCommands({ core, out, views, chooseFilter });
  registerWorkflowCommands({
    core,
    runs: workflowRuns,
    view: views.workflowsView,
    commandUi,
    latch,
    openUntitled,
  });
  registerRowCommands({ core, session, attachments, openers });
  registerEgressCommands({ core, saveJson: openers.saveJson, editor });
  registerParticipantAndTools({
    core,
    session,
    egressRoots,
    egressGate,
    latch,
    hitlRouter,
    overrides: deps,
  });
  registerScmCommands({ core, editorCommands, agentKit, forge });
  registerBriefCommands(core, briefs);

  void connection.start();

  log.info(`Nimbus extension activated; ${ctx.subscriptions.length} disposable(s) registered`);

  return {
    fireConnectionState: (s) => status.render(s),
    fireHitl: (req) => void hitlRouter.handle(req),
  };
}

export function activate(ctx: vscode.ExtensionContext): void {
  activateWithDeps(ctx, {
    window: vscode.window as WindowApi,
    workspace: vscode.workspace,
    commands: vscode.commands,
  });
}

export function deactivate(): void {
  // VS Code disposes ctx.subscriptions automatically; nothing extra to do.
}

// The openers over the real VS Code API. Injectable through `ActivateDeps` so
// tests of activation do not touch `vscode`.
export function createReadonlyJsonOpener(
  ctx: Pick<ExtensionContextLike, "subscriptions" | "workspaceState">,
  maxDocs?: number,
  log?: Logger,
): (title: string, content: string, as?: "source") => Promise<void> {
  const open = readonlyJsonOpener(vscode, ctx, maxDocs);
  return async (title, content, as) => {
    await rememberReport(ctx.workspaceState, title, log);
    await open(title, content, as);
  };
}

export function createDiffOpener(ctx: {
  subscriptions: DisposableLike[];
}): (opts: { title: string; left: string; right: string; fileName: string }) => Promise<void> {
  return diffOpener(vscode, ctx);
}

export function createSearchPreview(
  ctx: { subscriptions: DisposableLike[] },
  log: Logger,
): SearchPreview {
  return searchPreviewTab(vscode, new vscode.EventEmitter<vscode.Uri>(), ctx, log);
}

export function createSourceOpener(): (item: { url?: string }) => Promise<void> {
  return sourceOpener(vscode);
}

function createEditorHost(): EditorHost {
  return {
    themeIcon: (id) => new vscode.ThemeIcon(id),
    openExternal: (url) => vscode.env.openExternal(vscode.Uri.parse(url)),
    // The extension host's openUri accepts a string and opens it exactly as
    // given; the typed API only admits a Uri.
    openExternalRaw: (url) => vscode.env.openExternal(url as unknown as vscode.Uri),
    parseUri: (text) => vscode.Uri.parse(text, true),
    fileUri: (path) => vscode.Uri.file(path),
    showSaveDialog: (defaultPath, filters) =>
      vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(defaultPath), filters }),
    createTerminal: (options) => vscode.window.createTerminal(options),
    writeClipboard: (text) => Promise.resolve(vscode.env.clipboard.writeText(text)),
    // Computed here because it needs the real editor's Position→offset mapping;
    // the shim's TextEditorLike deliberately stays narrow.
    selectionOffsets: () => {
      const editor = vscode.window.activeTextEditor;
      if (editor === undefined || editor.selection.isEmpty) return undefined;
      return {
        start: editor.document.offsetAt(editor.selection.start),
        end: editor.document.offsetAt(editor.selection.end),
      };
    },
    wordAtCursor: () => {
      const editor = vscode.window.activeTextEditor;
      if (editor === undefined) return undefined;
      const range = editor.document.getWordRangeAtPosition(editor.selection.active);
      return range === undefined ? undefined : editor.document.getText(range);
    },
    readonlyJsonOpener: createReadonlyJsonOpener,
    sourceOpener: createSourceOpener,
    proofSaver: () => proofSaver(vscode),
    untitledOpener: () => untitledOpener(vscode),
    diffOpener: createDiffOpener,
    searchPreview: createSearchPreview,
  };
}
