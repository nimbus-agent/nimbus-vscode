import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import { lstat as nodeLstat, realpath as nodeRealpath, stat as nodeStat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  type AskStreamHandle,
  type AskStreamOptions,
  discoverSocketPath,
  type HitlRequest,
  isJsonRpcError,
  type NimbusClient,
  type ServiceView,
} from "@nimbus-dev/client";
import * as vscode from "vscode";
import { createAgentKit, type McpJsonRead } from "./agent-kit-commands.js";
import { createApprovalsCommands } from "./approvals/commands.js";
import { createApprovalsController } from "./approvals/controller.js";
import type { ApprovalsNotice } from "./approvals/notify.js";
import { createNotifyTracker } from "./approvals/notify.js";
import { createApprovalsQueueCache } from "./approvals/queue-cache.js";
import { activeFileIn } from "./audit/active-file.js";
import { createAuditCommands } from "./audit/commands.js";
import { looksBinaryFile } from "./branch/binary-file.js";
import { createBranchView } from "./branch/branch-view.js";
import { branchRowInput } from "./branch/context-row.js";
import { createDeclaredServices, openDeployCheck } from "./branch/deploy-check-commands.js";
import { isFileDirty } from "./branch/dirty.js";
import { createHandledStore, type HandledMarks, markOf, prKeyOf } from "./branch/handled.js";
import { createBuildNotifier } from "./branch/notify.js";
import { runPreReview } from "./branch/prereview-commands.js";
import { createStepPresenter, registerBranchHover } from "./branch/real-branch.js";
import { chooseRemote, type ForgeRepo, forgeOfRepository } from "./branch/remote.js";
import { createReviewCommands } from "./branch/review-commands.js";
import { safeExternalUrl } from "./branch/safety.js";
import { markSource, newerShown, threadToMark } from "./branch/shown.js";
import type { BranchState } from "./branch/state.js";
import { createBuildStatusBarController } from "./branch/status-bar.js";
import { servicesToSync, syncNow } from "./branch/sync-now.js";
import type { ReviewThread } from "./branch/threads.js";
import { createWalkController, type StepPresenter } from "./branch/walk-controller.js";
import { createBranchWatcher } from "./branch/watcher.js";
import { createBriefingCommands } from "./briefing/commands.js";
import { createBriefCommands } from "./briefs/commands.js";
import type { ScopeList } from "./briefs/excellence-input.js";
import { createNamespaceStore } from "./briefs/namespace-store.js";
import { type OncallBriefDeps, runOncallBrief } from "./briefs/oncall-command.js";
import { sameFile, toRelativeRef, whyParams } from "./briefs/params.js";
import { createPeekHover } from "./briefs/peek-hover.js";
import { runPremortem } from "./briefs/premortem-command.js";
import { registerWhyPeekHover } from "./briefs/real-hover.js";
import { createTeamDayCommands } from "./briefs/team-day-commands.js";
import { createAttachEntry, type DropEntry, type IndexHit } from "./chat/attach-entry.js";
import { createAttachmentCache } from "./chat/attachment-cache.js";
import { toRepoRelative } from "./chat/attachment-paths.js";
import {
  type ChatClientLike,
  type ChatController,
  createChatController,
} from "./chat/chat-controller.js";
import type { ChatPanel, ChatPanelFactory } from "./chat/chat-panel.js";
import { DROP_MAX, DROP_URI_MAX } from "./chat/drop.js";
import { createRealChatPanelFactory } from "./chat/real-chat-panel.js";
import { createSessionStore } from "./chat/session-store.js";
import type {
  ParticipantClientLike,
  ParticipantDeps,
} from "./chat-participant/participant-types.js";
import { registerNimbusChatParticipant } from "./chat-participant/real-participant.js";
import { createFunctionAttachCommands } from "./codelens/commands.js";
import {
  ATTACH_FUNCTION_COMMAND,
  fetchFunctionCandidates,
  registerFunctionCodeLens,
  toggleCodeLensSetting,
  toggleNimbusBooleanSetting,
} from "./codelens/real-code-lens.js";
import type { CommandUi } from "./command-ui.js";
import { createCompareCommands } from "./compare/commands.js";
import { type AutoStarter, createAutoStarter } from "./connection/auto-start.js";
import { type ConnectionState, createConnectionManager } from "./connection/connection-manager.js";
import { buildIndexHealth, type IndexHealth } from "./connection/index-health.js";
import { openEditorClient } from "./connection/open-client.js";
import { pingSocket } from "./connection/ping-socket.js";
import { buildTroubleshooter, type PingOutcome } from "./connection/troubleshooter.js";
import { createConnectorCommands } from "./connectors/commands.js";
import { createConnectorOps } from "./connectors/connector-client.js";
import { createConnectorsView } from "./connectors/connectors-view.js";
import { connectorStatusFingerprint, summarizeConnectorHealth } from "./connectors/health.js";
import { describeOutcome } from "./connectors/outcome.js";
import { createConnectorRevealer } from "./connectors/reveal.js";
import { isUnconfigured } from "./connectors/rows.js";
import { createDebouncer } from "./context/debounce.js";
import { parsePreflightPrefill, parseServiceArg, parseTermArg } from "./context/protocol.js";
import { openFileAt, registerContextView } from "./context/real-context-view.js";
import { createCostCache } from "./cost/cache.js";
import { createCostCommands } from "./cost/commands.js";
import { DIAGNOSTIC_COMMANDS, diagnosticActionsFor } from "./diagnostics/actions.js";
import { createDiagnosticCommands } from "./diagnostics/commands.js";
import { buildDiagnosticContext } from "./diagnostics/context.js";
import { normalizeDiagnosticMessage } from "./diagnostics/normalize.js";
import { registerDiagnosticCodeActions } from "./diagnostics/real-provider.js";
import { createEgressGate } from "./egress/gate.js";
import {
  cancellableRunnerFrom,
  GatewayNotConnected,
  gateCheckedAskStream,
  gateLazyAskStream,
  gateOncallBrief,
  gatePremortem,
  gateRawAgentInvoke,
  gateRawAskStream,
  gateRawBriefs,
  gateRawFanOut,
  gateRawParticipantBriefs,
  gateRawWorkflowRun,
  gateTeamDayBriefs,
  isEgressCancelled,
  type ProgressRunner,
} from "./egress/gated-client.js";
import { droppedRoots } from "./egress/leak-check.js";
import { renderFullEgress } from "./egress/preflight.js";
import { createPreflightSkipStore } from "./egress/skip-store.js";
import { createExtensionsCommands } from "./extensions/commands.js";
import { showFlags } from "./flags/commands.js";
import { createFlagHover } from "./flags/flag-hover.js";
import { createFlagsCache } from "./flags/flags-cache.js";
import { registerFlagsHover } from "./flags/real-flags-hover.js";
import { createVersionGate } from "./gateway-version.js";
import { createModalSurface } from "./hitl/hitl-modal.js";
import { createHitlRouter, type HitlDecision } from "./hitl/hitl-router.js";
import { createToastSurface } from "./hitl/hitl-toast.js";
import { createTypedConfirmSurface } from "./hitl/hitl-typed.js";
import { showIacDrift } from "./iac/commands.js";
import { createIacDriftCache } from "./iac/drift-cache.js";
import { createIncidentCommands } from "./incidents/commands.js";
import { createDebtCommand } from "./incidents/debt-commands.js";
import { classifyIncidentError, latchedIncident } from "./incidents/errors.js";
import { createIncidentsView, createVisibilityRefresh } from "./incidents/incidents-view.js";
import type { LmToolsDeps } from "./lm-tools/lm-tools.js";
import { registerNimbusLmTools } from "./lm-tools/real-lm-tools.js";
import { createLogger, errMsg, type Logger } from "./logging.js";
import { createMemoryCommands } from "./memory/commands.js";
import { createOncallChipController } from "./oncall/chip.js";
import { createOncallCommands } from "./oncall/commands.js";
import { createOncallNowCache } from "./oncall/now-cache.js";
import { createOncallServiceCache } from "./oncall/service-cache.js";
import { createPeopleCommands } from "./people/commands.js";
import { createKnownPeople, ownershipPeople } from "./people/known-people.js";
import { createPersonCache } from "./people/person-cache.js";
import {
  buildQuickAskPrompt,
  clampContext,
  NO_REPLY_NOTICE,
  QUICK_ASK_MAX_CONTEXT_CHARS,
  redactPath,
  validateQuestion,
} from "./quick-ask.js";
import {
  captureQuickAsk,
  editInstruction,
  editOmission,
  liveTextOf,
  noTargetNote,
  planEditReply,
  type QuickAskTarget,
  SHOW_AS_DIFF,
  showAsDiffPrompt,
  splitFirstFence,
} from "./quick-ask-edit.js";
import { filePresetsFor, type QuickAskPreset, resolvePresets } from "./quick-ask-presets.js";
import { consumeQuickAskStream, type StreamWriter } from "./quick-ask-stream.js";
import { createStreamDocs } from "./real-stream-doc.js";
import { createOpenReference } from "./reference-commands.js";
import { createUnsupportedLatch } from "./rpc-errors.js";
import { createScmCommands } from "./scm/commands.js";
import { resolveContained } from "./scm/contain-path.js";
import { isSecretPath } from "./scm/diff.js";
import type { GitApiLike, GitRepositoryLike } from "./scm/git-types.js";
import { createPrCommands } from "./scm/pr-commands.js";
import { readRegularFile } from "./scm/read-regular-file.js";
import { createRealGitApi } from "./scm/real-git.js";
import { findRepoByRoot, repoContaining } from "./scm/repo-select.js";
import {
  buildPicks,
  type HistoryPick,
  normalizeInline,
  type RankedResult,
  type ResultPick,
  type SearchPick,
  sameName,
  statusPick,
} from "./search.js";
import { createSearchHistory } from "./search-history.js";
import { renderSearchPreview } from "./search-preview.js";
import { describeFilters, parseSearchQuery, toSearchParams, withToken } from "./search-query.js";
import { createSecretScan } from "./security/commands.js";
import { createCatalogCache } from "./services/catalog-cache.js";
import { createDeployCheckCache } from "./services/deploy-check.js";
import { ownerSummary } from "./services/owners.js";
import { repoUrn, servicesForRepo } from "./services/repo-urn.js";
import { createSessionCommands } from "./sessions/commands.js";
import { pickSession } from "./sessions/pick.js";
import { createSettings } from "./settings.js";
import { createShareCommands } from "./share/commands.js";
import { createShareCreateCommands } from "./share/create-commands.js";
import { shareFileFromArg } from "./share/file-arg.js";
import { type Agent, parseAgents } from "./sidebar/agents.js";
import { createAgentsView } from "./sidebar/agents-view.js";
import { formatAuditDetail } from "./sidebar/audit.js";
import { createAuditView } from "./sidebar/audit-view.js";
import { buildProofDocument, egressWindowPresets, formatEgressDetail } from "./sidebar/egress.js";
import { createEgressView } from "./sidebar/egress-view.js";
import {
  buildAskPrompt,
  buildIndexMetadataBlock,
  type IndexItem,
  parseIndexRow,
} from "./sidebar/index.js";
import { createIndexView, type IndexPage, type IndexPageQuery } from "./sidebar/index-view.js";
import { nodePayload, parseAll } from "./sidebar/parse-helpers.js";
import { createQuickActions } from "./sidebar/quick-actions.js";
import type { SessionSummary } from "./sidebar/sessions.js";
import { createSessionsView } from "./sidebar/sessions-view.js";
import { applyThemeIcons, type SidebarView } from "./sidebar/tree-view.js";
import { createWorkflowsView } from "./sidebar/workflows-view.js";
import { createIndexSqlCommands } from "./sql/commands.js";
import { createStandingCommands } from "./standing/commands.js";
import {
  createEgressStatusBarController,
  type EgressBadgeInputs,
} from "./status-bar/egress-status-bar-item.js";
import { createStatusBarController, type StatusBarInputs } from "./status-bar/status-bar-item.js";
import { createTourCommands } from "./tour/commands.js";
import { createTribalCommands } from "./tribal/commands.js";
import { uniqueScheme } from "./unique-scheme.js";
import type {
  CancellationTokenLike,
  CommandsApi,
  DisposableLike,
  ExtensionContextLike,
  QuickPickItemLike,
  TextEditorLike,
  WindowApi,
  WorkspaceApi,
  WorkspaceFolderLike,
} from "./vscode-shim.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "./vscode-shim.js";
import { createWorkflowAuthoringCommands } from "./workflows/authoring-commands.js";
import { createWorkflowCommands, type WorkflowRunTarget } from "./workflows/commands.js";
import { createScheduleCommands } from "./workflows/schedule-commands.js";

// Newest-N indexed items pulled for the Index view. The Gateway returns them
// already ordered; we cap to keep the tree responsive (cf. the search handler).
const INDEX_LIMIT = 100;

// Type-to-search debounce.
const SEARCH_DEBOUNCE_MS = 200;
const SELECTION_PREFILL_MAX = 150;
// How long a row must stay highlighted before it is previewed: arrowing
// through the list should not open and repaint a tab per row passed over.
const SEARCH_PREVIEW_DEBOUNCE_MS = 150;
// The Filter button's Service… facet: how long to wait on the connector list,
// with no quick input on screen, before offering only the services seen.
const SERVICE_LIST_WAIT_MS = 3_000;
// The troubleshooter's ping and each diag read: a wedged Gateway must not hold
// the modal for the client's full timeout.
const TROUBLESHOOT_READ_MS = 3_000;
const SEARCH_EMPTY_HINT =
  'No results — "Nimbus: Troubleshoot Connection" shows the index\'s health.';
// globalState: the preview toggle follows the person, not the workspace.
const SEARCH_PREVIEW_KEY = "nimbus.search.preview";

// Drop a subscription that belongs to a connection we have already lost. The
// client it came from may be gone, so `dispose()` throwing is expected rather
// than exceptional — and must not stop the caller from installing the
// replacement, which is the whole point of disposing the old one.
function disposeQuietly(d: DisposableLike | undefined): void {
  if (d === undefined) return;
  try {
    d.dispose();
  } catch {
    /* ignore */
  }
}

// A quick-ask picker row: a preset action, or (no `preset`) the custom-question
// row. The handler keys off the presence of `preset`, not the label text, so a
// user-defined preset named "Custom question…" is never mistaken for the custom
// row.
type QuickAskPick = QuickPickItemLike & { preset?: QuickAskPreset };

const QUICK_ASK_NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const QUICK_ASK_UPDATE = "Nimbus: this Gateway can't answer — update Nimbus.";
// What an edit preset's tab says once its bare code block is open as a diff.
const DIFF_IS_OPEN = "The suggested change is open as a diff.";
const METHOD_NOT_FOUND = -32601;

export interface ActivateDeps {
  window: WindowApi;
  workspace: WorkspaceApi;
  commands: CommandsApi;
  openClient?: (socketPath: string) => Promise<NimbusClient>;
  discoverSocket?: typeof discoverSocketPath;
  chatPanelFactory?: (deps: { log: Logger }) => ChatPanelFactory;
  registerChatParticipant?: (opts: { deps: ParticipantDeps; log: Logger }) => { dispose(): void };
  registerLmTools?: (opts: { deps: LmToolsDeps }) => DisposableLike;
  autoStarter?: AutoStarter;
  /** How `nimbus start` is launched when no `autoStarter` is injected; defaults to `child_process.spawn`. */
  spawnProcess?: (
    cmd: string,
    args: string[],
    options: { detached: boolean; stdio: "ignore" },
  ) => ChildProcess;
  openReadonlyJson?: (title: string, content: string) => Promise<void>;
  openSource?: (item: { url?: string }) => Promise<void>;
  saveJson?: (defaultName: string, content: string) => Promise<{ fsPath: string } | undefined>;
  searchDebounceMs?: number;
  git?: () => Promise<GitApiLike | undefined>;
  openUntitled?: (opts: { fileName: string; content: string }) => Promise<void>;
  openDiff?: (opts: {
    title: string;
    left: string;
    right: string;
    fileName: string;
  }) => Promise<void>;
  selectionOffsets?: () => { start: number; end: number } | undefined;
  /** The review walkthrough's editor side; the real one is built from real-branch.ts. */
  stepPresenter?: StepPresenter;
  registerBranchHover?: (
    card: (absPath: string, line0: number) => { text: string[]; actions: string } | undefined,
  ) => DisposableLike;
  /** Draft reply's "Copy and open"; the real one is the system clipboard. */
  writeClipboard?: (text: string) => Promise<void>;
  /**
   * The disk checks behind Ask's shared attach path. The defaults wrap
   * `node:fs/promises` and answer `undefined` / `false` on any error.
   */
  fs?: {
    realpath(p: string): Promise<string | undefined>;
    isDirectory(p: string): Promise<boolean>;
  };
  /** The search picker's preview tab; the real one is createSearchPreview. */
  searchPreview?: SearchPreview;
  /** Folder 0's `.vscode/mcp.json`; the real one is readWorkspaceMcpJson. */
  readMcpJson?: () => Promise<McpJsonRead>;
  /** Agent-kit "Open in Terminal": types `cmd` into a terminal in folder 0, unsent. */
  openTerminalWithCommand?: (cmd: string) => void;
  /** Quick Ask's streaming reply tab; the real one is createStreamDocs. */
  streamDocs?: { writerFor(title: string): StreamWriter };
}

export interface SearchPreview {
  show(text: string): Promise<void>;
  close(): Promise<void>;
}

const defaultAttachFs: NonNullable<ActivateDeps["fs"]> = {
  realpath: async (p) => {
    try {
      return await nodeRealpath(p);
    } catch {
      return undefined;
    }
  },
  isDirectory: async (p) => {
    try {
      return (await nodeStat(p)).isDirectory();
    } catch {
      return false;
    }
  },
};

// The workspace walk every file source of Ask shares: the picker and the
// mention list. Passing `undefined` instead would fall back to the user's
// `files.exclude`, whose default covers only VCS metadata.
const ATTACH_FILE_EXCLUDE = "**/{node_modules,dist,out,build,.git,coverage}/**";

// Far larger than any real mcp.json; past it the file is not what the CLI wrote.
const MCP_JSON_MAX_BYTES = 64 * 1024;

/**
 * `<root>/.vscode/mcp.json`, read only if it really sits inside `root`: a
 * missing file is "missing"; a symlink leading out, a non-regular file, a file
 * over 64 KB or any other failure is "unreadable".
 */
export async function readWorkspaceMcpJson(root: string): Promise<McpJsonRead> {
  const abs = join(root, ".vscode", "mcp.json");
  try {
    await nodeLstat(abs);
  } catch (e) {
    return (e as { code?: unknown }).code === "ENOENT"
      ? { kind: "missing" }
      : { kind: "unreadable" };
  }
  try {
    const { where, target } = await resolveContained(defaultAttachFs.realpath, root, abs);
    if (where !== "ok" || target === undefined) return { kind: "unreadable" };
    const bytes = await readRegularFile(target, MCP_JSON_MAX_BYTES + 1);
    if (!(bytes instanceof Uint8Array) || bytes.length > MCP_JSON_MAX_BYTES) {
      return { kind: "unreadable" };
    }
    return { kind: "text", text: new TextDecoder().decode(bytes) };
  } catch {
    return { kind: "unreadable" };
  }
}

/** A webview-supplied number that is a safe integer: finite, whole and within ±2^53−1. */
function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

export function activateWithDeps(
  ctx: ExtensionContextLike,
  deps: ActivateDeps,
): {
  fireConnectionState: (s: ConnectionState) => void;
  fireHitl: (req: HitlRequest) => void;
} {
  const out = deps.window.createOutputChannel("Nimbus");
  ctx.subscriptions.push(out);

  const settings = createSettings(deps.workspace);
  const log = createLogger(out, () => settings.logLevel());
  log.info("Nimbus VS Code extension activating");

  const sessionStore = createSessionStore(ctx.workspaceState);

  // Leak-check needles, resolved fresh each time so a folder opened mid-session
  // is picked up. They are held locally and never sent.
  //
  // tmpdir() earns its place on macOS, where it is /var/folders/<hash>/T —
  // long, specific, and NOT under homedir, so nothing else would catch it. On
  // Windows it lives under homedir (redundant but harmless) and on Linux it is
  // usually "/tmp", which leak-check drops for being too short to search for
  // safely. Passing it unconditionally is therefore safe: the threshold, not
  // this call site, decides whether it is specific enough to use.
  const egressRoots = (): readonly string[] => {
    const folders = deps.workspace.workspaceFolders ?? [];
    return [...folders.map((f) => f.uri.fsPath), homedir(), tmpdir()];
  };
  // Narrowing coverage silently reads as "we checked everything". Say what was
  // dropped, once, at activation.
  const droppedNeedles = droppedRoots(egressRoots());
  if (droppedNeedles.length > 0) {
    log.debug(
      `egress: leak check skipping ${droppedNeedles.length} short root(s): ${droppedNeedles.join(", ")}`,
    );
  }
  const preflightSkips = createPreflightSkipStore(ctx.workspaceState);
  const egressGate = createEgressGate({
    window: deps.window,
    // A small retention bound: a full outbound prompt is among the largest
    // strings this extension builds, and the shared opener keeps 50.
    openReadonly: deps.openReadonlyJson ?? createReadonlyJsonOpener(ctx, 5),
    skips: preflightSkips,
    isTrusted: () => deps.workspace.isTrusted,
    roots: egressRoots,
    log,
  });

  // Handed to every gated invoke so the "sending…" notification is raised by the
  // seam, after the gate clears, rather than by the call site around it — which
  // would put it on screen while the preview is still asking whether to send.
  // A ProgressRunner body takes no arguments; the wrapper drops withProgress's
  // (progress, token) explicitly rather than leaning on JS arity, so the two
  // signatures are visibly reconciled at the seam.
  const runWithProgress: ProgressRunner = (title, body) =>
    Promise.resolve(
      deps.window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, () => body()),
    );

  // A workflow run is the one send long enough to be worth interrupting, so it
  // gets the cancellable variant and hands the token down to the run surface.
  // withProgress calls its task as (progress, token): the SECOND argument is the
  // one the run surface subscribes to. Passing `body` straight through handed it
  // the Progress object and every run died on the first
  // token.onCancellationRequested.
  const runWithCancellableProgress = <R>(
    title: string,
    body: (token: CancellationTokenLike) => Promise<R>,
  ): Promise<R> =>
    Promise.resolve(
      deps.window.withProgress(
        { location: PROGRESS_LOCATION_NOTIFICATION, title, cancellable: true },
        (_progress, token) => body(token),
      ),
    );

  const openClient = deps.openClient ?? openEditorClient;
  const discoverSocket = deps.discoverSocket ?? discoverSocketPath;

  const connection = createConnectionManager({
    open: openClient,
    discoverSocket: async () => {
      const override = settings.socketPath();
      if (override.length > 0) return { socketPath: override, source: "settings" };
      return await discoverSocket();
    },
    log,
  });
  ctx.subscriptions.push({ dispose: () => void connection.dispose() });

  // The connection manager is typed to the minimal NimbusClientLike; every real
  // call site needs the full NimbusClient. Narrow it in one place.
  const nimbus = (): NimbusClient | undefined => connection.client() as NimbusClient | undefined;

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
  // Same TDZ reasoning as connectorsView above: registerContextView() itself
  // is called much further down (it needs deps — gitApi, settings — that are
  // only constructed later), but pollConnectorHealth's closure needs a
  // binding it can reference from here. A `let`, not a `const` filled in
  // later, so there is no window where reading it throws rather than reading
  // `undefined` — pollConnectorHealth's `?.` treats "not registered yet" the
  // same as "there is nothing to recollect".
  let contextView:
    | (vscode.Disposable & { recollect: () => void; branchChanged: () => void })
    | undefined;

  const spawnProcess = deps.spawnProcess ?? nodeSpawn;
  const autoStart =
    deps.autoStarter ??
    createAutoStarter({
      spawn: (cmd, args) => spawnProcess(cmd, args, { detached: true, stdio: "ignore" }),
      pingSocket,
      log,
    });
  let autoStartInFlight = false;

  const statusItem = deps.window.createStatusBarItem(2, 100);
  ctx.subscriptions.push(statusItem);
  const statusBar = createStatusBarController(statusItem);
  ctx.subscriptions.push(statusBar);

  const egressStatusItem = deps.window.createStatusBarItem(2, 99);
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
        contextView?.recollect();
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

  const chatPanelFactory = deps.chatPanelFactory?.({ log }) ?? createRealChatPanelFactory(log);

  // First workspace folder only, matching egressRoots()/the leak-check needles
  // above. With no folder open, paths pass through unchanged — a loose file is
  // still attachable, it just has no root to be relative to.
  const workspaceRoot = (): string | undefined => deps.workspace.workspaceFolders?.[0]?.uri.fsPath;

  // Repo-relative path -> contents. Primed when a file is ATTACHED and
  // refreshed before each send. Priming at attach is not an optimisation: the
  // controller renders provisional chips the moment attach() is called, and an
  // unprimed cache would render a perfectly good file as "unreadable · not
  // sent". A provisional chip shows an estimated size from the moment a file
  // is attached, which needs a real measurement then. The cache logic itself lives
  // in attachment-cache.ts, pure and unit-tested with an injected
  // openTextDocument — nothing here but the vscode-facing wiring.
  const attachmentCache = createAttachmentCache({
    workspaceRoot,
    openTextDocument: (fsPath) => deps.workspace.openTextDocument(fsPath),
  });
  const readAttachment = attachmentCache.read;
  const cacheFile = attachmentCache.cacheFile;

  /**
   * Re-reads every currently attached FILE before a turn goes out, so a file
   * attached a while ago sends what is on screen now rather than what it held
   * at attach time. `selection` and `index` attachments carry their own text
   * and need no priming.
   */
  const primeAttachments = async (ctl: ChatController): Promise<void> => {
    // No `attachmentCache.clear()` here: `cacheFile` already overwrites or
    // deletes its own path per call, and the assembler only ever reads paths
    // that are actually attached — a clear buys nothing. It used to run
    // first and race a file attached DURING this function's awaits:
    // that entry got wiped by the clear() that ran before its own cacheFile()
    // had a chance to land, and it resolved as "unreadable · not sent" despite
    // being perfectly readable.
    //
    // The reads run together: each cacheFile() touches only its own path's
    // entry and never rejects (a failed read clears that entry instead).
    // A secret-shaped file is attached unread (the assembler refuses it), so it
    // is not read here either.
    const reads = ctl
      .attachments()
      .flatMap((a) => (a.kind === "file" && !isSecretPath(a.path) ? [cacheFile(a.path)] : []));
    // Most turns attach no file. Awaiting an empty Promise.all would still
    // cost every one of those sends an extra microtask turn, so skip it.
    if (reads.length > 0) await Promise.all(reads);
  };

  let chatController: ChatController | undefined;
  let activeAgent: string | undefined;
  const registeredHitlStreams = new Set<string>();

  const ensureChatController = (opts?: { preserveFocus?: boolean }): ChatController | undefined => {
    if (chatController !== undefined) return chatController;
    const c = connection.client();
    if (c === undefined) {
      void deps.window.showErrorMessage(
        'Nimbus is not connected to the Gateway yet. Try again in a moment, or run "Nimbus: Reconnect to Gateway".',
      );
      return undefined;
    }
    const panel = chatPanelFactory.createOrReveal(opts);
    // Pass-through: the user typed this, so the gate records rather than
    // prompts. Routing it anyway is what makes "no call site bypasses the
    // seam" true rather than aspirational.
    //
    // NimbusClient is a class — every method lives on its prototype, not as an
    // own property — so `{ ...full }` would copy none of them (only `ipc`
    // survives the spread). Each member ChatClientLike needs is named and
    // forwarded explicitly instead, with `this` preserved by wrapping in an
    // arrow rather than passing the method off `full` directly.
    // Resolve the client PER CALL rather than closing over the instance that is
    // live at creation time. `chatController` is cached for the life of the
    // panel and reset only by `panel.onDispose`, so a closed-over client
    // outlived every reconnect: `closeClient()` closes the old instance and
    // `tryConnect()` binds a NEW one, after which every call through the stale
    // handle throws "IPC client is not connected" — while the status bar reads
    // connected and the HITL subscription beside it HAS been re-bound.
    //
    // Rebuilding the controller on reconnect is the other candidate fix and is
    // the wrong one here: `ensureChatController` also registers
    // `panel.onMessage` and `panel.onDispose`, both of which append to listener
    // arrays on a panel that `createOrReveal` REUSES — so a rebuild would
    // double-handle every webview message. Lazy resolution matches what
    // `auditView`, `egressView`, `scm` and `briefCommands` already do
    // (`getClient: () => nimbus()`).
    const NOT_CONNECTED_MESSAGE =
      'Nimbus is not connected to the Gateway. Run "Nimbus: Reconnect to Gateway".';
    const requireLive = (): NonNullable<ReturnType<typeof nimbus>> => {
      const live = nimbus();
      if (live === undefined) throw new Error(NOT_CONNECTED_MESSAGE);
      return live;
    };
    const gatedChatClient: ChatClientLike = {
      // `gateLazyAskStream` rather than resolving the client and invoking the
      // raw stream method here: that call shape must stay inside the choke
      // point, which `egress-choke-point.test.ts` proves by scanning this file
      // for it. Doing the lazy hop inline is the obvious shortcut and the test
      // rejects it — including when it appears only inside a comment, as an
      // earlier draft of this one did.
      askStream: gateLazyAskStream<AskStreamHandle, AskStreamOptions>(
        () => nimbus(),
        egressGate,
        "ask",
        "Ask panel",
        NOT_CONNECTED_MESSAGE,
      ),
      cancelStream: async (streamId) => requireLive().cancelStream(streamId),
      getSessionTranscript: async (params) => requireLive().getSessionTranscript(params),
    };
    chatController = createChatController({
      client: gatedChatClient,
      panel,
      sessionStore,
      registerStreamWithHitl: (id) => registeredHitlStreams.add(id),
      unregisterStreamWithHitl: (id) => {
        registeredHitlStreams.delete(id);
      },
      log,
      agent: () => activeAgent ?? settings.askAgent(),
      readFile: readAttachment,
      // Keeps the suggested chip honest: a file attached by any route stops
      // being suggested, and one detached is offered again.
      onAttachmentsChanged: () => attachEntry.postSuggestion(),
      // A turn can create a session (its id is minted here) or move one's last
      // write, and nothing else tells the Sessions view.
      onTurnEnded: () => sessionsView.refresh(),
    });
    panel.onMessage((msg) => {
      if (msg === null || typeof msg !== "object") return;
      const m = msg as Record<string, unknown>;
      const t = m["type"];
      if (typeof t !== "string") return;
      void handleWebviewMessage(t, m);
    });
    panel.onDispose(() => {
      // A reply nobody can see must not later land its `done` and rewrite the
      // stored session (perhaps one just cleared), so stop it with the panel.
      const closing = chatController;
      if (closing?.isStreaming() === true) {
        closing.stop().catch((e: unknown) => {
          log.debug(`chat panel closed: stopping the reply failed: ${errMsg(e)}`);
        });
      }
      chatController = undefined;
      attachEntry.reset();
      for (const [, resolve] of pendingInlineHitl) resolve(undefined);
      pendingInlineHitl.clear();
    });
    return chatController;
  };

  // Index attachments carry no path, so `buildAttachedContext`'s secret check
  // (which only ever looks at `a.path`) never runs on them — an indexed item
  // whose name looks like a secret would otherwise be sent unscreened. This is
  // the one place index Attachments are created, so this is the one place that
  // can catch it: refuse with a message BEFORE the attachment ever reaches the
  // controller, rather than attaching it and hoping the assembler notices (it
  // cannot). File and selection attachments stay covered by the assembler's
  // own path-based check.
  //
  // Neither call site (the picker's index rows, nor the Index view's context
  // menu) reliably has a snippet: `RankedSearchItem.semanticSnippet` is
  // computed relative to a QUERY, and `searchRanked({limit})` with no `name`
  // (a browse, not a search) plausibly returns rows with none; `NimbusItem` —
  // what the tree row carries — has no snippet field at all, ever. So this is
  // also the one place that fills one in, in two steps: try a named
  // `searchRanked` lookup for a real semantic snippet, and if that still
  // yields nothing, fall back to a neutral metadata block (name, service,
  // type, URL) rather than attaching emptiness. A metadata-only attachment
  // still lets the turn say which indexed item is being asked about — it is
  // not file content, and nothing here claims it is. NOT `buildAskPrompt`:
  // that helper opens with an imperative written to seed a fresh chat turn
  // on its own ("Tell me about this indexed item:"), and this block is
  // prepended AHEAD of whatever the user actually typed — the user's own
  // text must read last, as the instruction, matching every other
  // attachment.
  const attachIndexItem = async (
    ctl: ChatController,
    item: IndexItem,
    known: string,
    opts?: { preserveFocus?: boolean },
  ): Promise<void> => {
    if (isSecretPath(item.name)) {
      void deps.window.showWarningMessage(
        `Nimbus: "${item.name}" looks like it may hold a secret and was not attached.`,
      );
      return;
    }
    // Checked before the snippet lookup, so attaching the same item again from
    // any entry point costs no RPC; it still reveals, as a fresh attach would.
    if (ctl.attachments().some((a) => a.kind === "index" && a.itemId === item.id)) {
      chatPanelFactory.current()?.reveal(opts);
      return;
    }
    let snippet = known;
    if (snippet.trim().length === 0) {
      const client = nimbus();
      if (client !== undefined) {
        try {
          const hits = await client.searchRanked({
            name: item.name,
            limit: settings.searchLimit(),
          });
          const found = hits.find((h) => h.indexPrimaryKey === item.id)?.semanticSnippet;
          if (found !== undefined && found.trim().length > 0) snippet = found;
        } catch (e) {
          log.warn(`attach index item: snippet lookup failed: ${errMsg(e)}`);
        }
      }
    }
    if (snippet.trim().length === 0) snippet = buildIndexMetadataBlock(item);
    ctl.attach({ kind: "index", itemId: item.id, name: item.name, service: item.service, snippet });
    // ensureChatController() only creates+reveals the panel on FIRST use; for
    // an already-open panel (the common case here — attaching implies a chat
    // already exists) it returns the cached controller with no reveal, so an
    // attach from a background tab group would otherwise look like nothing
    // happened.
    chatPanelFactory.current()?.reveal(opts);
  };

  // The shared attach path for files (and the host side of `@` mentions, the
  // suggested chip and drop). Every file attach — picker, mention, suggestion,
  // drop — goes through `attachEntry.attachFilePath`, which realpaths the
  // target against folder 0 before anything is read; every index attach goes
  // through `attachIndexItem` above.
  const attachFs = deps.fs ?? defaultAttachFs;
  const attachEntry = createAttachEntry({
    root: workspaceRoot,
    realpath: (p) => attachFs.realpath(p),
    isDirectory: (p) => attachFs.isDirectory(p),
    listFiles: async () => {
      const found = await deps.workspace.findFiles("**/*", ATTACH_FILE_EXCLUDE, 5000);
      if (found.length >= 5000) {
        log.info("attach mentions: file list hit the 5,000-file cap; results may be incomplete");
      }
      return found.map((f) => f.fsPath);
    },
    cacheFile,
    controller: () => ensureChatController(),
    attachedPaths: () =>
      chatController?.attachments().flatMap((a) => (a.kind === "file" ? [a.path] : [])) ?? [],
    reveal: (opts) => chatPanelFactory.current()?.reveal(opts),
    attachIndexItem: async (item, snippet) => {
      const ctl = ensureChatController();
      if (ctl !== undefined) await attachIndexItem(ctl, item, snippet);
    },
    searchRanked: async (query, limit) => {
      const client = nimbus();
      if (client === undefined) return undefined;
      const hits = await client.searchRanked({ name: query, limit });
      return hits.map((h): IndexHit => {
        const hit: IndexHit = {
          indexPrimaryKey: h.indexPrimaryKey,
          name: h.name,
          service: h.service,
        };
        if (h.itemType !== undefined) hit.itemType = h.itemType;
        if (h.url !== undefined) hit.url = h.url;
        if (h.semanticSnippet !== undefined) hit.semanticSnippet = h.semanticSnippet;
        return hit;
      });
    },
    post: (msg) => {
      void chatPanelFactory.current()?.postMessage(msg);
    },
    warn: (message) => void deps.window.showWarningMessage(message),
    info: (message) => void deps.window.showInformationMessage(message, {}),
    log,
    now: () => Date.now(),
  });

  // The suggested chip tracks the last `file:` editor. Seeded here because the
  // change event does not fire for an editor already open at activation; an
  // `undefined` editor (the chat webview itself took focus) and a non-file one
  // leave the last file in place.
  const trackActiveEditor = (): void => {
    const editor = deps.window.activeTextEditor;
    if (editor?.document.uri.scheme !== "file") return;
    attachEntry.setActiveEditor(editor.document.fileName);
  };
  trackActiveEditor();
  ctx.subscriptions.push(deps.window.onDidChangeActiveTextEditor(trackActiveEditor));
  const closeDocSub = deps.workspace.onDidCloseTextDocument?.((d) => {
    if (d.uri.scheme === "file") attachEntry.documentClosed(d.uri.fsPath);
  });
  if (closeDocSub !== undefined) ctx.subscriptions.push(closeDocSub);

  // service · itemType, so a same-named hit from two services (or a doc vs a
  // PR of the same title) is never ambiguous in the list — and so
  // matchOnDescription actually has something to match against.
  const describeIndexItem = (item: IndexItem): string =>
    item.itemType !== undefined ? `${item.service} · ${item.itemType}` : item.service;

  // The picker blends two sources into one Quick Pick — indexed workspace files
  // (via findFiles) and hits from the local index (via searchRanked) — each row
  // carrying its own icon so the two are never confused. A file pick is primed
  // into the attachment cache BEFORE it is attached: attach() posts a
  // provisional chip synchronously, and an unprimed cache would render a
  // perfectly readable file as "unreadable · not sent" on that first render.
  //
  // A non-selectable status row (mirroring `statusPick` in search.ts —
  // selectable in the QuickPick's own terms, but a no-op in the handler
  // below) covers the two degraded states the attach design names: no Gateway
  // connection, or a `searchRanked` that throws. Both leave the picker
  // showing files only; without this row that looks identical to "the index
  // has nothing for this workspace", which is a different and much less
  // actionable fact.
  const attachPicker = async (): Promise<void> => {
    // Unfocused, as Search's attach button opens it: a panel created with
    // focus takes it as its webview loads, which closes the Quick Pick shown
    // below. Attaching reveals the panel, with focus, once a pick is made.
    const ctl = ensureChatController({ preserveFocus: true });
    if (ctl === undefined) return;
    // A literal exclude glob, not `undefined`: passing `undefined` here falls
    // back to the user's `files.exclude` setting, whose out-of-the-box default
    // covers only VCS metadata (.git, .svn, .hg) — not node_modules, dist,
    // out, build or coverage. `max` bounds the result COUNT, not what fills
    // it; the exclude is what keeps that count meaningful in a large
    // repository, where VS Code fills the 200 slots in walk order rather than
    // by relevance.
    const files = await deps.workspace.findFiles("**/*", ATTACH_FILE_EXCLUDE, 200);
    const root = workspaceRoot();
    const fileItems = files.map((f) => {
      const path = toRepoRelative(root, f.fsPath);
      return {
        label: `$(file) ${path}`,
        pickKind: "file" as const,
        path,
        // The absolute path is what attaches: attachFilePath realpaths it
        // against folder 0, so the label is display only.
        fsPath: f.fsPath,
      };
    });
    let indexItems: Array<{
      label: string;
      description: string;
      pickKind: "index";
      item: IndexItem;
      snippet: string;
    }> = [];
    // Degraded-state row: distinct from an empty `indexItems` (the index
    // genuinely has nothing for this workspace, which needs no explanation)
    // versus the index being unreachable altogether.
    const statusItems: Array<{ label: string; description: string; pickKind: "status" }> = [];
    const client = nimbus();
    if (client === undefined) {
      statusItems.push({
        label: "$(warning) Index unavailable",
        description: "Nimbus is not connected to the Gateway — showing files only",
        pickKind: "status",
      });
    } else {
      try {
        const hits = await client.searchRanked({ limit: settings.searchLimit() });
        indexItems = hits.map((h) => {
          const item: IndexItem = {
            id: h.indexPrimaryKey,
            name: h.name,
            service: h.service,
            itemType: h.itemType,
          };
          if (h.url !== undefined) item.url = h.url;
          return {
            label: `$(database) ${item.name}`,
            description: describeIndexItem(item),
            pickKind: "index" as const,
            item,
            snippet: h.semanticSnippet ?? "",
          };
        });
      } catch (e) {
        log.warn(`attach picker: index unavailable: ${errMsg(e)}`);
        statusItems.push({
          label: "$(warning) Index unavailable",
          description: "The local index could not be reached — showing files only",
          pickKind: "status",
        });
      }
    }
    const chosen = await deps.window.showQuickPick([...fileItems, ...statusItems, ...indexItems], {
      placeHolder: "Attach a file or an indexed item to your question",
      matchOnDescription: true,
    });
    if (chosen === undefined || chosen.pickKind === "status") return;
    if (chosen.pickKind === "file") {
      // The shared path: realpath containment, the secret-link refusal, dedup,
      // and a secret-shaped file attached unread (refused chip) — then reveal.
      const result = await attachEntry.attachFilePath(chosen.fsPath, ctl);
      if (result === "outside") {
        void deps.window.showWarningMessage(
          `Nimbus: "${chosen.path}" resolves outside the workspace folder and was not attached.`,
        );
      } else if (result === "unresolved") {
        void deps.window.showWarningMessage(
          `Nimbus: "${chosen.path}" could not be found and was not attached.`,
        );
      }
    } else {
      await attachIndexItem(ctl, chosen.item, chosen.snippet);
    }
  };

  const onReady = (): void => {
    void chatController?.rehydrateIfNeeded(settings.transcriptHistoryLimit());
  };

  const onSubmitAsk = async (msg: Record<string, unknown>): Promise<void> => {
    const text = m_str(msg, "text").trim();
    if (text.length === 0) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    try {
      await primeAttachments(ctl);
      await ctl.start(text);
    } catch (e) {
      log.error(`submitAsk failed: ${errMsg(e)}`);
    }
  };

  const onStopStream = async (): Promise<void> => {
    try {
      await chatController?.stop();
    } catch (e) {
      log.warn(`stopStream failed: ${errMsg(e)}`);
    }
  };

  const onHitlResponse = (msg: Record<string, unknown>): void => {
    const requestId = m_str(msg, "requestId");
    const decision = m_str(msg, "decision");
    if (requestId.length === 0) return;
    const resolver = pendingInlineHitl.get(requestId);
    if (resolver === undefined) return;
    pendingInlineHitl.delete(requestId);
    const valid = decision === "approve" || decision === "reject";
    resolver(valid ? decision : undefined);
  };

  // Mirrors onSubmitAsk's guard: with no try/catch here, a thrown
  // findFiles/searchRanked/showQuickPick (a very large or virtual workspace
  // can throw rather than reject gracefully) left the Attach button doing
  // nothing at all — no message, no log — because panel.onMessage's caller
  // void-s this handler's promise.
  const onOpenAttachPicker = async (): Promise<void> => {
    try {
      await attachPicker();
    } catch (e) {
      log.error(`openAttachPicker failed: ${errMsg(e)}`);
    }
  };

  const onOpenExternal = async (msg: Record<string, unknown>): Promise<void> => {
    const url = m_str(msg, "url");
    if (url.length === 0) return;
    try {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    } catch (e) {
      log.warn(`openExternal failed: ${errMsg(e)}`);
    }
  };

  // The webview is untrusted: every field is checked here before attachEntry,
  // which trusts its argument types, sees it. A message that does not conform
  // is ignored.
  const onMentionQuery = async (msg: Record<string, unknown>): Promise<void> => {
    const seq = msg["seq"];
    const query = msg["query"];
    if (!isInt(seq) || seq < 0 || typeof query !== "string") return;
    await attachEntry.mentionQuery(seq, query);
  };

  const onDropFiles = async (msg: Record<string, unknown>): Promise<void> => {
    const uris = msg["uris"];
    if (!Array.isArray(uris)) return;
    if (uris.length > DROP_MAX) {
      log.info(
        `attach drop: ${uris.length} entries dropped, only the first ${DROP_MAX} considered`,
      );
    }
    const entries = uris.slice(0, DROP_MAX).map((u: unknown): DropEntry => {
      if (typeof u !== "string" || u.length > DROP_URI_MAX) return "invalid";
      try {
        const parsed = vscode.Uri.parse(u, true);
        return { scheme: parsed.scheme, authority: parsed.authority, fsPath: parsed.fsPath };
      } catch {
        return "invalid";
      }
    });
    await attachEntry.dropFiles(entries);
  };

  // Mirrors onOpenAttachPicker: panel.onMessage void-s these, so a throw would
  // otherwise vanish without a trace.
  const logged =
    (name: string, fn: (msg: Record<string, unknown>) => Promise<void>) =>
    async (msg: Record<string, unknown>): Promise<void> => {
      try {
        await fn(msg);
      } catch (e) {
        log.error(`${name} failed: ${errMsg(e)}`);
      }
    };

  const messageHandlers: Record<string, (msg: Record<string, unknown>) => unknown> = {
    ready: () => {
      onReady();
      attachEntry.postSuggestion();
    },
    mentionQuery: logged("mentionQuery", onMentionQuery),
    mentionPick: logged("mentionPick", async (msg) => {
      const key = msg["key"];
      if (typeof key === "string") await attachEntry.mentionPick(key);
    }),
    acceptSuggestion: logged("acceptSuggestion", async (msg) => {
      const gen = msg["gen"];
      if (isInt(gen)) await attachEntry.acceptSuggestion(gen);
    }),
    dropFiles: logged("dropFiles", onDropFiles),
    requestRehydrate: onReady,
    submitAsk: onSubmitAsk,
    stopStream: onStopStream,
    hitlResponse: onHitlResponse,
    openLogs: () => out.show(true),
    startGateway: () => deps.commands.executeCommand("nimbus.startGateway"),
    openExternal: onOpenExternal,
    openAttachPicker: onOpenAttachPicker,
    detachContext: (msg) => {
      const id = m_str(msg, "id");
      if (id.length === 0) return;
      chatController?.detach(id);
    },
  };

  const handleWebviewMessage = async (
    type: string,
    msg: Record<string, unknown>,
  ): Promise<void> => {
    const handler = messageHandlers[type];
    if (handler === undefined) return;
    await handler(msg);
  };

  const pendingInlineHitl = new Map<string, (d: HitlDecision | undefined) => void>();
  const showInlineInWebview = createInlineHitlSurface({
    getPanel: () => chatPanelFactory.current(),
    pending: pendingInlineHitl,
    fallback: createToastSurface(deps.window),
  });

  const hitlRouter = createHitlRouter({
    chatPanelVisibleAndFocused: () => {
      const p = chatPanelFactory.current();
      return p?.isVisible() === true && p.isActive();
    },
    streamRegistered: (streamId) => registeredHitlStreams.has(streamId),
    showInline: showInlineInWebview,
    showToast: createToastSurface(deps.window),
    showModal: createModalSurface(deps.window),
    askTyped: createTypedConfirmSurface(deps.window),
    sendResponse: async (requestId, decision, typed) => {
      const c = nimbus();
      if (c === undefined) {
        log.warn("HITL response dropped: no Gateway connection");
        return;
      }
      try {
        await c.consentRespond({
          requestId,
          approved: decision === "approve",
          ...(typed === undefined ? {} : { typed }),
          // Every answer reaching here was given by a person (a click or typed text).
          answerSource: "human",
        });
      } catch (e) {
        log.error(`HITL sendResponse failed: ${errMsg(e)}`);
      }
    },
    onCountChange: (count) => {
      pendingHitlCount = count;
      renderStatusBar(connection.current());
    },
    alwaysModal: () => settings.hitlAlwaysModal(),
  });

  // Debouncer is { trigger(): void; dispose(): void }, so it already satisfies
  // DisposableLike ({ dispose(): void }) structurally — push it directly, no
  // wrapper object needed, and its pending timer is cleared on deactivate.
  const connectorRefresh = createDebouncer(250, () => connectorsView.refresh());
  ctx.subscriptions.push(connectorRefresh);

  // Created here, ahead of `resubscribe` and the state listener, because both
  // reach it — the same ordering `connectorsView` follows.
  const egressView = createEgressView({
    connection,
    getClient: () => nimbus(),
    log,
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
  });
  // egress.appended events land in bursts (the Gateway coalesces into 250 ms
  // windows); this bounds the extension's own reads to two a second. The event
  // carries a row id, not the head hash the badge shows, so the badge still
  // reads egressHead. Cancelled on every transition away from `connected`.
  let latestHeadId = 0;
  const egressFeed = createDebouncer(500, () => {
    void pollEgressBadge();
    void egressView.appendLatest(latestHeadId);
  });
  ctx.subscriptions.push(egressFeed);

  // Assigned once the service caches exist, further down; the state listener
  // below runs only after activation has finished, so it never sees the no-op.
  let dropServiceCaches: () => void = () => undefined;
  // Methods this Gateway turned out not to serve (pre-review today); a new
  // connection may be a different Gateway, so it is cleared beside the caches.
  const unsupportedLatch = createUnsupportedLatch();

  // The on-call chip: oncall.now reads the local index and reaches no model, so
  // it sits outside the egress gate. Built above resubscribe(), which tells it of
  // connector-config changes. It reads on connect, every 5 minutes, on focus and
  // on those changes; its reads are never logged, since they name people.
  const oncallCache = createOncallNowCache({
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  // Who is on call for one service: the context panel's lines and the narrowed
  // tab. It shares the chip cache's latch, so the two are always cleared together.
  const oncallServiceCache = createOncallServiceCache({
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  // A service's cost: the context panel's lines and *Show Cost of a Service…*.
  // Its own latch key; cleared with the other service caches and on disconnect.
  const costCache = createCostCache({
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  const oncallChip = createOncallChipController({
    item: deps.window.createStatusBarItem(2, 97),
    cache: oncallCache,
    enabled: () => settings.oncallShowStatusBarItem(),
    isConnected: () => connection.current().kind === "connected",
    now: () => Date.now(),
    every: (ms, fn) => {
      const handle = setInterval(fn, ms);
      return { dispose: () => clearInterval(handle) };
    },
  });
  ctx.subscriptions.push({ dispose: () => oncallChip.dispose() });

  // The approvals queue: approvals.list reads the Gateway's queue of writes
  // outside agents proposed, and reaches no model, so it sits outside the
  // egress gate. Read on connect, on focus, on approvals.changed and as a
  // proposal lapses, with a poll behind them; approving stays
  // at the terminal. Notices go to the commands, built further down.
  let announceApproval: (n: ApprovalsNotice) => void = () => {};
  const approvalsCache = createApprovalsQueueCache({
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  const approvals = createApprovalsController({
    item: deps.window.createStatusBarItem(2, 96),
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
  const windowStateSub = deps.window.onDidChangeWindowState?.((e) => {
    if (e.focused) {
      oncallChip.focused();
      approvals.focused();
    }
  });
  if (windowStateSub !== undefined) ctx.subscriptions.push(windowStateSub);

  let hitlSubscription: DisposableLike | undefined;
  let connectorConfigSubscription: DisposableLike | undefined;
  let egressSubscription: DisposableLike | undefined;
  let approvalsSubscription: DisposableLike | undefined;
  // Re-point the push subscriptions at the client this connection produced.
  // Both are torn down first: the old ones belong to a client that is gone, and
  // leaving them attached would double-deliver every request after a reconnect.
  const resubscribe = (): void => {
    const c = nimbus();
    if (c === undefined) return;
    disposeQuietly(hitlSubscription);
    hitlSubscription = c.subscribeHitl((req) => {
      void hitlRouter.handle(req);
    });
    disposeQuietly(connectorConfigSubscription);
    connectorConfigSubscription = c.subscribeConnectorConfigChanged(() => {
      connectorRefresh.trigger();
      oncallChip.connectorConfigChanged();
    });
    disposeQuietly(egressSubscription);
    egressSubscription = c.subscribeEgressAppended((ev) => {
      latestHeadId = ev.headId;
      egressFeed.trigger();
    });
    disposeQuietly(approvalsSubscription);
    approvalsSubscription = c.subscribeApprovalsChanged((ev) => approvals.changed(ev));
  };

  // Fire-and-forget: the caller is a state listener and must not be held open
  // by a spawn. `autoStartInFlight` is cleared in the `finally` so a failed
  // spawn does not wedge every later disconnect out of ever retrying.
  const beginAutoStart = (socketPath: string): void => {
    autoStartInFlight = true;
    void (async (): Promise<void> => {
      try {
        const r = await autoStart.spawn(socketPath);
        if (r.kind === "ok") {
          await connection.reconnectNow();
        } else if (r.kind === "spawn-error") {
          log.error(`Auto-start failed: ${r.message}`);
        } else {
          log.warn(`Auto-start timeout waiting for ${r.socketPath}`);
        }
      } finally {
        autoStartInFlight = false;
      }
    })();
  };

  // The agent-kit hint: folder 0 only, read from disk, never sent anywhere.
  const folder0 = (): WorkspaceFolderLike | undefined => deps.workspace.workspaceFolders?.[0];
  // Types a command into a `Nimbus` terminal in folder 0 without running it:
  // the user reads it and presses Enter themselves. Shared by the agent-kit
  // hint and the approvals tab.
  const openTerminalTyped =
    deps.openTerminalWithCommand ??
    ((cmd: string): void => {
      const cwd = folder0()?.uri.fsPath;
      const terminal = vscode.window.createTerminal(
        cwd === undefined ? { name: "Nimbus" } : { name: "Nimbus", cwd },
      );
      terminal.sendText(cmd, false);
      terminal.show();
    });
  const agentKit = createAgentKit({
    window: deps.window,
    readMcpJson: async () => {
      if (deps.readMcpJson !== undefined) return await deps.readMcpJson();
      const f = folder0();
      return f === undefined ? { kind: "unreadable" } : await readWorkspaceMcpJson(f.uri.fsPath);
    },
    folder: () => {
      const f = folder0();
      if (f === undefined) return undefined;
      return {
        name: f.name ?? basename(f.uri.fsPath),
        multiRoot: (deps.workspace.workspaceFolders?.length ?? 0) > 1,
      };
    },
    isTrusted: () => deps.workspace.isTrusted,
    isConnected: () => connection.current().kind === "connected",
    workspaceState: ctx.workspaceState,
    globalState: ctx.globalState,
    openTerminalWithCommand: openTerminalTyped,
    log,
  });
  // Started untrusted, the hint waits for this; the kit's own session flag
  // keeps a later grant or reconnect from showing it twice.
  const trustSub = deps.workspace.onDidGrantWorkspaceTrust?.(() => void agentKit.maybeHint());
  if (trustSub !== undefined) ctx.subscriptions.push(trustSub);

  const stateSub = connection.onState((s) => {
    renderStatusBar(s);
    if (s.kind !== "connected") egressFeed.dispose();
    void deps.commands.executeCommand("setContext", "nimbus.connected", s.kind === "connected");
    if (s.kind === "connected") {
      resubscribe();
      // The catalog and deploy checks belong to the Gateway that produced them.
      dropServiceCaches();
      // After the caches are dropped, so the chip's first read is not fenced.
      oncallChip.connected();
      approvals.connected();
      void agentKit.maybeHint();
      log.info(`Nimbus connected to Gateway at ${s.socketPath}`);
      return;
    }
    oncallChip.disconnected();
    // The chip's disconnect cleared its cache and so the shared latch.
    oncallServiceCache.clear();
    costCache.clear();
    approvals.disconnected();
    if (s.kind === "disconnected" && settings.autoStartGateway() && !autoStartInFlight) {
      beginAutoStart(s.socketPath);
    }
  });
  ctx.subscriptions.push(
    { dispose: () => stateSub.dispose() },
    {
      dispose: () => {
        if (hitlSubscription !== undefined) hitlSubscription.dispose();
      },
    },
    {
      dispose: () => {
        if (connectorConfigSubscription !== undefined) connectorConfigSubscription.dispose();
      },
    },
    { dispose: () => disposeQuietly(egressSubscription) },
    { dispose: () => disposeQuietly(approvalsSubscription) },
  );

  const cfgSub = deps.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("nimbus")) {
      renderStatusBar(connection.current());
    }
    if (e.affectsConfiguration("nimbus.agents")) agentsView.refresh();
    if (e.affectsConfiguration("nimbus.oncall")) oncallChip.settingChanged();
    if (e.affectsConfiguration("nimbus.approvals")) approvals.settingChanged();
    if (e.affectsConfiguration("nimbus.statusBarPollMs")) {
      clearInterval(egressTimer);
      egressTimer = setInterval(pollStatusBar, settings.statusBarPollMs());
    }
  });
  ctx.subscriptions.push(cfgSub);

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
    void deps.commands.executeCommand("setContext", name, value);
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
    activeAgentId: () => activeAgent,
  });
  // Read-only: workflowList / workflowListRuns reach no model, so this view
  // stays clear of the egress pre-flight gate by construction.
  // The live client, or undefined unless connected; read per call, never captured.
  // Declared here, before the first view that reads it.
  const connectedClient = (): NimbusClient | undefined =>
    connection.current().kind === "connected" ? nimbus() : undefined;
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
  const gitApi = deps.git ?? createRealGitApi(log);
  // The forge repository a path (a file, or a repository root) belongs to, read
  // from its repository's remote. Shared by Open Referenced Item and the
  // context panel's Service signal.
  const forgeInRepos = (
    repos: readonly GitRepositoryLike[],
    fileName: string,
  ): ForgeRepo | undefined =>
    forgeOfRepository(repoContaining(repos, fileName), settings.branchForgeHosts());
  // A repository ROOT is not inside itself, so it is matched exactly, never by
  // the file-containment lookup above.
  const forgeForRoot = async (repoRoot: string): Promise<ForgeRepo | undefined> => {
    const api = await gitApi();
    return forgeOfRepository(
      findRepoByRoot(api?.repositories() ?? [], repoRoot),
      settings.branchForgeHosts(),
    );
  };
  const forgeForPath = async (fileName: string): Promise<ForgeRepo | undefined> => {
    const api = await gitApi();
    return forgeInRepos(api?.repositories() ?? [], fileName);
  };
  // The service catalog and deploy checks: read-only Gateway calls that reach
  // no model, so outside the egress gate. Built once; the context panel, hover,
  // branch view and reconnect handling share these.
  const servicesClient = () => (connection.current().kind === "connected" ? nimbus() : undefined);
  const catalogCache = createCatalogCache({ client: servicesClient, now: () => Date.now(), log });
  const deployCheckCache = createDeployCheckCache({
    client: servicesClient,
    now: () => Date.now(),
    log,
  });
  const flagsCache = createFlagsCache({
    client: servicesClient,
    now: () => Date.now(),
    log,
  });
  // Your branch's Deploy check group, from the catalog; its last-known lists
  // are dropped with the caches so a new Gateway never shows the old one's.
  const declaredServices = createDeclaredServices({ catalog: catalogCache });
  // The latest Terraform drift check, read through the raw client (it reaches
  // no model). Its latch key is cleared with the others on reconnect.
  const iacDriftCache = createIacDriftCache({
    client: () => nimbus(),
    now: () => Date.now(),
    log,
    latch: unsupportedLatch,
  });
  // The people met in this window (reviewers, owners, you) and the person
  // cards read for them: both belong to the Gateway that named them, so a
  // reconnect clears them with the caches above. The reviewer rows rely on
  // this, since Your branch does not hand the registry an empty list on
  // reconnect; it only stops resolving its old rows.
  const knownPeople = createKnownPeople();
  const personCache = createPersonCache({
    client: connectedClient,
    now: () => Date.now(),
  });
  dropServiceCaches = (): void => {
    knownPeople.clear();
    personCache.clear();
    iacDriftCache.clear();
    oncallCache.clear();
    oncallServiceCache.clear();
    costCache.clear();
    catalogCache.clear();
    deployCheckCache.clear();
    flagsCache.clear();
    declaredServices.clear();
    unsupportedLatch.clear();
  };

  // Your branch. Every read is the LOCAL index (items.resolve, items.reviews,
  // index.queryItems) — no forge request and no model — so, like the
  // Connectors view, none of it goes through the egress gate.
  //
  // The git API resolves asynchronously; until it does the watcher sees no
  // repositories and says so.
  let branchGit: GitApiLike | undefined;
  const branchActiveFile = (): string | undefined => {
    const editor = deps.window.activeTextEditor;
    return editor?.document.uri.scheme === "file" ? editor.document.fileName : undefined;
  };
  const branchWatcher = createBranchWatcher({
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    repositories: () => branchGit?.repositories() ?? [],
    activeFileName: branchActiveFile,
    forgeHosts: () => settings.branchForgeHosts(),
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const handle = setTimeout(fn, ms);
      return { dispose: () => clearTimeout(handle) };
    },
    log,
    // Like the other polls: a dead socket found here reconnects. The manager
    // ignores anything that is not a transport failure.
    onReadError: (e) => connection.noteTransportFailure(e),
  });
  ctx.subscriptions.push({ dispose: () => branchWatcher.dispose() });

  // The review walkthrough: Next / Previous step through the PR's review
  // threads in the editor. "Handled" is the user's own bookkeeping, kept in
  // workspaceState and never sent anywhere — and never the forge's "resolved".
  const handledStore = createHandledStore(ctx.workspaceState);
  // Per workspace, like the marks: a view preference, not a setting.
  const SHOW_HANDLED_KEY = "nimbus.branch.showHandled";
  const showHandled = (): boolean => ctx.workspaceState.get<unknown>(SHOW_HANDLED_KEY) === true;
  const syncShowHandledContext = (): void => {
    void deps.commands.executeCommand("setContext", "nimbus.branch.showingHandled", showHandled());
  };
  syncShowHandledContext();
  const ownStepPresenter = (): StepPresenter => {
    const real = createStepPresenter(log);
    ctx.subscriptions.push(real);
    return real;
  };
  const stepPresenter = deps.stepPresenter ?? ownStepPresenter();

  const currentMarks = (): HandledMarks => {
    const s = branchWatcher.current();
    if (s.kind !== "ready" || s.pr === undefined) return new Map();
    return handledStore.marks(prKeyOf(s.forge.service, s.pr.id));
  };
  // Both lists are repo-relative and already materialised by the git
  // extension — no subprocess on a step. Staged counts: a staged edit moves
  // lines just as surely as an unstaged one.
  const branchFileChanged = (repoRoot: string, path: string): boolean => {
    const repo = (branchGit?.repositories() ?? []).find((r) => sameFile(r.rootPath, repoRoot));
    if (repo === undefined) return false;
    const slashed = (p: string): string => p.replaceAll("\\", "/");
    const want = slashed(path);
    return [...repo.changedPathsNow(), ...repo.stagedPathsNow()].some((p) => slashed(p) === want);
  };
  // Every key is looked up in the current snapshot: a command never acts on a
  // thread, path or URL its caller handed it.
  const findThread = (
    key: string,
  ): { prKey: string; thread: ReviewThread; prUrl: string | null } | undefined => {
    const s = branchWatcher.current();
    if (s.kind !== "ready" || s.pr === undefined) return undefined;
    const thread = s.reviews?.threads.find((t) => t.key === key);
    if (thread === undefined) return undefined;
    return { prKey: prKeyOf(s.forge.service, s.pr.id), thread, prUrl: s.pr.url };
  };
  const NO_THREAD = "Nimbus: no review thread selected — step to one with Next Review Comment.";
  const shownThreadFor = (key: string, source: "walk" | "view" | "either") => {
    if (source === "walk") return walk.shown(key);
    if (source === "view") return branchView.shown(key);
    return newerShown(walk.shown(key), branchView.shown(key));
  };
  const setThreadHandled = async (
    key: string,
    handled: boolean,
    reshow: boolean,
    source: "walk" | "view" | "either",
  ) => {
    const current = findThread(key);
    // Marking records the thread as the clicked surface last showed it, so a
    // reply that landed after the render still re-opens it (shown.ts). A
    // snapshot from a PR that is no longer current marks nothing.
    const found = handled
      ? threadToMark(shownThreadFor(key, source), branchWatcher.current(), key)
      : current;
    if (current === undefined || found === undefined) {
      const s = branchWatcher.current();
      if (s.kind !== "ready" || s.pr === undefined) {
        // The branch moved on (or lost its PR) since the thread was shown.
        void deps.window.showInformationMessage(NO_THREAD, {});
        return;
      }
      log.debug("Your branch: no review thread on this branch has that key; nothing marked");
      return;
    }
    // The mark is the thread's entry ids as shown: any other entry re-opens it,
    // however late the index picks it up and whatever its timestamp says.
    if (handled) await handledStore.mark(found.prKey, key, markOf(found.thread));
    else await handledStore.unmark(found.prKey, key);
    branchView.refresh();
    // The panel's "N comments left" counts the same marks.
    contextView?.branchChanged();
    // Clicked in the card: show it again, updated — but only while the step
    // is still on that thread's line, or the hover would pop up elsewhere.
    const active = walk.active();
    if (reshow && active?.key === key && active.anchor !== undefined) {
      await stepPresenter.showHover();
    }
  };
  const openThreadOnForge = async (key: string): Promise<void> => {
    const found = findThread(key);
    if (found === undefined) {
      log.debug("Your branch: no review thread on this branch has that key; nothing opened");
      return;
    }
    const raw = found.thread.root.url;
    const url = safeExternalUrl(raw) ?? safeExternalUrl(found.prUrl);
    if (url !== undefined) {
      await openExternalUrl(url);
      return;
    }
    if (raw || found.prUrl) {
      void deps.window.showWarningMessage("Nimbus: refused to open a link that isn't http(s).");
      return;
    }
    void deps.window.showInformationMessage("Nimbus: this thread has no link to open.", {});
  };
  const walk = createWalkController({
    state: () => branchWatcher.current(),
    marks: (prKey) => handledStore.marks(prKey),
    showHandled,
    fileChanged: branchFileChanged,
    looksBinary: looksBinaryFile,
    presenter: stepPresenter,
    pickAction: async (items) =>
      (
        await deps.window.showQuickPick(
          items.map((label) => ({ label })),
          { placeHolder: "Review thread" },
        )
      )?.label,
    onAction: (action, key) => {
      if (action === "open") return openThreadOnForge(key);
      // Built further down, after the openers it needs; only ever called later,
      // from a Quick Pick the user answers.
      if (action === "draft") return reviewCommands.draftReply(key);
      return setThreadHandled(key, action === "mark", false, "walk");
    },
    // The view's arrow-right row follows the step.
    onActiveChange: () => branchView.refresh(),
    info: (msg) => {
      void deps.window.showInformationMessage(msg, {});
    },
    now: () => Date.now(),
  });
  const branchView = createBranchView({
    connection,
    watcher: branchWatcher,
    commentView: () => ({
      marks: currentMarks(),
      showHandled: showHandled(),
      activeKey: walk.active()?.key,
    }),
    deployCheck: {
      // Synchronous, from the catalog's fresh read. A cold catalog starts a read
      // here (never awaited) and the view refreshes when it fills.
      declaredServices,
      check: (service, branch) => deployCheckCache.get(service, branch),
    },
    // Each load replaces the reviewers it last handed on, none included.
    onReviewers: (p) =>
      knownPeople.replace(
        "reviewer",
        p.map((r) => ({ personId: r.personId, name: r.label })),
      ),
  });
  ctx.subscriptions.push(catalogCache.onDidFill(() => branchView.refresh()));
  // A cost read that outlived the panel's 2 s wait lands here: repaint so its
  // line shows without waiting for the next cursor move. recollect() no-ops
  // while the panel is hidden, disabled or disposed.
  ctx.subscriptions.push(costCache.onDidFill(() => contextView?.recollect()));

  // onDidChange fires on every working-tree update (a keystroke's save, a
  // stage), so a repository ticks the watcher only when what the watcher
  // reads from it moved: its branch, or its chosen remote's fetch URL.
  const branchGitKey = (repo: GitRepositoryLike): string =>
    JSON.stringify([
      repo.branch() ?? null,
      chooseRemote(repo.remotes(), repo.upstreamRemote())?.fetchUrl ?? null,
    ]);
  let branchGitDisposed = false;
  let branchOpenSub: DisposableLike | undefined;
  const branchRepoSubs: DisposableLike[] = [];
  const attachBranchRepos = (): void => {
    for (const previous of branchRepoSubs.splice(0)) previous.dispose();
    if (branchGitDisposed) return;
    for (const repo of branchGit?.repositories() ?? []) {
      let last = branchGitKey(repo);
      branchRepoSubs.push(
        repo.onDidChange(() => {
          const next = branchGitKey(repo);
          if (next === last) return;
          last = next;
          void branchWatcher.tick();
        }),
      );
    }
  };
  const wireBranchGit = async (): Promise<void> => {
    const api = await gitApi();
    if (branchGitDisposed || api === undefined) return;
    branchGit = api;
    branchOpenSub = api.onDidOpenRepository(() => {
      attachBranchRepos();
      void branchWatcher.tick();
    });
    attachBranchRepos();
    await branchWatcher.tick();
  };
  wireBranchGit().catch((e: unknown) => log.warn(`Your branch: git wiring failed: ${errMsg(e)}`));
  ctx.subscriptions.push({
    dispose: () => {
      branchGitDisposed = true;
      branchOpenSub?.dispose();
      for (const s of branchRepoSubs.splice(0)) s.dispose();
    },
  });

  const buildStatusItem = deps.window.createStatusBarItem(2, 98);
  const buildStatusBar = createBuildStatusBarController(buildStatusItem, () => Date.now());
  ctx.subscriptions.push(buildStatusBar);
  // Replaced on every connection change: a reconnect re-baselines, so a run
  // that finished while the Gateway was away is not announced as news.
  let buildNotifier = createBuildNotifier(() => Date.now());

  const openExternalUrl = async (url: string): Promise<void> => {
    try {
      await vscode.env.openExternal(vscode.Uri.parse(url));
    } catch (e) {
      log.warn(`openExternal failed: ${errMsg(e)}`);
    }
  };

  const OPEN_RUN = "Open run";
  const SHOW_BRANCH = "Show Your branch";
  const announceBuild = async (s: BranchState): Promise<void> => {
    const notice = buildNotifier.observe(s);
    // Observed whatever the setting says, so turning notifications back on
    // does not announce a run that finished while they were off.
    if (notice === undefined || !settings.branchNotifyBuildFinished()) return;
    const url = safeExternalUrl(notice.runUrl);
    const failed = s.kind === "ready" && s.run?.conclusion === "failure";
    const actions = [...(url === undefined ? [] : [OPEN_RUN]), ...(failed ? [SHOW_BRANCH] : [])];
    const pick = notice.ok
      ? await deps.window.showInformationMessage(notice.message, {}, ...actions)
      : await deps.window.showWarningMessage(notice.message, {}, ...actions);
    if (pick === OPEN_RUN && url !== undefined) await openExternalUrl(url);
    else if (pick === SHOW_BRANCH) await deps.commands.executeCommand("nimbus.branchView.focus");
  };

  // An editor switch matters to the watcher only when it lands in another
  // repository (or while nothing is shown yet): within one repository the
  // branch is the same, and a file outside every repository keeps the last one.
  const branchEditorMovedRepo = (): boolean => {
    const s = branchWatcher.current();
    if (s.kind !== "ready") return true;
    const file = branchActiveFile();
    if (file === undefined) return false;
    const root = repoContaining(branchGit?.repositories() ?? [], file)?.rootPath;
    return root !== undefined && root !== s.repoRoot;
  };

  const branchSubs = [
    // On every completed tick, not only on a change: checkedAt is outside the
    // watcher's change test, so the "checked" / "updated" ages would freeze.
    branchWatcher.onTick(() => branchView.refresh()),
    branchWatcher.onTick((s) => buildStatusBar.update(s, settings.branchShowStatusBarItem())),
    // A branch or PR change (or the thread vanishing) ends the step.
    branchWatcher.onChange((s) => walk.onStateChange(s)),
    branchWatcher.onChange(() => contextView?.branchChanged()),
    branchWatcher.onChange((s) => {
      announceBuild(s).catch((e: unknown) =>
        log.warn(`Your branch: build notice failed: ${errMsg(e)}`),
      );
    }),
    connection.onState(() => {
      buildNotifier = createBuildNotifier(() => Date.now());
      branchWatcher.reset();
      void branchWatcher.tick();
    }),
    deps.window.onDidChangeActiveTextEditor(() => {
      if (branchEditorMovedRepo()) void branchWatcher.tick();
    }),
    deps.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("nimbus.branch")) return;
      // The watcher publishes only on a state change, so a toggled setting
      // is applied here; forgeHosts can change what the remote resolves to.
      buildStatusBar.update(branchWatcher.current(), settings.branchShowStatusBarItem());
      void branchWatcher.tick();
    }),
  ];
  for (const sub of branchSubs) ctx.subscriptions.push(sub);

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
      deps.window.registerTreeDataProvider(
        viewId,
        applyThemeIcons(view, (id) => new vscode.ThemeIcon(id)),
      ),
      { dispose: () => view.dispose() },
    );
  }
  // Created rather than registered: the context panel's Sources row reveals a
  // connector's row in it, and only a TreeView can reveal.
  const connectorsTree = deps.window.createTreeView("nimbus.connectorsView", {
    treeDataProvider: applyThemeIcons(connectorsView, (id) => new vscode.ThemeIcon(id)),
  });
  ctx.subscriptions.push(connectorsTree, { dispose: () => connectorsView.dispose() });

  // Incidents: the Gateway's local incident records, read through the raw
  // client — they reach no model, so the view and its commands are ungated.
  // The client is the connection's own (the same object for its life), which
  // is how the commands tell a reconnect from a retry. Its incident.* latches
  // are cleared on reconnect with the other service caches.
  const incidentsClient = () => (connection.current().kind === "connected" ? nimbus() : undefined);
  // Which Gateway version each client object talks to, read once per client
  // (a reconnect is a new client); fronts the features that need 12.13.0.
  const versionGate = createVersionGate({ timeoutMs: 3_000, log });
  const incidents = createIncidentsView({
    connection,
    client: incidentsClient,
    latch: unsupportedLatch,
    now: () => Date.now(),
    log,
  });
  // Created rather than registered: its visibility events drive the 5-minute
  // refresh, which runs only while the view is on screen.
  const incidentsTree = deps.window.createTreeView("nimbus.incidentsView", {
    treeDataProvider: applyThemeIcons(incidents.view, (id) => new vscode.ThemeIcon(id)),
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
    { dispose: () => incidentsRefresh.dispose() },
    { dispose: () => incidents.dispose() },
  );
  const revealConnector = createConnectorRevealer({
    executeCommand: (id) => Promise.resolve(deps.commands.executeCommand(id)),
    rowFor: (serviceId) => connectorsView.rowFor(serviceId),
    reveal: (item, options) => Promise.resolve(connectorsTree.reveal(item, options)),
  });
  contextView = registerContextView({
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
    connectorHealth: () => connectorHealth,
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
  ctx.subscriptions.push(contextView);

  const openReadonlyJson = deps.openReadonlyJson ?? createReadonlyJsonOpener(ctx);
  const openSource = deps.openSource ?? createSourceOpener();
  const saveJson = deps.saveJson ?? createProofSaver();
  const realUntitled = createUntitledOpener();
  const injectedUntitled = deps.openUntitled;
  const openUntitled = async (opts: { fileName: string; content: string }): Promise<void> => {
    await (injectedUntitled ?? realUntitled)(opts);
  };
  const openDiff = deps.openDiff ?? createDiffOpener(ctx);
  // Your branch: Suggest a fix and Draft reply, both model calls under the
  // "review" gate kind. The client is resolved at call time, so a reconnect
  // never leaves these holding a closed one.
  const writeClipboard =
    deps.writeClipboard ??
    ((text: string) => Promise.resolve(vscode.env.clipboard.writeText(text)));
  const reviewCommands = createReviewCommands({
    state: () => branchWatcher.current(),
    invoke: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : gateRawAgentInvoke(client, egressGate, "review", runWithProgress);
    },
    agent: () => settings.askAgent(),
    textOf: async (absPath) => {
      try {
        return (await deps.workspace.openTextDocument(absPath)).getText();
      } catch (e) {
        log.debug(`Your branch: could not read a commented file: ${errMsg(e)}`);
        return undefined;
      }
    },
    looksBinary: looksBinaryFile,
    realpath: async (p) => {
      try {
        return await nodeRealpath(p);
      } catch {
        return undefined;
      }
    },
    fileChanged: branchFileChanged,
    fileDirty: (root, p) => isFileDirty(deps.workspace.textDocuments, root, p),
    openDiff,
    // The real opener hands back a reader of the live buffer, so Copy and open
    // takes the draft as the user edited it; an injected one cannot.
    openUntitled:
      injectedUntitled === undefined
        ? realUntitled
        : async (opts) => {
            await injectedUntitled(opts);
            return undefined;
          },
    copy: writeClipboard,
    // Unlike openExternalUrl, this says whether the browser opened, so Draft
    // reply can tell the user when it did not.
    openExternal: async (url) => {
      try {
        return await vscode.env.openExternal(vscode.Uri.parse(url));
      } catch (e) {
        log.warn(`openExternal failed: ${errMsg(e)}`);
        return false;
      }
    },
    window: deps.window,
    log,
  });
  // Computed here because it needs the real editor's Position→offset mapping;
  // the shim's TextEditorLike deliberately stays narrow.
  const selectionOffsets =
    deps.selectionOffsets ??
    ((): { start: number; end: number } | undefined => {
      const editor = vscode.window.activeTextEditor;
      if (editor === undefined || editor.selection.isEmpty) return undefined;
      return {
        start: editor.document.offsetAt(editor.selection.start),
        end: editor.document.offsetAt(editor.selection.end),
      };
    });

  const scm = createScmCommands({
    git: gitApi,
    client: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : {
            agentInvoke: gateRawAgentInvoke(client, egressGate, "scm", runWithProgress),
            egressProveWindow: (p) => client.egressProveWindow(p),
          };
    },
    window: deps.window,
    agent: () => settings.askAgent(),
    skipSecretFiles: () => settings.scmSkipSecretFiles(),
    egressProofTrailer: () => settings.scmEgressProofTrailer(),
    selectionOffsets,
    openReadonly: openReadonlyJson,
    openUntitled,
    openDiff,
    log,
  });

  // Its own invoker, bound to "prDescription": the SCM trio's "Always send
  // here" must not silently cover a command that sends more (commit messages
  // and the template as well as the diff).
  const prCommands = createPrCommands({
    git: gitApi,
    invoke: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : gateRawAgentInvoke(client, egressGate, "prDescription", runWithProgress);
    },
    agent: () => settings.askAgent(),
    skipSecretFiles: () => settings.scmSkipSecretFiles(),
    forgeHosts: () => settings.branchForgeHosts(),
    branchState: () => branchWatcher.current(),
    templateFs: {
      realpath: async (p) => {
        try {
          return await nodeRealpath(p);
        } catch {
          return undefined;
        }
      },
      readRegularFile,
    },
    activeFile: branchActiveFile,
    openUntitled:
      injectedUntitled === undefined
        ? realUntitled
        : async (opts) => {
            await injectedUntitled(opts);
            return undefined;
          },
    copy: writeClipboard,
    openExternal: async (url) => {
      try {
        // The string itself, not Uri.parse(url): parsing decodes the query's
        // escapes and the opener re-encodes without them, so a title holding
        // "&" or "+" would arrive cut or altered. The extension host's openUri
        // accepts a string and opens it exactly as given.
        return await vscode.env.openExternal(url as unknown as vscode.Uri);
      } catch (e) {
        log.warn(`openExternal failed: ${errMsg(e)}`);
        return false;
      }
    },
    window: deps.window,
    log,
  });

  const briefNamespaces = createNamespaceStore(ctx.workspaceState);

  // Briefs answer questions about a file in a repo. An untitled buffer, a
  // virtual document, or one of our own read-only brief tabs is not one, and a
  // ref like "Untitled-1" is not something the Gateway can look up. The hover
  // already draws this line (real-hover.ts SELECTOR); this is the same rule for
  // the commands.
  const activeFileEditor = (): TextEditorLike | undefined => {
    const editor = deps.window.activeTextEditor;
    return editor?.document.uri.scheme === "file" ? editor : undefined;
  };

  // The service catalog as the pickers see it: the active file's repository's
  // services, then every one, or why there are none. Never rejects. An empty
  // catalog is still `ok` — the scope pick says so itself.
  const catalogScope = async (): Promise<ScopeList> => {
    try {
      const read = await catalogCache.get();
      if (read.kind === "disconnected") {
        return { ok: false, reason: "not connected to the Gateway" };
      }
      if (read.kind === "unsupported") {
        return { ok: false, reason: "this Gateway has no service catalog" };
      }
      if (read.kind === "failed") return { ok: false, reason: read.message };
      const all = read.read.services;
      const editor = activeFileEditor();
      const forge = editor === undefined ? undefined : await forgeForPath(editor.document.fileName);
      return {
        ok: true,
        repo: forge === undefined ? [] : servicesForRepo(all, repoUrn(forge)),
        all,
      };
    } catch (e) {
      log.debug(`service picker catalog failed: ${errMsg(e)}`);
      return { ok: false, reason: errMsg(e) };
    }
  };

  // The catalog behind the service pickers (the per-service briefs and Show
  // Feature Flags), over catalogScope. undefined — only *All services* / *All
  // flags* offered — when disconnected, on an older Gateway with no catalog
  // (`unsupported`), when the read failed, or when the catalog is empty.
  const servicePickCatalog = async (): Promise<
    { repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined
  > => {
    const r = await catalogScope();
    return r.ok && r.all.length > 0 ? { repo: r.repo, all: r.all } : undefined;
  };

  const briefCommands = createBriefCommands({
    briefs: () => {
      const client = nimbus();
      return client === undefined ? undefined : gateRawBriefs(client, egressGate, runWithProgress);
    },
    activeEditor: activeFileEditor,
    roots: egressRoots,
    repoRelative: async (fileName) => {
      const api = await gitApi();
      const repo = repoContaining(api?.repositories() ?? [], fileName);
      return repo === undefined ? undefined : toRelativeRef(fileName, [repo.rootPath]);
    },
    wordAtCursor: () => {
      const editor = vscode.window.activeTextEditor;
      if (editor === undefined) return undefined;
      const range = editor.document.getWordRangeAtPosition(editor.selection.active);
      return range === undefined ? undefined : editor.document.getText(range);
    },
    services: servicePickCatalog,
    now: () => Date.now(),
    openReadonly: openReadonlyJson,
    namespaces: briefNamespaces,
    defaultNamespace: () => settings.defaultNamespace(),
    window: deps.window,
    log,
    onOwnership: (b) => knownPeople.replace("owner", ownershipPeople(b)),
    connection: connectedClient,
  });

  // A workflow run is agent-bound — the Gateway expands saved steps into model
  // prompts — so it goes through the same choke point as every other send. The
  // gate is awaited BEFORE the stream starts: a run that has begun has already
  // reached the model, and cancelling it only takes effect at the next step
  // boundary. workflowList / workflowCancel are not gated (read-only, and
  // stopping egress respectively).
  const workflowOutput = deps.window.createOutputChannel("Nimbus Workflow Runs");
  ctx.subscriptions.push(workflowOutput);
  const workflowCommands = createWorkflowCommands({
    listWorkflows: async () => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      const { workflows } = await client.workflowList();
      return workflows;
    },
    runWorkflow: async (params, manifest, meta) => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      return gateRawWorkflowRun(client, egressGate)(params, manifest, meta);
    },
    output: workflowOutput,
    openReadonly: openReadonlyJson,
    withCancellableProgress: runWithCancellableProgress,
    window: deps.window,
    log,
  });

  // The flag hover: local-index reads only (flags.list, flags.show), no model,
  // so outside the egress gate. A hover may wait, so a cold catalog is awaited.
  const flagHover = createFlagHover({
    enabled: () => settings.showFlagHover(),
    servicesFor: async (absPath) => {
      const forge = forgeInRepos(branchGit?.repositories() ?? [], absPath);
      if (forge === undefined) return [];
      const cached = catalogCache.peek();
      let services = cached?.services;
      if (services === undefined) {
        const r = await catalogCache.get();
        if (r.kind !== "ok") return [];
        services = r.read.services;
      }
      return servicesForRepo(services, repoUrn(forge))
        .filter((s) => s.declared)
        .map((s) => s.id);
    },
    flags: flagsCache,
    show: async (key) => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      return await client.flagsShow(key);
    },
    safeUrl: safeExternalUrl,
    settle: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log,
  });

  // whyPeek is NOT routed through the egress gate, and that exemption is on
  // evidence: it takes no timeoutMs, returns synchronously, and carries no
  // `brief` string or AgentBriefBase — it never reaches a model. See
  // test/unit/egress-choke-point.test.ts, which asserts it is the ONLY one.
  const peekHover = createPeekHover({
    // Applied by the controller before anything is sent OR rendered, so the
    // hover's "Why? →" link carries the same safe ref the RPC does.
    relativise: (ref) => toRelativeRef(ref, egressRoots()),
    peek: async (p) => {
      const client = nimbus();
      if (client === undefined) throw new Error("Nimbus: not connected to the Gateway.");
      // `p.ref` is already relative; whyParams applies the remaining conversion,
      // since the Gateway counts lines from 1 while VS Code counts from 0.
      return await client.agentsWhyPeek(whyParams(p));
    },
    enabled: () => settings.showHoverBlame(),
    // Synchronous on purpose: the git API reference and the catalog cache are
    // both already in memory, so the hover never waits on the Gateway for this
    // line. A cold cache is filled in the background for the next hover.
    serviceLine: (absPath) => {
      const forge = forgeInRepos(branchGit?.repositories() ?? [], absPath);
      if (forge === undefined) return undefined;
      const read = catalogCache.peek();
      if (read === undefined) {
        void catalogCache.get();
        return undefined;
      }
      const summary = ownerSummary(servicesForRepo(read.services, repoUrn(forge)));
      return summary === undefined ? undefined : `Service: ${summary}`;
    },
    // The review card owns the walkthrough's active line; blame yields
    // exactly where the card answers, and nowhere else.
    suppressed: (t) => walk.card(t.ref, t.line) !== undefined,
    settle: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log,
  });
  // The review card, registered before the blame hover. Each holds the line
  // alone: blame is suppressed exactly where the card answers.
  ctx.subscriptions.push(
    registerFlagsHover({ hover: flagHover }),
    (deps.registerBranchHover ?? registerBranchHover)((absPath, line0) =>
      walk.card(absPath, line0),
    ),
    registerWhyPeekHover({ hover: peekHover, log }),
  );

  const quickActions = createQuickActions({
    window: deps.window,
    commands: deps.commands,
    codeLensEnabled: settings.codeLensEnabled,
    approvalsNotify: settings.approvalsNotify,
  });

  const register = (id: string, handler: (...args: unknown[]) => unknown): void => {
    ctx.subscriptions.push(deps.commands.registerCommand(id, handler));
  };

  // Every connector RPC reaches no model (sync/config/auth/reindex control
  // plumbing, not agent invocation), so this surface sits outside the egress
  // gate exactly as the sidebar's other read-only views do.
  const connectorCommands = createConnectorCommands({
    window: deps.window,
    ops: connectorOps,
    refresh: () => connectorsView.refresh(),
    log,
  });
  for (const [id, handler] of Object.entries(connectorCommands)) {
    ctx.subscriptions.push(
      deps.commands.registerCommand(id, (node?: unknown) => void handler(node)),
    );
  }
  ctx.subscriptions.push(
    deps.commands.registerCommand("nimbus.refreshConnectors", () => connectorsView.refresh()),
  );

  // The reset New Conversation and the session commands share. `newConversation`
  // awaits the in-flight reply's cancel, which rejects on a severed connection —
  // and a reset that stopped there would leave the cleared session as the
  // current one. The first call has already dropped the reply, so a second one
  // has nothing to cancel: it clears the store and resets the webview.
  const resetChat = async (ctl: ChatController): Promise<void> => {
    activeAgent = undefined;
    attachEntry.reset();
    try {
      await ctl.newConversation();
    } catch (e) {
      log.warn(`new conversation: stopping the reply failed: ${errMsg(e)}`);
      await ctl.newConversation();
    }
    agentsView.refresh();
  };

  // Resume a session in the chat panel and bring the panel forward: on an
  // already-open panel ensureChatController() returns the cached controller
  // without revealing it, so a resume from the sidebar behind another tab
  // would otherwise look like nothing happened.
  const openSession = async (sessionId: string): Promise<void> => {
    // Already showing it: just bring it forward, since a resume would cancel
    // a reply in flight there.
    if (chatController !== undefined && sessionStore.get() === sessionId) {
      chatPanelFactory.current()?.reveal();
      return;
    }
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    attachEntry.reset();
    chatPanelFactory.current()?.reveal();
    await ctl.resume(sessionId, settings.transcriptHistoryLimit());
  };

  // Session management (rename, pin, search, export, clear) reaches no model:
  // every RPC is the Gateway's own session store, so none of it is gated.
  const sessionCommands = createSessionCommands({
    window: deps.window,
    client: () => nimbus(),
    currentSessionId: () => sessionStore.get(),
    isReplying: () => chatController?.isStreaming() ?? false,
    // Clearing the current session must not open the panel just to reset it:
    // with no controller, clearing the store is the whole reset.
    resetConversation: async () => {
      if (chatController !== undefined) {
        await resetChat(chatController);
        return;
      }
      activeAgent = undefined;
      attachEntry.reset();
      await sessionStore.clear();
      agentsView.refresh();
    },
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
    window: deps.window,
    client: () => nimbus(),
    currentSessionId: () => sessionStore.get(),
    activeFile: () => {
      const editor = deps.window.activeTextEditor;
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

  // Your branch's commands. openUrl takes a row's argument, which comes from a
  // third party (a PR's url), so it re-checks what it is handed rather than
  // trusting the row that built it.
  register("nimbus.branch.openUrl", async (raw?: unknown) => {
    const url = safeExternalUrl(typeof raw === "string" ? raw : undefined);
    if (url === undefined) {
      void deps.window.showWarningMessage("Nimbus: refused to open a link that isn't http(s).");
      return;
    }
    await openExternalUrl(url);
  });

  // The review walkthrough's commands. A thread argument is a key (a hover
  // link), a row node carrying `payload.key`, or nothing — the active step.
  // Anything else acts on nothing: an invalid argument never falls back to the
  // active step, which would mark a thread the user did not point at.
  register("nimbus.branch.nextComment", () => walk.next());
  register("nimbus.branch.previousComment", () => walk.previous());
  register("nimbus.branch.goToComment", async (key?: unknown) => {
    if (typeof key === "string") await walk.goTo(key);
  });
  const threadKeyOf = (raw: unknown): string | null | undefined => {
    if (raw === undefined) return walk.active()?.key;
    if (typeof raw === "string") return raw;
    if (typeof raw !== "object" || raw === null) return null;
    const payload = (raw as { payload?: unknown }).payload;
    if (typeof payload !== "object" || payload === null) return null;
    const key = (payload as { key?: unknown }).key;
    return typeof key === "string" ? key : null;
  };
  const threadCommand =
    (act: (key: string, raw: unknown) => Promise<void>, onNone: () => void) =>
    async (raw?: unknown): Promise<void> => {
      const key = threadKeyOf(raw);
      if (key === null) {
        log.debug("Your branch: ignored an argument that names no review thread");
        return;
      }
      if (key === undefined) {
        onNone();
        return;
      }
      await act(key, raw);
    };
  const sayNoThread = (): void => {
    void deps.window.showInformationMessage(NO_THREAD, {});
  };
  // A string argument came from the card's link: that is where to re-show it.
  register(
    "nimbus.branch.markHandled",
    threadCommand(
      (key, raw) => setThreadHandled(key, true, typeof raw === "string", markSource(raw)),
      sayNoThread,
    ),
  );
  register(
    "nimbus.branch.markUnhandled",
    threadCommand(
      (key, raw) => setThreadHandled(key, false, typeof raw === "string", markSource(raw)),
      sayNoThread,
    ),
  );
  register(
    "nimbus.branch.openOnForge",
    threadCommand(
      (key) => openThreadOnForge(key),
      () => log.debug("Your branch: Open on Forge with no review thread selected"),
    ),
  );
  register(
    "nimbus.branch.suggestFix",
    threadCommand((key) => reviewCommands.suggestFix(key), sayNoThread),
  );
  register(
    "nimbus.branch.draftReply",
    threadCommand((key) => reviewCommands.draftReply(key), sayNoThread),
  );
  const setShowHandled = async (on: boolean): Promise<void> => {
    await ctx.workspaceState.update(SHOW_HANDLED_KEY, on);
    syncShowHandledContext();
    branchView.refresh();
  };
  register("nimbus.branch.showHandled", () => setShowHandled(true));
  register("nimbus.branch.hideHandled", () => setShowHandled(false));
  // Opens the full check for a row. The row's verdict is never trusted: the
  // check is re-read through the cache, and the arguments must be two strings.
  register("nimbus.branch.openDeployCheck", (...raw: unknown[]) =>
    openDeployCheck(raw, {
      catalog: catalogCache,
      deploy: deployCheckCache,
      open: openReadonlyJson,
      message: (text) => void deps.window.showInformationMessage(text, {}),
      safeUrl: safeExternalUrl,
    }),
  );
  register("nimbus.showFlags", () =>
    showFlags({
      client: () => nimbus(),
      services: servicePickCatalog,
      window: {
        showQuickPick: (items, options) => deps.window.showQuickPick(items, options),
        showErrorMessage: (m) => deps.window.showErrorMessage(m),
        showInformationMessage: (m) => deps.window.showInformationMessage(m, {}),
      },
      open: openReadonlyJson,
      safeUrl: safeExternalUrl,
    }),
  );
  // Who is on call and the shift handoff: local-index reads, no model, so
  // outside the egress gate. The handoff's service box is pre-filled with the
  // active file's first declared service, read from the catalog only if it is
  // already cached.
  const firstDeclaredService = (): string | undefined => {
    const file = branchActiveFile();
    if (file === undefined) return undefined;
    const forge = forgeInRepos(branchGit?.repositories() ?? [], file);
    if (forge === undefined) return undefined;
    const services = catalogCache.peek()?.services;
    if (services === undefined) return undefined;
    return servicesForRepo(services, repoUrn(forge)).find((s) => s.declared)?.id;
  };
  const commandUi: CommandUi = {
    pick: (items, opts) => deps.window.showQuickPick(items, opts),
    input: ({ prompt, value, validateInput }) =>
      deps.window.showInputBox({ prompt, value, validateInput }),
    withProgress: runWithProgress,
    open: openReadonlyJson,
    info: (m, ...items) => deps.window.showInformationMessage(m, {}, ...items),
    warn: (m, ...items) => deps.window.showWarningMessage(m, {}, ...items),
    error: (m, ...items) => deps.window.showErrorMessage(m, {}, ...items),
    now: () => Date.now(),
    safeUrl: safeExternalUrl,
    log,
  };
  const oncallCommands = createOncallCommands({
    ...commandUi,
    readNow: () => oncallChip.readNow(),
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    latch: unsupportedLatch,
    firstDeclaredService,
    readNowFor: (service, opts) => oncallServiceCache.get(service, opts),
    services: servicePickCatalog,
  });
  register("nimbus.showOncallNow", () => oncallCommands.showNow());
  // From an incident row, the service comes from the view's own last load,
  // never from the payload; a row no longer in it falls through to the pick.
  register("nimbus.showOncallNowFor", (arg) => {
    const service = incidents.resolve(arg)?.service;
    return oncallCommands.showNowFor(service == null ? arg : { service });
  });
  const costCommands = createCostCommands({
    ...commandUi,
    read: (target, period, opts) => costCache.get(target, period, opts),
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    latch: unsupportedLatch,
    services: servicePickCatalog,
  });
  register("nimbus.showCostFor", (arg) => costCommands.showCostFor(arg));
  // Standing approvals: the four reads only, no model, so outside the gate.
  const standingCommands = createStandingCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    resolve: (key) => workflowsView.resolveStandingRule(key),
    refreshView: () => workflowsView.refresh(),
  });
  register("nimbus.showStandingApprovals", () => standingCommands.showAll());
  register("nimbus.showStandingApproval", (arg) => standingCommands.showOne(arg));
  // Workflow schedules: one read, no model, so outside the gate. Unscheduling
  // and resuming a blocked run stay at the terminal.
  const scheduleCommands = createScheduleCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showWorkflowSchedules", () => scheduleCommands.show());
  const memoryCommands = createMemoryCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showMemory", () => memoryCommands.show());
  const tribalCommands = createTribalCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showTribal", () => tribalCommands.show());
  const extensionsCommands = createExtensionsCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.searchExtensions", () => extensionsCommands.search());
  register("nimbus.showExtensionRegistries", () => extensionsCommands.showRegistries());
  const indexSqlCommands = createIndexSqlCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    editorSql: () => {
      const editor = deps.window.activeTextEditor;
      if (editor === undefined) return undefined;
      const selectionText = editor.selection.isEmpty
        ? ""
        : editor.document.getText(editor.selection);
      return {
        languageId: editor.document.languageId,
        selectionText,
        text: editor.document.getText(),
      };
    },
    isTrusted: () => deps.workspace.isTrusted,
  });
  register("nimbus.runIndexSql", () => indexSqlCommands.run());
  const compareCommands = createCompareCommands({
    ...commandUi,
    connected: () => connection.current().kind === "connected",
    agents: () => settings.agents(),
    selection: () => {
      const editor = deps.window.activeTextEditor;
      if (editor === undefined || editor.selection.isEmpty) return undefined;
      return editor.document.getText(editor.selection);
    },
    pickMany: async (items, placeHolder) => {
      const picked = await deps.window.showQuickPick(items, { placeHolder, canPickMany: true });
      return picked === undefined ? undefined : [...picked];
    },
    fanOut: gateRawFanOut(
      () => nimbus(),
      egressGate,
      cancellableRunnerFrom(runWithCancellableProgress),
      () => Date.now(),
    ),
    openSettings: () => {
      void deps.commands.executeCommand("workbench.action.openSettings", "nimbus.agents");
    },
    openDiff: (title, left, right) => openDiff({ title, left, right, fileName: "answer.md" }),
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
  });
  register("nimbus.compareAgents", () => compareCommands.compare());
  const shareCommands = createShareCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    fileFromArg: (arg) =>
      shareFileFromArg(arg, deps.window.activeTextEditor, deps.workspace.textDocuments),
    readFile: (path, max) => readRegularFile(path, max),
  });
  register("nimbus.showShares", () => shareCommands.showShares());
  register("nimbus.showShareInbox", () => shareCommands.showInbox());
  register("nimbus.verifyShareFile", (arg) => shareCommands.verify(arg));
  // Share a Session…: the editor starts a signed share and answers the
  // Gateway's consent request for it, and only for it (Gateway 12.13.0).
  const sessionShareCommands = createShareCreateCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    versionGate,
    platform: process.platform,
    defaultFolder: () => deps.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir(),
    // A native Save dialog, as createProofSaver uses; the path is only a default.
    saveDialog: async ({ defaultPath, yaml }) =>
      vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(defaultPath),
        filters: yaml ? { YAML: ["yaml", "yml"] } : { JSON: ["json"] },
      }),
    confirm: (title, detail, ...buttons) =>
      deps.window.showWarningMessage(title, { modal: true, detail }, ...buttons),
    prompt: (message, ...buttons) => deps.window.showWarningMessage(message, {}, ...buttons),
    fileExists: async (path) => {
      try {
        return (await nodeStat(path)).isFile();
      } catch {
        return false;
      }
    },
    reveal: (path) => {
      void deps.commands.executeCommand("revealFileInOS", vscode.Uri.file(path));
    },
    showShares: () => {
      void shareCommands.showShares();
    },
    pickSession: (sessions) => pickSession(deps.window, sessions, Date.now()),
    progress: (title, body) =>
      Promise.resolve(
        deps.window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, (progress) =>
          body((message) => progress.report({ message })),
        ),
      ),
  });
  register("nimbus.shareSession", (arg) => sessionShareCommands.shareSession(arg));
  register("nimbus.showOncallHandoff", () => oncallCommands.showHandoff());
  register("nimbus.showOncallHandoffFor", () => oncallCommands.showHandoffFor());

  const approvalsCommands = createApprovalsCommands({
    ...commandUi,
    readNow: (opts) => approvals.readNow(opts),
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    writeClipboard,
    openTerminalWithCommand: openTerminalTyped,
    isTrusted: () => deps.workspace.isTrusted,
  });
  announceApproval = (n) => {
    approvalsCommands
      .onNotice(n)
      .catch((e: unknown) => log.warn(`approvals notice failed: ${errMsg(e)}`));
  };
  register("nimbus.showApprovals", () => approvalsCommands.showApprovals());
  register("nimbus.toggleApprovalNotifications", () =>
    toggleNimbusBooleanSetting("approvals.notify"),
  );

  // The incident commands: a row resolves only through the view's host-held
  // map; anything else picks from the view's last load.
  const incidentCommands = createIncidentCommands({
    ...commandUi,
    view: incidents,
    client: incidentsClient,
    latch: unsupportedLatch,
    versionGate,
  });
  register("nimbus.showIncidentRecord", (arg) => incidentCommands.showRecord(arg));
  register("nimbus.showIncidentTimeline", (arg) => incidentCommands.showTimeline(arg));
  register("nimbus.showIncidentFindings", (arg) => incidentCommands.showFindings(arg));
  register("nimbus.showIncidentTimelineVersion", (arg) =>
    incidentCommands.showTimelineVersion(arg),
  );
  register("nimbus.showIncidentFindingsAll", (arg) => incidentCommands.showFindingsAll(arg));
  register("nimbus.showIncidentCascade", () => incidentCommands.showCascade());
  register("nimbus.refreshIncidents", () => incidentCommands.refresh());
  // Incident debt: `git log` on the Gateway's machine over its own roots, no
  // model and nothing written, so outside the gate.
  const debtCommand = createDebtCommand({
    ...commandUi,
    client: incidentsClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showIncidentDebt", () => debtCommand.show());

  // The On-call brief: gated under "brief", with the client resolved only
  // after the preview clears. The bare pick lists the open PagerDuty records,
  // an ungated local read.
  const oncallBriefDeps: OncallBriefDeps = {
    ...commandUi,
    gated: gateOncallBrief(incidentsClient, egressGate, runWithProgress),
    connected: () => connection.current().kind === "connected",
    listOpen: async () => {
      const latched = latchedIncident("incident.list", unsupportedLatch);
      if (latched !== undefined) return { ok: false, reason: latched };
      const client = incidentsClient();
      if (client === undefined) {
        return { ok: false, reason: "Nimbus: not connected to the Gateway." };
      }
      try {
        const r = await client.incidentList({ open: true, source: "pagerduty", limit: 50 });
        return { ok: true, records: r.records };
      } catch (e) {
        const failure = classifyIncidentError(e, "incident.list", unsupportedLatch, log);
        return { ok: false, reason: failure.message };
      }
    },
    resolveRow: (arg) => incidents.resolve(arg),
    firstDeclaredService,
    latch: unsupportedLatch,
  };
  register("nimbus.brief.oncall", (arg) => runOncallBrief(oncallBriefDeps, arg));

  // My standup, My contribution record and How are our services doing?:
  // gated under "brief", with the client resolved only after the preview
  // clears. None takes an argument — the contribution record is only ever
  // about you — so nothing a caller passes is forwarded.
  const teamDay = createTeamDayCommands({
    ...commandUi,
    gated: gateTeamDayBriefs(
      () => (connection.current().kind === "connected" ? nimbus() : undefined),
      egressGate,
      runWithProgress,
    ),
    connected: () => connection.current().kind === "connected",
    latch: unsupportedLatch,
    services: catalogScope,
    // The registry applies the no-name rule: an e-mail-shaped name reads as *you*.
    onSelf: (self) =>
      knownPeople.replace("you", [{ personId: self.personId, name: self.displayName }]),
  });
  register("nimbus.brief.standup", () => teamDay.standup());
  register("nimbus.brief.negotiate", () => teamDay.negotiate());
  register("nimbus.brief.excellence", () => teamDay.excellence());

  // The morning briefing, the tour and Show Person read the local index and
  // reach no model, so none is gated. The briefing commands only read stored
  // runs; running one stays at the terminal.
  const briefing = createBriefingCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showBriefing", () => briefing.showLatest());
  register("nimbus.showEarlierBriefings", () => briefing.showEarlier());
  const tour = createTourCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    folder: () => {
      const uri = deps.workspace.workspaceFolders?.[0]?.uri;
      return uri === undefined || (uri.scheme !== undefined && uri.scheme !== "file")
        ? undefined
        : uri.fsPath;
    },
  });
  register("nimbus.showTour", () => tour.show());
  // A reviewer row resolves only through the view's map of its last load;
  // anything else, the palette included, picks from the people met here.
  const people = createPeopleCommands({
    ...commandUi,
    cache: personCache,
    known: () => knownPeople.list(),
    resolveReviewer: (arg) => branchView.reviewer(arg),
    connected: () => connection.current().kind === "connected",
    client: connectedClient,
    latch: unsupportedLatch,
  });
  register("nimbus.showPerson", (arg) => people.showPerson(arg));

  register("nimbus.refreshServices", () => {
    dropServiceCaches();
    branchView.refresh();
    contextView?.recollect();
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
  register("nimbus.branch.syncNow", async () => {
    if (branchSyncInFlight) {
      void deps.window.showInformationMessage("Nimbus: Sync Branch Now is already running.", {});
      return;
    }
    branchSyncInFlight = true;
    try {
      // connectorListStatus returns every service the Gateway knows, so the
      // unconfigured ones are dropped — otherwise github_actions would always
      // look configured.
      let configured: string[] = [];
      try {
        configured = (await connectorOps.list())
          .filter((c) => !isUnconfigured(c))
          .map((c) => c.serviceId);
      } catch (e) {
        log.warn(`Your branch: connectorListStatus failed: ${errMsg(e)}`);
      }
      const current = branchWatcher.current();
      const services = servicesToSync(current, configured);
      if (services.length === 0) {
        const disconnected = current.kind === "idle" && current.reason.kind === "disconnected";
        void deps.window.showInformationMessage(
          disconnected
            ? "Nimbus: not connected to the Gateway — nothing to sync."
            : "Nimbus: nothing to sync — Your branch has no forge repository for the current branch.",
          {},
        );
        return;
      }
      const result = await deps.window.withProgress(
        { location: PROGRESS_LOCATION_NOTIFICATION, title: `Syncing ${services.join(", ")}…` },
        () =>
          syncNow({
            ops: connectorOps,
            services,
            now: () => Date.now(),
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          }),
      );
      // The Connectors view's wording and severity, so a sync reads the same
      // wherever it was started.
      for (const { service, outcome } of result.outcomes) {
        if (outcome.kind === "applied") continue;
        const text = describeOutcome("Syncing", service, outcome);
        if (outcome.kind === "failed") void deps.window.showErrorMessage(text);
        else if (outcome.kind === "unreachable") void deps.window.showWarningMessage(text);
        else void deps.window.showInformationMessage(text, {});
      }
      const after = branchWatcher.current();
      deployCheckCache.invalidate(after.kind === "ready" ? after.branch : undefined);
      await branchWatcher.tick();
      branchView.refresh();
      if (result.stillRunning.length > 0) {
        void deps.window.showInformationMessage(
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
      watcher: branchWatcher,
      latch: unsupportedLatch,
      withProgress: (title, body) =>
        Promise.resolve(
          deps.window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, () =>
            body(),
          ),
        ),
      open: openReadonlyJson,
      info: (m, ...items) => deps.window.showInformationMessage(m, {}, ...items),
      error: (m, ...items) => deps.window.showErrorMessage(m, {}, ...items),
      syncNow: async () => {
        await deps.commands.executeCommand("nimbus.branch.syncNow");
      },
      now: () => Date.now(),
      safeUrl: safeExternalUrl,
    }),
  );

  register("nimbus.premortem", () =>
    runPremortem({
      gated: gatePremortem(() => nimbus(), egressGate, runWithProgress),
      connected: () => nimbus() !== undefined,
      latch: unsupportedLatch,
      input: (opts) => deps.window.showInputBox(opts),
      memento: ctx.workspaceState,
      open: openReadonlyJson,
      error: (m, ...items) => deps.window.showErrorMessage(m, {}, ...items),
      now: () => Date.now(),
      log: (m) => log.debug(m),
    }),
  );

  register("nimbus.showIacDrift", () =>
    showIacDrift({
      cache: iacDriftCache,
      open: openReadonlyJson,
      error: (m, ...items) => deps.window.showErrorMessage(m, {}, ...items),
      recollect: () => contextView?.recollect(),
      now: () => Date.now(),
    }),
  );

  // The index secret scan: ungated (no model, nothing leaves the machine), one
  // per window, the last result held in memory only. The log gets counts only.
  const secretScan = createSecretScan({
    client: () => nimbus(),
    latch: unsupportedLatch,
    modal: (message, detail, ...items) =>
      deps.window.showWarningMessage(message, { modal: true, detail }, ...items),
    pick: (items, opts) => deps.window.showQuickPick(items, opts),
    withProgress: (title, body) =>
      Promise.resolve(
        deps.window.withProgress({ location: PROGRESS_LOCATION_NOTIFICATION, title }, (progress) =>
          body((message) => progress.report({ message })),
        ),
      ),
    withCancellableProgress: (title, body) =>
      Promise.resolve(
        deps.window.withProgress(
          { location: PROGRESS_LOCATION_NOTIFICATION, title, cancellable: true },
          (progress, token) => body(token, (message) => progress.report({ message })),
        ),
      ),
    open: openReadonlyJson,
    info: (m, ...items) => deps.window.showInformationMessage(m, {}, ...items),
    error: (m, ...items) => deps.window.showErrorMessage(m, {}, ...items),
    openFileAt: (path, line) => openFileAt(path, line),
    openExternal: openExternalUrl,
    folders: () => (deps.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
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

  register("nimbus.ask", async () => {
    const input = await deps.window.showInputBox({ prompt: "Ask Nimbus" });
    if (input === undefined || input.trim().length === 0) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    await primeAttachments(ctl);
    await ctl.start(input.trim());
  });

  // Ask, Search and Attach Selection all act on the editor's selection, and
  // refuse the same way when there is none to act on.
  const SELECT_TEXT_FIRST = "Nimbus: select text first.";
  const selectionEditor = (): TextEditorLike | undefined => {
    const editor = deps.window.activeTextEditor;
    if (editor === undefined || editor.selection.isEmpty) {
      void deps.window.showErrorMessage(SELECT_TEXT_FIRST);
      return undefined;
    }
    return editor;
  };

  register("nimbus.askAboutSelection", async () => {
    const editor = selectionEditor();
    if (editor === undefined) return;
    const selection = editor.document.getText(editor.selection);
    const trimmed = typeof selection === "string" ? selection.trim() : "";
    if (trimmed.length === 0) return;
    const prefix = await deps.window.showInputBox({
      prompt: "Ask about the selected code",
      value: "Explain this:",
    });
    if (prefix === undefined) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    // Clamp and redact on the same terms as quick-ask and the chat participant:
    // an unbounded selection (a minified bundle, a pasted log) must not go to the
    // Gateway verbatim, and the absolute path would leak the OS username and
    // directory layout into the agent context and the egress ledger.
    const { code, truncated } = clampContext(trimmed, QUICK_ASK_MAX_CONTEXT_CHARS);
    if (truncated) {
      void deps.window.showWarningMessage(
        `Nimbus: context truncated to ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`,
      );
    }
    await primeAttachments(ctl);
    await ctl.start(
      buildQuickAskPrompt({
        question: prefix,
        code,
        filePath: redactPath(editor.document.fileName),
        languageId: editor.document.languageId,
        truncated,
      }),
    );
  });

  const searchPreview = deps.searchPreview ?? createSearchPreview(ctx, log);
  const searchHistory = createSearchHistory(ctx.globalState);

  // The Filter button's facet flow. It runs after the search picker has hidden
  // (VS Code shows one quick input at a time) and returns the query to re-open
  // with — the same text on Esc anywhere, since nothing was chosen.
  //
  const listConfiguredServices = async (logPrefix: string): Promise<string[]> => {
    // connectorListStatus returns every service the Gateway knows; only the
    // configured ones are worth offering.
    // Nothing is on screen while it loads, so the wait is capped: past
    // SERVICE_LIST_WAIT_MS the offer falls back to the services seen.
    let waited: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = Symbol("timed out");
      const listed = await Promise.race([
        connectorOps.list(),
        new Promise<typeof timedOut>((resolve) => {
          waited = setTimeout(() => resolve(timedOut), SERVICE_LIST_WAIT_MS);
        }),
      ]);
      if (listed === timedOut) {
        log.debug(
          `${logPrefix}: connectorListStatus took over ${SERVICE_LIST_WAIT_MS} ms; offering the seen services`,
        );
        return [];
      }
      return listed.filter((c) => !isUnconfigured(c)).map((c) => c.serviceId);
    } catch (e) {
      log.warn(`${logPrefix}: connectorListStatus failed: ${errMsg(e)}`);
      return [];
    } finally {
      if (waited !== undefined) clearTimeout(waited);
    }
  };

  type FilterChoice = { label: string; value: string | undefined };

  const chooseServiceFilter = async (
    value: string,
    seenServices: readonly string[],
    logPrefix: string,
    things: string,
  ): Promise<string> => {
    const configured = await listConfiguredServices(logPrefix);
    const services = [...new Set([...configured, ...seenServices])].sort((a, b) =>
      a.localeCompare(b),
    );
    const pick = await deps.window.showQuickPick<FilterChoice>(
      [
        ...services.map((s) => ({ label: s, value: s })),
        { label: "Any service", value: undefined },
      ],
      { placeHolder: `Only ${things} from this service` },
    );
    return pick === undefined ? value : withToken(value, "service", pick.value);
  };

  const chooseTypeFilter = async (
    value: string,
    seenTypes: readonly string[],
    index: boolean,
    things: string,
  ): Promise<string> => {
    const pick = await deps.window.showQuickPick<FilterChoice & { other?: true }>(
      [
        ...seenTypes.map((t) => ({ label: t, value: t })),
        { label: "Other…", value: undefined, other: true },
        { label: "Any type", value: undefined },
      ],
      { placeHolder: `Only ${things} of this type` },
    );
    if (pick === undefined) return value;
    if (pick.other !== true) return withToken(value, "type", pick.value);
    const typed = await deps.window.showInputBox({
      prompt: index ? "Item type to filter the index by" : "Item type to search for",
      placeHolder: "e.g. pr, issue, file, email",
    });
    const t = typed?.trim() ?? "";
    return t === "" ? value : withToken(value, "type", t);
  };

  const chooseModifiedFilter = async (value: string, things: string): Promise<string> => {
    const pick = await deps.window.showQuickPick<FilterChoice>(
      [
        { label: "Last 24 hours", value: "24h" },
        { label: "Last 7 days", value: "7d" },
        { label: "Last 30 days", value: "30d" },
        { label: "Any time", value: undefined },
      ],
      { placeHolder: `Only ${things} modified within` },
    );
    if (pick === undefined) return value;
    // withToken touches one key, so the window's other end goes separately.
    return withToken(withToken(value, "since", pick.value), "until", undefined);
  };

  // `noun` words the pickers for the surface asking: Search (the default) or
  // the Index view's Filter command. Only the wording differs.
  const chooseFilter = async (
    value: string,
    seen: { services: string[]; types: string[] },
    opts?: { noun?: "search" | "index" },
  ): Promise<string> => {
    const index = opts?.noun === "index";
    const logPrefix = index ? "index filter" : "search filter";
    const things = index ? "items" : "results";
    type Facet = { label: string; facet: "service" | "type" | "modified" | "clear" };
    const facet = await deps.window.showQuickPick<Facet>(
      [
        { label: "Service…", facet: "service" },
        { label: "Type…", facet: "type" },
        { label: "Modified…", facet: "modified" },
        { label: "Clear filters", facet: "clear" },
      ],
      { placeHolder: index ? "Filter the index by…" : "Filter the search by…" },
    );
    if (facet === undefined) return value;
    switch (facet.facet) {
      case "clear":
        return withToken(
          withToken(
            withToken(withToken(value, "service", undefined), "type", undefined),
            "since",
            undefined,
          ),
          "until",
          undefined,
        );
      case "service":
        return await chooseServiceFilter(value, seen.services, logPrefix, things);
      case "type":
        return await chooseTypeFilter(value, seen.types, index, things);
      case "modified":
        return await chooseModifiedFilter(value, things);
    }
  };

  // `mode` decides what the box means. "search" is the Search command's own
  // picker, where the text is the user's query; "plain" is every surface that
  // seeds the box with text the user did not type as a query (a selection, an
  // index item's name, a diagnostic), so nothing in it is read as anything but
  // words. The preview belongs to both.
  //
  // `rawValue` seeds the box verbatim — no whitespace collapse, no truncation —
  // for a re-open that must hand back exactly what was there; `seen` carries
  // the services and types the previous picker's results showed.
  const runSearch = (
    initialValue?: string,
    opts?: {
      mode?: "search" | "plain";
      rawValue?: string;
      seen?: { services: string[]; types: string[] };
      placeholder?: string;
      emptyText?: string;
      exclude?: (r: RankedResult) => boolean;
    },
  ): void => {
    const client = nimbus();
    if (client === undefined) {
      void deps.window.showErrorMessage("Nimbus: not connected to Gateway.");
      return;
    }
    const mode = opts?.mode ?? "plain";
    const qp = deps.window.createQuickPick<SearchPick>();
    qp.placeholder = opts?.placeholder ?? "Search the local Nimbus index";
    if (mode === "search") qp.title = "Nimbus Search";
    // Services and types this session's results have shown (plus any carried
    // over a filter round-trip) — what the Filter button offers.
    const seenServices = new Set(opts?.seen?.services ?? []);
    const seenTypes = new Set(opts?.seen?.types ?? []);
    // Set while the picker hides for the Filter flow, which re-opens it: that
    // hide is not the user leaving, so it closes nothing.
    let roundTrip = false;
    // alwaysShow on every result makes these largely moot (VS Code can't filter
    // out our rows), but set both for parity with the intended UX.
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    const debounceMs = deps.searchDebounceMs ?? SEARCH_DEBOUNCE_MS;
    let seq = 0;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // --- Preview of the highlighted row ---
    // Anything stored other than `false` (absent, or corrupted) reads as on.
    let previewOn = ctx.globalState.get<unknown>(SEARCH_PREVIEW_KEY) !== false;
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    const cancelPreview = (): void => {
      if (previewTimer !== undefined) clearTimeout(previewTimer);
      previewTimer = undefined;
    };
    const showPreview = (row: ResultPick): void => {
      if (disposed || !previewOn) return;
      searchPreview
        .show(renderSearchPreview(row.result, Date.now()))
        .catch((e: unknown) => log.debug(`search preview: show failed: ${errMsg(e)}`));
    };
    const closePreview = (): void => {
      searchPreview
        .close()
        .catch((e: unknown) => log.debug(`search preview: close failed: ${errMsg(e)}`));
    };
    const activeResult = (): ResultPick | undefined => {
      const row = qp.activeItems[0];
      return row?.pickKind === "result" ? row : undefined;
    };

    // Title-bar buttons. A click arrives as the very object put in `buttons`,
    // so dispatch is by identity — and a stale object (one replaced since)
    // matches nothing. Preview is the one button every mode carries; a mode's
    // own buttons go ahead of it.
    const makePreviewButton = (): { iconPath: unknown; tooltip: string } => ({
      iconPath: new vscode.ThemeIcon(previewOn ? "eye" : "eye-closed"),
      tooltip: previewOn ? "Preview: on — click to turn off" : "Preview: off — click to turn on",
    });
    let previewButton = makePreviewButton();
    const filterButton = { iconPath: new vscode.ThemeIcon("filter"), tooltip: "Filter…" };
    const saveButton = {
      iconPath: new vscode.ThemeIcon("star-empty"),
      tooltip: "Save this search",
    };
    const renderButtons = (): void => {
      previewButton = makePreviewButton();
      const buttons: unknown[] = [];
      if (mode === "search") buttons.push(filterButton, saveButton);
      buttons.push(previewButton);
      qp.buttons = buttons;
    };
    const togglePreview = (): void => {
      previewOn = !previewOn;
      Promise.resolve(ctx.globalState.update(SEARCH_PREVIEW_KEY, previewOn)).catch((e: unknown) =>
        log.warn(`search preview: could not store the toggle: ${errMsg(e)}`),
      );
      renderButtons();
      cancelPreview();
      if (!previewOn) {
        closePreview();
        return;
      }
      const row = activeResult();
      if (row !== undefined) showPreview(row);
    };
    const openFilter = (): void => {
      const value = qp.value;
      const seen = {
        services: [...seenServices].sort((a, b) => a.localeCompare(b)),
        types: [...seenTypes].sort((a, b) => a.localeCompare(b)),
      };
      roundTrip = true;
      qp.hide();
      void chooseFilter(value, seen)
        .catch((e: unknown) => {
          log.warn(`search filter failed: ${errMsg(e)}`);
          return value;
        })
        .then((next) => {
          // runSearch refuses without a Gateway, and the preview this picker
          // kept for the re-open would then have no picker left to close it.
          if (nimbus() === undefined) closePreview();
          runSearch(undefined, { mode: "search", rawValue: next, seen });
        });
    };
    // Quick Input buttons have no disabled state, so an empty box answers with
    // a message rather than a greyed-out star.
    const saveSearch = async (): Promise<void> => {
      const q = qp.value.trim();
      if (q === "") {
        void deps.window.showInformationMessage("Nimbus: type a search first, then save it.", {});
        return;
      }
      try {
        const result = await searchHistory.save(q);
        let message: string;
        if (result === "saved") message = `Nimbus: saved the search "${q}".`;
        else if (result === "already-saved") message = `Nimbus: "${q}" is already saved.`;
        else message = "Nimbus: 50 saved searches is the limit — remove one first.";
        void deps.window.showInformationMessage(message, {});
      } catch (e) {
        log.warn(`search: could not save "${q}": ${errMsg(e)}`);
      }
    };
    renderButtons();

    // --- Recent and saved searches, on the empty box (search mode only) ---
    // One object per button kind, shared by every row: a click arrives as the
    // object itself, so dispatch is by identity, and the row says which query.
    const unsaveButton = { iconPath: new vscode.ThemeIcon("close"), tooltip: "Remove from saved" };
    const saveRowButton = { iconPath: new vscode.ThemeIcon("star-empty"), tooltip: "Save" };
    const forgetButton = { iconPath: new vscode.ThemeIcon("close"), tooltip: "Remove" };
    const historyPick = (query: string, saved: boolean): HistoryPick => ({
      pickKind: "history",
      label: `$(${saved ? "star-full" : "history"}) ${query}`,
      description: describeFilters(parseSearchQuery(query, Date.now())),
      query,
      saved,
      alwaysShow: true,
      buttons: saved ? [unsaveButton] : [saveRowButton, forgetButton],
    });
    const renderHistory = (): void => {
      const saved = searchHistory.saved();
      const savedKeys = new Set(saved.map((q) => q.toLowerCase()));
      const recent = searchHistory.recent().filter((q) => !savedKeys.has(q.toLowerCase()));
      const items: SearchPick[] = [];
      if (saved.length > 0) {
        items.push({ pickKind: "separator", label: "Saved", kind: -1 });
        for (const q of saved) items.push(historyPick(q, true));
      }
      if (recent.length > 0) {
        items.push({ pickKind: "separator", label: "Recent", kind: -1 });
        for (const q of recent) items.push(historyPick(q, false));
      }
      qp.items = items;
    };
    // The rows belong to the empty box only; a change that lands after the
    // user has typed (or the picker has gone) leaves the list alone.
    const rerenderHistory = (): void => {
      if (!disposed && qp.value.trim() === "") renderHistory();
    };
    const changeHistory = async (row: HistoryPick, button: unknown): Promise<void> => {
      try {
        if (row.saved && button === unsaveButton) await searchHistory.unsave(row.query);
        else if (!row.saved && button === forgetButton) await searchHistory.forget(row.query);
        else if (!row.saved && button === saveRowButton) {
          if ((await searchHistory.save(row.query)) === "limit") {
            void deps.window.showInformationMessage(
              "Nimbus: 50 saved searches is the limit — remove one first.",
              {},
            );
          }
        } else return;
      } catch (e) {
        log.warn(`search history: could not update "${row.query}": ${errMsg(e)}`);
      }
      rerenderHistory();
    };
    // Recorded on use of a result — accept or Attach to Ask — in search mode
    // only, and only a query long enough to be worth offering again.
    const recordQuery = (): void => {
      const q = qp.value.trim();
      if (mode !== "search" || q.length < 2) return;
      searchHistory
        .record(q)
        .catch((e: unknown) => log.warn(`search history: could not record "${q}": ${errMsg(e)}`));
    };

    qp.onDidTriggerButton((button) => {
      if (button === previewButton) togglePreview();
      else if (mode === "search" && button === filterButton) openFilter();
      else if (mode === "search" && button === saveButton) void saveSearch();
    });
    // VS Code highlights the first row of every new result set, so this also
    // previews the top hit once results land.
    qp.onDidChangeActive((items) => {
      cancelPreview();
      const row = items[0];
      if (!previewOn || row?.pickKind !== "result") return;
      previewTimer = setTimeout(() => {
        previewTimer = undefined;
        showPreview(row);
      }, SEARCH_PREVIEW_DEBOUNCE_MS);
    });

    const prepareQuery = (value: string, q: string) => {
      if (mode !== "search") {
        return { params: { name: q }, filters: "", parsedCleanly: true, lead: [] as SearchPick[] };
      }
      const parsed = parseSearchQuery(value, Date.now());
      const params = toSearchParams(parsed);
      const filters = describeFilters(parsed);
      qp.title = filters === "" ? "Nimbus Search" : `Nimbus Search — ${filters}`;
      const parsedCleanly = parsed.errors.length === 0;
      const lead: SearchPick[] = parsedCleanly
        ? []
        : [statusPick(`$(warning) ${parsed.errors.join(" · ")}`)];
      return { params, filters, parsedCleanly, lead };
    };

    const decoratePicks = (picks: ResultPick[]): void => {
      for (const p of picks) {
        if (p.result.service !== "") seenServices.add(p.result.service);
        if (p.result.itemType !== undefined) seenTypes.add(p.result.itemType);
        if (p.canAttach === true) {
          p.buttons = [{ iconPath: new vscode.ThemeIcon("add"), tooltip: "Attach to Ask" }];
        }
      }
    };

    const emptySearchLabel = (filters: string, plainEmpty: boolean): string => {
      if (filters !== "") return `No matching index records — filters: ${filters}`;
      if (plainEmpty) return SEARCH_EMPTY_HINT;
      return opts?.emptyText ?? "No matching index records";
    };

    const runQuery = async (value: string): Promise<void> => {
      const mine = ++seq;
      const q = value.trim();
      if (q.length === 0) {
        if (mode === "search") {
          qp.title = "Nimbus Search";
          renderHistory();
        } else qp.items = [];
        qp.busy = false;
        return;
      }
      // Search mode reads filter tokens out of the box; plain mode sends it as
      // words, whatever it holds.
      const { params, filters, parsedCleanly, lead } = prepareQuery(value, q);
      // Nothing left to search by (a lone malformed token): say why, run nothing.
      if (Object.keys(params).length === 0) {
        qp.items = lead;
        qp.busy = false;
        return;
      }
      qp.busy = true;
      try {
        const rows = await client.searchRanked({ ...params, limit: settings.searchLimit() });
        if (disposed || mine !== seq) return; // pick closed, or a newer keystroke won
        const picks = buildPicks(rows, opts?.exclude);
        decoratePicks(picks);
        // Nothing at all came back for a plain search (not rows a caller's
        // `exclude` removed): point at the troubleshooter's index health.
        const plainEmpty =
          mode === "search" &&
          parsedCleanly &&
          filters === "" &&
          opts?.emptyText === undefined &&
          rows.length === 0;
        const empty = emptySearchLabel(filters, plainEmpty);
        qp.items = [...lead, ...(picks.length > 0 ? picks : [statusPick(empty)])];
      } catch (e) {
        if (disposed || mine !== seq) return;
        log.error(`nimbus.search failed: ${errMsg(e)}`);
        qp.items = [];
        void deps.window.showErrorMessage(`Nimbus search failed: ${errMsg(e)}`);
      } finally {
        if (!disposed && mine === seq) qp.busy = false;
      }
    };

    qp.onDidChangeValue((value) => {
      // History rows go the moment the box holds text, not after the debounce,
      // so Enter in between can't pick a stale row.
      if (value.trim() !== "" && qp.items.some((i) => i.pickKind === "history")) qp.items = [];
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void runQuery(value), debounceMs);
    });

    qp.onDidAccept(() => {
      const pick = qp.selectedItems[0];
      if (pick?.pickKind === "history") {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        // Text in the box wins: a history row still selected after typing is
        // stale, and Enter runs what was typed.
        if (qp.value.trim() !== "") {
          void runQuery(qp.value);
          return;
        }
        // Run it in place: setting value may not echo onDidChangeValue, so
        // query directly; the picker stays open on the results. The rows go
        // first, so a second Enter before the results land picks nothing.
        qp.items = [];
        qp.value = pick.query;
        void runQuery(pick.query);
        return;
      }
      if (pick?.pickKind !== "result") return;
      recordQuery();
      if (pick.canOpen && pick.url !== undefined) {
        const url = pick.url;
        void openSource({ url }).catch((e) => {
          void deps.window.showWarningMessage(`Couldn't open "${pick.label}": ${errMsg(e)}`);
        });
      } else {
        void deps.window.showInformationMessage(`No source to open for "${pick.label}".`, {});
      }
      qp.hide();
    });

    // The row's button attaches it to Ask and leaves the pick open, so several
    // results can be attached in one go; the panel opens without taking focus.
    qp.onDidTriggerItemButton((e) => {
      if (e.item.pickKind === "history") {
        void changeHistory(e.item, e.button);
        return;
      }
      if (e.item.pickKind !== "result") return;
      const r = e.item.result;
      if (e.item.canAttach !== true || r.id === undefined) return;
      recordQuery();
      const ctl = ensureChatController({ preserveFocus: true });
      if (ctl === undefined) return;
      const item: IndexItem = { id: r.id, name: r.name, service: r.service };
      if (r.itemType !== undefined) item.itemType = r.itemType;
      if (r.url !== undefined) item.url = r.url;
      void attachIndexItem(ctl, item, r.rawSnippet ?? "", { preserveFocus: true });
    });

    qp.onDidHide(() => {
      disposed = true; // guard in-flight runQuery from writing to a disposed pick
      if (timer !== undefined) clearTimeout(timer);
      cancelPreview();
      // The Filter round-trip re-opens the search at once: the preview stays.
      // Every other hide — Esc, focus loss, an accepted row — closes it.
      if (!roundTrip) closePreview();
      qp.dispose();
    });

    const seed =
      opts?.rawValue ??
      (initialValue === undefined
        ? undefined
        : normalizeInline(initialValue, SELECTION_PREFILL_MAX));
    if (seed !== undefined) {
      qp.value = seed;
      // Query directly rather than relying on onDidChangeValue: in real VS Code,
      // setting .value may or may not fire an onDidChangeValue echo, so we can't
      // depend on it to kick off the search. If it does fire, the resulting
      // duplicate runQuery("...") is harmless — the latest-wins `seq` guard
      // dedupes it against this call.
      void runQuery(seed);
    } else if (mode === "search") renderHistory();
    qp.show();
  };

  register("nimbus.search", () => {
    runSearch(undefined, { mode: "search" });
  });

  // Recent searches only: saved ones are the user's deliberate keep.
  register("nimbus.clearSearchHistory", async () => {
    // Counted as the picker lists them: a recent search also saved shows
    // under Saved only.
    const savedKeys = new Set(searchHistory.saved().map((q) => q.toLowerCase()));
    const count = searchHistory.recent().filter((q) => !savedKeys.has(q.toLowerCase())).length;
    if (count === 0) {
      void deps.window.showInformationMessage("Nimbus: there are no recent searches to clear.", {});
      return;
    }
    const choice = await deps.window.showWarningMessage(
      `Clear ${count} recent search${count === 1 ? "" : "es"}? Saved searches are kept.`,
      { modal: true },
      "Clear",
    );
    if (choice !== "Clear") return;
    try {
      await searchHistory.clearRecent();
    } catch (e) {
      log.warn(`search history: could not clear: ${errMsg(e)}`);
    }
  });

  register("nimbus.searchSelection", () => {
    const editor = selectionEditor();
    if (editor === undefined) return;
    runSearch(editor.document.getText(editor.selection));
  });

  register("nimbus.findRelated", () => {
    const editor = deps.window.activeTextEditor;
    const selection =
      editor !== undefined && !editor.selection.isEmpty
        ? editor.document.getText(editor.selection)
        : "";
    if (selection.trim().length === 0) {
      void deps.window.showErrorMessage("Nimbus: select text to find related items.");
      return;
    }
    runSearch(selection, { placeholder: "Related to selection…", exclude: sameName(selection) });
  });

  register("nimbus.findRelatedFromIndex", (...args) => {
    // view/item/context command: args[0] is the tree NODE; the IndexItem rides
    // on node.payload (see itemToRow), mirroring nimbus.askAboutIndexItem.
    const item = parseIndexRow(nodePayload(args[0]));
    if (item === undefined) return;
    const byName = sameName(item.name);
    const exclude = (r: RankedResult): boolean =>
      (item.url !== undefined && r.url === item.url) || byName(r);
    runSearch(item.name, { placeholder: `Related to "${item.name}"…`, exclude });
  });

  register("nimbus.attachContext", () => attachPicker());

  // The one way a snapshot of editor text becomes an attachment — shared by
  // Attach Selection, the Ask Nimbus lens and Attach Enclosing Function, so
  // the three cannot drift on path or line base. Lines arrive zero-based.
  const attachSnapshot = (
    fsPath: string,
    startLine: number,
    endLine: number,
    text: string,
  ): void => {
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    ctl.attach({
      kind: "selection",
      path: toRepoRelative(workspaceRoot(), fsPath),
      // One-based, matching every other line number this codebase sends
      // outward (see briefs/params.ts's whyParams and diagnostics/context.ts).
      startLine: startLine + 1,
      endLine: endLine + 1,
      text,
    });
    // ensureChatController() only creates+reveals the panel on FIRST use; see
    // the matching comment in attachIndexItem.
    chatPanelFactory.current()?.reveal();
  };

  register("nimbus.attachSelectionToAsk", () => {
    const editor = selectionEditor();
    if (editor === undefined) return;
    // Captured NOW: a stored range drifts under edits, and the assembler wants
    // the text as it looked at attach time, not a pointer that can go stale.
    const text = editor.document.getText(editor.selection);
    // Same message as the empty-selection case above: a whitespace-only
    // selection is not usefully "selected text" either, and a silent no-op
    // here would look identical to the command doing nothing at all.
    if (text.trim().length === 0) {
      void deps.window.showErrorMessage(SELECT_TEXT_FIRST);
      return;
    }
    attachSnapshot(
      editor.document.fileName,
      editor.selection.start.line,
      editor.selection.end.line,
      text,
    );
  });

  // The Ask Nimbus lens and its keyboard twin. Both snapshot the function's
  // CURRENT text — the lens re-resolves its function at click, since the
  // range it was drawn with may be stale (see src/codelens/symbols.ts).
  const functionAttach = createFunctionAttachCommands({
    candidates: (path) => fetchFunctionCandidates(path, log),
    // The live buffer when the file is open, so unsaved edits are what attach.
    readText: async (path) => (await deps.workspace.openTextDocument(path)).getText(),
    activeEditor: () => {
      const editor = deps.window.activeTextEditor;
      return editor === undefined
        ? undefined
        : {
            path: editor.document.fileName,
            scheme: editor.document.uri.scheme,
            line: editor.selection.active.line,
            text: editor.document.getText(),
          };
    },
    attach: attachSnapshot,
    showError: (message) => void deps.window.showErrorMessage(message),
  });
  register(ATTACH_FUNCTION_COMMAND, (arg) => functionAttach.attachFromLens(arg));
  register("nimbus.attachEnclosingFunctionToAsk", () => functionAttach.attachEnclosing());
  register("nimbus.toggleCodeLens", () => toggleCodeLensSetting());
  ctx.subscriptions.push(registerFunctionCodeLens({ enabled: settings.codeLensEnabled, log }));

  register("nimbus.attachIndexItemToAsk", async (...args) => {
    // A view/item/context command receives the tree NODE element, not the
    // row's command.arguments — the IndexItem rides on node.payload (see
    // itemToRow), exactly as nimbus.askAboutIndexItem reads it.
    const item = parseIndexRow(nodePayload(args[0]));
    if (item === undefined) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    // The row carries no snippet at all (NimbusItem has no such field) — pass
    // "" so attachIndexItem tries a named searchRanked lookup and, failing
    // that, falls back to the buildAskPrompt metadata block, exactly as the
    // picker's index rows do when theirs turns out empty too.
    await attachIndexItem(ctl, item, "");
  });

  // Wired here rather than beside the other seams above because it is the one
  // surface that reuses runSearch, which is defined just above this point.
  const diagnosticCommands = createDiagnosticCommands({
    client: () => {
      const client = nimbus();
      return client === undefined
        ? undefined
        : { agentInvoke: gateRawAgentInvoke(client, egressGate, "diagnostic", runWithProgress) };
    },
    window: deps.window,
    agent: () => settings.askAgent(),
    openReadonly: openReadonlyJson,
    openDiff,
    // Every OPEN document, not the focused one: the user is free to move around
    // while a fix is being generated, and focus must not decide whether the
    // staleness check can run. The path stays here — it is never put in a
    // payload.
    textOfDocument: (path) =>
      deps.workspace.textDocuments.find((doc) => doc.uri.fsPath === path)?.getText(),
    search: (query) =>
      runSearch(query, {
        placeholder: "Prior occurrences of this error",
        emptyText: "Nimbus: nothing in the local index matches this error.",
      }),
    log,
  });

  register(DIAGNOSTIC_COMMANDS.explain, (arg) => diagnosticCommands.explain(arg));
  register(DIAGNOSTIC_COMMANDS.fix, (arg) => diagnosticCommands.fix(arg));
  register(DIAGNOSTIC_COMMANDS.priorOccurrences, (arg) => diagnosticCommands.priorOccurrences(arg));

  ctx.subscriptions.push(
    registerDiagnosticCodeActions({
      offer: (diagnostics) =>
        diagnosticActionsFor({
          diagnostics,
          connected: nimbus() !== undefined,
          enabled: settings.showDiagnosticCodeActions(),
        }),
      buildArg: (document, diagnostic) => {
        const fullText = document.getText();
        return {
          context: buildDiagnosticContext({
            fullText,
            fileName: document.fileName,
            languageId: document.languageId,
            diagnostic,
          }),
          // `documentPath` is stamped by real-provider.ts, the one place
          // holding the real TextDocument — see the note there.
          fullText,
          query: normalizeDiagnosticMessage(diagnostic),
        };
      },
    }),
  );

  // Built on first use, so activation never registers a provider Quick Ask has
  // not needed yet.
  let realStreamDocs: ReturnType<typeof createStreamDocs> | undefined;
  const streamDocs = (): { writerFor(title: string): StreamWriter } => {
    if (deps.streamDocs !== undefined) return deps.streamDocs;
    if (realStreamDocs === undefined) {
      realStreamDocs = createStreamDocs();
      ctx.subscriptions.push(realStreamDocs);
    }
    return realStreamDocs;
  };
  const couldNotAnswer = (message: string): void => {
    let end = message.length;
    while (end > 0 && message[end - 1] === ".") end -= 1;
    const trimmed = message.slice(0, end);
    log.warn(`nimbus.quickAsk: couldn't answer: ${trimmed}`);
    void deps.window.showWarningMessage(`Nimbus: couldn't answer: ${trimmed}.`);
  };

  const pickQuickAskQuestion = async (
    doc: { fileName: string; languageId: string; getText(): string },
    scope: string,
  ): Promise<{ pick: QuickAskPick; question: string } | undefined> => {
    // Infra files (terraform, k8s/helm YAML, Dockerfile, workflow YAML) get the
    // ops presets prepended — the user's configured/default presets follow.
    // Classification reads the DOCUMENT head, not the selection: a selected
    // manifest subsection without apiVersion/kind must not suppress the presets.
    const opsPresets = filePresetsFor(doc.fileName, doc.languageId, doc.getText().slice(0, 2000));
    const presets = [...opsPresets, ...resolvePresets(settings.quickAskPresets())];
    const items: QuickAskPick[] = [
      ...presets.map(
        (preset): QuickAskPick => ({
          label: preset.label,
          ...(preset.description !== undefined ? { detail: preset.description } : {}),
          preset,
        }),
      ),
      { label: "Custom question…" },
    ];
    const pick = await deps.window.showQuickPick(items, {
      placeHolder: `Pick a quick-ask action for the ${scope}`,
      matchOnDetail: true,
    });
    if (pick === undefined) return undefined;
    const question = await deps.window.showInputBox({
      prompt: `Ask a question about the ${scope}`,
      placeHolder: "e.g. What does this do? How can I simplify it?",
      value: pick.preset?.prompt ?? "",
      validateInput: validateQuestion,
    });
    if (question === undefined || validateQuestion(question) !== undefined) return undefined;
    return { pick, question };
  };

  const runQuickAskStream = async (
    handle: AskStreamHandle,
    ac: AbortController,
    writer: StreamWriter,
  ) => {
    let cancelled = false;
    const result = await deps.window.withProgress(
      {
        location: PROGRESS_LOCATION_NOTIFICATION,
        title: "Nimbus is answering…",
        cancellable: true,
      },
      async (progress, token) => {
        const onCancel = token.onCancellationRequested(() => {
          cancelled = true;
          ac.abort();
          // As well as the abort: the client listens on the signal only once
          // the Gateway has named the stream, and cancel() ends it before then.
          void handle
            .cancel()
            .then(undefined, (e: unknown) =>
              log.debug(`nimbus.quickAsk: cancel failed: ${errMsg(e)}`),
            );
        });
        try {
          return await consumeQuickAskStream(handle, {
            writer,
            cancelled: () => cancelled,
            onHitl: () => progress.report({ message: "Waiting for your approval…" }),
            onHitlCleared: () => progress.report({ message: "" }),
          });
        } finally {
          onCancel.dispose();
        }
      },
    );
    return { cancelled, result };
  };

  const handleQuickAskErrorResult = (result: { code: string; message: string }): void => {
    if (result.code === "transport_closed") {
      // Phrased so the connection manager's dead-transport test matches.
      connection.noteTransportFailure(new Error(`socket closed: ${result.message}`));
    }
    if (result.code === "stream_start_failed" && /method not found|-32601/i.test(result.message)) {
      void deps.window.showInformationMessage(QUICK_ASK_UPDATE, {});
      return;
    }
    // A failed start may be a dead socket; the manager's own test decides.
    if (result.code === "stream_start_failed") {
      connection.noteTransportFailure(new Error(result.message));
    }
    couldNotAnswer(result.message);
  };

  const openQuickAskDiff = async (
    t: QuickAskTarget,
    plan: { left: string; right: string },
    writer: StreamWriter,
    reply: string,
  ): Promise<boolean> => {
    // A diff that cannot open must not lose the reply's code: the whole reply
    // goes back into the tab instead, as Quick Ask always did. True when the
    // diff opened.
    try {
      await openDiff({
        title: `${redactPath(t.path)} ↔ Nimbus quick ask`,
        left: plan.left,
        right: plan.right,
        fileName: redactPath(t.path),
      });
      return true;
    } catch (e) {
      log.error(`nimbus.quickAsk: could not open the diff: ${errMsg(e)}`);
      await writer.replace(reply);
      void deps.window.showErrorMessage(`Nimbus: could not open the diff: ${errMsg(e)}`);
      return false;
    }
  };

  const applyQuickAskEditReply = async (
    reply: string,
    writer: StreamWriter,
    editTarget: QuickAskTarget,
  ): Promise<void> => {
    // The file is re-read by path, never through the focused editor, and only
    // now: an edit made while the reply was in flight must refuse the diff.
    const planFor = () =>
      planEditReply({
        reply,
        target: editTarget,
        live: liveTextOf(deps.workspace.textDocuments, editTarget.path),
      });
    const refuse = async (note: string): Promise<void> => {
      await writer.replace(reply);
      void deps.window.showWarningMessage(note);
    };
    const plan = planFor();
    if (plan.kind === "text") {
      await refuse(plan.note);
      return;
    }
    if (plan.prose.length === 0) {
      // The tab holds the bare code block the diff now shows; say so instead.
      if ((await openQuickAskDiff(editTarget, plan, writer, reply)) && writer.isOpen()) {
        await writer.replace(DIFF_IS_OPEN);
      }
      return;
    }
    // Prose first, so the diff is the tab left in focus — and the file is
    // checked again after that write, which the user can edit through.
    await writer.replace(plan.prose);
    const again = planFor();
    if (again.kind === "text") await refuse(again.note);
    else await openQuickAskDiff(editTarget, again, writer, reply);
  };

  const offerQuickAskDiff = (
    reply: string,
    writer: StreamWriter,
    offerTarget: QuickAskTarget,
  ): void => {
    const planFor = () =>
      planEditReply({
        reply,
        target: offerTarget,
        live: liveTextOf(deps.workspace.textDocuments, offerTarget.path),
      });
    // Checked now as well as at the click: no offer over a file that already
    // changed while Nimbus was answering, or code that would change nothing.
    const offered = planFor();
    if (offered.kind === "text") {
      void deps.window.showWarningMessage(offered.note);
      return;
    }
    // Never awaited: an unanswered offer must not hold the command open. The
    // file is re-checked at the click, against the text captured at send.
    void deps.window
      .showInformationMessage(showAsDiffPrompt(offerTarget), {}, SHOW_AS_DIFF)
      .then(async (clicked) => {
        if (clicked !== SHOW_AS_DIFF) return;
        const plan = planFor();
        if (plan.kind === "text") {
          void deps.window.showWarningMessage(plan.note);
          return;
        }
        await openQuickAskDiff(offerTarget, plan, writer, reply);
      })
      .then(undefined, (e: unknown) =>
        log.error(`nimbus.quickAsk: Show as diff failed: ${errMsg(e)}`),
      );
  };

  const handleQuickAskException = (e: unknown): void => {
    // Cancelling at the preview is a normal outcome, like dismissing the
    // Quick Pick above — say nothing.
    if (isEgressCancelled(e)) {
      log.debug("nimbus.quickAsk cancelled at the pre-flight preview");
      return;
    }
    if (e instanceof GatewayNotConnected) {
      void deps.window.showErrorMessage(QUICK_ASK_NOT_CONNECTED);
      return;
    }
    if (isJsonRpcError(e) && e.code === METHOD_NOT_FOUND) {
      void deps.window.showInformationMessage(QUICK_ASK_UPDATE, {});
      return;
    }
    if (!isJsonRpcError(e)) connection.noteTransportFailure(e);
    couldNotAnswer(errMsg(e));
  };

  register("nimbus.quickAsk", async () => {
    const editor = deps.window.activeTextEditor;
    if (editor === undefined) {
      void deps.window.showErrorMessage("Nimbus: open a file first.");
      return;
    }
    // The document is held now; its text and selection are captured only once
    // the question is final (below), so an edit made while the picker or the
    // input box is open is what gets sent — and what a diff is checked against.
    const doc = editor.document;
    // A whitespace-only selection is treated as no selection → whole-file context.
    const hasSelection =
      !editor.selection.isEmpty && doc.getText(editor.selection).trim().length > 0;
    const scope = hasSelection ? "selected code" : "active file";
    if (nimbus() === undefined) {
      void deps.window.showErrorMessage(QUICK_ASK_NOT_CONNECTED);
      return;
    }
    const chosen = await pickQuickAskQuestion(doc, scope);
    if (chosen === undefined) return;
    const { pick, question } = chosen;
    const capture = captureQuickAsk({
      fullText: doc.getText(),
      scheme: doc.uri.scheme,
      path: doc.fileName,
      selection: editor.selection,
      max: QUICK_ASK_MAX_CONTEXT_CHARS,
    });
    const { code, truncated, target } = capture;
    // An edit preset with a target asks for the replacement of exactly the
    // lines sent; without one it is sent as a plain question.
    const editTarget = pick.preset?.edit === true ? target : undefined;
    if (truncated) {
      void deps.window.showWarningMessage(
        `Nimbus: context truncated to ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`,
      );
    }
    const prompt = buildQuickAskPrompt({
      question:
        editTarget === undefined ? question : `${question}\n\n${editInstruction(editTarget)}`,
      code,
      filePath: redactPath(editor.document.fileName),
      languageId: editor.document.languageId,
      truncated,
    });
    const agent = settings.askAgent();
    const ac = new AbortController();
    const options: AskStreamOptions = {
      ...(agent.length > 0 ? { agent } : {}),
      signal: ac.signal,
    };
    // One tab for the whole answer: it streams the reply, and an edit preset's
    // prose, refusal or fallback text replaces its content rather than opening
    // a second `Nimbus reply.md`.
    const writer = streamDocs().writerFor("Nimbus reply.md");
    try {
      const stream = gateCheckedAskStream<AskStreamHandle, AskStreamOptions>(
        () => nimbus(),
        egressGate,
        "quickAsk",
      );
      const handle = await stream(prompt, options, {
        action: "Quick Ask",
        files: [
          {
            name: redactPath(editor.document.fileName),
            note: capture.note,
          },
        ],
        omissions: [
          ...(truncated ? [`Context truncated at ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`] : []),
          ...(editTarget === undefined ? [] : [editOmission(editTarget)]),
        ],
      });
      // Only now, past the gate: a "Nimbus is answering…" notification must
      // never sit over a preview that is still asking whether to send.
      const { cancelled, result } = await runQuickAskStream(handle, ac, writer);
      // `cancelled` as well: a Cancel landing after `done` arrived — while the
      // tab opened or flushed — must still stop every diff and offer below.
      if (cancelled || result.outcome === "cancelled") return;
      if (result.outcome === "error") {
        handleQuickAskErrorResult(result);
        return;
      }
      const reply = result.reply;
      if (reply.length === 0) {
        void deps.window.showInformationMessage(NO_REPLY_NOTICE, {});
        return;
      }
      if (editTarget !== undefined) {
        await applyQuickAskEditReply(reply, writer, editTarget);
        return;
      }
      if (pick.preset?.edit === true && capture.target === undefined) {
        void deps.window.showWarningMessage(noTargetNote(capture.noTarget));
        return;
      }
      if (capture.target !== undefined && splitFirstFence(reply) !== undefined) {
        offerQuickAskDiff(reply, writer, capture.target);
      }
    } catch (e) {
      handleQuickAskException(e);
    }
  });

  // The before-the-fact view's counterpart to the egress ledger: what the LAST
  // send actually carried. In-memory only — the signed ledger is the durable
  // record, and this must not become a second one.
  register("nimbus.showLastOutbound", async () => {
    const payload = egressGate.lastPayload();
    if (payload === undefined) {
      void deps.window.showInformationMessage(
        "Nimbus: nothing has been sent to the agent in this window yet.",
        {},
      );
      return;
    }
    await openReadonlyJson("Nimbus outbound.md", renderFullEgress(payload));
  });

  // The way back from an over-eager "Always send …".
  register("nimbus.resetPreflightPrompts", async () => {
    await preflightSkips.clearAll();
    void deps.window.showInformationMessage(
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
    activeAgent = agent.id;
    attachEntry.reset();
    // ensureChatController() creates+reveals the panel on first use; for an
    // already-open panel it returns early, so current()?.reveal() reveals it.
    await ctl.newConversation();
    chatPanelFactory.current()?.reveal();
    agentsView.refresh();
  });

  register("nimbus.startGateway", async () => {
    const cur = connection.current();
    const target = cur.kind === "idle" ? "" : ((cur as { socketPath?: string }).socketPath ?? "");
    const r = await autoStart.spawn(target);
    if (r.kind === "ok") {
      await connection.reconnectNow();
    } else if (r.kind === "spawn-error") {
      void deps.window.showErrorMessage(`Could not start Nimbus Gateway: ${r.message}`);
    } else {
      void deps.window.showErrorMessage(
        `Timed out waiting for Nimbus Gateway socket at ${r.socketPath}.`,
      );
    }
  });

  register("nimbus.reconnect", async () => {
    await connection.reconnectNow();
  });

  // Races one optional troubleshooter read against TROUBLESHOOT_READ_MS. A
  // synchronous throw (the method is missing), a rejection or the timeout all
  // give undefined, logged at debug.
  const raceOptional = async <T>(name: string, thunk: () => Promise<T>): Promise<T | undefined> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = Symbol("timed out");
      const result = await Promise.race([
        thunk(),
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), TROUBLESHOOT_READ_MS);
        }),
      ]);
      if (result === timedOut) {
        log.debug(`troubleshooter: ${name} took over ${TROUBLESHOOT_READ_MS} ms; skipped`);
        return undefined;
      }
      return result;
    } catch (e) {
      log.debug(`troubleshooter: ${name} failed: ${errMsg(e)}`);
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const pingGateway = async (
    pingClient: NonNullable<ReturnType<typeof nimbus>>,
  ): Promise<PingOutcome> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = Symbol("timed out");
      const p = await Promise.race([
        pingClient.gatewayPing(),
        new Promise<typeof timedOut>((resolve) => {
          timer = setTimeout(() => resolve(timedOut), TROUBLESHOOT_READ_MS);
        }),
      ]);
      return p === timedOut
        ? { ok: false, error: "timed out after 3 s" }
        : { ok: true, version: p.version, uptime: p.uptime };
    } catch (e) {
      return { ok: false, error: errMsg(e) };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const probeTroubleshootGateway = async (
    pingClient: NonNullable<ReturnType<typeof nimbus>>,
  ): Promise<{ ping: PingOutcome; health?: IndexHealth; commit?: string }> => {
    const ping = await pingGateway(pingClient);
    if (!ping.ok) return { ping };
    // Every read is optional: an older Gateway, a client without the
    // method, or a slow answer only drops its lines.
    const [snapshot, version] = await Promise.all([
      raceOptional("diagSnapshot", () => pingClient.diagSnapshot()),
      raceOptional("diagGetVersion", () => pingClient.diagGetVersion()),
    ]);
    const index =
      snapshot?.index ?? (await raceOptional("indexMetrics", () => pingClient.indexMetrics()));
    let health: IndexHealth | undefined;
    if (index !== undefined) {
      const pending = snapshot?.hitl?.pendingConsentRequests;
      health = buildIndexHealth({
        index,
        ...(pending !== undefined ? { pendingConsent: pending } : {}),
        now: Date.now(),
      });
    }
    const commit = typeof version?.commit === "string" ? version.commit : undefined;
    return {
      ping,
      ...(health !== undefined ? { health } : {}),
      ...(commit !== undefined ? { commit } : {}),
    };
  };

  const showTroubleshootModal = async (
    report: ReturnType<typeof buildTroubleshooter>,
  ): Promise<string | undefined> => {
    const labels = report.actions.map((a) => a.label);
    const opts = {
      modal: true,
      ...(report.detail !== undefined ? { detail: report.detail } : {}),
    };
    if (report.level === "error") {
      return await deps.window.showErrorMessage(report.message, opts, ...labels);
    }
    if (report.level === "warn") {
      return await deps.window.showWarningMessage(report.message, opts, ...labels);
    }
    return await deps.window.showInformationMessage(report.message, opts, ...labels);
  };

  register("nimbus.troubleshootConnection", async () => {
    const state = connection.current();
    const pingClient = nimbus();
    const probe =
      state.kind === "connected" && pingClient !== undefined
        ? await probeTroubleshootGateway(pingClient)
        : undefined;
    const report = buildTroubleshooter(state, {
      autoStartGateway: settings.autoStartGateway(),
      platform: process.platform,
      ...probe,
    });
    const choice = await showTroubleshootModal(report);
    const action = report.actions.find((a) => a.label === choice);
    if (action === undefined) return;
    await deps.commands.executeCommand(action.command, ...(action.args ?? []));
  });

  register("nimbus.openLogs", () => {
    out.show(true);
  });

  register("nimbus.openWalkthrough", async () => {
    await deps.commands.executeCommand(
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
      void deps.window.showErrorMessage("Nimbus: not connected to Gateway.");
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

  register("nimbus.refreshWorkflows", () => {
    workflowsView.refresh();
  });

  // args[0] is the SidebarItem VS Code passes for a view/item/context command;
  // its payload carries the workflow name. Absent (palette invocation), the
  // command falls back to its own picker.
  register("nimbus.runWorkflow", async (...args) => {
    await workflowCommands.run(workflowTargetFrom(args[0]));
    workflowsView.refresh();
  });

  register("nimbus.dryRunWorkflow", async (...args) => {
    await workflowCommands.dryRun(workflowTargetFrom(args[0]));
    workflowsView.refresh();
  });

  const workflowAuthoring = createWorkflowAuthoringCommands({
    ...commandUi,
    client: connectedClient,
    latch: unsupportedLatch,
    activeDocument: () => {
      const doc = deps.window.activeTextEditor?.document;
      return doc === undefined ? undefined : { text: doc.getText(), scheme: doc.uri.scheme };
    },
    isTrusted: () => deps.workspace.isTrusted,
    openUntitled: (fileName, content) => openUntitled({ fileName, content }),
    confirm: async (message, detail, button) =>
      (await deps.window.showWarningMessage(message, { modal: true, detail }, button)) === button,
    refreshView: () => workflowsView.refresh(),
  });
  register("nimbus.openWorkflowAsJson", (...args) =>
    workflowAuthoring.open(workflowTargetFrom(args[0])),
  );
  register("nimbus.saveWorkflowFromEditor", () => workflowAuthoring.save());
  register("nimbus.deleteWorkflow", (...args) =>
    workflowAuthoring.remove(workflowTargetFrom(args[0])),
  );

  register("nimbus.openIndexItem", async (...args) => {
    // Primary-click command: args[0] is the IndexItem we put in the row's
    // command.arguments. Re-validate it defensively through parseIndexRow.
    const item = parseIndexRow(args[0]);
    if (item?.url === undefined) return;
    try {
      await openSource(item);
    } catch (e) {
      void deps.window.showWarningMessage(`Couldn't open ${item.name}: ${errMsg(e)}`);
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

  register("nimbus.verifyEgress", async () => {
    const client = nimbus();
    if (client === undefined) {
      void deps.window.showWarningMessage("Nimbus: not connected to the Gateway.");
      return;
    }
    try {
      const result = await client.egressVerify();
      if (result.ok) {
        void deps.window.showInformationMessage(
          `Egress ledger intact — ${result.verifiedRows} rows verified.`,
          {},
        );
      } else {
        const at = result.brokenAt ?? "?";
        const reason = result.reason !== undefined ? `: ${result.reason}` : "";
        void deps.window.showErrorMessage(`Egress chain broke at row ${at}${reason}.`);
      }
    } catch (e) {
      const msg = errMsg(e);
      log.warn(`egress verify failed: ${msg}`);
      void deps.window.showErrorMessage(`Nimbus: egress verify failed: ${msg}`);
    }
  });

  register("nimbus.proveEgressWindow", async () => {
    const client = nimbus();
    if (client === undefined) {
      void deps.window.showWarningMessage("Nimbus: not connected to the Gateway.");
      return;
    }
    const presets = egressWindowPresets(Date.now());
    const pick = await deps.window.showQuickPick(
      presets.map((p) => ({ label: p.label })),
      { placeHolder: "Prove egress for which window?" },
    );
    if (pick === undefined) return;
    const preset = presets.find((p) => p.label === pick.label);
    if (preset === undefined) return;
    try {
      const params: { since?: number; until?: number; sign: boolean } = { sign: true };
      if (preset.since !== undefined) params.since = preset.since;
      if (preset.until !== undefined) params.until = preset.until;
      const result = await client.egressProveWindow(params);
      const doc = buildProofDocument(result, Date.now());
      const saved = await saveJson(doc.filename, doc.content);
      if (saved === undefined) return;
      const action = await deps.window.showInformationMessage(
        "Egress proof saved.",
        {},
        "Open File",
      );
      if (action === "Open File") {
        await deps.commands.executeCommand("vscode.open", vscode.Uri.file(saved.fsPath));
      }
    } catch (e) {
      const msg = errMsg(e);
      log.warn(`egress prove failed: ${msg}`);
      void deps.window.showErrorMessage(`Nimbus: egress prove failed: ${msg}`);
    }
  });

  const participantDeps: ParticipantDeps = {
    // Pass-through, like the Ask panel: the user typed the prompt (plus any
    // #file refs), so the gate records rather than prompts. searchRanked and
    // egressHead are forwarded untouched below; the ops RPCs are routed
    // through gateRawParticipantBriefs.
    //
    // NimbusClient is a class — every method lives on its prototype, not as an
    // own property — so `{ ...client }` copies none of them (only `ipc`
    // survives the spread). Each member ParticipantClientLike needs is named
    // and forwarded explicitly instead, with `this` preserved by wrapping in
    // an arrow rather than passing the method off `client` directly. That also
    // lets this object satisfy ParticipantClientLike for real, with no cast.
    client: () => {
      const client = nimbus();
      if (client === undefined) return undefined;
      const participantClient: ParticipantClientLike = {
        askStream: gateRawAskStream(client, egressGate, "participant", "@nimbus chat"),
        searchRanked: (params) => client.searchRanked(params),
        searchRankedWithRetrieval: (params) => client.searchRankedWithRetrieval(params),
        // Recorded, not prompted: a slash-command argument is text the user
        // just typed, and a modal must not interrupt a chat turn.
        briefs: gateRawParticipantBriefs(client, egressGate),
        metricsDora: (params) => client.metricsDora(params),
        egressHead: () => client.egressHead(),
      };
      return participantClient;
    },
    registerStreamWithHitl: (id) => registeredHitlStreams.add(id),
    unregisterStreamWithHitl: (id) => {
      registeredHitlStreams.delete(id);
    },
    agent: () => settings.askAgent(),
    citationLimit: 5,
    reconnectCommand: "nimbus.troubleshootConnection",
    log,
    latch: unsupportedLatch,
    now: () => Date.now(),
    safeUrl: safeExternalUrl,
  };
  const registerParticipant = deps.registerChatParticipant ?? registerNimbusChatParticipant;
  ctx.subscriptions.push(registerParticipant({ deps: participantDeps, log }));

  const registerLm = deps.registerLmTools ?? registerNimbusLmTools;
  ctx.subscriptions.push(
    registerLm({
      deps: {
        // Another extension's agent drives this path, so it routes through the
        // seam like every other. The user-facing confirmation happens upstream
        // in prepareInvocation, which renders the same manifest.
        client: () => {
          const client = nimbus();
          return client === undefined
            ? undefined
            : {
                searchRanked: (p) => client.searchRanked(p),
                agentInvoke: gateRawAgentInvoke(client, egressGate, "lmTool"),
              };
        },
        askAgent: () => settings.askAgent(),
        roots: egressRoots,
        log,
      },
    }),
  );

  register("nimbus.showPendingHitl", () => {
    if (hitlRouter.snapshot().length === 0) return;
    chatPanelFactory.current()?.reveal();
  });

  register("nimbus.generateCommitMessage", () => scm.generateCommitMessage());
  register("nimbus.reviewChanges", () => scm.reviewChanges());
  // The context panel's "N uncommitted files" row: review the repository that
  // row counted — the one holding the active file — with no multi-repo pick.
  // The webview sends no path; the host reads the active editor itself.
  register("nimbus.context.reviewChanges", () =>
    scm.reviewChanges(deps.window.activeTextEditor?.document.fileName),
  );
  register("nimbus.draftPrDescription", (arg) => prCommands.draftPrDescription(arg));
  // Reads only the local file, so it works disconnected.
  register("nimbus.checkAgentKit", () => agentKit.check());

  // Open Referenced Item: the local index only (items.resolve), plus an
  // items.fetch the user clicks for, which the Gateway ledgers — no model, so
  // no gate. The forge comes from the active file's repository remote, read
  // through the git API awaited here rather than Your branch's cached handle,
  // which is unset until its own wiring resolves.
  const openReference = createOpenReference({
    window: deps.window,
    activeEditor: () => deps.window.activeTextEditor,
    client: () => (connection.current().kind === "connected" ? nimbus() : undefined),
    forgeFor: forgeForPath,
    openExternalUrl,
    noteTransportFailure: (e) => connection.noteTransportFailure(e),
    log,
  });
  register("nimbus.openReference", () => openReference());
  register("nimbus.generateTests", () => scm.generateTests());
  register("nimbus.generateDocstrings", () => scm.generateDocstrings());

  // `args` is optional and 0-based, matching EditorTarget and VS Code's own
  // convention; toOneBased converts at the params boundary. Supplied by the
  // sidebar (never) and, from PR 2, by the hover's [Why?] link (the raw hover
  // position). Absent, each command falls back to the active editor.
  const briefArgs = (args: unknown): { ref: string; line: number } | undefined => {
    if (typeof args !== "object" || args === null) return undefined;
    const rec = args as { ref?: unknown; line?: unknown };
    if (typeof rec.ref !== "string" || typeof rec.line !== "number") return undefined;
    return { ref: rec.ref, line: rec.line };
  };

  register("nimbus.brief.why", (args) => briefCommands.why(briefArgs(args)));
  register("nimbus.brief.ghost", (args) => briefCommands.ghost(briefArgs(args)));
  register("nimbus.brief.ownership", () => briefCommands.ownership());
  register("nimbus.brief.conflicts", (args) => briefCommands.conflicts(briefArgs(args)));
  // Any extension or keybinding can call these, so the argument is validated
  // here too; anything invalid is dropped and the command shows its picker.
  register("nimbus.brief.decisions", (arg) => briefCommands.decisions(parseServiceArg(arg)));
  register("nimbus.brief.changelog", (arg) => briefCommands.changelog(parseServiceArg(arg)));
  register("nimbus.brief.glossary", (arg) => briefCommands.glossary(parseTermArg(arg)));
  register("nimbus.brief.huddle", () => briefCommands.huddle());
  register("nimbus.brief.janitor", () => briefCommands.janitor());
  // Any extension or keybinding can call this, so the prefill is validated
  // here too, not only at the context panel's boundary. Anything invalid is
  // dropped and the command behaves as from the palette.
  register("nimbus.brief.preflight", (arg) => briefCommands.preflight(parsePreflightPrefill(arg)));

  void connection.start();

  log.info(`Nimbus extension activated; ${ctx.subscriptions.length} disposable(s) registered`);

  return {
    fireConnectionState: (s) => renderStatusBar(s),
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

export { renderDetailsHtml } from "./hitl/hitl-details-webview.js";

// A view/item/context command receives the tree NODE, not command.arguments,
// and its payload is untyped by design (SidebarItem is generic across views).
// Coerced defensively here: anything else means the command was invoked from
// the palette, so the run surface falls back to its own picker.
function workflowTargetFrom(arg: unknown): WorkflowRunTarget | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const payload = (arg as { payload?: unknown }).payload;
  if (typeof payload !== "object" || payload === null) return undefined;
  const name = (payload as { workflowName?: unknown }).workflowName;
  return typeof name === "string" && name.length > 0 ? { workflowName: name } : undefined;
}

function m_str(msg: Record<string, unknown>, key: string): string {
  const v = msg[key];
  return typeof v === "string" ? v : "";
}

export interface InlineHitlReq {
  requestId: string;
  prompt: string;
  details?: unknown;
}

export function createInlineHitlSurface(args: {
  getPanel: () => ChatPanel | undefined;
  pending: Map<string, (d: HitlDecision | undefined) => void>;
  fallback: (req: InlineHitlReq) => Promise<HitlDecision | undefined>;
}): (req: InlineHitlReq) => Promise<HitlDecision | undefined> {
  return async (req) => {
    const panel = args.getPanel();
    if (panel === undefined) return await args.fallback(req);
    return await new Promise<HitlDecision | undefined>((resolve) => {
      args.pending.set(req.requestId, resolve);
      const payload: Record<string, unknown> = {
        type: "hitlInline",
        requestId: req.requestId,
        prompt: req.prompt,
      };
      if (req.details !== undefined) payload["details"] = req.details;
      void panel.postMessage(payload);
    });
  };
}

// Opens read-only JSON in an editor tab via a custom-scheme content provider.
// The provider is registered lazily on first use; each call gets a unique URI
// so VS Code re-resolves the content. The `.json` path extension drives syntax
// highlighting. Injectable as deps.openReadonlyJson so tests don't touch vscode.
export function createReadonlyJsonOpener(
  ctx: { subscriptions: DisposableLike[] },
  // Bound retained content so a long session of opening entries can't grow the
  // map without limit (Map preserves insertion order → oldest evicts first).
  // Callers that render large payloads (the egress preview) pass a small bound:
  // a full outbound prompt is among the biggest strings this extension builds,
  // and 50 of them would sit in memory for the whole session.
  maxDocs = 50,
): (title: string, content: string) => Promise<void> {
  const scheme = uniqueScheme("nimbus-audit");
  const docs = new Map<string, string>();
  let seq = 0;
  let registered = false;
  // Keyed on the sequence number, NOT the title. The title is decorative — it
  // names the tab — and is not URI-safe: `Uri.parse` reads `?` as the start of
  // the query and `#` as the fragment, so a title containing either comes back
  // TRUNCATED in `uri.path`, the lookup misses, and the tab renders silently
  // EMPTY. Three brief titles end in "?" ("Why is this here?"), which is how
  // this surfaced — in a real window, because the test stub's Uri.parse does not
  // split the query and so cannot reproduce it. The sequence number is always
  // the first path segment and survives both delimiters.
  const provider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent: (uri) => docs.get(uri.path.split("/")[1] ?? "") ?? "",
  };
  return async (title, content) => {
    if (!registered) {
      ctx.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(scheme, provider),
      );
      registered = true;
    }
    seq += 1;
    // The title still rides in the URI so VS Code names the tab and infers the
    // language from the `.md` suffix; only the lookup key is the sequence, so a
    // path that does reach the provider truncated still resolves.
    const path = `/${seq}/${title}`;
    docs.set(String(seq), content);
    while (docs.size > maxDocs) {
      const oldest = docs.keys().next().value;
      if (oldest === undefined) break;
      docs.delete(oldest);
    }
    // Uri.from, never Uri.parse: parsing reads a "?" or "#" in the title as
    // the query or fragment, which cut the tab's name there and dropped its
    // `.md`, so every brief whose label ends in "?" opened as plain text.
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme, path }));
    await vscode.window.showTextDocument(doc, { preview: true });
  };
}

// Opens an untitled document with the given name, beside the active editor. The
// `untitled:` URI carries the file name (so the tab is named and syntax-
// highlighted); the buffer is unsaved, so nothing touches disk until the user
// saves and picks a location. Injectable as deps.openUntitled for tests.
//
// `deriveTestFileName` is deterministic, so running this command twice on the
// same source file would otherwise reuse the exact same `untitled:` URI — VS
// Code identifies untitled documents by URI, so the second call would resolve
// to the SAME document and prepend onto whatever is already there (the first
// output, or the user's own edits) instead of opening a fresh tab. A per-
// invocation counter (mirroring createReadonlyJsonOpener/createDiffOpener
// below) keeps every call's URI unique; the trailing basename is still exactly
// `fileName`, so the tab's displayed name and syntax highlighting are unaffected.
function createUntitledOpener(): (opts: {
  fileName: string;
  content: string;
}) => Promise<() => string> {
  let seq = 0;
  return async ({ fileName, content }) => {
    seq += 1;
    const doc = await vscode.workspace.openTextDocument(
      vscode.Uri.parse(`untitled:${seq}/${fileName}`),
    );
    const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
    await editor.edit((edit) => {
      edit.insert(new vscode.Position(0, 0), content);
    });
    // Read later, when the user acts on the buffer: it is theirs to edit by then.
    return () => doc.getText();
  };
}

// Opens a side-by-side diff between two in-memory texts via a virtual
// read-only scheme, so the extension never applies an edit itself — any merge
// is the user's own action in the diff editor. Injectable as deps.openDiff.
//
// Both virtual URIs end in the source's basename, so VS Code infers the
// language from the extension natively — no setTextDocumentLanguage call, and
// no language-change events fired at other extensions.
export function createDiffOpener(ctx: {
  subscriptions: DisposableLike[];
}): (opts: { title: string; left: string; right: string; fileName: string }) => Promise<void> {
  // Only one of these exists today, but the collision above is a property of
  // the pattern, not of that one call site.
  const scheme = uniqueScheme("nimbus-diff");
  const MAX_DOCS = 20;
  const docs = new Map<string, string>();
  let seq = 0;
  let registered = false;
  // Keyed on "<seq>/<side>", NOT the full path. The trailing basename is
  // decorative — it drives syntax highlighting — and is not URI-safe: Uri.parse
  // reads `?` as the query delimiter and `#` as the fragment, so a name
  // carrying either comes back TRUNCATED in uri.path, the lookup misses, and
  // the pane renders silently EMPTY. Two segments rather than one because this
  // opener stores two documents per sequence. Same defect that emptied the
  // read-only tab for the brief titles ending in "?" — see issue #83.
  const key = (path: string): string => path.split("/").slice(1, 3).join("/");
  const provider: vscode.TextDocumentContentProvider = {
    provideTextDocumentContent: (uri) => docs.get(key(uri.path)) ?? "",
  };
  return async ({ title, left, right, fileName }) => {
    if (!registered) {
      ctx.subscriptions.push(
        vscode.workspace.registerTextDocumentContentProvider(scheme, provider),
      );
      registered = true;
    }
    seq += 1;
    // The trailing basename is what drives syntax highlighting.
    const leftPath = `/${seq}/original/${fileName}`;
    const rightPath = `/${seq}/nimbus/${fileName}`;
    docs.set(key(leftPath), left);
    docs.set(key(rightPath), right);
    while (docs.size > MAX_DOCS) {
      const oldest = docs.keys().next().value;
      if (oldest === undefined) break;
      docs.delete(oldest);
    }
    const leftUri = vscode.Uri.from({ scheme, path: leftPath });
    const rightUri = vscode.Uri.from({ scheme, path: rightPath });
    await vscode.commands.executeCommand("vscode.diff", leftUri, rightUri, title);
  };
}

// The search picker's live preview of the highlighted hit. Unlike the openers
// above, which mint a URI per call, this one has ONE fixed URI: each highlight
// replaces the text and fires onDidChange, so arrowing through results repaints
// a single tab rather than opening a tab per row. `.txt` keeps it plain text —
// the content is index data and is never rendered as Markdown or HTML.
//
// It opens as a preview tab in the active group without taking focus, so the
// Quick Pick keeps the keyboard. `close` touches only that tab, and only while
// it is still a preview the user has not pinned (or, with preview tabs turned
// off, any unpinned copy): a tab they chose to keep is theirs.
export function createSearchPreview(
  ctx: { subscriptions: DisposableLike[] },
  log: Logger,
): SearchPreview {
  const scheme = uniqueScheme("nimbus-search-preview");
  const uri = vscode.Uri.parse(`${scheme}:/Search preview.txt`);
  const key = uri.toString();
  const changed = new vscode.EventEmitter<vscode.Uri>();
  let text = "";
  let registered = false;
  const provider: vscode.TextDocumentContentProvider = {
    onDidChange: changed.event,
    provideTextDocumentContent: () => text,
  };
  const isVisible = (): boolean =>
    vscode.window.visibleTextEditors.some((e) => e.document.uri.toString() === key);
  // The open in flight, if any. A close that arrives mid-open (the picker hid
  // before the tab appeared) waits for it, or the tab would open after the
  // picker had gone and nothing would close it.
  let opening: Promise<void> | undefined;
  return {
    show: async (next) => {
      if (!registered) {
        ctx.subscriptions.push(
          vscode.workspace.registerTextDocumentContentProvider(scheme, provider),
          changed,
        );
        registered = true;
      }
      text = next;
      changed.fire(uri);
      // An open already under way will show the text just fired.
      if (opening !== undefined) return opening;
      if (isVisible()) return;
      const open = (async (): Promise<void> => {
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, {
          preview: true,
          preserveFocus: true,
          viewColumn: vscode.ViewColumn.Active,
        });
      })();
      opening = open;
      try {
        await open;
      } finally {
        if (opening === open) opening = undefined;
      }
    },
    close: async () => {
      // Settled either way: a failed open leaves no tab, and show reports it.
      await opening?.catch(() => undefined);
      try {
        // Typed as always present; read defensively all the same.
        const groups = vscode.window.tabGroups as vscode.TabGroups | undefined;
        if (groups === undefined) return;
        // With preview tabs turned off VS Code ignores `preview: true`, so the
        // tab opened as an ordinary one; it is still ours unless pinned.
        const previewsOff =
          vscode.workspace.getConfiguration("workbench.editor").get<boolean>("enablePreview") ===
          false;
        for (const group of groups.all) {
          for (const tab of group.tabs) {
            if (
              tab.input instanceof vscode.TabInputText &&
              tab.input.uri.toString() === key &&
              !tab.isPinned &&
              (tab.isPreview || previewsOff)
            ) {
              await groups.close(tab);
            }
          }
        }
      } catch (e) {
        log.debug(`search preview: could not close the tab: ${errMsg(e)}`);
      }
    },
  };
}

// The Index view's page loader. Throws without a client rather than returning
// an empty page, which the view would read as "nothing more to load". Page one
// carries no cursor key at all; a later page carries the previous nextCursor.
export function createIndexPageLoader(deps: {
  client: () => Pick<NimbusClient, "queryItems"> | undefined;
  limit: number;
  log: Pick<Logger, "warn">;
  noteTransportFailure: (e: unknown) => void;
}): (q: IndexPageQuery) => Promise<IndexPage> {
  return async (q) => {
    const client = deps.client();
    if (client === undefined) throw new Error("not connected");
    const { cursor, ...filter } = q;
    try {
      const res = await client.queryItems({
        ...filter,
        limit: deps.limit,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      const seen = new Set<string>();
      const items = parseAll(res.items, parseIndexRow).filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
      return {
        items,
        rawCount: res.items.length,
        hasMore: res.hasMore,
        nextCursor: res.nextCursor ?? undefined,
      };
    } catch (e) {
      deps.log.warn(`Index queryItems failed: ${errMsg(e)}`);
      // A restarted Gateway leaves this client bound to a dead pipe; report it
      // so the connection manager reconnects (issue #82).
      deps.noteTransportFailure(e);
      throw e;
    }
  };
}

export function createSourceOpener(): (item: { url?: string }) => Promise<void> {
  return async (item) => {
    const url = item.url;
    if (url === undefined || url.length === 0) return;
    // A Windows drive path (C:\...) is NOT a URI scheme — `C:` would otherwise
    // parse as scheme "c". Treat it, and any bare path, as a file Uri; only a
    // real >=2-char scheme (http/https/file/mailto/...) goes through Uri.parse.
    const isWindowsDrivePath = /^[a-zA-Z]:[\\/]/.test(url);
    const uri =
      !isWindowsDrivePath && /^[a-z][a-z0-9+.-]+:/i.test(url)
        ? vscode.Uri.parse(url)
        : vscode.Uri.file(url);
    if (uri.scheme === "file") {
      await vscode.commands.executeCommand("vscode.open", uri);
    } else {
      // openExternal resolves `false` (it does not throw) when the OS handler
      // declines; surface that through the command's catch -> warning path.
      const ok = await vscode.env.openExternal(uri);
      if (!ok) throw new Error("the system declined to open this URL");
    }
  };
}

// Save a JSON document to disk via a native Save dialog; returns the chosen Uri
// (with fsPath) or undefined when cancelled. Injectable as deps.saveJson so
// tests don't touch vscode.
function createProofSaver(): (
  defaultName: string,
  content: string,
) => Promise<{ fsPath: string } | undefined> {
  return async (defaultName, content) => {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    // showSaveDialog wants an absolute defaultUri; with no workspace folder we
    // have no absolute base, so omit it and let the dialog pick its own default
    // rather than passing a relative path.
    const options: { filters: Record<string, string[]>; defaultUri?: vscode.Uri } = {
      // Keyed off the artifact's own extension: proofs are .html, raw exports .json.
      filters: defaultName.endsWith(".html")
        ? { HTML: ["html"], JSON: ["json"] }
        : { JSON: ["json"] },
    };
    if (folder !== undefined) options.defaultUri = vscode.Uri.joinPath(folder, defaultName);
    const target = await vscode.window.showSaveDialog(options);
    if (target === undefined) return undefined;
    await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(content));
    return target;
  };
}
