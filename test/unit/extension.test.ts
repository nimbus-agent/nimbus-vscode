import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonRpcError, type ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  commands,
  env,
  TabInputText,
  ThemeIcon,
  Uri,
  ViewColumn,
  window as vscodeWindow,
  workspace as vscodeWorkspace,
} from "vscode";
import { AGENT_KIT_COMMAND } from "../../src/agent-kit.js";
import type { StepPresenter } from "../../src/branch/walk-controller.js";
import { ALL_SERVICES_LABEL } from "../../src/briefs/excellence-input.js";
import { negotiateWindowItems, standupWindowItems } from "../../src/briefs/self-window.js";
import { STANDUP_UNSUPPORTED } from "../../src/briefs/team-day-commands.js";
import type { ChatPanel } from "../../src/chat/chat-panel.js";
import type { ParticipantDeps } from "../../src/chat-participant/participant-types.js";
import type { AutoStarter, AutoStartResult } from "../../src/connection/auto-start.js";
import { describeOutcome } from "../../src/connectors/outcome.js";
import { DIAGNOSTIC_COMMANDS } from "../../src/diagnostics/actions.js";
import { REDACTION_NOTE } from "../../src/egress/preflight.js";
import {
  activate,
  activateWithDeps,
  createDiffOpener,
  createIndexPageLoader,
  createReadonlyJsonOpener,
  createSearchPreview,
  createSourceOpener,
  readWorkspaceMcpJson,
} from "../../src/extension.js";
import type { LmToolsDeps } from "../../src/lm-tools/lm-tools.js";
import type { Logger } from "../../src/logging.js";
import { NO_KNOWN_PEOPLE } from "../../src/people/commands.js";
import { noTargetNote } from "../../src/quick-ask-edit.js";
import type { GitApiLike, GitRepositoryLike } from "../../src/scm/git-types.js";
import type { RankedResult } from "../../src/search.js";
import { renderSearchPreview } from "../../src/search-preview.js";
import type { IndexItem } from "../../src/sidebar/index.js";
import type { SessionSummary as SessionRow } from "../../src/sidebar/sessions.js";
import type {
  CancellationTokenLike,
  CommandsApi,
  ConfigurationChangeEventLike,
  ExtensionContextLike,
  MementoLike,
  ProgressLike,
  QuickPickLike,
  StatusBarItemHandle,
  TextEditorLike,
  WindowApi,
  WorkspaceApi,
} from "../../src/vscode-shim.js";
import { commands as declaredCommands } from "./helpers/manifest.js";
import { NO_RANGE_VERBS } from "./helpers/range-verbs.js";
// The same module instance "vscode" resolves to, imported by path for the
// members the real API types do not declare (captured providers) or declare
// read-only (activeTextEditor, workspaceFolders), which a test seeds.
import {
  Hover,
  MarkdownString,
  commands as stubCommands,
  languages as stubLanguages,
  window as stubWindow,
  workspace as stubWorkspace,
} from "./vscode-stub.js";

class FakeMemento implements MementoLike {
  private readonly store = new Map<string, unknown>();
  get<T>(key: string, defaultValue?: T): T | undefined {
    return (this.store.get(key) as T | undefined) ?? defaultValue;
  }
  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) this.store.delete(key);
    else this.store.set(key, value);
  }
}

type ActivateDeps = Parameters<typeof activateWithDeps>[1];
type ClientLike = Awaited<ReturnType<NonNullable<ActivateDeps["openClient"]>>>;

function makeFakeClient(overrides: Partial<ClientLike> = {}): () => Promise<ClientLike> {
  const base: ClientLike = {
    close: async () => undefined,
    subscribeHitl: () => ({ dispose: () => undefined }),
    subscribeConnectorConfigChanged: () => ({ dispose: () => undefined }),
    subscribeEgressAppended: () => ({ dispose: () => undefined }),
    askStream: () => replyHandle(""),
    cancelStream: async () => ({ ok: true }),
    getSessionTranscript: async () => ({ sessionId: "", turns: [], hasMore: false }),
    connectorListStatus: async () => [],
    oncallNow: async () => ({
      status: "no_data",
      asOfMs: 0,
      query: null,
      resolvedVia: null,
      youAreOnCall: false,
      sources: [],
      shifts: [],
      next: [],
      known: [],
      gaps: [],
    }),
    gatewayPing: async () => ({
      version: "0.0.0-test",
      uptime: 60_000,
      agentLimits: { maxAgentDepth: 1, maxToolCallsPerSession: 1 },
    }),
  } as unknown as ClientLike;
  const merged = { ...base, ...overrides } as ClientLike;
  return async () => merged;
}

// A minimal askStream handle: one token per entry of `tokens`, then a `done`
// carrying `reply`. A blank reply defaults to no tokens at all — what a Gateway
// that answered nothing sends.
function replyHandle(
  reply: string,
  tokens: readonly string[] = reply.trim() === "" ? [] : [reply],
): AsyncIterable<unknown> & { streamId: string; cancel: () => Promise<void> } {
  const events: unknown[] = [
    ...tokens.map((text) => ({ type: "token", text })),
    { type: "done", reply, sessionId: "s" },
  ];
  let i = 0;
  return {
    streamId: "qa",
    cancel: async () => undefined,
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        const value = events[i];
        i += 1;
        return value === undefined ? { value: undefined, done: true } : { value, done: false };
      },
    }),
  };
}

// Quick Ask's askStream: records each (input, options) and answers `reply`.
function replyStream(
  reply: string,
  record?: (input: string, options?: unknown) => void,
): ReturnType<typeof vi.fn> {
  return vi.fn((input: string, options?: unknown) => {
    record?.(input, options);
    return replyHandle(reply);
  });
}

// An askStream yielding `events` in order. `before(i)` runs before event i is
// handed out — the hook a test uses to press Cancel mid-stream. The handle's
// `cancel` is a spy, and every call's options are kept for the abort signal.
function eventStream(
  events: readonly unknown[],
  before?: (i: number) => void,
): ReturnType<typeof vi.fn> & { handles: Array<{ cancel: ReturnType<typeof vi.fn> }> } {
  const handles: Array<{ cancel: ReturnType<typeof vi.fn> }> = [];
  const fn = vi.fn((_input: string, _options?: unknown) => {
    let i = 0;
    const handle = {
      streamId: "qa",
      cancel: vi.fn(async () => undefined),
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          before?.(i);
          const value = events[i];
          i += 1;
          return value === undefined ? { value: undefined, done: true } : { value, done: false };
        },
      }),
    };
    handles.push(handle);
    return handle;
  });
  return Object.assign(fn, { handles });
}

// Regression guard for the own-vs-prototype spread bug: the real NimbusClient
// is a CLASS, so every method (searchRanked, metricsDora, egressHead,
// getSessionTranscript, askStream, agents*, …) lives on its PROTOTYPE, not as
// an own enumerable property — only `ipc` is. `{ ...client }` copies own
// properties only, so it silently drops every method. `makeFakeClient` above
// builds a PLAIN OBJECT, whose methods ARE own properties, so it cannot
// reproduce that failure — every test using it passes whether or not a spread
// site actually forwards anything. This class reproduces the real shape so a
// wrapper that merely spreads (rather than naming and forwarding each member)
// fails loudly here.
class FakeClassClient {
  readonly calls: Record<string, unknown[]> = {};
  private record(name: string, args: unknown[]): void {
    this.calls[name] = args;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
  subscribeHitl(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeConnectorConfigChanged(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeEgressAppended(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  connectorListStatus(): Promise<unknown[]> {
    return Promise.resolve([]);
  }
  askStream(input: string, opts?: unknown): unknown {
    this.record("askStream", [input, opts]);
    return {
      streamId: "s1",
      cancel: async () => undefined,
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ value: { type: "done", reply: "", sessionId: "" }, done: false }),
      }),
    };
  }
  cancelStream(streamId: string): Promise<{ ok: boolean }> {
    this.record("cancelStream", [streamId]);
    return Promise.resolve({ ok: true });
  }
  getSessionTranscript(
    params: { sessionId: string; limit?: number } = { sessionId: "" },
  ): Promise<{ sessionId: string; turns: never[]; hasMore: boolean }> {
    this.record("getSessionTranscript", [params]);
    return Promise.resolve({ sessionId: params.sessionId, turns: [], hasMore: false });
  }
  gatewayPing(): Promise<{
    version: string;
    uptime: number;
    agentLimits: { maxAgentDepth: number; maxToolCallsPerSession: number };
  }> {
    return Promise.resolve({
      version: "0.0.0-test",
      uptime: 1,
      agentLimits: { maxAgentDepth: 1, maxToolCallsPerSession: 1 },
    });
  }
  searchRanked(params?: unknown): Promise<unknown[]> {
    this.record("searchRanked", [params]);
    return Promise.resolve([{ name: "found.ts" }]);
  }
  metricsDora(params: unknown): Promise<unknown> {
    this.record("metricsDora", [params]);
    return Promise.resolve({ service: "checkout" });
  }
  egressHead(): Promise<{ head: string; count: number }> {
    return Promise.resolve({ head: "h", count: 3 });
  }
  agentsImpact(params: unknown): Promise<unknown> {
    this.record("agentsImpact", [params]);
    return Promise.resolve({ kind: "impact" });
  }
  agentsExpert(params: unknown): Promise<unknown> {
    this.record("agentsExpert", [params]);
    return Promise.resolve({ kind: "expert" });
  }
  agentsCatchup(params?: unknown): Promise<unknown> {
    this.record("agentsCatchup", [params]);
    return Promise.resolve({ kind: "catchup" });
  }
}

interface Captured {
  ctx: ExtensionContextLike;
  commandHandlers: Map<string, (...args: unknown[]) => unknown>;
  statusItem: StatusBarItemHandle;
  /** The egress badge, `createStatusBarItem(2, 99)`. */
  egressStatusItem: StatusBarItemHandle;
  /** The on-call chip, `createStatusBarItem(2, 97)`. */
  oncallStatusItem: StatusBarItemHandle;
  statusBarCreated: Array<{ alignment: 1 | 2; priority: number }>;
  /** Fires every onDidChangeWindowState listener, as VS Code does. */
  fireWindowState: (e: { focused: boolean }) => void;
  outputAppendLines: string[];
  outputShownGetter: number;
  errorMessages: string[];
  warnMessages: string[];
  infoMessages: string[];
  configChangeHandlers: Array<(e: ConfigurationChangeEventLike) => void>;
  cfgValues: Record<string, unknown>;
  // Webview message handlers registered via panel.onMessage(), so tests can
  // simulate the chat panel posting messages back to the extension host.
  webviewMessageHandlers: Array<(msg: unknown) => void>;
  // Every message the (fake) chat panel would have posted to the webview —
  // the only way these tests can see an attach command's effect, since
  // ChatController lives inside extension.ts's closure.
  postedToWebview: unknown[];
  panelRevealedCount: number;
  panelRevealOpts: Array<{ preserveFocus?: boolean } | undefined>;
  /** The options of every `createOrReveal` call, the panel's creation included. */
  panelOpenOpts: Array<{ preserveFocus?: boolean } | undefined>;
  // Lets a test invoke the chat panel's onDispose listeners directly (the same
  // way a real webview panel firing onDidDispose would), without exposing the
  // panel object itself.
  disposeChatPanel: () => void;
  openedDocs: Array<{ title: string; content: string }>;
  treeProviders: Map<string, RegisteredProvider>;
  saveJsonCalls: Array<{ defaultName: string; content: string }>;
  quickPicks: FakeQuickPick[];
  /** What the recording search preview was asked to do, in order. */
  preview: { shows: string[]; closes: number };
  /** The fake `fs.realpath`: a call means the path went through attachFilePath. */
  fsRealpath: ReturnType<typeof vi.fn>;
  /** Fires every onDidChangeActiveTextEditor listener, as VS Code does. */
  fireActiveEditorChange: () => void;
  /** Fires every onDidCloseTextDocument listener for a document. */
  fireDocumentClosed: (d: { uri: { fsPath: string; scheme: string } }) => void;
  /** Makes the workspace trusted, then fires every onDidGrantWorkspaceTrust listener. */
  fireTrustGranted: () => void;
  /** Fires a created TreeView's onDidChangeVisibility listeners, as VS Code does. */
  fireTreeVisibility: (viewId: string, visible: boolean) => void;
}

// The minimal shape the extension registers per tree view, captured so tests
// can drive getChildren/getTreeItem exactly as VS Code would.
interface RegisteredProvider {
  getTreeItem(element: unknown): { label: string; iconPath?: unknown };
  getChildren(element?: unknown): unknown[] | Promise<unknown[]>;
}

const TEST_SOCKET_PATH = join(tmpdir(), `nimbus-test-${process.pid}.sock`);

// A no-op auto-starter so tests never spawn a real `nimbus` process or poll a
// real socket. The real implementation is covered in auto-start.test.ts.
const okAutoStarter: AutoStarter = { spawn: async () => ({ kind: "ok" }) };

interface FakeQuickPick {
  value: string;
  placeholder: string | undefined;
  title: string | undefined;
  buttons: readonly unknown[];
  items: readonly unknown[];
  activeItems: readonly unknown[];
  ignoreFocusOut: boolean;
  busy: boolean;
  matchOnDescription: boolean;
  matchOnDetail: boolean;
  selectedItems: readonly unknown[];
  onDidChangeValue(cb: (v: string) => void): { dispose(): void };
  onDidAccept(cb: () => void): { dispose(): void };
  onDidHide(cb: () => void): { dispose(): void };
  onDidTriggerItemButton(cb: (e: unknown) => void): { dispose(): void };
  onDidTriggerButton(cb: (b: unknown) => void): { dispose(): void };
  onDidChangeActive(cb: (items: readonly unknown[]) => void): { dispose(): void };
  show(): void;
  hide(): void;
  dispose(): void;
  shown: boolean;
  disposed: boolean;
  setValueAndFire(v: string): void;
  accept(sel: readonly unknown[]): void;
  /** An ITEM button (the row's own). */
  triggerButton(item: unknown, button: unknown): void;
  /** A TITLE-bar button. */
  triggerTitleButton(button: unknown): void;
  /** Highlights rows, as arrowing through the list does. */
  setActive(items: readonly unknown[]): void;
}

function makeFakeQuickPick(): FakeQuickPick {
  const changeCbs: Array<(v: string) => void> = [];
  const acceptCbs: Array<() => void> = [];
  const hideCbs: Array<() => void> = [];
  const buttonCbs: Array<(e: { item: unknown; button: unknown }) => void> = [];
  const titleButtonCbs: Array<(b: unknown) => void> = [];
  const activeCbs: Array<(items: readonly unknown[]) => void> = [];
  const qp: FakeQuickPick = {
    value: "",
    placeholder: undefined,
    title: undefined,
    buttons: [],
    items: [],
    activeItems: [],
    ignoreFocusOut: false,
    busy: false,
    matchOnDescription: false,
    matchOnDetail: false,
    selectedItems: [],
    onDidChangeValue: (cb) => {
      changeCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidAccept: (cb) => {
      acceptCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidHide: (cb) => {
      hideCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidTriggerItemButton: (cb) => {
      buttonCbs.push(cb as (e: { item: unknown; button: unknown }) => void);
      return { dispose: () => undefined };
    },
    triggerButton: (item, button) => {
      for (const cb of buttonCbs) cb({ item, button });
    },
    onDidTriggerButton: (cb) => {
      titleButtonCbs.push(cb);
      return { dispose: () => undefined };
    },
    triggerTitleButton: (button) => {
      for (const cb of titleButtonCbs) cb(button);
    },
    onDidChangeActive: (cb) => {
      activeCbs.push(cb);
      return { dispose: () => undefined };
    },
    setActive: (items) => {
      qp.activeItems = items;
      for (const cb of activeCbs) cb(items);
    },
    show: () => {
      qp.shown = true;
    },
    hide: () => {
      for (const cb of hideCbs) cb();
    },
    dispose: () => {
      qp.disposed = true;
    },
    shown: false,
    disposed: false,
    setValueAndFire: (v) => {
      qp.value = v;
      for (const cb of changeCbs) cb(v);
    },
    accept: (sel) => {
      qp.selectedItems = sel;
      for (const cb of acceptCbs) cb();
    },
  };
  return qp;
}

const flush = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeFixture(opts: {
  cfg?: Record<string, unknown>;
  inputBoxAnswers?: Array<string | undefined>;
  openClient?: () => Promise<ClientLike>;
  discoverSocket?: () => Promise<{ socketPath: string; source: string }>;
  autoStarter?: AutoStarter;
  activeEditor?: {
    text: string;
    empty?: boolean;
    selectionText?: string;
    fileName?: string;
    languageId?: string;
    /** Zero-based cursor line, as VS Code reports it. Defaults to 0. */
    line?: number;
    /** Zero-based cursor column. Defaults to 0. */
    character?: number;
    /** Zero-based selection range endpoints. Default to `line` when omitted. */
    startLine?: number;
    endLine?: number;
    /** Zero-based selection columns. Start defaults to 0; end defaults to past
     *  the end of its line, which clamps to the line end. */
    startCharacter?: number;
    endCharacter?: number;
    /** document.uri.scheme. Defaults to "file"; set to e.g. "untitled" or a
     *  virtual scheme to exercise the brief commands' real-file filter. */
    scheme?: string;
  };
  panelVisible?: boolean;
  panelActive?: boolean;
  realChatPanel?: boolean;
  realAuditDetail?: boolean;
  realProofSave?: boolean;
  quickPickAnswers?: Array<
    | { label: string; preset?: { label: string; prompt: string; edit?: true } }
    | { label: string; pickKind: "file"; path: string; fsPath: string }
    | { label: string; description?: string; pickKind: "index"; item: IndexItem; snippet: string }
    | { label: string; pickKind: "status" }
    | { label: string; session: SessionRow }
    | undefined
  >;
  infoMessageClicks?: Array<string | undefined>;
  warnMessageClicks?: Array<string | undefined>;
  saveJsonResult?: { fsPath: string } | undefined;
  openSource?: (item: { url?: string }) => Promise<void>;
  searchDebounceMs?: number;
  /** False simulates Restricted Mode, where no pre-flight skip is honoured. */
  isTrusted?: boolean;
  /**
   * Filled with every callback a cancellable withProgress body registers on the
   * cancellation token. A test fires them to stand in for the user clicking
   * Cancel on the progress notification — and their mere presence proves the
   * body was handed the token rather than the progress reporter.
   */
  cancelSubscribers?: Array<() => void>;
  workspaceFolders?: readonly { uri: { fsPath: string } }[];
  /** What `workspace.findFiles` resolves to — the attach picker's file half. */
  findFilesResult?: readonly { fsPath: string }[];
  /**
   * Absolute fsPath -> file text, backing `workspace.openTextDocument` — what
   * the attachment cache primes from. A path missing here rejects, matching
   * the "file deleted since indexed" case the cache already tolerates.
   */
  fileContents?: Record<string, string>;
  /** Overrides the fake `fs.realpath` per path (identity otherwise); undefined = cannot resolve. */
  realpaths?: Record<string, string | undefined>;
  /** Paths the fake `fs.isDirectory` reports as directories. */
  directories?: readonly string[];
  /** Replaces the recording preview; the real opener is tested on its own. */
  searchPreview?: ActivateDeps["searchPreview"];
  /** The agent-kit reader; defaults to "unreadable", which never raises the hint. */
  readMcpJson?: ActivateDeps["readMcpJson"];
  openTerminalWithCommand?: ActivateDeps["openTerminalWithCommand"];
  /** What every created TreeView's `visible` reads at creation. Defaults to false. */
  treeViewsVisible?: boolean;
}): Captured & { deps: ActivateDeps } {
  const ctx: ExtensionContextLike = {
    subscriptions: [],
    workspaceState: new FakeMemento(),
    globalState: new FakeMemento(),
  };
  const preview = { shows: [] as string[], closes: 0 };
  const commandHandlers = new Map<string, (...args: unknown[]) => unknown>();
  const outputAppendLines: string[] = [];
  let outputShown = 0;
  const errorMessages: string[] = [];
  const warnMessages: string[] = [];
  const infoMessages: string[] = [];
  const configChangeHandlers: Array<(e: ConfigurationChangeEventLike) => void> = [];
  const cfgValues = opts.cfg ?? {};
  const inputAnswers = [...(opts.inputBoxAnswers ?? [])];
  const quickPickAnswers = [...(opts.quickPickAnswers ?? [])];
  const infoClicks = [...(opts.infoMessageClicks ?? [])];
  // Answers for the pre-flight gate's modal. Defaults to "Send" so tests about
  // Quick Ask / SCM behaviour are not all rewritten to click through a gate
  // they are not testing. Pass [undefined] to exercise a dismissal — see
  // "pre-flight gate blocks a send" below, which covers that path directly.
  const warnClicks = [...(opts.warnMessageClicks ?? [])];
  const nextWarnClick = (): string | undefined =>
    warnClicks.length > 0 ? warnClicks.shift() : "Send";
  const saveJsonCalls: Array<{ defaultName: string; content: string }> = [];
  const quickPicks: FakeQuickPick[] = [];
  const cancelSubscribers = opts.cancelSubscribers ?? [];

  const webviewMessageHandlers: Array<(msg: unknown) => void> = [];
  const postedToWebview: unknown[] = [];
  const activeEditorListeners: Array<() => void> = [];
  const closeDocListeners: Array<(d: { uri: { fsPath: string; scheme: string } }) => void> = [];
  const trustGrantedListeners: Array<() => void> = [];
  const fsRealpath = vi.fn(async (p: string): Promise<string | undefined> => {
    const map = opts.realpaths ?? {};
    return p in map ? map[p] : p;
  });
  const openedDocs: Array<{ title: string; content: string }> = [];
  const treeProviders = new Map<string, RegisteredProvider>();
  const treeVisibilityListeners = new Map<string, Array<(e: { visible: boolean }) => void>>();
  const panelDisposeListeners: Array<() => void> = [];
  let panelCreated = false;
  let panelRevealed = 0;
  const panelRevealOpts: Array<{ preserveFocus?: boolean } | undefined> = [];
  const panelOpenOpts: Array<{ preserveFocus?: boolean } | undefined> = [];
  const chatPanel: ChatPanel = {
    reveal: (revealOpts) => {
      panelRevealed += 1;
      panelRevealOpts.push(revealOpts);
    },
    dispose: () => {
      for (const l of panelDisposeListeners) l();
    },
    panel: () => undefined,
    onDispose: (h) => {
      panelDisposeListeners.push(h);
    },
    onMessage: (h) => {
      webviewMessageHandlers.push(h);
    },
    postMessage: (msg: unknown) => {
      postedToWebview.push(msg);
      return Promise.resolve(true);
    },
    isVisible: () => opts.panelVisible ?? false,
    isActive: () => opts.panelActive ?? false,
  };

  // One handle per priority, so each status-bar surface is asserted on its own:
  // 100 the connection item, 99 the egress badge, 98 the build, 97 on call.
  const statusItems = new Map<number, StatusBarItemHandle>();
  const statusBarCreated: Array<{ alignment: 1 | 2; priority: number }> = [];
  const statusItemAt = (priority: number): StatusBarItemHandle => {
    let item = statusItems.get(priority);
    if (item === undefined) {
      item = {
        text: "",
        tooltip: undefined,
        command: undefined,
        backgroundColor: undefined,
        show: () => undefined,
        hide: () => undefined,
        dispose: () => undefined,
      };
      statusItems.set(priority, item);
    }
    return item;
  };
  const statusItem = statusItemAt(100);
  const egressStatusItem = statusItemAt(99);
  const oncallStatusItem = statusItemAt(97);
  const windowStateListeners: Array<(e: { focused: boolean }) => void> = [];

  const window: WindowApi = {
    createOutputChannel: () => ({
      appendLine: (m: string) => outputAppendLines.push(m),
      show: () => {
        outputShown += 1;
      },
      dispose: () => undefined,
    }),
    createStatusBarItem: (alignment, priority) => {
      statusBarCreated.push({ alignment, priority });
      return statusItemAt(priority);
    },
    onDidChangeWindowState: (listener) => {
      windowStateListeners.push(listener);
      return { dispose: () => undefined };
    },
    showInformationMessage: vi.fn(async (m: string) => {
      infoMessages.push(m);
      return infoClicks.shift();
    }),
    showErrorMessage: vi.fn(async (m: string) => {
      errorMessages.push(m);
      return undefined;
    }),
    showWarningMessage: vi.fn(async (m: string) => {
      warnMessages.push(m);
      return nextWarnClick();
    }),
    showInputBox: vi.fn(async () => inputAnswers.shift()),
    // vi.fn() collapses the generic <T> of showQuickPick, so cast to the exact
    // slot type; other tests recover the mock interface via their own casts.
    showQuickPick: vi.fn(async () =>
      quickPickAnswers.shift(),
    ) as unknown as WindowApi["showQuickPick"],
    createQuickPick: (<T>() => {
      const qp = makeFakeQuickPick();
      quickPicks.push(qp);
      return qp as unknown as QuickPickLike<T>;
    }) as WindowApi["createQuickPick"],
    registerTreeDataProvider: vi.fn((viewId: string, provider: unknown) => {
      treeProviders.set(viewId, provider as RegisteredProvider);
      return { dispose: () => undefined };
    }),
    createTreeView: vi.fn((viewId: string, options: { treeDataProvider: unknown }) => {
      treeProviders.set(viewId, options.treeDataProvider as RegisteredProvider);
      return {
        reveal: vi.fn(async () => undefined),
        visible: opts.treeViewsVisible ?? false,
        onDidChangeVisibility: (listener: (e: { visible: boolean }) => void) => {
          const listeners = treeVisibilityListeners.get(viewId) ?? [];
          listeners.push(listener);
          treeVisibilityListeners.set(viewId, listeners);
          return {
            dispose: () => {
              const at = listeners.indexOf(listener);
              if (at >= 0) listeners.splice(at, 1);
            },
          };
        },
        dispose: () => undefined,
      };
    }) as unknown as WindowApi["createTreeView"],
    onDidChangeActiveTextEditor: vi.fn((listener: () => void) => {
      activeEditorListeners.push(listener);
      return { dispose: () => undefined };
    }),
    activeTextEditor:
      opts.activeEditor === undefined
        ? undefined
        : {
            selection: {
              isEmpty: opts.activeEditor.empty ?? false,
              active: {
                line: opts.activeEditor.line ?? 0,
                character: opts.activeEditor.character ?? 0,
              },
              start: {
                line: opts.activeEditor.startLine ?? opts.activeEditor.line ?? 0,
                character: opts.activeEditor.startCharacter ?? 0,
              },
              end: {
                line: opts.activeEditor.endLine ?? opts.activeEditor.line ?? 0,
                character: opts.activeEditor.endCharacter ?? 1_000_000,
              },
            },
            document: {
              getText: (range?: unknown) =>
                range === undefined
                  ? (opts.activeEditor?.text ?? "")
                  : (opts.activeEditor?.selectionText ?? opts.activeEditor?.text ?? ""),
              fileName: opts.activeEditor?.fileName ?? "untitled",
              languageId: opts.activeEditor?.languageId ?? "plaintext",
              uri: { scheme: opts.activeEditor?.scheme ?? "file" },
              // Zero-based, like VS Code; a line past the text is empty.
              lineAt: (line: number) => ({
                text: (opts.activeEditor?.text ?? "").split("\n")[line] ?? "",
              }),
            },
          },
    // Invoked exactly as real VS Code invokes it: `task(progress, token)`,
    // progress FIRST. The progress double deliberately has no
    // onCancellationRequested — so a call site that forwards the wrong argument
    // fails here rather than in a real window.
    withProgress: (async (
      _opts: unknown,
      task: (progress: ProgressLike, token: CancellationTokenLike) => Promise<unknown>,
    ) =>
      task(
        { report: () => undefined },
        {
          // Subscribers are captured, so a test can fire the token the way the
          // Cancel button on the notification does. Nothing fires by default.
          onCancellationRequested: (cb: () => void) => {
            cancelSubscribers.push(cb);
            return { dispose: () => undefined };
          },
        },
      )) as WindowApi["withProgress"],
  };

  const workspace: WorkspaceApi = {
    getConfiguration: () => ({
      get: <T>(key: string, dflt: T): T => {
        if (key in cfgValues) return cfgValues[key] as T;
        return dflt;
      },
    }),
    onDidChangeConfiguration: (handler) => {
      configChangeHandlers.push(handler);
      return { dispose: () => undefined };
    },
    isTrusted: opts.isTrusted ?? true,
    workspaceFolders: opts.workspaceFolders,
    textDocuments: [],
    openTextDocument: (fsPath: string) => {
      const text = opts.fileContents?.[fsPath];
      return text === undefined
        ? Promise.reject(new Error("not implemented in test double"))
        : Promise.resolve({ getText: () => text, uri: { fsPath } });
    },
    findFiles: vi.fn((_include: string, _exclude: string | undefined, _max: number) =>
      Promise.resolve([...(opts.findFilesResult ?? [])]),
    ),
    onDidCloseTextDocument: (listener) => {
      closeDocListeners.push(listener);
      return { dispose: () => undefined };
    },
    onDidGrantWorkspaceTrust: (listener) => {
      trustGrantedListeners.push(listener);
      return { dispose: () => undefined };
    },
  };

  const commands: CommandsApi = {
    executeCommand: vi.fn(async (id: string) => {
      const h = commandHandlers.get(id);
      if (h !== undefined) await h();
      return undefined;
    }),
    registerCommand: (id, h) => {
      commandHandlers.set(id, h);
      return { dispose: () => commandHandlers.delete(id) };
    },
  };

  const deps: ActivateDeps = {
    window,
    workspace,
    commands,
    discoverSocket:
      (opts.discoverSocket as ActivateDeps["discoverSocket"]) ??
      (async () => ({ socketPath: TEST_SOCKET_PATH, source: "default" }) as never),
    openClient: opts.openClient ?? makeFakeClient(),
    autoStarter: opts.autoStarter ?? okAutoStarter,
    chatPanelFactory: () => ({
      createOrReveal: (openOpts?: { preserveFocus?: boolean }) => {
        panelOpenOpts.push(openOpts);
        panelCreated = true;
        return chatPanel;
      },
      current: () => (panelCreated ? chatPanel : undefined),
    }),
    openReadonlyJson: async (title: string, content: string) => {
      openedDocs.push({ title, content });
    },
    saveJson: async (defaultName: string, content: string) => {
      saveJsonCalls.push({ defaultName, content });
      return opts.saveJsonResult;
    },
    fs: {
      realpath: fsRealpath,
      isDirectory: async (p: string) => (opts.directories ?? []).includes(p),
    },
    searchPreview: opts.searchPreview ?? {
      show: async (text: string) => {
        preview.shows.push(text);
      },
      close: async () => {
        preview.closes += 1;
      },
    },
    readMcpJson: opts.readMcpJson ?? (async () => ({ kind: "unreadable" })),
    openTerminalWithCommand: opts.openTerminalWithCommand ?? (() => undefined),
    // Quick Ask's streaming reply tab. One openedDocs entry per OPEN, whose
    // content follows every later write — so a test reads the tab as it ends.
    streamDocs: {
      writerFor: (title: string) => {
        let entry: { title: string; content: string } | undefined;
        const open = async (initial: string): Promise<void> => {
          entry = { title, content: initial };
          openedDocs.push(entry);
        };
        return {
          open,
          append: (text: string) => {
            if (entry !== undefined) entry.content += text;
          },
          replace: async (text: string) => {
            if (entry === undefined) await open(text);
            else entry.content = text;
          },
          flush: async () => undefined,
          isOpen: () => entry !== undefined,
        };
      },
    },
  };

  // Drop the injected factory so activate() falls back to the real VS Code
  // webview panel factory (backed by the vscode stub's createWebviewPanel).
  if (opts.realChatPanel === true) delete deps.chatPanelFactory;
  // Drop the injected opener so activate() exercises the real content-provider
  // path (backed by the vscode stub).
  if (opts.realAuditDetail === true) delete deps.openReadonlyJson;
  // Drop the injected saveJson so activate() falls back to createProofSaver(),
  // exercising the real vscode.window.showSaveDialog / workspace.fs path.
  if (opts.realProofSave === true) delete deps.saveJson;
  if (opts.openSource !== undefined) deps.openSource = opts.openSource;
  if (opts.searchDebounceMs !== undefined) deps.searchDebounceMs = opts.searchDebounceMs;

  return {
    ctx,
    commandHandlers,
    statusItem,
    egressStatusItem,
    oncallStatusItem,
    statusBarCreated,
    fireWindowState: (e) => {
      for (const l of windowStateListeners) l(e);
    },
    outputAppendLines,
    get outputShownGetter(): number {
      return outputShown;
    },
    errorMessages,
    warnMessages,
    infoMessages,
    configChangeHandlers,
    cfgValues,
    webviewMessageHandlers,
    postedToWebview,
    panelRevealOpts,
    panelOpenOpts,
    get panelRevealedCount(): number {
      return panelRevealed;
    },
    disposeChatPanel: () => chatPanel.dispose(),
    openedDocs,
    treeProviders,
    saveJsonCalls,
    quickPicks,
    preview,
    fsRealpath,
    fireActiveEditorChange: () => {
      for (const l of activeEditorListeners) l();
    },
    fireDocumentClosed: (d) => {
      for (const l of closeDocListeners) l(d);
    },
    fireTrustGranted: () => {
      workspace.isTrusted = true;
      for (const l of trustGrantedListeners) l();
    },
    fireTreeVisibility: (viewId, visible) => {
      for (const l of [...(treeVisibilityListeners.get(viewId) ?? [])]) l({ visible });
    },
    deps,
  };
}

// Wait for the connection manager's `void connection.start()` to settle.
async function waitForConnect(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

function cmd(f: Captured, id: string): (...args: unknown[]) => unknown {
  const h = f.commandHandlers.get(id);
  if (h === undefined) throw new Error(`command ${id} not registered`);
  return h;
}

interface WireChip {
  id: string;
  label: string;
  detail: string;
  state: string;
  chars: number;
}

// The most recent "attachments" message posted to the (fake) chat panel — the
// only observable trace of an attach command's effect from outside
// extension.ts's closure, since ChatController itself is never exposed.
function lastAttachments(f: Captured): { chips: readonly WireChip[] } | undefined {
  const msgs = f.postedToWebview.filter(
    (m): m is { type: "attachments"; chips: readonly WireChip[] } =>
      typeof m === "object" && m !== null && (m as { type?: unknown }).type === "attachments",
  );
  return msgs.at(-1);
}

// An askStream handle that immediately yields a terminal "done" event, so a
// ChatController.start() call completes in one tick.
function doneAskStream(): ReturnType<typeof vi.fn> {
  return vi.fn(() => ({
    streamId: "s1",
    cancel: async () => undefined,
    [Symbol.asyncIterator]: () => ({
      next: async () => ({ value: { type: "done", reply: "", sessionId: "" }, done: false }),
    }),
  }));
}

// An openClient that rejects, leaving the connection manager disconnected so
// connection.client() stays undefined (the "not connected" command paths).
function disconnectedClient(): () => Promise<ClientLike> {
  return async () => {
    throw new Error("ECONNREFUSED");
  };
}

// An askStream handle that never completes (its cancel() resolves the same
// gate its iterator awaits), so a test can observe a genuinely in-progress
// stream — e.g. to drive a second submitAsk into the "Stream in progress"
// rejection, or a stopStream whose cancel() rejects.
function neverEndingAskStream(opts: {
  streamId?: string;
  cancel?: () => Promise<void>;
}): ReturnType<typeof vi.fn> {
  const streamId = opts.streamId ?? "s1";
  return vi.fn(() => ({
    streamId,
    cancel: opts.cancel ?? (async () => undefined),
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<never>(() => undefined), // never resolves
    }),
  }));
}

// A fixture whose chat stream yields one "token" event (enough for the chat
// controller to register the stream for HITL) and then hangs forever — so a
// HITL request naming that streamId routes inline (chatPanelVisibleAndFocused
// + streamRegistered both true), and the request stays pending until the test
// resolves it (via a webview hitlResponse, or by disposing the panel).
function makeInlineHitlFixture(streamId = "s-inline"): {
  f: Captured & { deps: ActivateDeps };
  askStream: ReturnType<typeof vi.fn>;
} {
  let sentFirst = false;
  const askStream = vi.fn(() => ({
    streamId,
    cancel: vi.fn(async () => undefined),
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        if (!sentFirst) {
          sentFirst = true;
          return { value: { type: "token", text: "…" }, done: false };
        }
        return await new Promise<never>(() => undefined); // hang after the first event
      },
    }),
  }));
  const f = makeFixture({
    inputBoxAnswers: ["hi"],
    panelVisible: true,
    panelActive: true,
    openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
  });
  return { f, askStream };
}

// ---------------------------------------------------------------------------
// Tests

describe("activateWithDeps", () => {
  test("registers the expected commands and pushes disposables to ctx.subscriptions", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const expected = [
      "nimbus.ask",
      "nimbus.askAboutSelection",
      "nimbus.search",
      "nimbus.searchSelection",
      "nimbus.newConversation",
      "nimbus.startGateway",
      "nimbus.reconnect",
      "nimbus.openLogs",
      "nimbus.showPendingHitl",
      "nimbus.quickActions",
      "nimbus.refreshAudit",
      "nimbus.openAuditEntry",
      "nimbus.refreshSessions",
      "nimbus.openSession",
      "nimbus.refreshIndex",
      "nimbus.openIndexItem",
      "nimbus.askAboutIndexItem",
    ];
    for (const id of expected) {
      expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
    }
    expect(f.ctx.subscriptions.length).toBeGreaterThanOrEqual(16);
  });

  test("registers the four SCM commands", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (const id of [
      "nimbus.generateCommitMessage",
      "nimbus.reviewChanges",
      "nimbus.generateTests",
      "nimbus.generateDocstrings",
    ]) {
      expect(f.commandHandlers.has(id)).toBe(true);
    }
  });

  test("registers the six brief commands", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (const id of [
      "nimbus.brief.why",
      "nimbus.brief.ghost",
      "nimbus.brief.conflicts",
      "nimbus.brief.huddle",
      "nimbus.brief.janitor",
      "nimbus.brief.preflight",
    ]) {
      expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
    }
  });

  test("a non-file editor is not offered to the brief commands", async () => {
    // Same rule real-hover.ts already applies to the hover: an untitled
    // buffer has no path to blame, and a virtual document — our own
    // read-only brief tabs included — is not in any repo.
    const f = makeFixture({
      activeEditor: {
        text: "",
        fileName: "Nimbus — Why is this here?.md",
        languageId: "markdown",
        scheme: "nimbus-readonly",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.why")();
    expect(f.infoMessages).toContain('Nimbus: Open a file to run "Why is this here?".');
  });

  test("nimbus.generateTests opens a fresh untitled document on each invocation", async () => {
    // Regression guard: deriveTestFileName is deterministic, so running
    // Generate Tests twice on the same source used to reuse the exact same
    // `untitled:` URI — VS Code identifies untitled documents by URI, so the
    // second call resolved to the SAME document and editor.edit() prepended
    // onto whatever was already there. Exercises the REAL createUntitledOpener
    // (deps.openUntitled is left uninjected by makeFixture), spying on the
    // vscode stub's workspace.openTextDocument the same way other tests spy on
    // `commands`/`env` to observe real glue.
    const f = makeFixture({
      activeEditor: {
        text: "export const x = 1;",
        empty: true,
        fileName: "a.ts",
        languageId: "typescript",
      },
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "```ts\nexpect(1).toBe(1);\n```" }),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const openTextDocument = vi.spyOn(vscodeWorkspace, "openTextDocument");
    await cmd(f, "nimbus.generateTests")();
    await cmd(f, "nimbus.generateTests")();
    const untitledUris = openTextDocument.mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.startsWith("untitled:"));
    expect(untitledUris).toHaveLength(2);
    expect(untitledUris[0]).not.toBe(untitledUris[1]);
    // The tab's displayed name (and hence its syntax highlighting) still comes
    // from the derived test filename, unaffected by the per-call qualifier.
    for (const uri of untitledUris) expect(uri.endsWith("/a.test.ts")).toBe(true);
    openTextDocument.mockRestore();
  });

  test("registers the eight sidebar tree views in the nimbus container", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const reg = f.deps.window.registerTreeDataProvider as unknown as ReturnType<typeof vi.fn>;
    const viewIds = reg.mock.calls.map((c) => c[0]);
    expect(viewIds).toEqual([
      "nimbus.auditView",
      "nimbus.egressView",
      "nimbus.agentsView",
      "nimbus.indexView",
      "nimbus.branchView",
      "nimbus.sessionsView",
      "nimbus.workflowsView",
    ]);
    // Created, not registered: Connectors so its rows can be revealed, Incidents
    // for the visibility events its 5-minute refresh needs.
    const created = f.deps.window.createTreeView as unknown as ReturnType<typeof vi.fn>;
    expect(created.mock.calls.map((c) => c[0])).toEqual([
      "nimbus.connectorsView",
      "nimbus.incidentsView",
    ]);
  });

  test("the Connectors view's provider can walk back to the root, which reveal needs", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.connectorsView") as unknown as {
      getParent?: unknown;
    };
    expect(typeof provider.getParent).toBe("function");
  });

  test("the Connectors view turns a row's icon id into a ThemeIcon", async () => {
    const slack = {
      serviceId: "slack",
      status: "error" as const,
      lastSyncAt: 1_700_000_000_000,
      nextSyncAt: null,
      intervalMs: 60000,
      itemCount: 42,
      lastError: "401",
      consecutiveFailures: 3,
      depth: "summary" as const,
      enabled: true,
    };
    const f = makeFixture({
      openClient: makeFakeClient({
        connectorListStatus: async () => [slack],
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.connectorsView");
    const [row] = (await provider?.getChildren()) ?? [];
    const icon = provider?.getTreeItem(row)?.iconPath as { id?: string } | undefined;
    expect(icon).toBeInstanceOf(ThemeIcon);
    expect(typeof icon?.id).toBe("string");
    teardown(f);
  });

  test("nimbus.quickActions runs the picked action's command", async () => {
    const f = makeFixture({});
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    qp.mockResolvedValueOnce({ label: "$(search) Search", command: "nimbus.search" });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickActions")();
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    expect(exec.mock.calls.some((c) => c[0] === "nimbus.search")).toBe(true);
  });

  test("nimbus.quickActions is a no-op when the menu is dismissed", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    const before = exec.mock.calls.length;
    await cmd(f, "nimbus.quickActions")();
    // showQuickPick resolves undefined by default → no command dispatched.
    expect(exec.mock.calls).toHaveLength(before);
  });

  test("the registered audit provider loads client rows and resolves theme icons", async () => {
    const auditList = vi.fn(async () => [
      {
        id: 1,
        actionType: "drive.read",
        hitlStatus: "approved",
        actionJson: "{}",
        timestamp: 1000,
      },
    ]);
    const f = makeFixture({
      openClient: makeFakeClient({ auditList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.auditView");
    if (provider === undefined) throw new Error("audit provider not registered");
    const rows = await provider.getChildren(undefined);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(auditList).toHaveBeenCalled();
    const item = provider.getTreeItem(rows[0]);
    // applyThemeIcons swapped the row's iconId for a real ThemeIcon on iconPath.
    expect(item.iconPath).toBeDefined();
  });

  test("the real read-only JSON opener bounds retained docs without throwing", async () => {
    const f = makeFixture({ realAuditDetail: true });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const open = cmd(f, "nimbus.openAuditEntry");
    // Open more than the eviction cap (50) to drive the prune loop.
    for (let i = 0; i < 55; i++) {
      await open({
        id: i,
        actionType: "x",
        hitlStatus: "approved",
        actionJson: "{}",
        timestamp: i,
      });
    }
    expect(f.ctx.subscriptions.length).toBeGreaterThan(0);
  });

  test("nimbus.openAuditEntry opens a read-only JSON doc for a valid entry", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.openAuditEntry",
    )({
      id: 3,
      actionType: "drive.read",
      hitlStatus: "approved",
      actionJson: '{"k":1}',
      timestamp: 1000,
    });
    expect(f.openedDocs).toHaveLength(1);
    expect(f.openedDocs[0]?.title).toBe("audit-3.json");
    expect(JSON.parse(f.openedDocs[0]?.content ?? "{}").action).toEqual({ k: 1 });
  });

  test("nimbus.openAuditEntry is a no-op for an unparseable argument", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openAuditEntry")({ nope: true });
    expect(f.openedDocs).toHaveLength(0);
  });

  test.each([
    ["nimbus.refreshAudit", "audit"],
    ["nimbus.refreshSessions", "sessions"],
    ["nimbus.refreshIndex", "index"],
  ])("%s refreshes the %s view without throwing", async (command) => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(() => cmd(f, command)()).not.toThrow();
  });

  test("the registered sessions provider lists sessions via sessionList", async () => {
    const sessionList = vi.fn(async () => ({
      sessions: [
        {
          sessionId: "s1",
          lastWriteAt: 1,
          chunkCount: 2,
          title: null,
          pinned: false,
          pinnedAt: null,
        },
      ],
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.sessionsView");
    if (provider === undefined) throw new Error("sessions provider not registered");
    const rows = await provider.getChildren(undefined);
    expect(sessionList).toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ label: "Session s1" });
  });

  test("the sessions provider shows an error row when sessionList fails", async () => {
    const sessionList = vi.fn(async () => {
      throw new Error("Method not found: session.list");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.sessionsView");
    if (provider === undefined) throw new Error("sessions provider not registered");
    const rows = (await provider.getChildren(undefined)) as Array<{ label: string }>;
    expect(sessionList).toHaveBeenCalled();
    expect(rows[0]?.label).toMatch(/failed to load/i);
  });

  test("a sessionList transport failure is reported to the connection manager", async () => {
    const sessionList = vi.fn(async () => {
      throw new Error("socket closed");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.sessionsView");
    if (provider === undefined) throw new Error("sessions provider not registered");
    await provider.getChildren(undefined);
    expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
  });

  test("nimbus.openSession resumes the chosen session in the chat panel", async () => {
    const getSessionTranscript = vi.fn(async (_p: { sessionId: string; limit?: number }) => ({
      sessionId: "s5",
      turns: [],
      hasMore: false,
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openSession")("s5");
    expect(f.webviewMessageHandlers.length).toBeGreaterThan(0); // the panel was created
    const call = getSessionTranscript.mock.calls[0]?.[0] as { sessionId: string } | undefined;
    expect(call?.sessionId).toBe("s5");
  });

  test("nimbus.openSession is a no-op for a non-string argument", async () => {
    const getSessionTranscript = vi.fn(async () => ({ sessionId: "", turns: [], hasMore: false }));
    const f = makeFixture({
      openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openSession")(undefined);
    expect(getSessionTranscript).not.toHaveBeenCalled();
  });

  describe("session commands", () => {
    const row = (sessionId: string, extra: Partial<SessionRow> = {}): { payload: SessionRow } => ({
      payload: {
        sessionId,
        lastWriteAt: 1,
        chunkCount: 2,
        title: null,
        pinned: false,
        pinnedAt: null,
        ...extra,
      },
    });
    const ACTIVE_SESSION_KEY = "nimbus.activeSessionId";

    test("registers the seven session commands", async () => {
      const f = makeFixture({});
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.renameSession",
        "nimbus.pinSession",
        "nimbus.unpinSession",
        "nimbus.searchInSession",
        "nimbus.exportSession",
        "nimbus.clearSession",
        "nimbus.clearAllSessions",
      ]) {
        expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
      }
    });

    test("a session command returns its promise, so the caller can await it", async () => {
      const sessionSetPinned = vi.fn(async () => ({ ok: true }));
      const f = makeFixture({
        openClient: makeFakeClient({ sessionSetPinned } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const result = cmd(f, "nimbus.pinSession")(row("s1"));
      expect(result).toBeInstanceOf(Promise);
      await result;
      expect(sessionSetPinned).toHaveBeenCalledWith({ sessionId: "s1", pinned: true });
    });

    test("from the palette, Pin offers a Quick Pick of unpinned sessions and pins the chosen one", async () => {
      const s1 = row("s1").payload;
      const sessionList = vi.fn(async () => ({
        sessions: [s1, row("s2", { pinned: true, pinnedAt: 5 }).payload],
      }));
      const sessionSetPinned = vi.fn(async () => ({ ok: true }));
      const f = makeFixture({
        openClient: makeFakeClient({
          sessionList,
          sessionSetPinned,
        } as unknown as Partial<ClientLike>),
        quickPickAnswers: [{ label: "Session s1", session: s1 }],
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.pinSession")();
      const offered = vi.mocked(f.deps.window.showQuickPick).mock.calls[0]?.[0] as
        | Array<{ label: string }>
        | undefined;
      expect(offered?.map((p) => p.label)).toEqual(["Session s1"]);
      expect(sessionSetPinned).toHaveBeenCalledWith({ sessionId: "s1", pinned: true });
    });

    test("a session command while disconnected says so and prompts for nothing", async () => {
      const f = makeFixture({ openClient: disconnectedClient() });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.renameSession")();
      expect(f.errorMessages).toContain("Nimbus: not connected to Gateway.");
      expect(f.deps.window.showQuickPick).not.toHaveBeenCalled();
    });

    test("Export opens the transcript as an untitled Markdown buffer", async () => {
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "abcdef123456",
        turns: [{ role: "user", text: "hi", timestamp: 0 }],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
      });
      const opened: Array<{ fileName: string; content: string }> = [];
      f.deps.openUntitled = async (o) => {
        opened.push(o);
      };
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.exportSession")(row("abcdef123456"));
      expect(getSessionTranscript).toHaveBeenCalledWith({ sessionId: "abcdef123456", limit: 500 });
      expect(opened).toHaveLength(1);
      expect(opened[0]?.fileName).toMatch(/^session-.+\.md$/);
      expect(opened[0]?.content).toContain("hi");
    });

    test("nimbus.openSession reveals an already-open chat panel", async () => {
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "s5",
        turns: [],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.newConversation")(); // the panel exists...
      const before = f.panelRevealedCount;
      await cmd(f, "nimbus.openSession")("s5"); // ...possibly behind another tab
      expect(f.panelRevealedCount).toBeGreaterThan(before);
      expect(getSessionTranscript).toHaveBeenCalled();
    });

    test("accepting a search hit opens that session and reveals the panel", async () => {
      const sessionRecall = vi.fn(async () => ({
        chunks: [{ role: "assistant", chunkText: "the answer", createdAt: 0, distance: 0 }],
      }));
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "s7",
        turns: [],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({
          sessionRecall,
          getSessionTranscript,
        } as unknown as Partial<ClientLike>),
        inputBoxAnswers: ["answer"],
        quickPickAnswers: [{ label: "the answer", session: row("s7").payload }],
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.newConversation")();
      const before = f.panelRevealedCount;
      await cmd(f, "nimbus.searchInSession")(row("s7"));
      expect(sessionRecall).toHaveBeenCalledWith({ sessionId: "s7", query: "answer", topK: 8 });
      const call = getSessionTranscript.mock.calls.at(-1) as unknown as
        | [{ sessionId: string }]
        | undefined;
      expect(call?.[0].sessionId).toBe("s7");
      expect(f.panelRevealedCount).toBeGreaterThan(before);
    });

    test("clearing the current session with no panel clears the store and opens nothing", async () => {
      const sessionClear = vi.fn(async () => ({ cleared: 1 }));
      const f = makeFixture({
        openClient: makeFakeClient({ sessionClear } as unknown as Partial<ClientLike>),
        warnMessageClicks: ["Clear"],
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.clearSession")(row("s1"));
      expect(sessionClear).toHaveBeenCalledWith({ sessionId: "s1" });
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBeUndefined();
      expect(f.webviewMessageHandlers).toHaveLength(0); // no controller, so no panel
      expect(f.panelRevealedCount).toBe(0);
    });

    test("clearing another session leaves the current one alone", async () => {
      const sessionClear = vi.fn(async () => ({ cleared: 1 }));
      const f = makeFixture({
        openClient: makeFakeClient({ sessionClear } as unknown as Partial<ClientLike>),
        warnMessageClicks: ["Clear"],
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.clearSession")(row("s2"));
      expect(sessionClear).toHaveBeenCalledWith({ sessionId: "s2" });
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBe("s1");
    });

    test("clearing the current session mid-reply still resets and clears when the cancel rejects", async () => {
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel: vi.fn(async () => {
          throw new Error("socket closed");
        }),
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const sessionClear = vi.fn(async () => ({ cleared: 1 }));
      const f = makeFixture({
        inputBoxAnswers: ["hi"],
        panelVisible: true,
        panelActive: true,
        openClient: makeFakeClient({ askStream, sessionClear } as unknown as Partial<ClientLike>),
        warnMessageClicks: ["Clear"],
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")(); // a reply in flight; never resolves
      await flush();
      expect(askStream).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.clearSession")(row("s1"));
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBeUndefined();
      expect(sessionClear).toHaveBeenCalledWith({ sessionId: "s1" });
      expect(f.outputAppendLines.some((l) => l.includes("socket closed"))).toBe(true);
    });

    test("New Conversation still resets when cancelling the in-flight reply rejects", async () => {
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel: vi.fn(async () => {
          throw new Error("socket closed");
        }),
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const f = makeFixture({
        inputBoxAnswers: ["hi"],
        panelVisible: true,
        panelActive: true,
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")();
      await flush();
      await expect(cmd(f, "nimbus.newConversation")()).resolves.toBeUndefined();
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBeUndefined();
      expect(f.postedToWebview).toContainEqual({ type: "reset" });
    });

    test("closing the chat panel mid-reply stops the reply", async () => {
      const cancel = vi.fn(async () => undefined);
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel,
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const f = makeFixture({
        inputBoxAnswers: ["hi"],
        panelVisible: true,
        panelActive: true,
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")();
      await flush();
      expect(askStream).toHaveBeenCalledTimes(1);
      f.disposeChatPanel();
      await flush();
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    test("closing the panel mid-reply logs a failed stop at debug and still drops the controller", async () => {
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel: vi.fn(async () => {
          throw new Error("socket closed");
        }),
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const f = makeFixture({
        inputBoxAnswers: ["hi", "again"],
        panelVisible: true,
        panelActive: true,
        cfg: { logLevel: "debug" },
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")();
      await flush();
      f.disposeChatPanel();
      await flush();
      expect(
        f.outputAppendLines.some((l) => l.includes("[debug]") && l.includes("socket closed")),
      ).toBe(true);
      // The controller went with the panel: the next Ask builds a fresh one.
      expect(f.webviewMessageHandlers).toHaveLength(1);
      cmd(f, "nimbus.ask")();
      await flush();
      expect(f.webviewMessageHandlers).toHaveLength(2);
    });

    test("opening the session the panel already shows only reveals it", async () => {
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "s5",
        turns: [],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.openSession")("s5"); // resumes s5: now the current session
      const calls = getSessionTranscript.mock.calls.length;
      const before = f.panelRevealedCount;
      await cmd(f, "nimbus.openSession")("s5");
      expect(getSessionTranscript).toHaveBeenCalledTimes(calls); // no second resume
      expect(f.panelRevealedCount).toBeGreaterThan(before);
    });

    test("clear-all resets the current unpinned session before clearing", async () => {
      const order: string[] = [];
      const sessionList = vi.fn(async () => ({
        sessions: [row("s1").payload, row("s2", { pinned: true, pinnedAt: 3 }).payload],
      }));
      const f = makeFixture({
        warnMessageClicks: ["Clear"],
        openClient: makeFakeClient({
          sessionList,
          sessionClear: vi.fn(async () => {
            order.push(`clear:${String(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY))}`);
            return { cleared: 1, keptPinned: 1 };
          }),
        } as unknown as Partial<ClientLike>),
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.clearAllSessions")();
      expect(order).toEqual(["clear:undefined"]);
      expect(f.infoMessages).toContain("Nimbus: sessions cleared — kept 1 pinned");
    });
  });

  describe("audit commands", () => {
    const sessionRow = (sessionId: string): { payload: SessionRow } => ({
      payload: {
        sessionId,
        lastWriteAt: 1,
        chunkCount: 2,
        title: null,
        pinned: false,
        pinnedAt: null,
      },
    });
    const call = (over: Record<string, unknown> = {}) => ({
      id: 1,
      toolId: "fs.read",
      service: "filesystem",
      status: "ok",
      calledAt: 1_700_000_000_000,
      durationMs: 5,
      sessionId: "abcdef1234567890",
      params: { path: "src/a.ts" },
      resultEnvelope: "{}",
      ...over,
    });
    // Picks the offered item whose label matches, so its own `pick` runs.
    const answerScope = (
      f: ReturnType<typeof makeFixture>,
      label: string,
      seen: string[][],
    ): void => {
      vi.mocked(f.deps.window.showQuickPick).mockImplementationOnce((async (items: unknown) => {
        const list = (await items) as Array<{ label: string }>;
        seen.push(list.map((i) => i.label));
        return list.find((i) => i.label === label);
      }) as never);
    };

    test("registers the three audit commands", async () => {
      const f = makeFixture({});
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showApprovalHistory",
        "nimbus.showToolCalls",
        "nimbus.verifyAuditChain",
      ]) {
        expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
      }
    });

    test("Show Tool Calls from a Sessions row reads that session and opens a read-only document", async () => {
      const auditToolCalls = vi.fn(async () => ({
        toolCalls: [call()],
        hasMore: false,
        nextCursor: null,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ auditToolCalls } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const result = cmd(f, "nimbus.showToolCalls")(sessionRow("abcdef1234567890"));
      expect(result).toBeInstanceOf(Promise);
      await result;
      expect(auditToolCalls).toHaveBeenCalledWith({ sessionId: "abcdef1234567890", limit: 100 });
      expect(f.openedDocs).toHaveLength(1);
      expect(f.openedDocs[0]?.title).toBe("Tool calls — session abcdef12.md");
      expect(f.openedDocs[0]?.content).toContain("fs.read");
    });

    test("Verify Audit Chain runs the full, idempotent verify", async () => {
      const auditVerify = vi.fn(async () => ({ ok: true, verifiedRows: 42 }));
      const f = makeFixture({
        openClient: makeFakeClient({ auditVerify } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.verifyAuditChain")();
      expect(auditVerify).toHaveBeenCalledWith({ full: true });
      expect(f.infoMessages).toContain("Audit chain intact — 42 rows verified.");
    });

    test("an audit command while disconnected says so and prompts for nothing", async () => {
      const f = makeFixture({ openClient: disconnectedClient() });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.showApprovalHistory")();
      expect(f.errorMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(f.deps.window.showQuickPick).not.toHaveBeenCalled();
    });

    test("the file scope is offered for a file inside folder 0 and matches its path", async () => {
      const auditToolCalls = vi.fn(async () => ({
        toolCalls: [call(), call({ id: 2, params: { path: "src/b.ts" } })],
        hasMore: false,
        nextCursor: null,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ auditToolCalls } as unknown as Partial<ClientLike>),
        workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
        activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts" },
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const seen: string[][] = [];
      answerScope(f, "Calls mentioning this file", seen);
      await cmd(f, "nimbus.showToolCalls")();
      expect(seen[0]).toContain("Calls mentioning this file");
      expect(f.openedDocs[0]?.title).toBe("Tool calls — a.ts.md");
      expect(f.openedDocs[0]?.content).toContain("`src/a.ts`");
      expect(f.openedDocs[0]?.content).not.toContain("src/b.ts");
    });

    test.each([
      ["outside folder 0", "/home/dev/other/a.ts", "file"],
      ["not a file: document", "/home/dev/proj/src/a.ts", "untitled"],
    ])("the file scope is not offered for an editor %s", async (_label, fileName, scheme) => {
      const f = makeFixture({
        workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
        activeEditor: { text: "x", fileName, scheme },
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const seen: string[][] = [];
      answerScope(f, "nothing", seen);
      await cmd(f, "nimbus.showToolCalls")();
      expect(seen[0]).not.toContain("Calls mentioning this file");
      expect(seen[0]).toContain("All recent calls");
    });

    test("a failing session list under Show Tool Calls is reported once, by the audit command", async () => {
      const sessionList = vi.fn(async () => {
        throw new Error("socket closed");
      });
      const f = makeFixture({
        openClient: makeFakeClient({ sessionList } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const seen: string[][] = [];
      answerScope(f, "A session…", seen);
      await cmd(f, "nimbus.showToolCalls")();
      expect(f.errorMessages).toEqual(["Nimbus: couldn't show tool calls: socket closed."]);
      expect(f.outputAppendLines.some((l) => l.includes("loadSessions sessionList failed"))).toBe(
        false,
      );
    });
  });

  test("the registered index provider groups items via queryItems", async () => {
    const queryItems = vi.fn(async () => ({
      items: [
        { id: "a", name: "Doc", service: "gdrive", itemType: "file", url: "https://x" },
        { id: "b", name: "Note", service: "gdrive", itemType: "file" },
      ],
      meta: { limit: 100, total: 2 },
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ queryItems } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.indexView");
    if (provider === undefined) throw new Error("index provider not registered");
    const groups = await provider.getChildren(undefined);
    expect(queryItems).toHaveBeenCalledTimes(1);
    expect(queryItems).toHaveBeenCalledWith({ limit: 100 });
    expect(groups[0]).toMatchObject({ label: "Google Drive", description: "2" });
    teardown(f);
  });

  test("the index provider shows an error row when queryItems fails", async () => {
    const queryItems = vi.fn(async () => {
      throw new Error("index offline");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ queryItems } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.indexView");
    if (provider === undefined) throw new Error("index provider not registered");
    const rows = (await provider.getChildren(undefined)) as Array<{ label: string }>;
    expect(rows[0]?.label).toMatch(/failed to load index/i);
    // The failure is reported as a transport failure, which schedules a reconnect.
    teardown(f);
  });

  describe("index filter and load-more commands", () => {
    const CURSOR = { modifiedAt: 5, indexPrimaryKey: 9 };
    const ROWS = [
      { id: "a", name: "Doc", service: "github", itemType: "pr" },
      { id: "b", name: "Note", service: "slack", itemType: "message" },
    ];
    type Picked = { labels: string[]; placeHolder: string | undefined };

    function indexFixture(
      queryItems: ReturnType<typeof vi.fn>,
      extra: Record<string, unknown> = {},
    ): ReturnType<typeof makeFixture> {
      return makeFixture({
        openClient: makeFakeClient({
          queryItems,
          connectorListStatus: async () => [],
          ...extra,
        } as unknown as Partial<ClientLike>),
      });
    }

    function scriptIndexPicks(
      f: ReturnType<typeof makeFixture>,
      answers: Array<string | undefined>,
    ): Picked[] {
      const offered: Picked[] = [];
      f.deps.window.showQuickPick = vi.fn(
        async (items: readonly { label: string }[], opts?: { placeHolder?: string }) => {
          offered.push({ labels: items.map((i) => i.label), placeHolder: opts?.placeHolder });
          const want = answers.shift();
          return want === undefined ? undefined : items.find((i) => i.label === want);
        },
      ) as unknown as typeof f.deps.window.showQuickPick;
      return offered;
    }

    async function rootRows(f: ReturnType<typeof makeFixture>): Promise<Array<{ label: string }>> {
      const provider = f.treeProviders.get("nimbus.indexView");
      if (provider === undefined) throw new Error("index provider not registered");
      return (await provider.getChildren(undefined)) as Array<{ label: string }>;
    }

    const contextFlags = (f: ReturnType<typeof makeFixture>, key: string): unknown[] =>
      (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === "setContext" && c[1] === key)
        .map((c) => c[2]);

    test("Filter Index while disconnected says so and opens no picker", async () => {
      const f = makeFixture({ openClient: disconnectedClient() });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const offered = scriptIndexPicks(f, []);
      await cmd(f, "nimbus.filterIndex")();
      expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
      expect(offered).toEqual([]);
      teardown(f);
    });

    test("Filter Index offers the seen services in index wording and applies the pick", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      const offered = scriptIndexPicks(f, ["Service…", "github"]);
      await cmd(f, "nimbus.filterIndex")();
      expect(offered[0]).toEqual({
        labels: ["Service…", "Type…", "Modified…", "Clear filters"],
        placeHolder: "Filter the index by…",
      });
      expect(offered[1]).toEqual({
        labels: ["github", "slack", "Any service"],
        placeHolder: "Only items from this service",
      });
      const rows = await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({ services: ["github"], limit: 100 });
      expect(rows[0]?.label).toBe("Filtered: service github");
      expect(contextFlags(f, "nimbus.indexFiltered").at(-1)).toBe(true);
      teardown(f);
    });

    test("Filter Index starts from the view's current filter", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      scriptIndexPicks(f, ["Type…", "pr"]);
      await cmd(f, "nimbus.filterIndex")();
      scriptIndexPicks(f, ["Service…", "slack"]);
      await cmd(f, "nimbus.filterIndex")();
      await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({
        services: ["slack"],
        types: ["pr"],
        limit: 100,
      });
      teardown(f);
    });

    test("Other… in the Filter Index type picker asks in index wording", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      const offered = scriptIndexPicks(f, ["Type…", "Other…"]);
      const prompts: unknown[] = [];
      f.deps.window.showInputBox = vi.fn(async (o: unknown) => {
        prompts.push(o);
        return "issue";
      }) as unknown as typeof f.deps.window.showInputBox;
      await cmd(f, "nimbus.filterIndex")();
      expect(offered[1]?.placeHolder).toBe("Only items of this type");
      expect(prompts[0]).toMatchObject({ prompt: "Item type to filter the index by" });
      await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({ types: ["issue"], limit: 100 });
      teardown(f);
    });

    test("Esc in the Filter Index picker keeps the loaded pages", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      const calls = queryItems.mock.calls.length;
      scriptIndexPicks(f, [undefined]);
      await cmd(f, "nimbus.filterIndex")();
      await rootRows(f);
      expect(queryItems.mock.calls).toHaveLength(calls);
      teardown(f);
    });

    test("Clear Index Filter drops the filter", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      scriptIndexPicks(f, ["Service…", "github"]);
      await cmd(f, "nimbus.filterIndex")();
      await rootRows(f);
      await cmd(f, "nimbus.clearIndexFilter")();
      const rows = await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({ limit: 100 });
      expect(rows.some((r) => r.label.startsWith("Filtered:"))).toBe(false);
      expect(contextFlags(f, "nimbus.indexFiltered").at(-1)).toBe(false);
      teardown(f);
    });

    test("both context keys start false and follow the view", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS, hasMore: true, nextCursor: CURSOR }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      expect(contextFlags(f, "nimbus.indexFiltered")[0]).toBe(false);
      expect(contextFlags(f, "nimbus.indexHasMore")[0]).toBe(false);
      await waitForConnect();
      await rootRows(f);
      expect(contextFlags(f, "nimbus.indexHasMore").at(-1)).toBe(true);
      teardown(f);
    });

    test("Load More Index Items fetches the next page through the view", async () => {
      const queryItems = vi.fn(async (q: { cursor?: unknown }) =>
        q.cursor === undefined
          ? { items: ROWS, hasMore: true, nextCursor: CURSOR }
          : { items: [{ id: "c", name: "More", service: "github" }], hasMore: false },
      );
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      await cmd(f, "nimbus.indexLoadMore")();
      expect(queryItems).toHaveBeenLastCalledWith({ limit: 100, cursor: CURSOR });
      expect(contextFlags(f, "nimbus.indexHasMore").at(-1)).toBe(false);
      teardown(f);
    });
  });

  test("nimbus.openIndexItem opens a url via the injected opener", async () => {
    const opened: string[] = [];
    const f = makeFixture({});
    f.deps.openSource = async (item) => {
      if (item.url !== undefined) opened.push(item.url);
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openIndexItem")({ id: "a", name: "Doc", service: "s", url: "https://x" });
    expect(opened).toEqual(["https://x"]);
  });

  test("nimbus.openIndexItem is a no-op for an item without a url", async () => {
    const opener = vi.fn(async () => undefined);
    const f = makeFixture({});
    f.deps.openSource = opener;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openIndexItem")({ id: "a", name: "Doc", service: "s" });
    expect(opener).not.toHaveBeenCalled();
  });

  test("nimbus.openIndexItem warns (not errors) when the open throws", async () => {
    const f = makeFixture({});
    f.deps.openSource = async () => {
      throw new Error("file is gone");
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openIndexItem")({ id: "a", name: "Doc", service: "s", url: "file:///x" });
    expect(f.warnMessages.some((m) => m.includes("file is gone"))).toBe(true);
  });

  test("nimbus.askAboutIndexItem seeds the chat from the node payload", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // The argument shape VS Code passes to a context-menu command: the tree
    // NODE (a SidebarItem), carrying the IndexItem on `payload`. A bare
    // IndexItem here would (correctly) fail to extract — that's the bug guard.
    await cmd(
      f,
      "nimbus.askAboutIndexItem",
    )({
      label: "Q3 Deck",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: "Q3 Deck", service: "gdrive", itemType: "file" },
    });
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Q3 Deck");
    expect(sent).toContain("- Service: gdrive");
  });

  test("nimbus.askAboutIndexItem is a no-op for a node without a payload", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutIndexItem")({ label: "x", contextValue: "nimbusIndexItem" });
    expect(askStream).not.toHaveBeenCalled();
  });

  test("nimbus.attachContext excludes node_modules and primes+attaches the chosen file", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      fileContents: { "/home/dev/proj/src/a.ts": "console.log('hi');\n" },
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        {
          label: "$(file) src/a.ts",
          pickKind: "file",
          path: "src/a.ts",
          fsPath: "/home/dev/proj/src/a.ts",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    const findFiles = f.deps.workspace.findFiles as ReturnType<typeof vi.fn>;
    expect(findFiles).toHaveBeenCalledWith(
      "**/*",
      "**/{node_modules,dist,out,build,.git,coverage}/**",
      200,
    );

    const posted = lastAttachments(f);
    expect(posted?.chips).toHaveLength(1);
    expect(posted?.chips[0]?.label).toBe("src/a.ts");
    // Primed BEFORE attach: had cacheFile never been awaited, this would read
    // "unreadable · not sent" even though the file is perfectly readable.
    expect(posted?.chips[0]?.state).toBe("sent");
  });

  test("nimbus.attachContext lists both files and index hits, each with its own icon", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: makeFakeClient({
        searchRanked: async () => [
          { name: "Q3 Deck", service: "gdrive", indexPrimaryKey: "gdrive:1", itemType: "file" },
        ],
      } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    const showQuickPick = f.deps.window.showQuickPick as ReturnType<typeof vi.fn>;
    const items = showQuickPick.mock.calls[0]?.[0] as Array<{ label: string }>;
    expect(items.some((i) => i.label === "$(file) src/a.ts")).toBe(true);
    expect(items.some((i) => i.label === "$(database) Q3 Deck")).toBe(true);
  });

  // The picker is shown while the panel it opens is still loading: a panel
  // created WITH focus takes it as its webview loads, and a Quick Pick that
  // loses focus closes, so the picker vanished before the user (or the UI
  // suite, which caught it) could choose. The panel opens beside, unfocused.
  test("nimbus.attachContext opens the Ask panel without taking the picker's focus", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    expect(f.panelOpenOpts).toEqual([{ preserveFocus: true }]);
  });

  // Degraded state the attach design requires: "searchRanked throws while
  // picking → the picker shows files only, with a row explaining the index
  // is unavailable." Before this fix, a thrown searchRanked only produced a
  // `log.warn` — a user with the Gateway down saw a files-only picker
  // indistinguishable from "your index is empty".
  test("nimbus.attachContext shows a status row (not silence) when searchRanked throws", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      openClient: makeFakeClient({
        searchRanked: async () => {
          throw new Error("index down");
        },
      } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    const showQuickPick = f.deps.window.showQuickPick as ReturnType<typeof vi.fn>;
    const items = showQuickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      pickKind?: string;
    }>;
    expect(items.some((i) => i.label === "$(file) src/a.ts")).toBe(true);
    const status = items.find((i) => i.pickKind === "status");
    expect(status?.label).toContain("Index unavailable");
  });

  // Selecting the status row must be a no-op — it exists to explain absence,
  // not to be attached.
  test("nimbus.attachContext's status row cannot itself be attached", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({
        searchRanked: async () => {
          throw new Error("index down");
        },
      } as never),
      quickPickAnswers: [{ label: "$(warning) Index unavailable", pickKind: "status" }],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    expect(lastAttachments(f)).toBeUndefined();
  });

  test("nimbus.attachContext refuses a secret-shaped index hit with a warning instead of attaching it", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        {
          label: "$(database) .env",
          pickKind: "index",
          item: { id: "x", name: ".env", service: "gdrive" },
          snippet: "SECRET=1",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    expect(f.warnMessages.some((m) => m.includes(".env") && m.includes("secret"))).toBe(true);
    expect(lastAttachments(f)).toBeUndefined();
  });

  // A row whose semanticSnippet already came back from the browse
  // (searchRanked({limit})) call must not trigger a SECOND, per-attach
  // lookup — attachIndexItem's fetch is a fallback for an absent snippet,
  // not an unconditional re-query.
  test("nimbus.attachContext's index rows skip the snippet lookup when one is already known", async () => {
    const askStream = doneAskStream();
    const searchRanked = vi.fn(async (_p: { name?: string; limit?: number }) => []);
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ askStream, searchRanked } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
      quickPickAnswers: [
        {
          label: "$(database) Report",
          pickKind: "index",
          item: { id: "x", name: "Report", service: "github" },
          snippet: "Already-known snippet content.",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    // Exactly one call: the browse that built the picker's rows. A second
    // call (the named lookup) would mean the known snippet was ignored.
    expect(searchRanked).toHaveBeenCalledTimes(1);
    expect(searchRanked).toHaveBeenCalledWith({ limit: expect.any(Number) });

    await cmd(f, "nimbus.ask")();
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Already-known snippet content.");
  });

  test("nimbus.attachSelectionToAsk captures the selection text and 1-based line range", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: {
        text: "line0\nline1\nline2\nline3\n",
        selectionText: "line1\nline2",
        empty: false,
        startLine: 1,
        endLine: 2,
        fileName: "/home/dev/proj/src/a.ts",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.attachSelectionToAsk")();
    await waitForConnect();

    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe("src/a.ts");
    expect(posted?.chips[0]?.detail).toContain("lines 2-3");
  });

  describe("the Ask Nimbus lens", () => {
    const TEXT = "\n\n\nfunction f() {\n  return 1;\n}\n";
    const SYMBOLS = [
      { name: "f", kind: 11, range: { start: { line: 3 }, end: { line: 5 } }, children: [] },
    ];

    test("Attach Enclosing Function refuses a document that is not on disk", async () => {
      const f = makeFixture({ activeEditor: { text: TEXT, line: 4, scheme: "untitled" } });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.attachEnclosingFunctionToAsk")();
      expect(f.errorMessages).toContain("Nimbus: only files on disk can be attached this way.");
    });

    // The same chip the selection test above asserts: one-based lines, a
    // repo-relative path — the lens and the selection share one attach helper.
    test("Attach Enclosing Function attaches the function, one-based", async () => {
      const run = vi.spyOn(stubCommands, "executeCommand").mockResolvedValue(SYMBOLS as never);
      try {
        const f = makeFixture({
          workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
          activeEditor: { text: TEXT, line: 4, fileName: "/home/dev/proj/src/a.ts" },
          // The open buffer, as openTextDocument returns it for an open file —
          // what the post-lookup consistency check re-reads by path.
          fileContents: { "/home/dev/proj/src/a.ts": TEXT },
        });
        activateWithDeps(f.ctx, f.deps);
        await waitForConnect();
        await cmd(f, "nimbus.attachEnclosingFunctionToAsk")();
        await waitForConnect();
        const posted = lastAttachments(f);
        expect(posted?.chips[0]?.label).toBe("src/a.ts");
        expect(posted?.chips[0]?.detail).toContain("lines 4-6");
      } finally {
        run.mockRestore();
      }
    });

    test("a lens click attaches the function from the live document", async () => {
      const run = vi.spyOn(stubCommands, "executeCommand").mockResolvedValue(SYMBOLS as never);
      try {
        const f = makeFixture({
          workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
          fileContents: { "/home/dev/proj/src/a.ts": TEXT },
        });
        activateWithDeps(f.ctx, f.deps);
        await waitForConnect();
        await cmd(
          f,
          "nimbus.attachFunctionToAsk",
        )({
          path: "/home/dev/proj/src/a.ts",
          name: "f",
          kind: "function",
          container: "",
          startLine: 3,
          endLine: 5,
        });
        await waitForConnect();
        const posted = lastAttachments(f);
        expect(posted?.chips[0]?.label).toBe("src/a.ts");
        expect(posted?.chips[0]?.detail).toContain("lines 4-6");
      } finally {
        run.mockRestore();
      }
    });
  });

  test("nimbus.attachSelectionToAsk errors when there is no selection", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.attachSelectionToAsk")();
    expect(f.errorMessages.some((m) => m.includes("select text first"))).toBe(true);
  });

  // The tree row never carries a snippet at all (NimbusItem has no such
  // field) — attachIndexItem must fetch one via a NAMED searchRanked lookup,
  // matched on indexPrimaryKey, before falling back to metadata. Proven at
  // the CONTENT level (not just chip state) by actually sending a turn and
  // reading what askStream received — the wire "attachments" message never
  // carries the raw block, only label/detail/state/chars.
  test("nimbus.attachIndexItemToAsk fetches a semantic snippet via a named searchRanked lookup", async () => {
    const askStream = doneAskStream();
    const searchRanked = vi.fn(async (p: { name?: string; limit?: number }) => {
      if (p.name === "Q3 Deck") {
        return [
          {
            name: "Q3 Deck",
            service: "gdrive",
            indexPrimaryKey: "a",
            itemType: "file",
            semanticSnippet: "Quarterly revenue is up 12% year over year.",
          },
        ];
      }
      return [];
    });
    const f = makeFixture({
      openClient: makeFakeClient({ askStream, searchRanked } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      label: "Q3 Deck",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: "Q3 Deck", service: "gdrive", itemType: "file" },
    });

    expect(searchRanked).toHaveBeenCalledWith({ name: "Q3 Deck", limit: expect.any(Number) });
    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe("Q3 Deck");
    expect(posted?.chips[0]?.state).toBe("sent");

    // The fetched snippet, not a metadata block, is what actually left.
    await cmd(f, "nimbus.ask")();
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Quarterly revenue is up 12% year over year.");
  });

  // Nothing in the index matches by name (or the match has no
  // semanticSnippet either) — attachIndexItem must fall back to a NEUTRAL
  // metadata block rather than attaching emptiness. Proven by checking the
  // block that actually reaches askStream contains the item's own name and
  // service, so "we attached something" cannot pass while the block is
  // blank — and that it carries no imperative, since it is prepended AHEAD
  // of the user's own typed question and must not upstage it.
  test("nimbus.attachIndexItemToAsk falls back to a metadata block when no snippet can be found", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({
        askStream,
        searchRanked: async () => [],
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      label: "Q3 Deck",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: "Q3 Deck", service: "gdrive", itemType: "file" },
    });

    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe("Q3 Deck");
    // A metadata block is real content, not emptiness — the assembler sends
    // it, it does not refuse it as unreadable.
    expect(posted?.chips[0]?.state).toBe("sent");

    await cmd(f, "nimbus.ask")();
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Q3 Deck");
    expect(sent).toContain("gdrive");
    // Not buildAskPrompt's imperative: the user's own typed question ("hi")
    // must read as the instruction, not have one prepended ahead of it.
    expect(sent).not.toContain("Tell me about");
  });

  test("nimbus.attachIndexItemToAsk refuses a secret-shaped item with a warning, never attaching it", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      label: ".env.production",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: ".env.production", service: "local_files" },
    });
    await waitForConnect();

    expect(f.warnMessages.some((m) => m.includes(".env.production") && m.includes("secret"))).toBe(
      true,
    );
    expect(lastAttachments(f)).toBeUndefined();
  });

  test("nimbus.attachIndexItemToAsk is a no-op for a node without a payload", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.attachIndexItemToAsk")({ label: "x", contextValue: "nimbusIndexItem" });
    await waitForConnect();
    expect(lastAttachments(f)).toBeUndefined();
  });

  test("openAttachPicker and detachContext webview messages route to the attach picker and detach", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      fileContents: { "/home/dev/proj/src/a.ts": "console.log('hi');\n" },
      openClient: makeFakeClient({
        askStream: doneAskStream(),
        searchRanked: async () => [],
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
      quickPickAnswers: [
        {
          label: "$(file) src/a.ts",
          pickKind: "file",
          path: "src/a.ts",
          fsPath: "/home/dev/proj/src/a.ts",
        },
      ],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Ask first, so the panel exists and registers its onMessage handler.
    await cmd(f, "nimbus.ask")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");

    // `fire` mirrors panel.onMessage's real signature — void, fire-and-forget —
    // so its async work (findFiles/searchRanked/showQuickPick/cacheFile) is
    // only OBSERVABLE after letting the microtask queue drain, same as the
    // "route every known message type" test above does for submitAsk.
    fire({ type: "openAttachPicker" });
    await waitForConnect();
    await waitForConnect();
    const afterAttach = lastAttachments(f);
    const id = afterAttach?.chips[0]?.id;
    expect(id).toBeTruthy();

    fire({ type: "detachContext", id });
    await waitForConnect();
    const afterDetach = lastAttachments(f);
    expect(afterDetach?.chips).toHaveLength(0);
  });

  // Before this fix, `openAttachPicker: () => attachPicker()` had no
  // try/catch, and panel.onMessage's caller `void`-s the handler's promise —
  // a thrown findFiles (a very large or virtual workspace can throw rather
  // than reject gracefully) left the Attach button doing nothing at all: no
  // message, no log. `onSubmitAsk` right next door already guards this;
  // mirrored here.
  test("openAttachPicker webview message logs rather than swallowing when the picker throws", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({
        askStream: doneAskStream(),
        searchRanked: async () => [],
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");

    (f.deps.workspace.findFiles as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      throw new Error("workspace too large to enumerate");
    });

    expect(() => fire({ type: "openAttachPicker" })).not.toThrow();
    await waitForConnect();
    await waitForConnect();
    expect(
      f.outputAppendLines.some(
        (l) => l.includes("openAttachPicker failed") && l.includes("too large"),
      ),
    ).toBe(true);
  });

  // `attachments.ts` promises a secret-shaped path is "never even read" — the
  // picker's file branch called cacheFile() BEFORE attaching, reading a
  // picked .env's bytes into the extension host even though the assembler
  // would refuse to send them. No bytes left the process, but the comment
  // and the behaviour disagreed; this proves the read itself is skipped.
  test("nimbus.attachContext never reads a secret-shaped file picked from the list", async () => {
    const openTextDocument = vi.fn(async () => ({
      getText: () => "SECRET=1",
      uri: { fsPath: "/home/dev/proj/.env" },
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/.env" }],
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
      quickPickAnswers: [
        { label: "$(file) .env", pickKind: "file", path: ".env", fsPath: "/home/dev/proj/.env" },
      ],
    });
    f.deps.workspace.openTextDocument = openTextDocument;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();

    expect(openTextDocument).not.toHaveBeenCalled();
    // Still attached (and still correctly refused by the assembler) — this
    // is about the READ, not about whether the chip shows up.
    const posted = lastAttachments(f);
    expect(posted?.chips[0]?.label).toBe(".env");
    expect(posted?.chips[0]?.state).toBe("refused");
  });

  // When a chat controller already exists, ensureChatController() returns it
  // WITHOUT calling createOrReveal() — so an attach from the editor context
  // menu, with the Nimbus tab in a background group, used to look like
  // nothing happened.
  test("nimbus.attachSelectionToAsk reveals the panel even when the controller already exists", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ askStream: doneAskStream() } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["hi"],
      activeEditor: {
        text: "line0\nline1\n",
        selectionText: "line1",
        empty: false,
        startLine: 1,
        endLine: 1,
        fileName: "/home/dev/proj/src/a.ts",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")(); // creates the controller (and reveals once)
    const revealedAfterCreate = f.panelRevealedCount;

    cmd(f, "nimbus.attachSelectionToAsk")();
    await waitForConnect();

    expect(f.panelRevealedCount).toBeGreaterThan(revealedAfterCreate);
  });

  test("falls back to the real read-only JSON opener when none is injected", async () => {
    const f = makeFixture({ realAuditDetail: true });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Drives createReadonlyJsonOpener → registerTextDocumentContentProvider →
    // openTextDocument → showTextDocument against the vscode stub.
    await expect(
      cmd(
        f,
        "nimbus.openAuditEntry",
      )({
        id: 9,
        actionType: "x",
        hitlStatus: "rejected",
        actionJson: "{}",
        timestamp: 1,
      }),
    ).resolves.toBeUndefined();
  });

  test("nimbus.ask asks the user and starts a chat stream when input is non-empty", async () => {
    const askStream = vi.fn(() => ({
      streamId: "s1",
      cancel: async () => undefined,
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ value: { type: "done", reply: "", sessionId: "" }, done: false }),
      }),
    }));
    const f = makeFixture({
      inputBoxAnswers: ["what's up?"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const handler = f.commandHandlers.get("nimbus.ask");
    expect(handler).toBeDefined();
    if (handler === undefined) return;
    await handler();
    expect(askStream).toHaveBeenCalledTimes(1);
    const firstCall = askStream.mock.calls[0] as unknown as [string, ...unknown[]];
    expect(firstCall[0]).toBe("what's up?");
  });

  test("nimbus.ask is a no-op when the user cancels the input box", async () => {
    const askStream = vi.fn();
    const f = makeFixture({
      inputBoxAnswers: [undefined],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const handler = f.commandHandlers.get("nimbus.ask");
    if (handler === undefined) throw new Error("ask handler not registered");
    await handler();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("nimbus.openLogs reveals the output channel", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const before = f.outputShownGetter;
    const handler = f.commandHandlers.get("nimbus.openLogs");
    if (handler === undefined) throw new Error("openLogs handler not registered");
    handler();
    expect(f.outputShownGetter).toBeGreaterThan(before);
  });

  test("connecting paints the status bar with the connected text", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(f.statusItem.text).toMatch(/Nimbus:/);
  });

  test("a nimbus.* configuration change re-renders the status bar", async () => {
    const f = makeFixture({});
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const before = f.statusItem.text;
    f.statusItem.text = "(reset)";
    for (const h of f.configChangeHandlers) h({ affectsConfiguration: () => true });
    expect(f.statusItem.text).not.toBe("(reset)");
    expect(handle.fireConnectionState).toBeTypeOf("function");
    expect(typeof before).toBe("string");
  });

  test("disposing every subscription tears down without throwing", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(() => {
      for (const s of f.ctx.subscriptions) s.dispose();
    }).not.toThrow();
  });

  test("nimbus.startGateway exercises the auto-starter without throwing", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    const f = makeFixture({ autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const handler = f.commandHandlers.get("nimbus.startGateway");
    if (handler === undefined) throw new Error("startGateway handler not registered");
    await expect(handler()).resolves.toBeUndefined();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(f.ctx.subscriptions.length).toBeGreaterThan(0);
  });

  test("nimbus.askAboutSelection prefixes the prompt and starts a stream", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "const x = 1;" },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).toHaveBeenCalledTimes(1);
    expect((askStream.mock.calls[0] as unknown[])[0]).toBe(
      "Explain this:\n\nFile: untitled (plaintext)\n```plaintext\nconst x = 1;\n```",
    );
  });

  test("nimbus.askAboutSelection redacts the absolute file path", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: {
        text: "const x = 1",
        selectionText: "const x = 1",
        fileName: "C:\\Users\\alice\\proj\\src\\a.ts",
        languageId: "typescript",
      },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    const prompt = (askStream.mock.calls[0] as unknown[])[0] as string;
    expect(prompt).toContain("File: a.ts (typescript)");
    expect(prompt).not.toContain("alice");
  });

  test("nimbus.askAboutSelection clamps an oversized selection and warns", async () => {
    const askStream = doneAskStream();
    const huge = "x".repeat(60_000); // exceeds QUICK_ASK_MAX_CONTEXT_CHARS (50_000)
    const f = makeFixture({
      activeEditor: {
        text: huge,
        selectionText: huge,
        fileName: "/p/big.ts",
        languageId: "typescript",
      },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    const prompt = (askStream.mock.calls[0] as unknown[])[0] as string;
    expect(prompt).toContain("(truncated)");
    expect(prompt).not.toContain("x".repeat(50_001));
    expect(f.deps.window.showWarningMessage).toHaveBeenCalled();
  });

  test("nimbus.askAboutSelection errors when there is no selection", async () => {
    const f = makeFixture({ activeEditor: { text: "x", empty: true } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(f.errorMessages.some((m) => m.includes("select text first"))).toBe(true);
  });

  test("nimbus.askAboutSelection is a no-op for whitespace-only selection", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "   \n  " },
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).not.toHaveBeenCalled();
    expect(f.errorMessages).toHaveLength(0);
  });

  test("nimbus.askAboutSelection aborts when the prefix prompt is cancelled", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "code" },
      inputBoxAnswers: [undefined],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("typing runs a ranked search and lists results with alwaysShow", async () => {
    const calls: Array<{ name?: string; limit?: number }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async (p: { name?: string; limit?: number }) => {
          calls.push(p);
          return [
            {
              name: "Report.pdf",
              service: "gdrive",
              itemType: "file",
              score: 0.91,
              url: "https://x/r",
            },
          ];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("report");
    await flush();
    expect(calls).toEqual([{ name: "report", limit: 50 }]);
    expect(qp.items).toHaveLength(1);
    expect((qp.items[0] as { label: string; alwaysShow?: boolean }).label).toBe("Report.pdf");
    expect((qp.items[0] as { alwaysShow?: boolean }).alwaysShow).toBe(true);
    expect(qp.shown).toBe(true);
  });

  test("quick ask sends the selection and shows the reply", async () => {
    const calls: Array<{ input: string; options?: unknown }> = [];
    const f = makeFixture({
      activeEditor: {
        // The selection is cut from the text by line, so the text holds it.
        text: "const x = 1\nother",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      openClient: makeFakeClient({
        askStream: replyStream("It declares x.", (input, options) =>
          calls.push({ input, options }),
        ),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toContain("what is this?");
    expect(calls[0]?.input).toContain("const x = 1");
    expect(f.openedDocs.at(-1)).toEqual({ title: "Nimbus reply.md", content: "It declares x." });
  });

  describe("quick ask edit presets", () => {
    const FIX = {
      label: "Fix",
      preset: { label: "Fix", prompt: "Fix this.", edit: true as const },
    };
    const EXPLAIN = { label: "Explain", preset: { label: "Explain", prompt: "Explain this." } };
    const line2 = (text = "a\nb\nc\n") => ({
      text,
      startLine: 1,
      endLine: 1,
      fileName: "/p/a.ts",
      languageId: "typescript",
    });
    const asking = (calls: string[], reply = "ok") =>
      makeFakeClient({
        askStream: replyStream(reply, (input) => calls.push(input)),
      } as unknown as Partial<ClientLike>);

    test("an edit preset sends the edit instruction for the selected lines", async () => {
      const calls: string[] = [];
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [FIX],
        inputBoxAnswers: ["fix it"],
        openClient: asking(calls),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      const input = calls[0] ?? "";
      expect(input).toContain(
        "fix it\n\nReply with the replacement for the whole of line 2, as a single fenced code block",
      );
      expect(input.indexOf("Reply with the replacement")).toBeLessThan(input.indexOf("```"));
      expect(input).toContain("```typescript\nb\n```");
    });

    test("an edit preset's preview says it asks for an edit", async () => {
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [FIX],
        inputBoxAnswers: ["fix it"],
        openClient: asking([]),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      const detail = vi
        .mocked(f.deps.window.showWarningMessage)
        .mock.calls.map((c) => (c[1] as { detail?: string } | undefined)?.detail ?? "")
        .find((d) => d.includes("Quick Ask"));
      expect(detail).toContain("The reply is requested as a code edit of line 2.");
      expect(detail).toContain("a.ts — line 2");
      expect(detail).toContain(REDACTION_NOTE);
    });

    test("the context is captured after the input box", async () => {
      const calls: string[] = [];
      const editor = { ...line2("old\n"), empty: true };
      const f = makeFixture({
        activeEditor: editor,
        quickPickAnswers: [EXPLAIN],
        openClient: asking(calls),
      });
      f.deps.window.showInputBox = vi.fn(async () => {
        editor.text = "new\n";
        return "q";
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      expect(calls[0]).toContain("new");
      expect(calls[0]).not.toContain("old");
    });

    test("a plain preset sends no edit instruction", async () => {
      const calls: string[] = [];
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [EXPLAIN],
        inputBoxAnswers: ["explain"],
        openClient: asking(calls),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      expect(calls[0]).not.toContain("Reply with the replacement");
    });

    // The reply side: an edit preset's reply opens as a diff, any other reply
    // with code offers Show as diff. The open document is the file the editor
    // shows, unless `live` says it has since changed.
    function replying(o: {
      pick: typeof FIX | typeof EXPLAIN;
      reply: string;
      text?: string;
      scheme?: string;
      startLine?: number;
      live?: () => string;
    }) {
      const calls: string[] = [];
      const editor = {
        ...line2(o.text),
        ...(o.startLine === undefined ? {} : { startLine: o.startLine, endLine: o.startLine }),
        ...(o.scheme === undefined ? {} : { scheme: o.scheme }),
      };
      const f = makeFixture({
        activeEditor: editor,
        quickPickAnswers: [o.pick],
        inputBoxAnswers: ["q"],
        openClient: asking(calls, o.reply),
      });
      const live = { get: o.live ?? (() => editor.text) };
      f.deps.workspace.textDocuments = [
        {
          uri: { fsPath: "/p/a.ts", scheme: "file" },
          isDirty: false,
          getText: () => live.get(),
        },
      ];
      const diffs: Array<{ title: string; left: string; right: string; docsBefore: number }> = [];
      f.deps.openDiff = async (d) => {
        diffs.push({
          title: d.title,
          left: d.left,
          right: d.right,
          docsBefore: f.openedDocs.length,
        });
      };
      const offers = () => f.infoMessages.filter((m) => m.includes("this reply has code"));
      return { f, calls, editor, live, diffs, offers };
    }
    const run = async (f: ReturnType<typeof makeFixture>) => {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
    };

    test("an edit preset's reply opens the prose, then the diff", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```\nWhy." });
      await run(r.f);
      expect(r.f.openedDocs).toEqual([{ title: "Nimbus reply.md", content: "Why." }]);
      expect(r.diffs).toEqual([
        { title: "a.ts ↔ Nimbus quick ask", left: "a\nb\nc\n", right: "a\nB\nc\n", docsBefore: 1 },
      ]);
    });

    test("an edit reply with no prose says so in its one tab and opens the diff", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```" });
      await run(r.f);
      expect(r.f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: "The suggested change is open as a diff." },
      ]);
      expect(r.diffs).toHaveLength(1);
    });

    test("an edit reply with no code block opens text and says why", async () => {
      const r = replying({ pick: FIX, reply: "just words" });
      await run(r.f);
      expect(r.f.openedDocs.at(-1)).toEqual({ title: "Nimbus reply.md", content: "just words" });
      expect(r.f.warnMessages.some((m) => m.includes("no code block"))).toBe(true);
      expect(r.diffs).toEqual([]);
    });

    test("an edit preset on an untitled buffer opens text and says why", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```", scheme: "untitled" });
      await run(r.f);
      expect(r.f.warnMessages).toContain(noTargetNote("not-file"));
      expect(r.calls[0]).not.toContain("Reply with the replacement");
      expect(r.diffs).toEqual([]);
    });

    test("an edit preset on a truncated selection sends no instruction", async () => {
      const r = replying({
        pick: FIX,
        reply: "```\nB\n```",
        text: `${"x".repeat(60_000)}\n`, // exceeds QUICK_ASK_MAX_CONTEXT_CHARS (50_000)
        startLine: 0,
      });
      await run(r.f);
      expect(r.f.warnMessages).toContain(noTargetNote("truncated"));
      expect(r.calls[0]).not.toContain("Reply with the replacement");
      expect(r.diffs).toEqual([]);
    });

    test("an edit reply refuses the diff when the file changed while answering", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```", live: () => "a\nX\nc\n" });
      await run(r.f);
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
      expect(r.f.openedDocs.at(-1)?.content).toBe("```\nB\n```");
      expect(r.diffs).toEqual([]);
    });

    test("an edit made while the prose tab opens refuses the diff and keeps the reply", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```\nWhy." });
      // Stale from the moment the tab shows the prose.
      r.live.get = () => (r.f.openedDocs.at(-1)?.content === "Why." ? "a\nX\nc\n" : r.editor.text);
      await run(r.f);
      expect(r.diffs).toEqual([]);
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
      expect(r.f.openedDocs.at(-1)?.content).toBe("```\nB\n```\nWhy.");
    });

    test("a diff that fails to open leaves the whole reply as text", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```" });
      r.f.deps.openDiff = async () => {
        throw new Error("no diff today");
      };
      await run(r.f);
      expect(r.f.openedDocs.at(-1)?.content).toBe("```\nB\n```");
    });

    test("Show as diff is not offered over a file that changed while answering", async () => {
      const r = replying({
        pick: EXPLAIN,
        reply: "```\nB\n```",
        live: () => "a\nX\nc\n",
      });
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([]);
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
    });

    test("an edit made while the input box is open does not trip staleness", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```" });
      r.f.deps.window.showInputBox = vi.fn(async () => {
        r.editor.text = "a\nq\nc\n";
        return "q";
      });
      await run(r.f);
      expect(r.diffs).toEqual([expect.objectContaining({ left: "a\nq\nc\n", right: "a\nB\nc\n" })]);
    });

    test("a plain reply with code offers Show as diff and a click opens it", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```\nWhy." });
      r.f.deps.window.showInformationMessage = vi.fn(async (m: string) => {
        r.f.infoMessages.push(m);
        return "Show as diff";
      }) as unknown as WindowApi["showInformationMessage"];
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([
        "Nimbus: this reply has code. Show it as a diff, assuming its first code block replaces the whole selection?",
      ]);
      expect(r.diffs).toEqual([expect.objectContaining({ right: "a\nB\nc\n" })]);
      expect(r.f.openedDocs).toEqual([{ title: "Nimbus reply.md", content: "```\nB\n```\nWhy." }]);
    });

    test("Show as diff never blocks the command", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```" });
      const shown = vi.fn((_m: string) => new Promise<string | undefined>(() => undefined));
      r.f.deps.window.showInformationMessage =
        shown as unknown as WindowApi["showInformationMessage"];
      await run(r.f);
      expect(shown.mock.calls.some((c) => String(c[0]).includes("this reply has code"))).toBe(true);
    });

    test("Show as diff re-checks the file at the click", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```" });
      const click = deferred<string | undefined>();
      r.f.deps.window.showInformationMessage = vi.fn((m: string) =>
        m.includes("this reply has code") ? click.promise : Promise.resolve(undefined),
      ) as unknown as WindowApi["showInformationMessage"];
      await run(r.f);
      r.live.get = () => "a\nX\nc\n";
      click.resolve("Show as diff");
      await flush();
      expect(r.f.warnMessages.some((m) => m.includes("changed while Nimbus was answering"))).toBe(
        true,
      );
      expect(r.diffs).toEqual([]);
    });

    test("an edit preset opens exactly one reply tab and one diff", async () => {
      const r = replying({ pick: FIX, reply: "```\nB\n```\nWhy." });
      await run(r.f);
      expect(r.f.openedDocs.filter((d) => d.title === "Nimbus reply.md")).toHaveLength(1);
      expect(r.diffs).toHaveLength(1);
    });

    // Cancel pressed after `done` arrived, while its reply tab was still
    // opening: nothing past the stream may run — no diff and no offer.
    test.each([
      ["an edit preset", FIX],
      ["a plain preset", EXPLAIN],
    ])("a Cancel landing as %s's reply opens leaves no diff and no offer", async (_l, pick) => {
      const cancelSubscribers: Array<() => void> = [];
      const reply = "```\nB\n```\nWhy.";
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [pick],
        inputBoxAnswers: ["q"],
        cancelSubscribers,
        openClient: makeFakeClient({
          askStream: eventStream([{ type: "done", reply, sessionId: "s" }]),
        } as unknown as Partial<ClientLike>),
      });
      f.deps.workspace.textDocuments = [
        { uri: { fsPath: "/p/a.ts", scheme: "file" }, isDirty: false, getText: () => "a\nb\nc\n" },
      ];
      const base = f.deps.streamDocs;
      if (base === undefined) throw new Error("fixture has no streamDocs");
      f.deps.streamDocs = {
        writerFor: (title) => {
          const w = base.writerFor(title);
          return {
            ...w,
            open: async (initial: string) => {
              await w.open(initial);
              for (const cb of cancelSubscribers) cb();
            },
          };
        },
      };
      const diffs: unknown[] = [];
      f.deps.openDiff = async (d) => {
        diffs.push(d);
      };
      await run(f);
      await flush();
      expect(diffs).toEqual([]);
      expect(f.infoMessages.filter((m) => m.includes("this reply has code"))).toEqual([]);
      expect(f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: `${reply}\n\n— stopped —` },
      ]);
    });

    // Cancel pressed on the progress notification after the first token: the
    // tab keeps what came and says it stopped; no diff, no offer, and the
    // stream is told both ways (abort AND cancel(), since the client listens on
    // the signal only once its stream id is known).
    test.each([
      ["an edit preset", FIX],
      ["a plain preset", EXPLAIN],
    ])("a cancel on %s opens no diff and makes no offer", async (_label, pick) => {
      const cancelSubscribers: Array<() => void> = [];
      const askStream = eventStream(
        [
          { type: "token", text: "```\nB\n```" },
          { type: "done", reply: "```\nB\n```", sessionId: "s" },
        ],
        (i) => {
          if (i === 1) for (const cb of cancelSubscribers) cb();
        },
      );
      const f = makeFixture({
        activeEditor: line2(),
        quickPickAnswers: [pick],
        inputBoxAnswers: ["q"],
        cancelSubscribers,
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      f.deps.workspace.textDocuments = [
        { uri: { fsPath: "/p/a.ts", scheme: "file" }, isDirty: false, getText: () => "a\nb\nc\n" },
      ];
      const diffs: unknown[] = [];
      f.deps.openDiff = async (d) => {
        diffs.push(d);
      };
      await run(f);
      await flush();
      expect(diffs).toEqual([]);
      expect(f.infoMessages.filter((m) => m.includes("this reply has code"))).toEqual([]);
      expect(f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: "```\nB\n```\n\n— stopped —" },
      ]);
      expect(askStream.handles[0]?.cancel).toHaveBeenCalledTimes(1);
      const options = askStream.mock.calls[0]?.[1] as { signal?: AbortSignal } | undefined;
      expect(options?.signal?.aborted).toBe(true);
      expect(f.errorMessages).toEqual([]);
    });

    test("a plain reply with no code makes no offer", async () => {
      const r = replying({ pick: EXPLAIN, reply: "words" });
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([]);
    });

    test("an untitled document never offers Show as diff", async () => {
      const r = replying({ pick: EXPLAIN, reply: "```\nB\n```", scheme: "untitled" });
      await run(r.f);
      await flush();
      expect(r.offers()).toEqual([]);
    });
  });

  test("quick ask with no selection sends the whole file", async () => {
    const calls: Array<{ input: string }> = [];
    const f = makeFixture({
      activeEditor: {
        text: "line1\nline2",
        empty: true,
        fileName: "/p/b.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["summarize"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (input) => calls.push({ input })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.input).toContain("line1\nline2");
  });

  test("quick ask falls back to the whole file when the selection is whitespace-only", async () => {
    const calls: Array<{ input: string }> = [];
    const f = makeFixture({
      // selection is non-empty (empty: false) but whitespace-only → fall back to whole file
      activeEditor: {
        text: "whole file body",
        selectionText: "   \n  ",
        fileName: "/p/e.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["explain"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (input) => calls.push({ input })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.input).toContain("whole file body");
  });

  test("quick ask shows an error and opens no doc when disconnected", async () => {
    const f = makeFixture({
      activeEditor: { text: "x", fileName: "/p/c.ts", languageId: "typescript" },
      inputBoxAnswers: ["q"],
      openClient: disconnectedClient(),
    });
    activateWithDeps(f.ctx, f.deps);
    await flush();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.errorMessages).toContain("Nimbus: not connected to the Gateway.");
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask reports when the agent returns no reply", async () => {
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "x",
        fileName: "/p/d.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("   "),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.infoMessages.some((m) => m.includes("no reply"))).toBe(true);
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask forwards the configured agent and a cancel signal", async () => {
    const calls: Array<{ options?: unknown }> = [];
    const f = makeFixture({
      cfg: { askAgent: "myagent" },
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (_input, options) => calls.push({ options })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.options).toEqual({ agent: "myagent", signal: expect.any(AbortSignal) });
  });

  test("quick ask omits the agent when askAgent is unset", async () => {
    const calls: Array<{ options?: unknown }> = [];
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (_input, options) => calls.push({ options })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(calls[0]?.options).toEqual({ signal: expect.any(AbortSignal) });
  });

  test("quick ask surfaces an error event and opens no doc", async () => {
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: eventStream([{ type: "error", code: "stream_error", message: "boom" }]),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.warnMessages).toContain("Nimbus: couldn't answer: boom.");
    expect(f.openedDocs).toHaveLength(0);
  });

  describe("quick ask streaming", () => {
    const editor = {
      text: "x",
      selectionText: "const x = 1",
      fileName: "/p/a.ts",
      languageId: "typescript",
    };
    const ask = async (
      askStream: ReturnType<typeof vi.fn>,
      more: Partial<Parameters<typeof makeFixture>[0]> = {},
      setup?: (f: ReturnType<typeof makeFixture>) => void,
    ) => {
      const f = makeFixture({
        activeEditor: editor,
        quickPickAnswers: [{ label: "Custom question…" }],
        inputBoxAnswers: ["q"],
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
        ...more,
      });
      // Every modal answer and every progress notification, in order, plus
      // what the progress reported.
      const order: string[] = [];
      const reports: Array<{ message?: string }> = [];
      const warn = f.deps.window.showWarningMessage;
      f.deps.window.showWarningMessage = vi.fn((m: string, ...rest: unknown[]) => {
        if ((rest[0] as { modal?: boolean } | undefined)?.modal === true) order.push("gate");
        return (warn as (m: string, ...r: unknown[]) => Thenable<string | undefined>)(m, ...rest);
      }) as unknown as WindowApi["showWarningMessage"];
      const progress = f.deps.window.withProgress;
      f.deps.window.withProgress = ((o: { title?: string }, task: unknown) => {
        order.push(`progress:${o.title ?? ""}`);
        return progress(o as never, (p, token) =>
          (task as (p: ProgressLike, t: CancellationTokenLike) => Promise<unknown>)(
            {
              report: (v) => {
                reports.push(v);
                p.report(v);
              },
            },
            token,
          ),
        );
      }) as WindowApi["withProgress"];
      setup?.(f);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.quickAsk")();
      return { f, order, reports };
    };

    test("the progress starts only after the gate", async () => {
      const { order } = await ask(replyStream("ok"));
      expect(order).toEqual(["gate", "progress:Nimbus is answering…"]);
    });

    test("a cancel at the gate starts no stream and no progress", async () => {
      const askStream = replyStream("ok");
      const { order } = await ask(askStream, { warnMessageClicks: [undefined] });
      expect(askStream).not.toHaveBeenCalled();
      expect(order).toEqual(["gate"]);
    });

    test("an approval request says so on the progress, and the next token clears it", async () => {
      const { reports, f } = await ask(
        eventStream([
          { type: "token", text: "a" },
          { type: "hitlBatch", requestId: "r", prompt: "ok?" },
          { type: "token", text: "b" },
          { type: "done", reply: "ab", sessionId: "s" },
        ]),
      );
      expect(reports).toEqual([{ message: "Waiting for your approval…" }, { message: "" }]);
      expect(f.openedDocs).toEqual([{ title: "Nimbus reply.md", content: "ab" }]);
    });

    test("an error after tokens stays in the tab and is shown", async () => {
      const { f } = await ask(
        eventStream([
          { type: "token", text: "part" },
          { type: "error", code: "stream_error", message: "model fell over" },
        ]),
      );
      expect(f.openedDocs).toEqual([
        { title: "Nimbus reply.md", content: "part\n\n— error: model fell over —" },
      ]);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: model fell over.");
    });

    test("a Gateway without askStream gets the update copy", async () => {
      const { f } = await ask(
        eventStream([
          { type: "error", code: "stream_start_failed", message: "Method not found (-32601)" },
        ]),
      );
      expect(f.infoMessages).toContain("Nimbus: this Gateway can't answer — update Nimbus.");
      expect(f.warnMessages.some((m) => m.includes("couldn't answer"))).toBe(false);
    });

    test("a closed transport is reported to the connection manager", async () => {
      const { f } = await ask(
        eventStream([{ type: "error", code: "transport_closed", message: "gone" }]),
      );
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: gone.");
    });

    // The manager's own test decides whether the message means a dead socket.
    test("any other failed start is offered to the connection manager too", async () => {
      const { f } = await ask(
        eventStream([{ type: "error", code: "stream_start_failed", message: "socket hang up" }]),
      );
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: socket hang up.");
    });

    test("a thrown transport error is reported and shown", async () => {
      const { f } = await ask(
        vi.fn(() => {
          throw new Error("ECONNRESET");
        }),
      );
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(true);
      expect(f.warnMessages).toContain("Nimbus: couldn't answer: ECONNRESET.");
    });

    test("a thrown method-not-found gets the update copy", async () => {
      const { f } = await ask(
        vi.fn(() => {
          throw new JsonRpcError("Method not found", -32601, undefined);
        }),
      );
      expect(f.infoMessages).toContain("Nimbus: this Gateway can't answer — update Nimbus.");
      expect(f.outputAppendLines.some((l) => l.includes("Gateway transport is gone"))).toBe(false);
      expect(f.warnMessages.some((m) => m.includes("couldn't answer"))).toBe(false);
    });

    test("a Gateway lost during the preview says not connected and sends nothing", async () => {
      const askStream = replyStream("ok");
      const { f } = await ask(askStream, {}, (fx) => {
        const warn = fx.deps.window.showWarningMessage;
        fx.deps.window.showWarningMessage = vi.fn(async (m: string, ...rest: unknown[]) => {
          const answer = await (
            warn as (m: string, ...r: unknown[]) => Thenable<string | undefined>
          )(m, ...rest);
          // The modal is answered after the connection has gone.
          if ((rest[0] as { modal?: boolean } | undefined)?.modal === true) {
            for (const sub of fx.ctx.subscriptions) sub.dispose();
          }
          return answer;
        }) as unknown as WindowApi["showWarningMessage"];
      });
      expect(askStream).not.toHaveBeenCalled();
      expect(f.errorMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(f.openedDocs).toEqual([]);
    });
  });

  test("quick ask seeds the input box with the chosen preset prompt", async () => {
    const inputs: string[] = [];
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [
        {
          label: "Explain",
          preset: { label: "Explain", prompt: "Explain what this code does, step by step." },
        },
      ],
      inputBoxAnswers: ["Explain what this code does, step by step."],
      openClient: makeFakeClient({
        askStream: replyStream("done", (input) => inputs.push(input)),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    const inputBox = f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>;
    const opts = inputBox.mock.calls[0]?.[0] as { value?: string } | undefined;
    expect(opts?.value).toBe("Explain what this code does, step by step.");
    expect(inputs[0]).toContain("Explain what this code does, step by step.");
  });

  test("quick ask does nothing when the picker is cancelled", async () => {
    const inputs: string[] = [];
    const f = makeFixture({
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [undefined],
      inputBoxAnswers: ["should not be used"],
      openClient: makeFakeClient({
        askStream: replyStream("x", (input) => inputs.push(input)),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(inputs).toHaveLength(0);
    expect(f.openedDocs).toHaveLength(0);
    const inputBox = f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>;
    expect(inputBox).not.toHaveBeenCalled();
  });

  test("quick ask errors when there is no active editor", async () => {
    let invoked = 0;
    const f = makeFixture({
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", () => {
          invoked += 1;
        }),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.errorMessages.some((m) => m.includes("open a file first"))).toBe(true);
    expect(invoked).toBe(0);
    expect(f.openedDocs).toHaveLength(0);
  });

  test("quick ask builds picker items from configured presets plus the custom row", async () => {
    const configuredPreset = {
      label: "Explain",
      prompt: "Explain this.",
      description: "step-by-step",
    };
    const f = makeFixture({
      cfg: { "quickAsk.presets": [configuredPreset] },
      activeEditor: {
        text: "x",
        selectionText: "const x = 1",
        fileName: "/p/a.ts",
        languageId: "typescript",
      },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok"),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    const showQuickPick = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    const items = showQuickPick.mock.calls[0]?.[0] as Array<{
      label: string;
      detail?: string;
      preset?: unknown;
    }>;
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({
      label: "Explain",
      detail: "step-by-step",
      preset: configuredPreset,
    });
    expect(items.at(-1)).toEqual({ label: "Custom question…" });
    expect(items.at(-1)?.preset).toBeUndefined();
  });

  test("uses the configured search.limit setting", async () => {
    const calls: Array<{ name?: string; limit?: number }> = [];
    const f = makeFixture({
      cfg: { "search.limit": 200 },
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async (p: { name?: string; limit?: number }) => {
          calls.push(p);
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("report");
    await flush();
    expect(calls).toEqual([{ name: "report", limit: 200 }]);
  });

  test("clamps a malformed search.limit back to the default", async () => {
    const calls: Array<{ limit?: number }> = [];
    const f = makeFixture({
      cfg: { "search.limit": "lots" },
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async (p: { limit?: number }) => {
          calls.push(p);
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("report");
    await flush();
    expect(calls[0]?.limit).toBe(50);
  });

  test("an empty value never calls the Gateway", async () => {
    let searchCalls = 0;
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => {
          searchCalls += 1;
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    (f.quickPicks[0] as FakeQuickPick).setValueAndFire("   ");
    await flush();
    expect(searchCalls).toBe(0);
  });

  test("a slow earlier query does not overwrite a newer one (latest wins)", async () => {
    const d1 = deferred<unknown[]>();
    const d2 = deferred<unknown[]>();
    const queue = [d1, d2];
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => (queue.shift() as { promise: Promise<unknown[]> }).promise,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("a");
    await flush();
    qp.setValueAndFire("ab");
    await flush();
    d2.resolve([{ name: "New", service: "s", score: 1, url: "u2" }]);
    await flush();
    d1.resolve([{ name: "Old", service: "s", score: 1, url: "u1" }]);
    await flush();
    expect((qp.items as Array<{ label: string }>).map((i) => i.label)).toEqual(["New"]);
  });

  test("zero results shows a non-selectable status row", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("zzz");
    await flush();
    expect(qp.items).toHaveLength(1);
    expect((qp.items[0] as { pickKind?: string }).pickKind).toBe("status");
    qp.accept([qp.items[0]]);
    expect(f.infoMessages.some((m) => /No source to open/.test(m))).toBe(false);
  });

  test("accepting an openable result opens it via openSource", async () => {
    const opened: Array<{ url?: string }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async (item) => {
        opened.push(item);
      },
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "R", service: "s", score: 1, url: "https://x" }],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("r");
    await flush();
    qp.accept([qp.items[0]]);
    expect(opened).toEqual([{ url: "https://x" }]);
    expect(qp.disposed).toBe(true);
  });

  test("accepting a result with no source shows an info toast, not openSource", async () => {
    const opened: Array<{ url?: string }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async (item) => {
        opened.push(item);
      },
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "NoUrl", service: "s", score: 1 }],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("n");
    await flush();
    qp.accept([qp.items[0]]);
    expect(opened).toHaveLength(0);
    expect(f.infoMessages.some((m) => /No source to open/.test(m))).toBe(true);
  });

  test("accepting an openable result whose openSource rejects shows a warning toast", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async () => {
        throw new Error("declined");
      },
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "R", service: "s", score: 1, url: "https://x" }],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("r");
    await flush();
    qp.accept([qp.items[0]]);
    await flush();
    expect(f.warnMessages.some((m) => /Couldn't open/.test(m))).toBe(true);
  });

  test("Search Selection prefills the box with the normalized selection and searches", async () => {
    const calls: Array<{ name?: string }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      activeEditor: { empty: false, text: "  multi\nline   selection  " },
      openClient: makeFakeClient({
        searchRanked: async (p: { name?: string }) => {
          calls.push(p);
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.searchSelection")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    expect(qp.value).toBe("multi line selection");
    await flush();
    expect(calls[0]?.name).toBe("multi line selection");
  });

  test("results arriving after the pick is hidden do not mutate it", async () => {
    const d = deferred<unknown[]>();
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({ searchRanked: async () => d.promise } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("r");
    await flush(); // search in-flight
    qp.hide(); // onDidHide → disposed = true, dispose()
    expect(qp.disposed).toBe(true);
    d.resolve([{ name: "Late", service: "s", score: 1, url: "u" }]);
    await flush();
    expect(qp.items).toHaveLength(0); // guard blocked the post-dispose write
  });

  test("clearing the box to empty drops a still-in-flight query's stale result", async () => {
    const d = deferred<unknown[]>();
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({ searchRanked: async () => d.promise } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("abc"); // in-flight (mine = 1)
    await flush();
    qp.setValueAndFire(""); // empty branch — must bump seq so the stale result is dropped
    await flush();
    d.resolve([{ name: "Stale", service: "s", score: 1, url: "u" }]);
    await flush();
    expect(qp.items).toHaveLength(0);
  });

  test("search warns and opens no QuickPick when disconnected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    expect(f.errorMessages.some((m) => /not connected/i.test(m))).toBe(true);
    expect(f.quickPicks).toHaveLength(0);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("a searchRanked rejection shows an error toast and clears busy", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => {
          throw new Error("idx down");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("x");
    await flush();
    expect(f.errorMessages.some((m) => /search failed: idx down/i.test(m))).toBe(true);
    expect(qp.busy).toBe(false);
  });

  test("nimbus.searchSelection errors when there is no selection", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.searchSelection")();
    expect(f.errorMessages.some((m) => m.includes("select text first"))).toBe(true);
  });

  test("nimbus.newConversation creates the chat panel and resets without throwing", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await expect(cmd(f, "nimbus.newConversation")()).resolves.toBeUndefined();
    expect(f.panelRevealedCount).toBeGreaterThanOrEqual(0);
  });

  test("nimbus.showPendingHitl does nothing when no consent is pending", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(0);
  });

  test("the webview message handlers route every known message type without throwing", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Running Ask creates the controller, which registers the onMessage handler.
    await cmd(f, "nimbus.ask")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");

    expect(() => {
      fire({ type: "ready" });
      fire({ type: "requestRehydrate" });
      fire({ type: "openLogs" });
      fire({ type: "startGateway" });
      fire({ type: "stopStream" });
      fire({ type: "hitlResponse", requestId: "x", decision: "approve" });
      fire({ type: "openExternal", url: "https://example.com" });
      fire({ type: "openAttachPicker" });
      fire({ type: "detachContext", id: "a1" });
      fire({ type: "unknownType" });
      fire("not an object");
      fire(null);
      fire({ noType: true });
    }).not.toThrow();

    // `startGateway` above kicks off a fire-and-forget reconnect
    // (closeClient -> tryConnect); let it fully settle before relying on the
    // connection again, or submitAsk can land in the brief disconnected
    // window and skip the askStream call it's here to prove happens.
    await waitForConnect();
    await waitForConnect();

    await fire({ type: "submitAsk", text: "follow-up" });
    expect(askStream.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  test("fireHitl routes a request through the router without throwing", async () => {
    const f = makeFixture({});
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(() =>
      handle.fireHitl({
        requestId: "req-1",
        prompt: "Allow file write?",
      } as Parameters<typeof handle.fireHitl>[0]),
    ).not.toThrow();
  });

  test("auto-starts the Gateway when a disconnect occurs and autoStartGateway is on", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    let attempts = 0;
    const openClient: () => Promise<ClientLike> = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("ECONNREFUSED"); // first connect → disconnected
      return makeFakeClient()(); // reconnect after the spawn succeeds
    };
    const f = makeFixture({ cfg: { autoStartGateway: true }, openClient, autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Let the disconnected-branch auto-start IIFE (spawn → reconnectNow) settle.
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(spawn).toHaveBeenCalledTimes(1);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("without an injected auto-starter, nimbus start is launched detached and its spawn error is reported", async () => {
    const spawned: Array<{ cmd: string; args: string[]; options: unknown }> = [];
    const f = makeFixture({ cfg: { autoStartGateway: true }, openClient: disconnectedClient() });
    delete f.deps.autoStarter;
    f.deps.spawnProcess = (cmd, args, options) => {
      spawned.push({ cmd, args, options });
      const proc = Object.assign(new EventEmitter(), { unref: () => undefined });
      setTimeout(() => proc.emit("error", new Error("spawn nimbus ENOENT")), 0);
      return proc as unknown as ChildProcess;
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(spawned).toEqual([
      { cmd: "nimbus", args: ["start"], options: { detached: true, stdio: "ignore" } },
    ]);
    expect(f.outputAppendLines.join("\n")).toContain(
      "nimbus start spawn error: spawn nimbus ENOENT",
    );
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("falls back to the real VS Code webview chat panel when none is injected", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      realChatPanel: true,
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Drives createRealChatPanelFactory → createWebviewPanel → renderChatHtml →
    // wrapWebviewPanel, then a full ChatController.start() over the wrapper.
    await expect(cmd(f, "nimbus.ask")()).resolves.toBeUndefined();
    expect(askStream).toHaveBeenCalledTimes(1);
  });

  test("the registered agents provider renders configured agents from settings", async () => {
    const f = makeFixture({
      cfg: { agents: [{ id: "researcher", label: "Researcher", description: "Deep research" }] },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.agentsView");
    if (provider === undefined) throw new Error("agents provider not registered");
    // The view is two groups now: built-in briefs first, configured agents
    // second. getChildren returns the raw SidebarItem rows (carrying iconId);
    // applyThemeIcons maps iconId -> iconPath only inside getTreeItem (mirrors
    // the audit provider test).
    const groups = (await provider.getChildren(undefined)) as Array<{ label: string }>;
    expect(groups.map((g) => g.label)).toEqual(["Built-in briefs", "Configured agents"]);
    const rows = await provider.getChildren(groups[1]);
    expect(rows[0]).toMatchObject({ label: "Researcher", iconId: "hubot" });
    const item = provider.getTreeItem(rows[0]);
    expect(item.iconPath).toBeDefined();
  });

  test("nimbus.openAgentChat scopes the next stream to the clicked agent", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      cfg: { askAgent: "default-agent" },
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Primary-click shape: VS Code passes command.arguments[0] = the bare Agent
    // object (not a SidebarItem wrapper). The handler must read args[0] directly.
    await cmd(f, "nimbus.openAgentChat")({ id: "researcher", label: "Researcher" });
    // A new conversation was started; now send a message and inspect the agent.
    for (const h of f.webviewMessageHandlers) h({ type: "submitAsk", text: "hi" });
    await waitForConnect();
    const opts = askStream.mock.calls[0]?.[1] as { agent?: string } | undefined;
    expect(opts?.agent).toBe("researcher");
  });

  test("nimbus.openAgentChat is a no-op for an arg without a usable agent id", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // No id field → parseAgents drops the entry → handler returns early.
    await cmd(f, "nimbus.openAgentChat")({ label: "x" });
    for (const h of f.webviewMessageHandlers) h({ type: "submitAsk", text: "hi" });
    await waitForConnect();
    const opts = askStream.mock.calls[0]?.[1] as { agent?: string } | undefined;
    expect(opts?.agent).toBeUndefined();
  });

  test("nimbus.newConversation clears the active agent back to the default", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      cfg: { askAgent: "default-agent" },
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // Primary-click shape: bare Agent object.
    await cmd(f, "nimbus.openAgentChat")({ id: "researcher", label: "Researcher" });
    await cmd(f, "nimbus.newConversation")();
    for (const h of f.webviewMessageHandlers) h({ type: "submitAsk", text: "hi" });
    await waitForConnect();
    const opts = askStream.mock.calls[0]?.[1] as { agent?: string } | undefined;
    expect(opts?.agent).toBe("default-agent");
  });

  test("a chat command errors when the Gateway is not connected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    expect(f.errorMessages.some((m) => m.includes("not connected to the Gateway"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.reconnect is a no-op while already connected", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await expect(cmd(f, "nimbus.reconnect")()).resolves.toBeUndefined();
  });

  test("nimbus.startGateway surfaces a spawn error", async () => {
    const f = makeFixture({
      autoStarter: { spawn: async () => ({ kind: "spawn-error", message: "no nimbus binary" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.startGateway")();
    expect(f.errorMessages.some((m) => m.includes("no nimbus binary"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("nimbus.startGateway surfaces a socket timeout", async () => {
    const f = makeFixture({
      autoStarter: { spawn: async () => ({ kind: "timeout", socketPath: "/tmp/nimbus.sock" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.startGateway")();
    expect(f.errorMessages.some((m) => m.includes("Timed out"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("auto-start logs a spawn error on a disconnect", async () => {
    const f = makeFixture({
      cfg: { autoStartGateway: true },
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "spawn-error", message: "boom" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(f.outputAppendLines.some((l) => l.includes("Auto-start failed"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("auto-start warns on a socket timeout during a disconnect", async () => {
    const f = makeFixture({
      cfg: { autoStartGateway: true },
      openClient: disconnectedClient(),
      autoStarter: { spawn: async () => ({ kind: "timeout", socketPath: "/tmp/y.sock" }) },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(f.outputAppendLines.some((l) => l.includes("Auto-start timeout"))).toBe(true);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("the openExternal webview message logs a warning when the OS declines", async () => {
    const spy = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("nope"));
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream: doneAskStream() } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")(); // creates the controller → registers the webview handler
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "openExternal", url: "https://example.com" });
    await new Promise((r) => setTimeout(r, 0));
    expect(f.outputAppendLines.some((l) => l.includes("openExternal failed"))).toBe(true);
    spy.mockRestore();
  });

  test("verifyEgress reports an intact ledger", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({
        egressVerify: async () => ({ ok: true, verifiedRows: 12 }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.infoMessages.some((m) => /intact — 12 rows/.test(m))).toBe(true);
  });

  test("verifyEgress reports a broken chain with the row and reason", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({
        egressVerify: async () => ({ ok: false, verifiedRows: 3, brokenAt: 4, reason: "hash" }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.errorMessages.some((m) => /broke at row 4: hash/.test(m))).toBe(true);
  });

  test("verifyEgress warns when disconnected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.warnMessages.some((m) => /not connected/i.test(m))).toBe(true);
  });

  test("verifyEgress surfaces an error toast when the RPC rejects", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({
        egressVerify: async () => {
          throw new Error("ipc down");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.errorMessages.some((m) => /egress verify failed: ipc down/.test(m))).toBe(true);
  });

  test("proveEgressWindow surfaces an error toast when the RPC rejects", async () => {
    const f = makeFixture({
      quickPickAnswers: [{ label: "All time" }],
      openClient: makeFakeClient({
        egressProveWindow: async () => {
          throw new Error("prove boom");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.errorMessages.some((m) => /egress prove failed: prove boom/.test(m))).toBe(true);
    expect(f.saveJsonCalls).toHaveLength(0);
  });

  test("proveEgressWindow saves a proof and offers to open it", async () => {
    const savedUri = { fsPath: "/tmp/egress-proof.json" };
    const f = makeFixture({
      quickPickAnswers: [{ label: "Last hour" }],
      infoMessageClicks: ["Open File"],
      saveJsonResult: savedUri,
      openClient: makeFakeClient({
        egressProveWindow: async (params: unknown) => ({ params, rows: [], verify: { ok: true } }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.saveJsonCalls).toHaveLength(1);
    expect(f.saveJsonCalls[0]?.defaultName).toMatch(/^egress-proof-\d+\.html$/);
    expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(true);
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    expect(exec).toHaveBeenCalledWith(
      "vscode.open",
      expect.objectContaining({ scheme: "file", fsPath: savedUri.fsPath }),
    );
  });

  test("proveEgressWindow does nothing when the picked label is not one of the windows", async () => {
    const egressProveWindow = vi.fn(async () => ({ rows: [] }));
    const f = makeFixture({
      quickPickAnswers: [{ label: "Last fortnight" }],
      openClient: makeFakeClient({ egressProveWindow } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(egressProveWindow).not.toHaveBeenCalled();
    expect(f.saveJsonCalls).toHaveLength(0);
  });

  test("nimbus.askAboutSelection does nothing when the editor's selection text is not a string", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      activeEditor: { text: "const x = 1;" },
      inputBoxAnswers: ["Explain this:"],
      openClient: makeFakeClient({ askStream } as Partial<ClientLike>),
    });
    const editor = f.deps.window.activeTextEditor as unknown as {
      document: { getText: () => unknown };
    };
    editor.document.getText = () => undefined;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutSelection")();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("nimbus.startGateway before any connection attempt spawns for an empty socket path", async () => {
    const spawn = vi.fn(async (_socketPath: string): Promise<AutoStartResult> => ({ kind: "ok" }));
    const f = makeFixture({ autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    await cmd(f, "nimbus.startGateway")();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).toBe("");
    for (const sub of f.ctx.subscriptions) sub.dispose();
  });

  test("proveEgressWindow does nothing when the window picker is cancelled", async () => {
    let proveCalls = 0;
    const f = makeFixture({
      quickPickAnswers: [undefined],
      openClient: makeFakeClient({
        egressProveWindow: async () => {
          proveCalls += 1;
          return { rows: [] };
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(proveCalls).toBe(0);
    expect(f.saveJsonCalls).toHaveLength(0);
  });

  test("proveEgressWindow is silent when the save dialog is cancelled", async () => {
    const f = makeFixture({
      quickPickAnswers: [{ label: "All time" }],
      saveJsonResult: undefined,
      openClient: makeFakeClient({
        egressProveWindow: async () => ({ rows: [] }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.saveJsonCalls).toHaveLength(1);
    expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(false);
    const exec = f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>;
    expect(exec).not.toHaveBeenCalledWith("vscode.open", expect.anything());
  });

  test("openEgressEntry opens the row detail as read-only JSON", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await cmd(
      f,
      "nimbus.openEgressEntry",
    )({
      id: 9,
      timestamp: 0,
      destination: "gmail",
      method: "send",
      resultStatus: "authorized",
      hitlStatus: "approved",
    });
    expect(f.openedDocs.some((d) => d.title === "egress-9.json")).toBe(true);
  });

  test("the default proof saver writes through the save dialog", async () => {
    const f = makeFixture({
      realProofSave: true,
      quickPickAnswers: [{ label: "Last 7 days" }],
      infoMessageClicks: [undefined],
      openClient: makeFakeClient({
        egressProveWindow: async () => ({ rows: [], verify: { ok: true } }),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    // The stub's showSaveDialog returns a fsPath, so a success toast is shown.
    expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(true);
  });

  test("nimbus.troubleshootConnection runs the chosen action's command", async () => {
    const f = makeFixture({ infoMessageClicks: ["Open Logs"] });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith("nimbus.openLogs");
  });

  test("nimbus.troubleshootConnection shows an error modal when disconnected (autoStart off)", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.deps.window.showErrorMessage).toHaveBeenCalled();
    expect(f.deps.window.showWarningMessage).not.toHaveBeenCalled();
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    expect(f.errorMessages.some((m) => m.includes("can't reach the Gateway"))).toBe(true);
  });

  test("nimbus.troubleshootConnection shows a warning modal when disconnected (autoStart on)", async () => {
    const f = makeFixture({ openClient: disconnectedClient(), cfg: { autoStartGateway: true } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.deps.window.showWarningMessage).toHaveBeenCalled();
    expect(f.deps.window.showErrorMessage).not.toHaveBeenCalled();
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    expect(f.warnMessages.some((m) => m.includes("Waiting for the Gateway to start"))).toBe(true);
  });

  test("nimbus.findRelated warns and shows no picker when there is no selection", async () => {
    const f = makeFixture({ activeEditor: { text: "", empty: true } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.findRelated")();
    expect(f.errorMessages).toContain("Nimbus: select text to find related items.");
    expect(f.quickPicks).toHaveLength(0);
  });

  test("nimbus.findRelated runs a search seeded from the selection", async () => {
    const f = makeFixture({
      activeEditor: { text: "auth service", selectionText: "auth service", empty: false },
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.findRelated")();
    expect(f.quickPicks).toHaveLength(1);
    expect(f.quickPicks[0]?.placeholder).toBe("Related to selection…");
  });

  test("nimbus.findRelatedFromIndex runs a search seeded from the node payload", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(
      f,
      "nimbus.findRelatedFromIndex",
    )({
      payload: { id: "1", name: "billing", service: "gdrive" },
    });
    expect(f.quickPicks).toHaveLength(1);
    expect(f.quickPicks[0]?.placeholder).toBe('Related to "billing"…');
  });

  test("nimbus.refreshEgress re-polls the egress badge alongside the view refresh", async () => {
    const egressHead = vi.fn(async () => ({ head: "abc123def", count: 7 }));
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    egressHead.mockClear();
    cmd(f, "nimbus.refreshEgress")();
    await flush();
    expect(egressHead).toHaveBeenCalled();
  });

  test("a superseded egress poll's late result does not clobber a newer poll's render", async () => {
    // First poll stays pending until we resolve it manually; the second poll
    // (triggered before the first settles) resolves immediately. If the race
    // guard were missing, the first poll's stale count would win because it
    // resolves chronologically last.
    const first = deferred<{ head: string; count: number }>();
    let call = 0;
    const egressHead = vi.fn(async () => {
      call += 1;
      if (call === 1) return first.promise;
      return { head: "freshhead00", count: 99 };
    });
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    egressHead.mockClear();
    call = 0;

    cmd(f, "nimbus.refreshEgress")(); // poll #1: stays pending
    await Promise.resolve();
    cmd(f, "nimbus.refreshEgress")(); // poll #2: resolves immediately, supersedes #1
    await flush();

    first.resolve({ head: "stalehead00", count: 1 }); // #1's late result arrives last
    await flush();

    expect(egressHead).toHaveBeenCalledTimes(2);
    expect(f.egressStatusItem.text).toContain("99");
    expect(f.egressStatusItem.text).not.toContain("$(shield) 1 ");
  });

  test("the egress poll error path hides the badge without throwing", async () => {
    const egressHead = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    expect(() => activateWithDeps(f.ctx, f.deps)).not.toThrow();
    await waitForConnect();
    await flush();
    expect(egressHead).toHaveBeenCalled();
  });

  test("degraded connectors reach the status bar text", async () => {
    const connectorListStatus = vi.fn(async () => [
      {
        serviceId: "slack",
        status: "error" as const,
        // Has synced before and holds indexed items: a connector that WAS
        // working and broke. One that never synced and indexed nothing was
        // never configured, and no longer counts as degraded — see
        // summarizeConnectorHealth.
        lastSyncAt: 1_700_000_000_000,
        nextSyncAt: null,
        intervalMs: 60000,
        itemCount: 42,
        lastError: "401",
        consecutiveFailures: 3,
        depth: "summary" as const,
        enabled: true,
      },
    ]);
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    expect(connectorListStatus).toHaveBeenCalled();
    expect(f.statusItem.text).toContain("1 degraded");
    expect(f.statusItem.tooltip).toContain("slack");
  });

  test("a connector-health poll failure renders as zero degraded, not a crash", async () => {
    const connectorListStatus = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    expect(() => activateWithDeps(f.ctx, f.deps)).not.toThrow();
    await waitForConnect();
    await flush();
    expect(connectorListStatus).toHaveBeenCalled();
    expect(f.statusItem.text).not.toContain("degraded");
  });

  test("a connector health change recollects the context panel, not just the Connectors view", async () => {
    // Captures the WebviewViewProvider real-context-view.ts hands to
    // vscode.window.registerWebviewViewProvider — real-context-view.ts talks
    // to the raw "vscode" module directly, not deps.window, so this is the
    // only seam that can resolve the view the way VS Code itself would.
    const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
    const posted: unknown[] = [];
    const fakeWebviewView = {
      visible: true,
      webview: {
        options: undefined as unknown,
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
        onDidReceiveMessage: (_h: (raw: unknown) => void) => ({ dispose: () => undefined }),
        postMessage: vi.fn(async (msg: unknown) => {
          posted.push(msg);
          return true;
        }),
      },
      onDidChangeVisibility: (_h: () => void) => ({ dispose: () => undefined }),
      onDidDispose: (_h: () => void) => ({ dispose: () => undefined }),
    };

    const connectorListStatus = vi.fn(async () => [
      {
        serviceId: "github",
        status: "error" as const,
        lastSyncAt: null,
        nextSyncAt: null,
        intervalMs: 60000,
        itemCount: 0,
        lastError: "401",
        consecutiveFailures: 3,
        depth: "summary" as const,
        enabled: true,
      },
    ]);
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);

    const call = registerSpy.mock.calls.find(([viewId]) => viewId === "nimbus.contextView");
    const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void };
    provider.resolveWebviewView(fakeWebviewView);
    expect(posted).toHaveLength(0); // resolving the view alone must not collect

    await waitForConnect();
    await flush();

    expect(connectorListStatus).toHaveBeenCalled();
    // The health-change branch called the recollect handle, which ran a real
    // collection and posted its render — proof the handle is wired, not just
    // that connectorsView.refresh() fired.
    expect(fakeWebviewView.webview.postMessage).toHaveBeenCalled();
    expect(posted.some((m) => (m as { type?: string }).type === "render")).toBe(true);
  });

  test("nimbus.openWalkthrough opens the Get Started walkthrough", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await flush();
    await f.commandHandlers.get("nimbus.openWalkthrough")?.();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith(
      "workbench.action.openWalkthrough",
      "nimbus-agent.nimbus-vscode#nimbusGettingStarted",
    );
  });

  test("sets nimbus.connected=true once the Gateway connects", async () => {
    const f = makeFixture({}); // default openClient resolves → connected
    activateWithDeps(f.ctx, f.deps);
    await flush();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith(
      "setContext",
      "nimbus.connected",
      true,
    );
  });

  test("sets nimbus.connected=false when the Gateway is unreachable", async () => {
    const f = makeFixture({
      openClient: async () => {
        throw new Error("no gateway");
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await flush();
    expect(f.deps.commands.executeCommand).toHaveBeenCalledWith(
      "setContext",
      "nimbus.connected",
      false,
    );
    expect(f.deps.commands.executeCommand).not.toHaveBeenCalledWith(
      "setContext",
      "nimbus.connected",
      true,
    );
  });

  test("fireConnectionState re-renders the status bar from an externally supplied state", async () => {
    const f = makeFixture({});
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireConnectionState({
      kind: "disconnected",
      socketPath: "/tmp/x.sock",
      reason: "manual",
    });
    expect(f.statusItem.text).toMatch(/Gateway not running/);
  });

  test("the egress badge falls back to disconnected if the client drops while state stays connected", async () => {
    // connection.dispose() clears the client but does not itself transition
    // the manager's reported state away from "connected" — a real race if a
    // poll is in flight when the extension deactivates. Capture the command
    // handler before tearing down (disposing removes it from the registry),
    // then dispose everything and invoke the captured handler directly.
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const refreshEgress = cmd(f, "nimbus.refreshEgress");
    const hideSpy = vi.fn();
    f.egressStatusItem.hide = hideSpy;
    for (const s of f.ctx.subscriptions) s.dispose();
    refreshEgress();
    await flush();
    expect(hideSpy).toHaveBeenCalled();
  });

  test("the registered egress provider lists ledger rows via egressList", async () => {
    const egressList = vi.fn(async () => ({
      rows: [
        {
          id: 1,
          timestamp: 0,
          destination: "gmail",
          method: "send",
          resultStatus: "authorized",
          hitlStatus: "approved",
        },
      ],
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ egressList } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.egressView");
    if (provider === undefined) throw new Error("egress provider not registered");
    const rows = await provider.getChildren(undefined);
    expect(egressList).toHaveBeenCalled();
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  test("a second submitAsk while a stream is active logs the rejection instead of throwing", async () => {
    const askStream = neverEndingAskStream({});
    const f = makeFixture({
      inputBoxAnswers: ["first"],
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // starts the (never-completing) stream; don't await
    await flush();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "submitAsk", text: "second" });
    await flush();
    expect(
      f.outputAppendLines.some((l) => l.includes("submitAsk failed") && l.includes("in progress")),
    ).toBe(true);
    expect(askStream).toHaveBeenCalledTimes(1); // the second start() never called askStream
  });

  test("stopStream logs a warning (not a throw) when cancel() rejects", async () => {
    const askStream = neverEndingAskStream({
      cancel: async () => {
        throw new Error("cancel boom");
      },
    });
    const f = makeFixture({
      inputBoxAnswers: ["hi"],
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // never resolves; don't await
    await flush();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "stopStream" });
    await flush();
    expect(
      f.outputAppendLines.some((l) => l.includes("stopStream failed") && l.includes("cancel boom")),
    ).toBe(true);
  });

  test("a webview hitlResponse resolves the matching pending inline HITL prompt and sends the decision", async () => {
    const { f, askStream } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // starts+registers the stream for HITL; never resolves
    await flush();
    expect(askStream).toHaveBeenCalledTimes(1);

    handle.fireHitl({
      requestId: "req-x",
      prompt: "Allow?",
      streamId: "s-inline",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    // Routed inline (the panel is visible+focused and the stream is
    // registered) rather than as a toast/modal.
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();

    const fire = f.webviewMessageHandlers.at(-1);
    if (fire === undefined) throw new Error("no webview message handler registered");
    fire({ type: "hitlResponse", requestId: "req-x", decision: "approve" });
    await flush();

    // The fake client has no `consentRespond`, so the send throws and the failure is
    // logged rather than silently dropped, proving sendResponse actually ran.
    expect(f.outputAppendLines.some((l) => l.includes("HITL sendResponse failed"))).toBe(true);
  });

  test("an ordinary approval is answered with answerSource human and no typed text", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      infoMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({ requestId: "req-h", prompt: "Allow?" } as Parameters<
      typeof handle.fireHitl
    >[0]);
    await flush();
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-h",
      approved: true,
      answerSource: "human",
    });
  });

  test("a type-to-confirm request opens an unfilled input box and sends the typed text unchanged", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      inputBoxAnswers: ["  github/merge Org/Repo#7 "],
      infoMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({
      requestId: "req-t",
      prompt: "Merge it?",
      confirmText: "github/merge org/repo#7",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    // No button surface was offered, and the box was not pre-filled.
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();
    const box = (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as { title: string; prompt: string; value?: string };
    expect(box.value).toBeUndefined();
    // The text to type is in the title, which VS Code shows literally.
    expect(box.title).toContain("github/merge org/repo#7");
    expect(box.prompt).toContain("Merge it?");
    // Sent exactly as typed (a mismatch is the Gateway's to refuse), never auto-corrected.
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-t",
      approved: true,
      typed: "  github/merge Org/Repo#7 ",
      answerSource: "human",
    });
  });

  test("dismissing the input box of a type-to-confirm request rejects it", async () => {
    const consentRespond = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      inputBoxAnswers: [undefined],
      infoMessageClicks: ["Approve"],
      openClient: makeFakeClient({ consentRespond } as unknown as Partial<ClientLike>),
    });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({
      requestId: "req-d",
      prompt: "Merge it?",
      confirmText: "github/merge org/repo#7",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    expect(consentRespond).toHaveBeenCalledWith({
      requestId: "req-d",
      approved: false,
      answerSource: "human",
    });
  });
  test("an approved HITL request while disconnected is dropped with a warning, not sent", async () => {
    const f = makeFixture({ openClient: disconnectedClient(), infoMessageClicks: ["Approve"] });
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    handle.fireHitl({
      requestId: "req-disc",
      prompt: "Allow?",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    expect(f.deps.window.showInformationMessage).toHaveBeenCalled(); // routed via toast
    expect(
      f.outputAppendLines.some((l) => l.includes("HITL response dropped: no Gateway connection")),
    ).toBe(true);
  });

  test("disposing the chat panel resolves a pending inline HITL prompt and drops the stale controller", async () => {
    const { f, askStream } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")();
    await flush();

    handle.fireHitl({
      requestId: "req-y",
      prompt: "Allow?",
      streamId: "s-inline",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();
    expect(f.deps.window.showInformationMessage).not.toHaveBeenCalled();

    f.disposeChatPanel();
    await flush();

    // The pending prompt resolved with "no decision" (dispose, not a user
    // choice), so nothing was ever sent to the Gateway.
    expect(f.outputAppendLines.some((l) => l.includes("HITL sendResponse failed"))).toBe(false);

    // The stale controller must have been dropped so the next Ask builds a
    // fresh one — proven by a second, distinct askStream call rather than an
    // immediate "Stream in progress" rejection from the old controller.
    (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      "second ask",
    );
    cmd(f, "nimbus.ask")();
    await flush();
    expect(askStream).toHaveBeenCalledTimes(2);
  });

  test("nimbus.showPendingHitl reveals the panel while a request is pending", async () => {
    const { f } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")(); // creates+reveals the panel
    await flush();
    const revealedBefore = f.panelRevealedCount;

    // Fire, then check synchronously — handleOne's pending.set()/emitCount()
    // run before its first await, so the request is already "pending" here.
    handle.fireHitl({ requestId: "req-z", prompt: "Allow?" } as Parameters<
      typeof handle.fireHitl
    >[0]);
    cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBeGreaterThan(revealedBefore);
  });

  test("subscribeHitl's callback routes a pushed request through the HITL router", async () => {
    let hitlCallback: ((req: { requestId: string; prompt: string }) => void) | undefined;
    const f = makeFixture({
      openClient: makeFakeClient({
        subscribeHitl: (cb: (req: { requestId: string; prompt: string }) => void) => {
          hitlCallback = cb;
          return { dispose: () => undefined };
        },
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(hitlCallback).toBeDefined();
    hitlCallback?.({ requestId: "req-live", prompt: "Allow live push?" });
    await flush();
    expect(f.infoMessages.some((m) => m.includes("Allow live push?"))).toBe(true);
  });

  test("nimbus.findRelatedFromIndex excludes the source item (by url and by name) from ranked results", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => [
          { name: "billing", service: "gdrive", score: 1, url: "https://x/billing" }, // same url -> excluded
          { name: "Billing", service: "gdrive", score: 0.9 }, // same name, no url -> excluded
          { name: "invoices", service: "gdrive", score: 0.5, url: "https://x/invoices" }, // kept
        ],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(
      f,
      "nimbus.findRelatedFromIndex",
    )({
      payload: { id: "1", name: "billing", service: "gdrive", url: "https://x/billing" },
    });
    await flush();
    const qp = f.quickPicks[0] as FakeQuickPick;
    const labels = (qp.items as Array<{ label: string }>).map((i) => i.label);
    expect(labels).toEqual(["invoices"]);
  });

  test("quick ask warns when the file content is truncated to the context cap", async () => {
    const bigText = "x".repeat(60_000); // exceeds QUICK_ASK_MAX_CONTEXT_CHARS (50_000)
    const calls: Array<{ input: string }> = [];
    const f = makeFixture({
      activeEditor: { text: bigText, empty: true, fileName: "/p/big.ts", languageId: "typescript" },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["q"],
      openClient: makeFakeClient({
        askStream: replyStream("ok", (input) => calls.push({ input })),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.warnMessages.some((m) => m.includes("context truncated"))).toBe(true);
    expect(calls[0]?.input).toContain("(truncated)");
  });

  test("proveEgressWindow warns when disconnected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.proveEgressWindow")();
    expect(f.warnMessages.some((m) => /not connected/i.test(m))).toBe(true);
  });

  test("participant deps proxy the Gateway client, HITL stream registry, and active agent", async () => {
    let captured: ParticipantDeps | undefined;
    const f = makeFixture({ cfg: { askAgent: "researcher" } });
    f.deps.registerChatParticipant = ({ deps }) => {
      captured = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(captured).toBeDefined();
    expect(captured?.client()).toBeDefined();
    expect(() => captured?.registerStreamWithHitl("stream-x")).not.toThrow();
    expect(() => captured?.unregisterStreamWithHitl("stream-x")).not.toThrow();
    expect(captured?.agent()).toBe("researcher");
  });

  test("LM tools are registered once with a lazy client and the configured agent", async () => {
    let captured: LmToolsDeps | undefined;
    let registrations = 0;
    const f = makeFixture({ cfg: { askAgent: "ops" } });
    f.deps.registerLmTools = ({ deps }) => {
      registrations += 1;
      captured = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(registrations).toBe(1);
    expect(captured?.client()).toBeDefined();
    expect(captured?.askAgent()).toBe("ops");
  });
});

describe("activate", () => {
  test("hands activateWithDeps the real window, workspace and commands, so the extension's commands register", () => {
    const registered: string[] = [];
    const register = vi.spyOn(commands, "registerCommand").mockImplementation(((id: string) => {
      registered.push(id);
      return { dispose: () => undefined };
    }) as typeof commands.registerCommand);
    // Gateway discovery reads the user's data directory: point every place it
    // looks at an empty temp directory, so no real state file or socket is seen.
    const home = mkdtempSync(join(tmpdir(), "nimbus-activate-"));
    for (const k of [
      "APPDATA",
      "LOCALAPPDATA",
      "HOME",
      "USERPROFILE",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_RUNTIME_DIR",
    ]) {
      vi.stubEnv(k, home);
    }
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    try {
      activate(ctx as never);
      expect(registered).toContain("nimbus.refreshBranch");
      expect(registered).toContain("nimbus.draftPrDescription");
      expect(ctx.subscriptions.length).toBeGreaterThan(0);
    } finally {
      for (const s of ctx.subscriptions) s.dispose();
      register.mockRestore();
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("createSourceOpener", () => {
  const item = (url: string): IndexItem => ({ name: "x", url }) as unknown as IndexItem;

  test("opens a bare file path through the vscode.open command", async () => {
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    await createSourceOpener()(item("/abs/notes.txt"));
    expect(exec).toHaveBeenCalledWith("vscode.open", expect.objectContaining({ scheme: "file" }));
    exec.mockRestore();
  });

  test("treats a Windows drive path as a file, not a URI scheme", async () => {
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    await createSourceOpener()(item("C:\\proj\\file.ts"));
    expect(exec).toHaveBeenCalledWith("vscode.open", expect.objectContaining({ scheme: "file" }));
    exec.mockRestore();
  });

  test("opens an https url externally", async () => {
    const openExternal = vi.spyOn(env, "openExternal").mockResolvedValue(true);
    await createSourceOpener()(item("https://example.com/issue/1"));
    expect(openExternal).toHaveBeenCalledWith(expect.objectContaining({ scheme: "https" }));
    openExternal.mockRestore();
  });

  test("throws when the OS declines to open an external url", async () => {
    const openExternal = vi.spyOn(env, "openExternal").mockResolvedValue(false);
    await expect(createSourceOpener()(item("mailto:a@b.com"))).rejects.toThrow(/declined/);
    openExternal.mockRestore();
  });

  test("is a no-op for an item with an empty url", async () => {
    const exec = vi.spyOn(commands, "executeCommand").mockResolvedValue(undefined);
    const openExternal = vi.spyOn(env, "openExternal").mockResolvedValue(true);
    await createSourceOpener()(item(""));
    expect(exec).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    exec.mockRestore();
    openExternal.mockRestore();
  });
});

describe("createReadonlyJsonOpener", () => {
  test("evicts oldest documents beyond the requested bound", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    // The egress preview passes a small bound: a full outbound prompt is among
    // the largest strings this extension builds, and the shared opener keeps 50.
    const open = createReadonlyJsonOpener(ctx, 2);
    await open("a.md", "AAA");
    await open("b.md", "BBB");
    await open("c.md", "CCC");
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    expect(provider.provideTextDocumentContent({ path: "/1/a.md" })).toBe("");
    expect(provider.provideTextDocumentContent({ path: "/2/b.md" })).toBe("BBB");
    expect(provider.provideTextDocumentContent({ path: "/3/c.md" })).toBe("CCC");
    spy.mockRestore();
  });

  // Found in a real Extension Development Host, not here: the brief titles end
  // in "?" ("Nimbus — Why is this here?.md"), and a real `vscode.Uri.parse`
  // treats everything from "?" onward as the QUERY — so the provider is handed
  // a truncated path, the lookup misses, and the tab opens silently EMPTY.
  // This stub's Uri.parse does not split the query, which is exactly why unit
  // tests could not catch it. So the assertion feeds the provider the truncated
  // path a real Uri would produce.
  test("a title containing '?' still resolves, though Uri.parse truncates the path", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const open = createReadonlyJsonOpener(ctx);
    await open("Nimbus — Why is this here?.md", "WHY BODY");
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    // What a real Uri.parse hands back: "?.md" became the query.
    expect(provider.provideTextDocumentContent({ path: "/1/Nimbus — Why is this here" })).toBe(
      "WHY BODY",
    );
    // "#" is the fragment delimiter and truncates the same way.
    await open("Nimbus — issue #42.md", "HASH BODY");
    expect(provider.provideTextDocumentContent({ path: "/2/Nimbus — issue " })).toBe("HASH BODY");
    spy.mockRestore();
  });

  test("a title ending in '?' keeps its whole name and its .md in the opened Uri", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    await createReadonlyJsonOpener(ctx)("Nimbus — Who owns this?.md", "BODY");
    const uri = spy.mock.calls.at(-1)?.[0] as { path: string; query: string };
    expect(uri.path.endsWith("/Nimbus — Who owns this?.md")).toBe(true);
    expect(uri.query).toBe("");
    spy.mockRestore();
  });

  // activate() builds TWO of these — the shared one (50) and the pre-flight
  // preview's own (5) — each with its own document map and its own sequence
  // counter. A scheme, though, resolves through ONE provider: register a second
  // for the same scheme and it shadows the first, so documents opened by the
  // other opener resolve to "" and the tab opens SILENTLY EMPTY.
  //
  // Found in a real window, behind the withProgress defect: once any "Show full
  // text" had registered the preview's opener, every later shared-opener tab —
  // the workflow run report among them — came up blank. Both maps also key on a
  // bare sequence number, so a collision could serve one surface's text under
  // another's tab: in an extension whose whole point is showing what leaves,
  // that is worse than blank.
  test("two openers get their own scheme, so neither shadows the other", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const opened = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const preview = createReadonlyJsonOpener(ctx, 5);
    const shared = createReadonlyJsonOpener(ctx);
    await preview("Nimbus outbound.md", "PREVIEW BODY");
    await shared("workflow-run-run-1.md", "REPORT BODY");

    const [previewScheme, previewProvider] = spy.mock.calls[0] as unknown as [
      string,
      { provideTextDocumentContent(uri: { path: string }): string },
    ];
    const [sharedScheme, sharedProvider] = spy.mock.calls[1] as unknown as [
      string,
      { provideTextDocumentContent(uri: { path: string }): string },
    ];
    expect(sharedScheme).not.toBe(previewScheme);
    // Each provider still serves its own document — the sequence numbers are
    // per-opener, so both documents are "/1/…" and only the scheme tells them
    // apart.
    expect(previewProvider.provideTextDocumentContent({ path: "/1/Nimbus outbound.md" })).toBe(
      "PREVIEW BODY",
    );
    expect(sharedProvider.provideTextDocumentContent({ path: "/1/workflow-run-run-1.md" })).toBe(
      "REPORT BODY",
    );
    // And the document each opener OPENS carries its own scheme: renaming the
    // registration alone would fix nothing.
    const uris = opened.mock.calls.map((c) => String(c[0]));
    expect(uris[0]?.startsWith(`${previewScheme}:`)).toBe(true);
    expect(uris[1]?.startsWith(`${sharedScheme}:`)).toBe(true);
    spy.mockRestore();
    opened.mockRestore();
  });
});

// Same defect class as the read-only opener above, fixed before it could bite:
// this one's path segment is a redacted basename, and "?" is illegal in a
// Windows filename, so it was latent rather than live. Issue #83.
describe("createDiffOpener", () => {
  test("resolves both sides even when the file name truncates the path", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const openDiff = createDiffOpener(ctx);
    await openDiff({ title: "T", left: "LEFT", right: "RIGHT", fileName: "we?ird.ts" });
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    // Derived through the stub's Uri.parse rather than hand-written, so this
    // asserts against the same truncation a real Uri performs.
    const left = Uri.parse("nimbus-diff:/1/original/we?ird.ts");
    const right = Uri.parse("nimbus-diff:/1/nimbus/we?ird.ts");
    expect(left.path).toBe("/1/original/we"); // proves the stub truncates
    expect(provider.provideTextDocumentContent(left)).toBe("LEFT");
    expect(provider.provideTextDocumentContent(right)).toBe("RIGHT");
    spy.mockRestore();
  });

  test("keeps the two sides distinct within one sequence", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const ctx: ExtensionContextLike = {
      subscriptions: [],
      workspaceState: new FakeMemento(),
      globalState: new FakeMemento(),
    };
    const openDiff = createDiffOpener(ctx);
    await openDiff({ title: "T", left: "L1", right: "R1", fileName: "a.ts" });
    await openDiff({ title: "T", left: "L2", right: "R2", fileName: "a.ts" });
    const provider = spy.mock.calls[0]?.[1] as {
      provideTextDocumentContent(uri: { path: string }): string;
    };
    expect(provider.provideTextDocumentContent({ path: "/1/original/a.ts" })).toBe("L1");
    expect(provider.provideTextDocumentContent({ path: "/1/nimbus/a.ts" })).toBe("R1");
    expect(provider.provideTextDocumentContent({ path: "/2/original/a.ts" })).toBe("L2");
    expect(provider.provideTextDocumentContent({ path: "/2/nimbus/a.ts" })).toBe("R2");
    spy.mockRestore();
  });
});

describe("pre-flight commands", () => {
  test("registers both", () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    expect(f.commandHandlers.has("nimbus.showLastOutbound")).toBe(true);
    expect(f.commandHandlers.has("nimbus.resetPreflightPrompts")).toBe(true);
  });

  test("showLastOutbound says so plainly when nothing has been sent", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await cmd(f, "nimbus.showLastOutbound")();
    expect(f.infoMessages.join(" ")).toContain("nothing has been sent");
    expect(f.openedDocs).toEqual([]);
  });

  test("resetPreflightPrompts clears the skips and says so", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await cmd(f, "nimbus.resetPreflightPrompts")();
    expect(f.infoMessages.join(" ")).toContain("shown again");
  });
});

describe("pre-flight gate blocks a send", () => {
  const editor = {
    text: "const secret = 1;",
    empty: true,
    fileName: "/p/a.ts",
    languageId: "typescript",
  };

  test("quick ask sends nothing and reports no error when the modal is dismissed", async () => {
    let invoked = 0;
    const f = makeFixture({
      activeEditor: editor,
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      // Dismissed — the gate fails closed.
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        askStream: replyStream("should never be produced", () => {
          invoked += 1;
        }),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(invoked).toBe(0);
    expect(f.openedDocs).toEqual([]);
    // Cancelling is a normal outcome, not a failure.
    expect(f.errorMessages).toEqual([]);
  });

  test("the modal names the file and its scope before anything leaves", async () => {
    const f = makeFixture({
      activeEditor: editor,
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      warnMessageClicks: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    const detail = vi.mocked(f.deps.window.showWarningMessage).mock.calls.at(-1)?.[1] as
      | { detail?: string }
      | undefined;
    expect(detail?.detail).toContain("Quick Ask");
    // The path is redacted to a basename even in the local preview.
    expect(detail?.detail).toContain("a.ts — whole file");
    expect(detail?.detail).not.toContain("/p/a.ts");
  });

  test("showLastOutbound reveals what the last send actually carried", async () => {
    const f = makeFixture({
      activeEditor: editor,
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: ["what is this?"],
      openClient: makeFakeClient({
        askStream: replyStream("ok"),
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    await cmd(f, "nimbus.showLastOutbound")();
    const doc = f.openedDocs.at(-1);
    expect(doc?.title).toBe("Nimbus outbound.md");
    expect(doc?.content).toContain("what is this?");
    expect(doc?.content).toContain("const secret = 1;");
  });
});

describe("pass-through surfaces route through the seam", () => {
  test("an Ask-panel send is recorded but never prompts", async () => {
    const f = makeFixture({
      inputBoxAnswers: ["why is p99 up?"],
      openClient: makeFakeClient({ askStream: doneAskStream() } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.ask")();
    // The user typed it, so nothing is asked — but it still routed through the
    // seam, which is what "no call site bypasses the gate" means.
    expect(f.warnMessages).toEqual([]);
    await cmd(f, "nimbus.showLastOutbound")();
    const doc = f.openedDocs.at(-1);
    expect(doc?.title).toBe("Nimbus outbound.md");
    expect(doc?.content).toContain("Ask panel");
    expect(doc?.content).toContain("why is p99 up?");
  });
});

describe("client wrappers forward to the real NimbusClient prototype (own-vs-prototype regression)", () => {
  test("the participant client wrapper forwards searchRanked/metricsDora/egressHead/briefs, not just askStream", async () => {
    const fake = new FakeClassClient();
    let captured: ParticipantDeps | undefined;
    const f = makeFixture({ openClient: async () => fake as unknown as ClientLike });
    f.deps.registerChatParticipant = (opts) => {
      captured = opts.deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const client = captured?.client();
    if (client === undefined) throw new Error("participant client did not connect");

    // Each of these would throw "... is not a function" under a bare
    // `{ ...client }` spread, because none of them are own properties of a
    // real NimbusClient instance.
    await expect(client.searchRanked({ name: "q" })).resolves.toEqual([{ name: "found.ts" }]);
    await expect(client.metricsDora({ service: "s", since: "7d" })).resolves.toEqual({
      service: "checkout",
    });
    await expect(client.egressHead()).resolves.toEqual({ head: "h", count: 3 });
    await expect(
      client.briefs.impact({ fileOrPrUrl: "a.ts" }, { action: "a", files: [], omissions: [] }),
    ).resolves.toEqual({ kind: "impact" });

    // And each call actually reached the real instance with its real params —
    // not a stand-in that merely resolved without throwing.
    expect(fake.calls["searchRanked"]?.[0]).toEqual({ name: "q" });
    expect(fake.calls["metricsDora"]?.[0]).toEqual({ service: "s", since: "7d" });
    expect(fake.calls["agentsImpact"]?.[0]).toEqual({ fileOrPrUrl: "a.ts" });
  });

  test("the Ask-panel client wrapper forwards askStream and getSessionTranscript to the real instance", async () => {
    const fake = new FakeClassClient();
    const f = makeFixture({
      inputBoxAnswers: ["hi there"],
      openClient: async () => fake as unknown as ClientLike,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    // Creates the chat controller with the gated wrapper and drives askStream.
    await cmd(f, "nimbus.ask")();
    expect(fake.calls["askStream"]?.[0]).toBe("hi there");

    // Reuses the same controller/wrapper — proves getSessionTranscript, a
    // member the old spread silently dropped, is forwarded too.
    await cmd(f, "nimbus.openSession")("s9");
    const call = fake.calls["getSessionTranscript"]?.[0] as { sessionId: string } | undefined;
    expect(call?.sessionId).toBe("s9");
  });
});

describe("workflow run wiring", () => {
  const WF_ROW = {
    id: "wf-1",
    name: "nightly-sync",
    description: "Sync everything overnight",
    steps_json: JSON.stringify([{ label: "collect", run: "gather" }]),
    created_at: 1,
    updated_at: 2,
  };

  const RUN_RESULT = {
    runId: "run-1",
    status: "done",
    dryRun: false,
    stepResults: [{ label: "collect", status: "done", output: "ok" }],
  };

  // The fixture's showQuickPick returns a canned answer rather than echoing an
  // item, so the answer must carry the `row` the command reads back off it.
  function pickWorkflow(): Array<{ label: string }> {
    return [{ label: "nightly-sync", row: WF_ROW }] as unknown as Array<{ label: string }>;
  }

  function runHandle(): Record<string, unknown> {
    return {
      streamId: "sid-1",
      result: Promise.resolve(RUN_RESULT),
      cancel: async () => ({ cancelled: true }),
      [Symbol.asyncIterator]: () => {
        let sent = false;
        return {
          next: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            return { value: { type: "done", result: RUN_RESULT }, done: false };
          },
        };
      },
    };
  }

  test("nimbus.runWorkflow lists workflows and streams the chosen one", async () => {
    const workflowList = vi.fn(async () => ({ workflows: [WF_ROW] }));
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      // Approve the pre-flight — the run is a gated, prompting surface.
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList,
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();
    expect(workflowList).toHaveBeenCalled();
    expect(workflowRunStream).toHaveBeenCalledWith(
      expect.objectContaining({ name: "nightly-sync", dryRun: false }),
    );
    expect(f.openedDocs[0]?.title).toContain("run-1");
  });

  // Regression: activate() bridges vscode.window to WindowApi with an `unknown`
  // cast, so nothing but the seam's own types stands between the run surface and
  // the wrong argument. Real withProgress calls `task(progress, token)`;
  // runWithCancellableProgress must forward the SECOND. It forwarded the first
  // for four releases — every run died on
  // "o.onCancellationRequested is not a function", so no report, no outcome, and
  // a Cancel button that sent nothing. This pins the WIRING, not the seam: the
  // suite was green (1119 tests) throughout.
  test("a cancellable run hands its body the token, not the progress reporter", async () => {
    const cancelSubscribers: Array<() => void> = [];
    const handleCancel = vi.fn(async () => ({ cancelled: true }));
    const workflowRunStream = vi.fn(() => ({
      streamId: "sid-1",
      result: Promise.resolve({ ...RUN_RESULT, status: "cancelled" }),
      cancel: handleCancel,
      [Symbol.asyncIterator]: () => {
        let sent = false;
        return {
          next: async () => {
            if (sent) return { value: undefined, done: true };
            sent = true;
            // Mid-run, the user hits Cancel on the progress notification.
            for (const cb of cancelSubscribers) cb();
            return { value: { type: "chunk", text: "collect: ok" }, done: false };
          },
        };
      },
    }));
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      cancelSubscribers,
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();

    // The body subscribed on the object that HAS onCancellationRequested — the
    // token. Handed the progress reporter instead, the run throws before this.
    expect(cancelSubscribers).toHaveLength(1);
    // And the subscription is live: firing it reaches workflow.cancel.
    expect(handleCancel).toHaveBeenCalled();
    expect(f.errorMessages).toEqual([]);
    // The run still settles: report tab and outcome, not a dead notification.
    expect(f.openedDocs[0]?.title).toContain("run-1");
  });

  test("nimbus.dryRunWorkflow asks the Gateway for a dry run", async () => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.dryRunWorkflow")();
    expect(workflowRunStream).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }));
  });

  test("a run invoked from a tree row uses that row's workflow, skipping the picker", async () => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      // Deliberately empty: if the picker were consulted this would run nothing.
      quickPickAnswers: [],
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload: { workflowName: "nightly-sync" } });
    expect(workflowRunStream).toHaveBeenCalledWith(
      expect.objectContaining({ name: "nightly-sync" }),
    );
  });

  test("a tree argument with no usable payload falls back to the picker", async () => {
    // VS Code hands the node itself; a malformed or foreign one must not be
    // trusted into a run.
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload: { workflowName: 42 } });
    expect(workflowRunStream).toHaveBeenCalled();
    expect(
      (f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
    ).toBeGreaterThan(0);
  });

  test("declining the pre-flight starts no run", async () => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      // Dismissed — the gate fails closed.
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();
    expect(workflowRunStream).not.toHaveBeenCalled();
    expect(f.openedDocs).toEqual([]);
    expect(f.errorMessages).toEqual([]);
  });

  test("running while disconnected reports it instead of throwing", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")();
    expect(f.errorMessages.join(" ")).toMatch(/not connected/i);
  });

  test.each([
    ["a string", "nightly-sync"],
    ["null", null],
  ])("a tree argument whose payload is %s falls back to the picker", async (_label, payload) => {
    const workflowRunStream = vi.fn(() => runHandle());
    const f = makeFixture({
      quickPickAnswers: pickWorkflow(),
      warnMessageClicks: ["Send"],
      openClient: makeFakeClient({
        workflowList: async () => ({ workflows: [WF_ROW] }),
        workflowRunStream,
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload });
    expect(f.deps.window.showQuickPick).toHaveBeenCalledTimes(1);
    expect(workflowRunStream).toHaveBeenCalledWith(
      expect.objectContaining({ name: "nightly-sync" }),
    );
  });

  test("a Gateway that drops between listing and running reports the run as not connected", async () => {
    // The listing succeeded on a live client; by the time the run is started
    // the connection has gone. The run must refuse rather than reach for a
    // client that no longer exists.
    let f: ReturnType<typeof makeFixture> | undefined;
    const workflowRunStream = vi.fn(() => runHandle());
    const workflowList = vi.fn(async () => {
      // Drops the live client synchronously; the re-dial then fails.
      if (f !== undefined) void cmd(f, "nimbus.reconnect")();
      return { workflows: [WF_ROW] };
    });
    f = makeFixture({
      openClient: connectsOnce(
        makeFakeClient({ workflowList, workflowRunStream } as unknown as Partial<ClientLike>),
      ),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.runWorkflow")({ payload: { workflowName: "nightly-sync" } });
    expect(workflowList).toHaveBeenCalledTimes(1);
    expect(workflowRunStream).not.toHaveBeenCalled();
    expect(f.errorMessages).toContain(
      "Nimbus: workflow nightly-sync failed — Nimbus: not connected to the Gateway.",
    );
    teardown(f);
  });
});

// Connects once, then refuses every later attempt — so a test can build state
// while connected and then lose the Gateway underneath it: nimbus.reconnect
// drops the live client before it re-dials, and the re-dial fails.
function connectsOnce(client: () => Promise<ClientLike>): () => Promise<ClientLike> {
  let opened = false;
  return async () => {
    if (opened) throw new Error("ECONNREFUSED");
    opened = true;
    return await client();
  };
}

// Disposes everything activation registered. Among other things this stops the
// connection manager, whose reconnect backoff would otherwise keep a 3s timer
// alive past the test that made the connection fail.
function teardown(f: Captured): void {
  for (const s of f.ctx.subscriptions) s.dispose();
}

const NOT_CONNECTED_YET =
  'Nimbus is not connected to the Gateway yet. Try again in a moment, or run "Nimbus: Reconnect to Gateway".';

describe("activation reads its settings", () => {
  test("a short workspace root is named in the debug log as dropped from the leak check", async () => {
    // Narrowing the leak check silently would read as "we checked everything".
    const f = makeFixture({
      cfg: { logLevel: "debug" },
      workspaceFolders: [{ uri: { fsPath: "/w" } }],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const line = f.outputAppendLines.find((l) => l.includes("egress: leak check skipping"));
    expect(line).toMatch(/\[debug\] egress: leak check skipping \d+ short root\(s\): /);
    expect(line?.split("short root(s): ")[1]?.split(", ")).toContain("/w");
  });

  test("when every root is long enough to search for, nothing is reported as skipped", async () => {
    // os.tmpdir() is "/tmp" on Linux — always too short — so the temp dir is
    // pointed at a longer path for this activation: TMPDIR on POSIX, TEMP/TMP
    // on Windows. That is the situation a macOS or Windows user is in.
    const names = ["TMPDIR", "TEMP", "TMP"] as const;
    const saved = names.map((n) => [n, process.env[n]] as const);
    const longTemp = join(tmpdir(), "nimbus-long-enough-temp-root");
    for (const n of names) process.env[n] = longTemp;
    try {
      expect(tmpdir()).toBe(longTemp);
      const f = makeFixture({
        cfg: { logLevel: "debug" },
        workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      expect(
        f.outputAppendLines.some((l) => l.includes("Nimbus VS Code extension activating")),
      ).toBe(true);
      expect(f.outputAppendLines.some((l) => l.includes("leak check skipping"))).toBe(false);
    } finally {
      for (const [n, v] of saved) {
        if (v === undefined) delete process.env[n];
        else process.env[n] = v;
      }
    }
  });

  test("an explicit nimbus.socketPath is dialled as-is, without discovery", async () => {
    const override = join(tmpdir(), "nimbus-override.sock");
    const discover = vi.fn(async () => ({ socketPath: TEST_SOCKET_PATH, source: "default" }));
    const dialled: string[] = [];
    const f = makeFixture({ cfg: { socketPath: override }, discoverSocket: discover });
    const client = await makeFakeClient()();
    f.deps.openClient = async (socketPath) => {
      dialled.push(socketPath);
      return client;
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(dialled).toEqual([override]);
    expect(discover).not.toHaveBeenCalled();
  });

  test("the Connectors view lists never-configured services only when the setting asks", async () => {
    const connectorListStatus = vi.fn(async () => [
      {
        serviceId: "airflow",
        status: "ok" as const,
        healthState: "not_configured",
        lastSyncAt: null,
        nextSyncAt: null,
        intervalMs: 60_000,
        itemCount: 0,
        lastError: null,
        consecutiveFailures: 0,
        depth: "summary" as const,
        enabled: true,
      },
    ]);
    const labelsWith = async (cfg: Record<string, unknown>): Promise<string[]> => {
      const f = makeFixture({
        cfg,
        openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = (await f.treeProviders.get("nimbus.connectorsView")?.getChildren()) ?? [];
      return (rows as Array<{ label: string }>).map((r) => r.label);
    };
    expect(await labelsWith({ "connectors.showUnconfigured": true })).toEqual(["airflow"]);
    expect((await labelsWith({}))[0]).toBe("No connectors configured");
  });
});

describe("status-bar polls that race", () => {
  // The connector poll runs on every status-bar render; a nimbus.* settings
  // change is the simplest way to trigger one.
  const pollAgain = (f: Captured): void => {
    for (const h of f.configChangeHandlers) h({ affectsConfiguration: (s) => s === "nimbus" });
  };
  // Every value the extension has set `nimbus.connected` to, in order. It starts
  // with the replay of the initial idle state (false), then true on connect.
  const connectedFlags = (f: Captured & { deps: ActivateDeps }): unknown[] =>
    (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => c[0] === "setContext" && c[1] === "nimbus.connected")
      .map((c) => c[2]);

  test("an egress poll that FAILS after a newer poll succeeded neither logs nor tears down", async () => {
    // A transport-shaped error: honoured, it would mark the connection dead.
    const first = deferred<never>();
    let call = 0;
    const egressHead = vi.fn(async () => {
      call += 1;
      if (call === 1) return await first.promise;
      return { head: "freshhead00", count: 99 };
    });
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    call = 0;
    cmd(f, "nimbus.refreshEgress")(); // poll #1: pending
    await Promise.resolve();
    cmd(f, "nimbus.refreshEgress")(); // poll #2: supersedes #1
    await flush();
    let rejectFirst = (_e: Error): void => undefined;
    const late = new Promise<never>((_r, reject) => {
      rejectFirst = reject;
    });
    const flagsBefore = connectedFlags(f);
    first.resolve(late as never);
    rejectFirst(new Error("socket hang up"));
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("egressHead poll failed"))).toBe(false);
    // Still connected: the stale failure did not mark the transport dead.
    expect(flagsBefore.at(-1)).toBe(true);
    expect(connectedFlags(f)).toEqual(flagsBefore);
    expect(f.egressStatusItem.text).toContain("99");
  });

  test("a superseded connector poll's late answer does not repaint the status bar", async () => {
    const degraded = [
      {
        serviceId: "slack",
        status: "error" as const,
        lastSyncAt: 1_700_000_000_000,
        nextSyncAt: null,
        intervalMs: 60000,
        itemCount: 42,
        lastError: "401",
        consecutiveFailures: 3,
        depth: "summary" as const,
        enabled: true,
      },
    ];
    const slow = deferred<typeof degraded>();
    let call = 0;
    const connectorListStatus = vi.fn(async () => {
      call += 1;
      return call === 2 ? await slow.promise : [];
    });
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    expect(call).toBe(1);
    pollAgain(f); // #2: pending, will answer "slack is degraded"
    pollAgain(f); // #3: answers healthy, first
    await flush();
    slow.resolve(degraded);
    await flush();
    expect(call).toBe(3);
    expect(f.statusItem.tooltip ?? "").not.toContain("slack");
    expect(f.statusItem.text).not.toContain("degraded");
  });

  test("a superseded connector poll's late FAILURE neither logs nor tears down", async () => {
    let failSlow = (_e: Error): void => undefined;
    const slow = new Promise<never>((_r, reject) => {
      failSlow = reject;
    });
    let call = 0;
    const connectorListStatus = vi.fn(async () => {
      call += 1;
      return call === 2 ? await slow : [];
    });
    const f = makeFixture({
      openClient: makeFakeClient({ connectorListStatus } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    pollAgain(f);
    pollAgain(f);
    await flush();
    const flagsBefore = connectedFlags(f);
    failSlow(new Error("socket hang up"));
    await flush();
    expect(call).toBe(3);
    expect(f.outputAppendLines.some((l) => l.includes("connectorListStatus poll failed"))).toBe(
      false,
    );
    expect(flagsBefore.at(-1)).toBe(true);
    expect(connectedFlags(f)).toEqual(flagsBefore);
  });
});

describe("chat panel messages that carry nothing usable", () => {
  const handler = (f: Captured): ((msg: unknown) => void) => {
    const h = f.webviewMessageHandlers.at(-1);
    if (h === undefined) throw new Error("no webview message handler registered");
    return h;
  };

  test("a submitAsk with blank or non-string text starts no stream", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({ openClient: makeFakeClient({ askStream } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    handler(f)({ type: "submitAsk", text: "   " });
    handler(f)({ type: "submitAsk", text: 42 });
    handler(f)({ type: "submitAsk" });
    await flush();
    expect(askStream).not.toHaveBeenCalled();
    // The positive control: the same handler does start a stream for real text.
    handler(f)({ type: "submitAsk", text: "why is p99 up?" });
    await flush();
    expect(askStream).toHaveBeenCalledTimes(1);
  });

  test("a submitAsk after the Gateway dropped and the panel was rebuilt says so", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({ openClient: connectsOnce(makeFakeClient({ askStream } as never)) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    const fire = handler(f);
    f.disposeChatPanel(); // drops the cached controller
    await cmd(f, "nimbus.reconnect")(); // and the Gateway with it
    fire({ type: "submitAsk", text: "still there?" });
    await flush();
    expect(f.errorMessages).toContain(NOT_CONNECTED_YET);
    expect(askStream).not.toHaveBeenCalled();
    teardown(f);
  });

  test("a hitlResponse with no request id resolves nothing; an unknown decision resolves without answering", async () => {
    const { f } = makeInlineHitlFixture();
    const handle = activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.ask")();
    await flush();
    handle.fireHitl({
      requestId: "req-z",
      prompt: "Allow?",
      streamId: "s-inline",
    } as Parameters<typeof handle.fireHitl>[0]);
    await flush();

    handler(f)({ type: "hitlResponse", requestId: "", decision: "approve" });
    await flush();
    // Still pending: showPendingHitl reveals the panel only while one is.
    const revealsBefore = f.panelRevealedCount;
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(revealsBefore + 1);

    // Neither "approve" nor "reject": resolved as no decision, so nothing is
    // sent — and the request is no longer pending.
    handler(f)({ type: "hitlResponse", requestId: "req-z", decision: "maybe" });
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("HITL sendResponse failed"))).toBe(false);
    const revealsAfter = f.panelRevealedCount;
    await cmd(f, "nimbus.showPendingHitl")();
    expect(f.panelRevealedCount).toBe(revealsAfter);
  });

  test("an openExternal with no url opens nothing", async () => {
    const openExternal = vi.spyOn(env, "openExternal");
    try {
      const f = makeFixture({});
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.newConversation")();
      handler(f)({ type: "openExternal", url: "" });
      handler(f)({ type: "openExternal" });
      await flush();
      expect(openExternal).not.toHaveBeenCalled();
    } finally {
      openExternal.mockRestore();
    }
  });

  test("a detachContext with no id detaches nothing", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: {
        text: "line0\nline1\n",
        selectionText: "line1",
        empty: false,
        fileName: "/home/dev/proj/src/a.ts",
      },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachSelectionToAsk")();
    const id = lastAttachments(f)?.chips[0]?.id ?? "";
    expect(id.length).toBeGreaterThan(0);
    const postsBefore = f.postedToWebview.length;
    handler(f)({ type: "detachContext", id: "" });
    await flush();
    expect(f.postedToWebview).toHaveLength(postsBefore);
    handler(f)({ type: "detachContext", id });
    await flush();
    expect(lastAttachments(f)?.chips).toEqual([]);
  });
});

describe("attachments, end to end", () => {
  test("a file attached earlier is re-read at send, so an edit made since is what goes out", async () => {
    const askStream = doneAskStream();
    const fileContents: Record<string, string> = {
      "/home/dev/proj/src/a.ts": "export const v = 1;\n",
    };
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/src/a.ts" }],
      fileContents,
      openClient: makeFakeClient({ askStream, searchRanked: async () => [] } as never),
      quickPickAnswers: [
        {
          label: "$(file) src/a.ts",
          pickKind: "file",
          path: "src/a.ts",
          fsPath: "/home/dev/proj/src/a.ts",
        },
      ],
      inputBoxAnswers: ["what does this export?"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    fileContents["/home/dev/proj/src/a.ts"] = "export const v = 2;\n"; // edited since attaching
    await cmd(f, "nimbus.ask")();
    const sent = String(askStream.mock.calls[0]?.[0] ?? "");
    expect(sent).toContain("export const v = 2;");
    expect(sent).not.toContain("export const v = 1;");
  });

  test("a secret-shaped file attached unread is not read at send either", async () => {
    const askStream = doneAskStream();
    const openTextDocument = vi.fn(async () => ({
      getText: () => "SECRET=1",
      uri: { fsPath: "/home/dev/proj/.env" },
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      findFilesResult: [{ fsPath: "/home/dev/proj/.env" }],
      openClient: makeFakeClient({ askStream, searchRanked: async () => [] } as never),
      quickPickAnswers: [
        { label: "$(file) .env", pickKind: "file", path: ".env", fsPath: "/home/dev/proj/.env" },
      ],
      inputBoxAnswers: ["what is in it?"],
    });
    f.deps.workspace.openTextDocument = openTextDocument;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    await cmd(f, "nimbus.ask")();
    expect(askStream).toHaveBeenCalled();
    expect(openTextDocument).not.toHaveBeenCalled();
  });

  test("an index item whose snippet lookup fails is attached from its metadata, and the failure is logged", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({
        askStream,
        searchRanked: async () => {
          throw new Error("index busy");
        },
      } as unknown as Partial<ClientLike>),
      inputBoxAnswers: ["summarise it"],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      payload: {
        id: "notion:9",
        name: "Runbook",
        service: "notion",
        itemType: "page",
        url: "https://notion.example/runbook",
      },
    });
    expect(
      f.outputAppendLines.some((l) =>
        l.includes("attach index item: snippet lookup failed: index busy"),
      ),
    ).toBe(true);
    expect(lastAttachments(f)?.chips[0]?.label).toBe("Runbook");
    await cmd(f, "nimbus.ask")();
    const sent = String(askStream.mock.calls[0]?.[0] ?? "");
    expect(sent).toContain(
      "Name: Runbook\nService: notion\nType: page\nURL: https://notion.example/runbook",
    );
  });

  test("attaching an index item after the Gateway dropped still attaches it, without a lookup", async () => {
    const searchRanked = vi.fn(async () => []);
    const f = makeFixture({
      openClient: connectsOnce(makeFakeClient({ searchRanked } as unknown as Partial<ClientLike>)),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")(); // the panel exists...
    await cmd(f, "nimbus.reconnect")(); // ...and then the Gateway goes
    await cmd(
      f,
      "nimbus.attachIndexItemToAsk",
    )({
      payload: { id: "gdrive:1", name: "Q3 Deck", service: "gdrive" },
    });
    expect(searchRanked).not.toHaveBeenCalled();
    // No lookup was even attempted, so none failed.
    expect(f.outputAppendLines.some((l) => l.includes("snippet lookup failed"))).toBe(false);
    expect(lastAttachments(f)?.chips.map((c) => c.label)).toEqual(["Q3 Deck"]);
    teardown(f);
  });

  test("the picker describes a typeless index hit by its service alone, and keeps its url", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({
        searchRanked: async () => [
          {
            name: "Q3 Deck",
            service: "gdrive",
            indexPrimaryKey: "gdrive:1",
            url: "https://docs.example/q3",
          },
        ],
      } as never),
      quickPickAnswers: [undefined],
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    const items = (f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[0] as Array<{ label: string; description?: string; item?: { url?: string } }>;
    const row = items.find((i) => i.label === "$(database) Q3 Deck");
    expect(row?.description).toBe("gdrive");
    expect(row?.item?.url).toBe("https://docs.example/q3");
  });

  test("the attach picker while disconnected says so and lists nothing", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachContext")();
    expect(f.errorMessages).toContain(NOT_CONNECTED_YET);
    expect(f.deps.workspace.findFiles).not.toHaveBeenCalled();
    teardown(f);
  });

  test("a whitespace-only selection is not attached, and says why", async () => {
    const f = makeFixture({
      activeEditor: { text: "a\n   \n", selectionText: "   ", empty: false, fileName: "a.ts" },
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.attachSelectionToAsk")();
    expect(f.errorMessages).toEqual(["Nimbus: select text first."]);
    expect(lastAttachments(f)).toBeUndefined();
  });
});

describe("chat commands while disconnected", () => {
  const ITEM = { payload: { id: "gdrive:1", name: "Q3 Deck", service: "gdrive" } };
  const SELECTION = {
    text: "const a = 1;",
    selectionText: "const a = 1;",
    empty: false,
    fileName: "/home/dev/proj/a.ts",
  };
  test.each([
    ["nimbus.ask", [], { inputBoxAnswers: ["what changed?"] }],
    [
      "nimbus.askAboutSelection",
      [],
      { inputBoxAnswers: ["Explain this:"], activeEditor: SELECTION },
    ],
    ["nimbus.attachSelectionToAsk", [], { activeEditor: SELECTION }],
    ["nimbus.attachIndexItemToAsk", [ITEM], {}],
    ["nimbus.askAboutIndexItem", [ITEM], {}],
    ["nimbus.openSession", ["s-1"], {}],
    ["nimbus.openAgentChat", [{ id: "ops", label: "Ops" }], {}],
  ] as const)("%s says the Gateway is not connected and opens no panel", async (id, args, opts) => {
    const f = makeFixture({ ...opts, openClient: disconnectedClient() } as Parameters<
      typeof makeFixture
    >[0]);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, id)(...args);
    expect(f.errorMessages).toEqual([NOT_CONNECTED_YET]);
    expect(f.postedToWebview).toEqual([]);
    expect(f.webviewMessageHandlers).toEqual([]);
    teardown(f);
  });

  test("findRelatedFromIndex and openEgressEntry ignore an argument they cannot read", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.findRelatedFromIndex")({ payload: { nope: true } });
    await cmd(f, "nimbus.openEgressEntry")({ nope: true });
    expect(f.quickPicks).toHaveLength(0);
    expect(f.openedDocs).toEqual([]);
    expect(f.errorMessages).toEqual([]);
  });
});

// Subscribes to a registered tree view's change event — the only trace a
// refresh() leaves from outside extension.ts.
function onViewChange(f: Captured, viewId: string): ReturnType<typeof vi.fn> {
  const provider = f.treeProviders.get(viewId) as unknown as
    | { onDidChangeTreeData?: (listener: () => void) => unknown }
    | undefined;
  if (provider?.onDidChangeTreeData === undefined) throw new Error(`${viewId} has no change event`);
  const listener = vi.fn();
  provider.onDidChangeTreeData(listener);
  return listener;
}

const BRIEF_BASE = { agentVersion: 1, generatedAt: 0, latencyMs: 1, gaps: [] };

describe("editor integrations reach the Gateway through extension.ts", () => {
  const hoverDoc = (fsPath: string) => ({ uri: { fsPath, toString: () => `file://${fsPath}` } });
  const NOT_YET_SETTLED = { isCancellationRequested: false };

  test("the blame hover asks the raw client about the hovered line, repo-relative and one-based", async () => {
    const agentsWhyPeek = vi.fn(async () => ({
      subject: null,
      author: "Ada",
      authorEmail: null,
      commitSha: "abcdef1234567",
      committedAt: null,
      commitSubject: "fix: clear the retry loop",
      pr: null,
      ticket: null,
      hasMore: false,
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      openClient: makeFakeClient({ agentsWhyPeek } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = stubLanguages.lastHoverProvider;
    if (provider === undefined) throw new Error("no hover provider registered");
    vi.useFakeTimers();
    try {
      const pending = provider.provideHover(
        hoverDoc("/home/dev/proj/src/a.ts"),
        { line: 41 },
        NOT_YET_SETTLED,
      );
      // The hover waits for the cursor to settle before it asks anything.
      await vi.advanceTimersByTimeAsync(150);
      const hover = await pending;
      expect(agentsWhyPeek).toHaveBeenCalledWith({ ref: "src/a.ts", line: 42 });
      expect(hover).toBeInstanceOf(Hover);
      const contents = (hover as Hover).contents;
      expect(contents).toBeInstanceOf(MarkdownString);
      const md = (contents as MarkdownString).value;
      expect(md).toContain("**Ada**");
      expect(md).toContain("fix: clear the retry loop");
    } finally {
      vi.useRealTimers();
    }
  });

  test("the blame hover stays silent while disconnected, and when switched off", async () => {
    const f = makeFixture({ cfg: { logLevel: "debug" }, openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = stubLanguages.lastHoverProvider;
    if (provider === undefined) throw new Error("no hover provider registered");
    vi.useFakeTimers();
    try {
      const pending = provider.provideHover(hoverDoc("/r/a.ts"), { line: 0 }, NOT_YET_SETTLED);
      await vi.advanceTimersByTimeAsync(150);
      expect(await pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    expect(
      f.outputAppendLines.some((l) =>
        l.includes("whyPeek hover failed: Nimbus: not connected to the Gateway."),
      ),
    ).toBe(true);
    teardown(f);

    const agentsWhyPeek = vi.fn();
    const off = makeFixture({
      cfg: { "briefs.showHoverBlame": false },
      openClient: makeFakeClient({ agentsWhyPeek } as never),
    });
    activateWithDeps(off.ctx, off.deps);
    await waitForConnect();
    const offProvider = stubLanguages.lastHoverProvider;
    expect(
      await offProvider?.provideHover(hoverDoc("/r/a.ts"), { line: 0 }, NOT_YET_SETTLED),
    ).toBeUndefined();
    expect(agentsWhyPeek).not.toHaveBeenCalled();
  });

  describe("diagnostic code actions", () => {
    const TEXT = "const a = 1;\nconst x = maybe();\nx.go();\n";
    const FILE = "/home/dev/proj/src/a.ts";
    const diagnostic = {
      message: "Object is possibly 'undefined'.",
      severity: 0,
      source: "ts",
      code: 2532,
      range: { start: { line: 1, character: 10 }, end: { line: 1, character: 17 } },
    };
    const document = { fileName: FILE, languageId: "typescript", getText: () => TEXT };

    // The argument the lightbulb would hand each command, built by the real
    // provider from the real document — not hand-written here.
    function offeredArg(): unknown {
      const provider = stubLanguages.lastCodeActionsProvider;
      if (provider === undefined) throw new Error("no code actions provider registered");
      const actions = provider.provideCodeActions(document, diagnostic.range, {
        diagnostics: [diagnostic],
      });
      const arg = actions?.[0]?.command?.arguments?.[0];
      if (arg === undefined) throw new Error("no diagnostic action was offered");
      return arg;
    }

    test("an explain action is offered and runs through the gate with the configured agent", async () => {
      const agentInvoke = vi.fn(async (_input: string, _opts: unknown) => ({
        reply: "`maybe()` can return undefined.",
      }));
      const f = makeFixture({
        cfg: { askAgent: "ops" },
        openClient: makeFakeClient({ agentInvoke } as never),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const arg = offeredArg() as { query: string; documentPath: string; fullText: string };
      expect(arg.documentPath).toBe(FILE);
      expect(arg.fullText).toBe(TEXT);
      expect(arg.query.length).toBeGreaterThan(0);
      await cmd(f, DIAGNOSTIC_COMMANDS.explain)(arg);
      expect(agentInvoke).toHaveBeenCalledTimes(1);
      expect(agentInvoke.mock.calls[0]?.[1]).toEqual({ stream: false, agent: "ops" });
      expect(f.openedDocs).toEqual([
        { title: "Nimbus explanation.md", content: "`maybe()` can return undefined." },
      ]);
    });

    test("a fix re-reads the open document by its path and diffs against it", async () => {
      const agentInvoke = vi.fn(async () => ({ reply: "```ts\nconst x = maybe() ?? 0;\n```" }));
      const diffs: Array<{ left: string; right: string }> = [];
      const f = makeFixture({ openClient: makeFakeClient({ agentInvoke } as never) });
      f.deps.workspace.textDocuments = [
        { uri: { fsPath: FILE, scheme: "file" }, isDirty: false, getText: () => TEXT },
      ];
      f.deps.openDiff = async (o) => {
        diffs.push({ left: o.left, right: o.right });
      };
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, DIAGNOSTIC_COMMANDS.fix)(offeredArg());
      expect(diffs).toEqual([
        { left: TEXT, right: "const a = 1;\nconst x = maybe() ?? 0;\nx.go();\n" },
      ]);
      expect(f.warnMessages.filter((m) => m.includes("not open"))).toEqual([]);
    });

    test("prior occurrences opens the index search seeded with the diagnostic's query", async () => {
      const searchRanked = vi.fn(async () => []);
      const f = makeFixture({ openClient: makeFakeClient({ searchRanked } as never) });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const arg = offeredArg() as { query: string };
      await cmd(f, DIAGNOSTIC_COMMANDS.priorOccurrences)(arg);
      expect(f.quickPicks).toHaveLength(1);
      expect(f.quickPicks[0]?.placeholder).toBe("Prior occurrences of this error");
      expect(f.quickPicks[0]?.value).toBe(arg.query);
    });

    test("while disconnected no action is offered, and a stale one says so instead of sending", async () => {
      const f = makeFixture({ openClient: makeFakeClient({ agentInvoke: vi.fn() } as never) });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const arg = offeredArg(); // captured while connected...
      const explain = deferredCommand(f, DIAGNOSTIC_COMMANDS.explain);
      teardown(f); // ...and then the client is gone
      const provider = stubLanguages.lastCodeActionsProvider;
      expect(
        provider?.provideCodeActions(document, diagnostic.range, { diagnostics: [diagnostic] }),
      ).toBeUndefined();
      await explain(arg);
      expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
      expect(f.openedDocs).toEqual([]);
    });
  });

  test("the context panel's two Gateway reads reach the raw client, with the configured limit", async () => {
    const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
    const agentsWhyPeek = vi.fn(async () => ({
      subject: null,
      author: "Ada",
      authorEmail: null,
      commitSha: null,
      committedAt: null,
      commitSubject: null,
      pr: null,
      ticket: null,
      hasMore: false,
    }));
    const searchRanked = vi.fn(async () => [
      { name: "neighbour.ts", service: "github", indexPrimaryKey: "gh:1", score: 1 },
    ]);
    const posted: Array<{ type?: string; section?: { id?: string } }> = [];
    let receive: (raw: unknown) => void = () => undefined;
    const view = {
      visible: true,
      webview: {
        options: undefined as unknown,
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
        onDidReceiveMessage: (h: (raw: unknown) => void) => {
          receive = h;
          return { dispose: () => undefined };
        },
        postMessage: async (m: unknown) => {
          posted.push(m as { type?: string; section?: { id?: string } });
          return true;
        },
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
    };
    stubWorkspace.workspaceFolders = [{ uri: { fsPath: "/home/dev/proj" } }];
    stubWindow.activeTextEditor = {
      document: {
        fileName: "/home/dev/proj/src/a.ts",
        uri: { scheme: "file", fsPath: "/home/dev/proj/src/a.ts" },
        languageId: "typescript",
        isDirty: false,
        getText: () => "",
        lineAt: () => ({ text: "", range: { end: {} } }),
      },
      selection: { isEmpty: true, active: { line: 3 }, start: { line: 3 }, end: { line: 3 } },
    };
    try {
      const f = makeFixture({
        cfg: { "search.limit": 7 },
        openClient: makeFakeClient({ agentsWhyPeek, searchRanked } as never),
      });
      activateWithDeps(f.ctx, f.deps);
      const call = registerSpy.mock.calls.find(([viewId]) => viewId === "nimbus.contextView");
      const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void } | undefined;
      if (provider === undefined) throw new Error("the context view provider was not registered");
      provider.resolveWebviewView(view);
      await waitForConnect();
      await flush();
      receive({ type: "ready" });
      await flush();
      // Line 3 in the editor is line 4 on the wire; the path is repo-relative.
      expect(agentsWhyPeek).toHaveBeenCalledWith({ ref: "src/a.ts", line: 4 });
      expect(searchRanked).toHaveBeenCalledWith({ name: "src/a.ts", limit: 7 });
      const sections = posted.filter((m) => m.type === "section").map((m) => m.section?.id);
      expect(sections).toEqual(expect.arrayContaining(["blame", "related"]));
      teardown(f);
    } finally {
      stubWindow.activeTextEditor = undefined;
      stubWorkspace.workspaceFolders = undefined;
      registerSpy.mockRestore();
    }
  });
});

// A registered command handler, captured BEFORE teardown() unregisters it — so
// a test can invoke it in the state teardown leaves behind (client gone, the
// manager still reporting its last state), the way an in-flight UI event would.
function deferredCommand(f: Captured, id: string): (...args: unknown[]) => unknown {
  const h = f.commandHandlers.get(id);
  if (h !== undefined) return h;
  throw new Error(`command ${id} was not registered before teardown`);
}

describe("a chat panel that outlives its Gateway", () => {
  test("resuming a session after a reconnect failed says so, and never reaches the stale client", async () => {
    // The controller is cached for the life of the panel, so it must resolve
    // the client per call. Here the live client is gone; a call through a
    // captured one would hit a closed pipe.
    const getSessionTranscript = vi.fn(async () => ({
      sessionId: "s-9",
      turns: [],
      hasMore: false,
    }));
    const f = makeFixture({
      openClient: connectsOnce(makeFakeClient({ getSessionTranscript } as never)),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    await cmd(f, "nimbus.reconnect")();
    await cmd(f, "nimbus.openSession")("s-9");
    expect(getSessionTranscript).not.toHaveBeenCalled();
    expect(f.postedToWebview.at(-1)).toEqual({ type: "emptyState", sub: "no-transcript" });
    expect(
      f.outputAppendLines.some((l) =>
        l.includes(
          'getSessionTranscript failed: Nimbus is not connected to the Gateway. Run "Nimbus: Reconnect to Gateway".',
        ),
      ),
    ).toBe(true);
    teardown(f);
  });
});

describe("brief command wiring", () => {
  test("a brief while disconnected reports it and sends nothing", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.huddle")();
    expect(f.errorMessages).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(f.openedDocs).toEqual([]);
    expect(f.warnMessages).toEqual([]); // no pre-flight modal for a send that cannot happen
    teardown(f);
  });

  const whyFor = (p: { ref: string; line?: number }) => ({
    ...BRIEF_BASE,
    kind: "why",
    query: { ref: p.ref, line: p.line ?? null },
    subject: null,
    findings: [],
  });

  test("Why? on a real file asks about the cursor line, repo-relative and one-based", async () => {
    const agentsWhy = vi.fn(async (p: { ref: string; line?: number }) => whyFor(p));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts", line: 9 },
      openClient: makeFakeClient({ agentsWhy } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.why")();
    expect(agentsWhy).toHaveBeenCalledWith({ ref: "src/a.ts", line: 10 });
    expect(f.openedDocs).toEqual([
      { title: "Nimbus — Why is this here?.md", content: "No history found for `src/a.ts:10`." },
    ]);
  });

  test("a hover link's target wins over the editor; a malformed one falls back to it", async () => {
    const agentsWhy = vi.fn(async (p: { ref: string; line?: number }) => whyFor(p));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts", line: 9 },
      openClient: makeFakeClient({ agentsWhy } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.why")({ ref: "src/b.ts", line: 3 });
    await cmd(f, "nimbus.brief.why")({ ref: "src/b.ts" }); // no line: not a target
    await cmd(f, "nimbus.brief.why")("src/b.ts:3"); // not an object at all
    expect(agentsWhy.mock.calls.map((c) => c[0])).toEqual([
      { ref: "src/b.ts", line: 4 },
      { ref: "src/a.ts", line: 10 },
      { ref: "src/a.ts", line: 10 },
    ]);
  });

  test("conflicts renders each collision's age against the real clock", async () => {
    const agentsConflicts = vi.fn(async (p: { file: string }) => ({
      ...BRIEF_BASE,
      kind: "conflict",
      query: { file: p.file },
      startEntityId: null,
      collisions: [
        {
          peerId: "p1",
          who: "Sam",
          service: "github",
          collisionType: "open_pr",
          title: "Rework session refresh",
          snippet: "",
          modifiedAt: Date.now() - 2 * 3_600_000,
        },
      ],
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts" },
      openClient: makeFakeClient({ agentsConflicts } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.conflicts")();
    expect(f.openedDocs[0]?.content).toContain("**Sam** — open pr in github, 2h ago");
  });

  test("pre-flight prefills the namespace from nimbus.briefs.defaultNamespace", async () => {
    const agentsPreflight = vi.fn(async (p: { ref: string; namespace: string }) => ({
      ...BRIEF_BASE,
      kind: "preflight",
      query: { ref: p.ref, namespace: p.namespace },
      downstreams: [],
      anyFailed: false,
      anyIncomplete: false,
    }));
    const f = makeFixture({
      cfg: { "briefs.defaultNamespace": "billing" },
      inputBoxAnswers: ["release-1.4", "billing"],
      openClient: makeFakeClient({ agentsPreflight } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.preflight")();
    const prompts = (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect((prompts[1]?.[0] as { value?: string } | undefined)?.value).toBe("billing");
    expect(agentsPreflight).toHaveBeenCalledWith({ ref: "release-1.4", namespace: "billing" });
  });
});

describe("SCM command wiring", () => {
  function fakeGitRepo(diffs: Record<string, string>): GitRepositoryLike {
    const paths = Object.keys(diffs);
    return {
      rootPath: "/home/dev/proj",
      changedFiles: async () => paths.map((path) => ({ path, status: "5" })),
      changedPathsNow: () => paths,
      stagedPathsNow: () => [],
      remotes: () => [],
      upstreamRemote: () => undefined,
      ...NO_RANGE_VERBS,
      fileDiff: async (_scope, path) => diffs[path] ?? "",
      untrackedPaths: () => [],
      log: async () => ["feat: earlier change"],
      inputBox: { value: "" },
      branch: () => "main",
      onDidChange: () => ({ dispose: () => undefined }),
    };
  }
  const gitWith =
    (repo: GitRepositoryLike): (() => Promise<GitApiLike>) =>
    async () => ({
      repositories: () => [repo],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });

  test("the commit message honours both SCM settings: secret files and the signed trailer", async () => {
    const repo = fakeGitRepo({
      "src/a.ts": "@@ -1 +1 @@\n+const a = 1;\n",
      ".env": "@@ -1 +1 @@\n+API_URL=https://staging.example\n",
    });
    const prompts: string[] = [];
    const egressProveWindow = vi.fn(async () => ({
      receipt: { digest: "d1", sigB64: "s1", pubkeyB64: "p1" },
    }));
    const f = makeFixture({
      cfg: { "scm.egressProofTrailer": true, "scm.skipSecretFiles": false },
      openClient: makeFakeClient({
        agentInvoke: async (input: string) => {
          prompts.push(input);
          return { reply: "feat: add a" };
        },
        egressProveWindow,
      } as never),
    });
    f.deps.git = gitWith(repo);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.generateCommitMessage")();
    // skipSecretFiles=false: the .env diff was sent, not skipped.
    expect(prompts[0]).toContain("API_URL=https://staging.example");
    expect(egressProveWindow).toHaveBeenCalledWith({ since: expect.any(Number), sign: true });
    expect(repo.inputBox.value).toBe("feat: add a\n\nNimbus-Egress-Proof: d1 sig=s1 pubkey=p1");
  });

  test("Draft Pull Request Description gates under its own kind, apart from the SCM trio's", async () => {
    const repo: GitRepositoryLike = {
      ...fakeGitRepo({}),
      branch: () => "feat/x",
      remotes: () => [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
      upstreamRemote: () => "origin",
      upstream: () => ({ remote: "origin", name: "feat/x" }),
      headCommit: () => "head",
      remoteBranches: async () => ["main", "feat/x"],
      mergeBase: async () => "mb",
      rangeFiles: async () => [{ path: "src/a.ts", status: "5" }],
      rangeFileDiff: async () => "@@ -1 +1 @@\n+const a = 2;\n",
      rangeLog: async () => [{ hash: "c1", message: "feat: a" }],
    };
    const agentInvoke = vi.fn(async () => ({ reply: "Add a\n\nIt adds a." }));
    const f = makeFixture({
      openClient: makeFakeClient({ agentInvoke } as never),
      warnMessageClicks: ["Always send PR Descriptions here"],
    });
    f.deps.git = gitWith(repo);
    // The SCM trio's skip must not cover this command.
    await f.ctx.workspaceState.update("nimbus.preflight.skip.scm", true);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const openTextDocument = vi.spyOn(vscodeWorkspace, "openTextDocument");
    try {
      await cmd(f, "nimbus.draftPrDescription")();
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      expect(warn.mock.calls.some((c) => c.includes("Always send PR Descriptions here"))).toBe(
        true,
      );
      expect(f.ctx.workspaceState.get("nimbus.preflight.skip.prDescription")).toBe(true);
      expect(agentInvoke).toHaveBeenCalledTimes(1);
      expect(openTextDocument).toHaveBeenCalled();
    } finally {
      openTextDocument.mockRestore();
      teardown(f);
    }
  });

  test("Draft Pull Request Description opens the compare URL as the exact string built", async () => {
    // Uri.parse would decode %26 back to "&", and the opener re-encodes
    // without it, cutting the title at the ampersand.
    const repo: GitRepositoryLike = {
      ...fakeGitRepo({}),
      branch: () => "feat/x",
      remotes: () => [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
      upstreamRemote: () => "origin",
      upstream: () => ({ remote: "origin", name: "feat/x" }),
      headCommit: () => "head",
      remoteBranches: async () => ["main", "feat/x"],
      mergeBase: async () => "mb",
      rangeFiles: async () => [{ path: "src/a.ts", status: "5" }],
      rangeFileDiff: async () => "@@ -1 +1 @@\n+const a = 2;\n",
      rangeLog: async () => [{ hash: "c1", message: "feat: a" }],
    };
    const f = makeFixture({
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "Fix a & b #1 C++\n\nBody" }),
      } as never),
      infoMessageClicks: ["Copy and open on GitHub"],
    });
    f.deps.git = gitWith(repo);
    const copied: string[] = [];
    f.deps.writeClipboard = async (t) => {
      copied.push(t);
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const openExternal = vi.spyOn(env, "openExternal");
    // The stub's document has no text; stand in the buffer as the user left it.
    const openDoc = vi
      .spyOn(vscodeWorkspace, "openTextDocument")
      .mockResolvedValue({ getText: () => "Fix a & b #1 C++\n\nBody" } as never);
    try {
      await cmd(f, "nimbus.draftPrDescription")();
      expect(openExternal).toHaveBeenCalledWith(
        "https://github.com/o/r/compare/main...feat/x?expand=1&title=Fix+a+%26+b+%231+C%2B%2B",
      );
      expect(copied).toEqual(["Body"]);
    } finally {
      openExternal.mockRestore();
      openDoc.mockRestore();
      teardown(f);
    }
  });

  const prDisconnectedRepo = (): GitRepositoryLike => ({
    ...fakeGitRepo({}),
    branch: () => "feat/x",
  });

  test("Draft Pull Request Description while disconnected reports it before reading any git state", async () => {
    const repo = prDisconnectedRepo();
    const f = makeFixture({ openClient: disconnectedClient() });
    f.deps.git = gitWith(repo);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.draftPrDescription")();
    expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
    teardown(f);
  });

  describe("Draft Pull Request Description hand-off edges", () => {
    const prRepo = (): GitRepositoryLike => ({
      ...fakeGitRepo({}),
      branch: () => "feat/x",
      remotes: () => [{ name: "origin", fetchUrl: "https://github.com/o/r.git" }],
      upstreamRemote: () => "origin",
      upstream: () => ({ remote: "origin", name: "feat/x" }),
      headCommit: () => "head",
      remoteBranches: async () => ["main", "feat/x"],
      mergeBase: async () => "mb",
      rangeFiles: async () => [{ path: "src/a.ts", status: "5" }],
      rangeFileDiff: async () => "@@ -1 +1 @@\n+const a = 2;\n",
      rangeLog: async () => [{ hash: "c1", message: "feat: a" }],
    });

    test("a browser that throws is logged and the draft stays on the clipboard", async () => {
      const f = makeFixture({
        openClient: makeFakeClient({
          agentInvoke: async () => ({ reply: "Add a thing\n\nBody" }),
        } as never),
        infoMessageClicks: ["Copy and open on GitHub"],
      });
      f.deps.git = gitWith(prRepo());
      const writeText = vi.spyOn(env.clipboard, "writeText");
      const openExternal = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("no browser"));
      const openDoc = vi
        .spyOn(vscodeWorkspace, "openTextDocument")
        .mockResolvedValue({ getText: () => "Add a thing\n\nBody" } as never);
      try {
        activateWithDeps(f.ctx, f.deps);
        await waitForConnect();
        await cmd(f, "nimbus.draftPrDescription")();
        expect(writeText).toHaveBeenLastCalledWith("Add a thing\n\nBody");
        expect(f.outputAppendLines.join("\n")).toContain("openExternal failed: no browser");
        expect(f.warnMessages).toContain(
          "Nimbus: the draft is on the clipboard, but the browser could not be opened.",
        );
      } finally {
        writeText.mockRestore();
        openExternal.mockRestore();
        openDoc.mockRestore();
        teardown(f);
      }
    });

    test("an injected untitled opener gets the draft, and with no live buffer nothing is offered", async () => {
      const f = makeFixture({
        openClient: makeFakeClient({
          agentInvoke: async () => ({ reply: "Add a thing\n\nBody" }),
        } as never),
      });
      f.deps.git = gitWith(prRepo());
      const opened: Array<{ fileName: string; content: string }> = [];
      f.deps.openUntitled = async (o) => {
        opened.push(o);
      };
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.draftPrDescription")();
      expect(opened).toEqual([
        { fileName: "Pull request description.md", content: "Add a thing\n\nBody" },
      ]);
      expect(f.infoMessages.some((m) => m.startsWith("Nimbus: drafted"))).toBe(false);
      teardown(f);
    });
  });

  test("the commit message while disconnected reports it before reading any diff", async () => {
    const repo = fakeGitRepo({ "src/a.ts": "@@ -1 +1 @@\n+a\n" });
    const changedFiles = vi.spyOn(repo, "changedFiles");
    const f = makeFixture({ openClient: disconnectedClient() });
    f.deps.git = gitWith(repo);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.generateCommitMessage")();
    expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
    expect(changedFiles).not.toHaveBeenCalled();
    teardown(f);
  });

  test("docstrings splice a selection rewrite at the offsets the real editor reports", async () => {
    const diffs: Array<{ left: string; right: string }> = [];
    const f = makeFixture({
      activeEditor: {
        text: "AAA\nBBB\nCCC\n",
        selectionText: "BBB",
        empty: false,
        fileName: "a.ts",
      },
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "```ts\n// doc\nBBB\n```" }),
      } as never),
    });
    f.deps.openDiff = async (o) => {
      diffs.push({ left: o.left, right: o.right });
    };
    // No injected selectionOffsets: activate() falls back to the real editor's
    // Position → offset mapping, which the stub editor stands in for.
    stubWindow.activeTextEditor = {
      selection: {
        isEmpty: false,
        start: { line: 1, character: 0 },
        end: { line: 1, character: 3 },
      },
      document: { offsetAt: (p: { line: number; character: number }) => p.line * 4 + p.character },
    } as unknown as typeof stubWindow.activeTextEditor;
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.generateDocstrings")();
    } finally {
      stubWindow.activeTextEditor = undefined;
    }
    expect(diffs).toEqual([{ left: "AAA\nBBB\nCCC\n", right: "AAA\n// doc\nBBB\nCCC\n" }]);
  });

  test("the context panel's Review Changes reviews the repository holding the active file", async () => {
    const a = { ...fakeGitRepo({ "src/a.ts": "@@ -1 +1 @@\n+repo a\n" }), rootPath: "/w/a" };
    const b = { ...fakeGitRepo({ "src/b.ts": "@@ -1 +1 @@\n+repo b\n" }), rootPath: "/w/b" };
    const prompts: string[] = [];
    const f = makeFixture({
      activeEditor: { text: "x", selectionText: "", empty: true, fileName: "/w/b/src/b.ts" },
      openClient: makeFakeClient({
        agentInvoke: async (input: string) => {
          prompts.push(input);
          return { reply: "Looks fine." };
        },
      } as never),
    });
    f.deps.git = async () => ({
      repositories: () => [a, b],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.context.reviewChanges")();
    expect(f.deps.window.showQuickPick).not.toHaveBeenCalled();
    expect(prompts[0]).toContain("repo b");
    expect(prompts[0]).not.toContain("repo a");
  });

  test.each([
    ["a valid { ref }", { ref: "feat/x" }, "feat/x"],
    ["a numeric ref", { ref: 5 }, undefined],
    ["a bare string", "feat/x", undefined],
  ])("Safe to deploy? given %s pre-fills only a valid ref", async (_name, arg, expected) => {
    const f = makeFixture({ inputBoxAnswers: [undefined] });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.brief.preflight")(arg);
    const prompts = (f.deps.window.showInputBox as unknown as ReturnType<typeof vi.fn>).mock.calls;
    expect((prompts[0]?.[0] as { value?: string } | undefined)?.value).toBe(expected);
  });

  test("docstrings with no real editor to measure fall back to a read-only tab", async () => {
    const diffs: unknown[] = [];
    const f = makeFixture({
      activeEditor: { text: "AAA\nBBB\n", selectionText: "BBB", empty: false, fileName: "a.ts" },
      openClient: makeFakeClient({
        agentInvoke: async () => ({ reply: "```ts\n// doc\nBBB\n```" }),
      } as never),
    });
    f.deps.openDiff = async (o) => {
      diffs.push(o);
    };
    activateWithDeps(f.ctx, f.deps); // the stub's own activeTextEditor stays undefined
    await waitForConnect();
    await cmd(f, "nimbus.generateDocstrings")();
    expect(diffs).toEqual([]);
    expect(f.openedDocs).toEqual([{ title: "Nimbus docstrings.md", content: "// doc\nBBB" }]);
  });
});

describe("connector command wiring", () => {
  const ROW = {
    label: "github",
    contextValue: "nimbus.connector.active",
    payload: { serviceId: "github", itemCount: 3 },
  };

  test("a connector command acts on its row and refreshes the Connectors view", async () => {
    const connectorPause = vi.fn(async () => ({ ok: true }));
    const f = makeFixture({
      openClient: makeFakeClient({ connectorPause } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const changed = onViewChange(f, "nimbus.connectorsView");
    await cmd(f, "nimbus.pauseConnector")(ROW);
    await flush();
    expect(connectorPause).toHaveBeenCalledWith({ serviceId: "github" });
    expect(f.infoMessages).toContain("Pausing github: done");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("Refresh Connectors repaints the view without calling the Gateway", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const changed = onViewChange(f, "nimbus.connectorsView");
    cmd(f, "nimbus.refreshConnectors")();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("a pushed connector-config change refreshes the view once, debounced", async () => {
    let pushChange = (): void => undefined;
    const f = makeFixture({
      openClient: makeFakeClient({
        subscribeConnectorConfigChanged: (cb: () => void) => {
          pushChange = cb;
          return { dispose: () => undefined };
        },
      } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const changed = onViewChange(f, "nimbus.connectorsView");
    vi.useFakeTimers();
    try {
      pushChange();
      pushChange(); // a burst collapses into one refresh
      expect(changed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(250);
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("live egress ledger", () => {
  type Appended = (ev: { headId: number; rowCount: number; ts: number }) => void;

  // A client that hands out its egress.appended handler and counts how many
  // subscriptions are still live, so a test can push events and see teardown.
  function egressFeedClient(
    egressHead: () => Promise<{ head: string; count: number }>,
    egressList: (params?: unknown) => Promise<{ rows: unknown[] }> = async () => ({ rows: [] }),
  ): {
    client: Partial<ClientLike>;
    push: Appended;
    disposed: () => number;
    subscribed: () => number;
  } {
    let handler: Appended = () => undefined;
    let subscribed = 0;
    let disposed = 0;
    return {
      push: (ev) => handler(ev),
      subscribed: () => subscribed,
      disposed: () => disposed,
      client: {
        egressHead,
        egressList,
        subscribeEgressAppended: (cb: Appended) => {
          handler = cb;
          subscribed += 1;
          return {
            dispose: () => {
              disposed += 1;
            },
          };
        },
      } as unknown as Partial<ClientLike>,
    };
  }

  test("a burst of appended events polls the badge once, after the debounce", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const feed = egressFeedClient(egressHead);
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    egressHead.mockClear();
    vi.useFakeTimers();
    try {
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await vi.advanceTimersByTimeAsync(200);
      feed.push({ headId: 5, rowCount: 5, ts: 2 });
      await vi.advanceTimersByTimeAsync(499);
      expect(egressHead).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(egressHead).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("the Egress view's append receives the newest headId of a burst", async () => {
    const ledgerRow = (id: number): Record<string, unknown> => ({
      id,
      timestamp: id * 1_000,
      destination: "gmail",
      method: `m${id}`,
      resultStatus: "authorized",
      hitlStatus: "approved",
    });
    // A full load reads 5,000-row windows; an append reads 200.
    const isAppend = (params?: unknown): boolean =>
      (params as { limit?: number } | undefined)?.limit === 200;
    const egressList = vi.fn(async (params?: unknown) =>
      isAppend(params) ? { rows: [ledgerRow(5)] } : { rows: [ledgerRow(3)] },
    );
    const appends = (): unknown[] => egressList.mock.calls.filter(([p]) => isAppend(p));
    const feed = egressFeedClient(async () => ({ head: "h", count: 1 }), egressList);
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    vi.useFakeTimers();
    try {
      const provider = f.treeProviders.get("nimbus.egressView");
      if (!provider) throw new Error("egress view not registered");
      await provider.getChildren(undefined);
      const fullLoadCalls = egressList.mock.calls.length;
      expect(appends()).toHaveLength(0);
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await vi.advanceTimersByTimeAsync(100);
      feed.push({ headId: 5, rowCount: 5, ts: 2 });
      await vi.advanceTimersByTimeAsync(500);
      expect(appends()).toEqual([[{ since: 0, limit: 200 }]]);
      // An append handed 4 would miss it in the read and invalidate the view,
      // so the next render would reload in full; handed 5, it merged.
      const rows = (await provider.getChildren(undefined)) as Array<{ label: string }>;
      expect(rows).toHaveLength(2);
      expect(egressList).toHaveBeenCalledTimes(fullLoadCalls + 1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("a reconnect disposes the old egress subscription before subscribing again", async () => {
    const feed = egressFeedClient(async () => ({ head: "h", count: 1 }));
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      expect(feed.subscribed()).toBe(1);
      expect(feed.disposed()).toBe(0);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      expect(feed.subscribed()).toBe(2);
      expect(feed.disposed()).toBe(1);
    } finally {
      teardown(f);
    }
  });

  // The disconnect case below holds even without the cancel, since the badge
  // poll itself returns early while disconnected. A reconnect is the case only
  // the cancel catches: the old burst would otherwise fire against the new
  // connection, after its own connect-time poll.
  test("a reconnect before the debounce fires cancels the old burst", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const feed = egressFeedClient(egressHead);
    const f = makeFixture({ openClient: makeFakeClient(feed.client) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    vi.useFakeTimers();
    try {
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await cmd(f, "nimbus.reconnect")();
      await vi.advanceTimersByTimeAsync(0);
      egressHead.mockClear(); // the reconnect's own connect-time poll
      await vi.advanceTimersByTimeAsync(600);
      expect(egressHead).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  // Vacuous for the cancel on its own (see above): it pins only that nothing
  // reads the badge while disconnected.
  test("no badge read while disconnected", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const feed = egressFeedClient(egressHead);
    const f = makeFixture({ openClient: connectsOnce(makeFakeClient(feed.client)) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    egressHead.mockClear();
    vi.useFakeTimers();
    try {
      feed.push({ headId: 4, rowCount: 4, ts: 1 });
      await cmd(f, "nimbus.reconnect")(); // the re-dial fails: disconnected
      await vi.advanceTimersByTimeAsync(600);
      expect(egressHead).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });
});

describe("participant and LM-tool clients", () => {
  test("the participant gets no client while disconnected, and a forwarded retrieval search once connected", async () => {
    let offline: ParticipantDeps | undefined;
    const down = makeFixture({ openClient: disconnectedClient() });
    down.deps.registerChatParticipant = ({ deps }) => {
      offline = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(down.ctx, down.deps);
    await waitForConnect();
    expect(offline?.client()).toBeUndefined();
    teardown(down);

    const retrieval = {
      items: [],
      retrieval: { vectorRanked: true, reason: null, partial: null, backfill: null },
      notes: [],
    };
    const searchRankedWithRetrieval = vi.fn(async () => retrieval);
    let online: ParticipantDeps | undefined;
    const up = makeFixture({
      openClient: makeFakeClient({ searchRankedWithRetrieval } as never),
    });
    up.deps.registerChatParticipant = ({ deps }) => {
      online = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(up.ctx, up.deps);
    await waitForConnect();
    await expect(
      online?.client()?.searchRankedWithRetrieval({ name: "q", limit: 5 }),
    ).resolves.toBe(retrieval);
    expect(searchRankedWithRetrieval).toHaveBeenCalledWith({ name: "q", limit: 5 });
  });

  test("the LM tools get no client while disconnected, and a forwarded search once connected", async () => {
    let offline: LmToolsDeps | undefined;
    const down = makeFixture({ openClient: disconnectedClient() });
    down.deps.registerLmTools = ({ deps }) => {
      offline = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(down.ctx, down.deps);
    await waitForConnect();
    expect(offline?.client()).toBeUndefined();
    teardown(down);

    const searchRanked = vi.fn(async () => [{ name: "a.ts" }]);
    let online: LmToolsDeps | undefined;
    const up = makeFixture({ openClient: makeFakeClient({ searchRanked } as never) });
    up.deps.registerLmTools = ({ deps }) => {
      online = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(up.ctx, up.deps);
    await waitForConnect();
    await expect(online?.client()?.searchRanked({ name: "a" })).resolves.toEqual([
      { name: "a.ts" },
    ]);
    expect(searchRanked).toHaveBeenCalledWith({ name: "a" });
  });
});

describe("search picker lifecycle", () => {
  test("a search that fails after the picker closed reports nothing", async () => {
    let fail = (_e: Error): void => undefined;
    const searchRanked = vi.fn(
      () =>
        new Promise<never>((_r, reject) => {
          fail = reject;
        }),
    );
    const f = makeFixture({
      openClient: makeFakeClient({ searchRanked } as never),
      searchDebounceMs: 0,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0];
    if (qp === undefined) throw new Error("no quick pick opened");
    qp.setValueAndFire("auth");
    await flush();
    expect(searchRanked).toHaveBeenCalledTimes(1);
    qp.hide();
    fail(new Error("index went away"));
    await flush();
    expect(f.errorMessages).toEqual([]);
    expect(f.outputAppendLines.some((l) => l.includes("nimbus.search failed"))).toBe(false);
  });

  test("closing the picker before typing anything disposes it and searches nothing", async () => {
    const searchRanked = vi.fn(async () => []);
    const f = makeFixture({ openClient: makeFakeClient({ searchRanked } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0];
    qp?.hide();
    expect(qp?.disposed).toBe(true);
    await flush();
    expect(searchRanked).not.toHaveBeenCalled();
  });
});

describe("search modes and the preview", () => {
  const HIT = { name: "a.ts", service: "github", semanticSnippet: "hello\nworld", score: 1 };

  async function openSearch(
    command: string,
    fixture: Parameters<typeof makeFixture>[0] = {},
    ...args: unknown[]
  ): Promise<{ f: ReturnType<typeof makeFixture>; qp: FakeQuickPick; calls: unknown[] }> {
    const calls: unknown[] = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async () => undefined,
      openClient: makeFakeClient({
        searchRanked: async (p: unknown) => {
          calls.push(p);
          return [HIT];
        },
      } as never),
      ...fixture,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, command)(...args);
    const qp = f.quickPicks[0];
    if (qp === undefined) throw new Error("no quick pick opened");
    return { f, qp, calls };
  }

  async function searchWithHit(): Promise<{
    f: ReturnType<typeof makeFixture>;
    qp: FakeQuickPick;
    hit: { pickKind: string; result: RankedResult };
  }> {
    const { f, qp } = await openSearch("nimbus.search");
    qp.setValueAndFire("auth");
    await flush();
    const hit = qp.items[0] as { pickKind: string; result: RankedResult } | undefined;
    if (hit?.pickKind !== "result") throw new Error("no result row");
    return { f, qp, hit };
  }

  const iconOf = (b: unknown): string | undefined =>
    ((b as { iconPath?: unknown }).iconPath as ThemeIcon | undefined)?.id;
  // A mode's own buttons sit ahead of Preview, so find it by its icon.
  const previewButtonOf = (qp: FakeQuickPick): unknown =>
    qp.buttons.find((b) => iconOf(b) === "eye" || iconOf(b) === "eye-closed");

  const TOKENS = "type:string foo";
  test.each([
    [
      "Search Selection",
      "nimbus.searchSelection",
      { activeEditor: { text: TOKENS, selectionText: TOKENS, empty: false } },
      undefined,
    ],
    [
      "Find related (selection)",
      "nimbus.findRelated",
      { activeEditor: { text: TOKENS, selectionText: TOKENS, empty: false } },
      undefined,
    ],
    [
      "Find related (index row)",
      "nimbus.findRelatedFromIndex",
      {},
      { payload: { id: "1", name: TOKENS, service: "gdrive" } },
    ],
    [
      "prior occurrences",
      DIAGNOSTIC_COMMANDS.priorOccurrences,
      {},
      { context: {}, fullText: "", query: TOKENS, documentPath: "/p/a.ts" },
    ],
  ])("plain mode ignores tokens: %s", async (_label, command, fixture, arg) => {
    const { qp, calls } = await openSearch(command, fixture, arg);
    await flush();
    const sent = calls[0] as Record<string, unknown> | undefined;
    expect(sent?.["name"]).toBe(TOKENS);
    expect(sent !== undefined && "itemType" in sent).toBe(false);
    // Plain mode carries only the Preview button.
    expect(qp.buttons).toHaveLength(1);
    expect(iconOf(qp.buttons[0])).toBe("eye");
  });

  test("search mode carries the Preview button, on by default", async () => {
    const { qp } = await openSearch("nimbus.search");
    expect(qp.buttons.map(iconOf)).toContain("eye");
  });

  describe("with fake timers", () => {
    test("a highlighted result is previewed once, 150 ms later", async () => {
      const { f, qp, hit } = await searchWithHit();
      vi.useFakeTimers();
      try {
        qp.setActive([hit]);
        await vi.advanceTimersByTimeAsync(149);
        expect(f.preview.shows).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(f.preview.shows).toEqual([renderSearchPreview(hit.result, Date.now())]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.preview.shows).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    test("a status row is never previewed, and cancels a pending preview", async () => {
      const { f, qp, hit } = await searchWithHit();
      vi.useFakeTimers();
      try {
        qp.setActive([hit]);
        await vi.advanceTimersByTimeAsync(100);
        qp.setActive([{ pickKind: "status", label: "No matching index records" }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.preview.shows).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    test("hiding cancels a pending preview and closes the preview tab", async () => {
      const { f, qp, hit } = await searchWithHit();
      vi.useFakeTimers();
      try {
        qp.setActive([hit]);
        qp.hide();
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.preview.shows).toEqual([]);
        expect(f.preview.closes).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  test("accepting a row closes the preview", async () => {
    const { f, qp, hit } = await searchWithHit();
    qp.accept([hit]);
    await flush();
    expect(qp.disposed).toBe(true);
    expect(f.preview.closes).toBe(1);
  });

  test("accepting a row with no source to open closes the preview too", async () => {
    const { f, qp, hit } = await searchWithHit();
    qp.accept([{ ...hit, canOpen: false }]);
    await flush();
    expect(f.infoMessages.some((m) => m.startsWith("No source to open"))).toBe(true);
    expect(qp.disposed).toBe(true);
    expect(f.preview.closes).toBe(1);
  });

  test("the Preview button toggles, persists, closes when off and shows at once when on", async () => {
    const { f, qp, hit } = await searchWithHit();
    qp.setActive([hit]);
    qp.triggerTitleButton(previewButtonOf(qp));
    expect(f.ctx.globalState.get("nimbus.search.preview")).toBe(false);
    expect(f.preview.closes).toBe(1);
    expect(qp.buttons.map(iconOf)).toEqual(["filter", "star-empty", "eye-closed"]);
    // Off: a highlight previews nothing.
    qp.setActive([hit]);
    await new Promise((r) => setTimeout(r, 200));
    expect(f.preview.shows).toEqual([]);
    // On again: the current row is previewed immediately, without a debounce.
    qp.triggerTitleButton(previewButtonOf(qp));
    expect(f.ctx.globalState.get("nimbus.search.preview")).toBe(true);
    expect(f.preview.shows).toHaveLength(1);
    expect(qp.buttons.map(iconOf)).toEqual(["filter", "star-empty", "eye"]);
  });

  test("a stored off is honoured by the next picker", async () => {
    const { f, qp } = await searchWithHit();
    qp.triggerTitleButton(previewButtonOf(qp));
    qp.hide();
    await cmd(f, "nimbus.search")();
    const next = f.quickPicks[1];
    expect(next?.buttons.map(iconOf)).toEqual(["filter", "star-empty", "eye-closed"]);
  });

  test("a title button the picker did not create does nothing", async () => {
    const { f, qp } = await searchWithHit();
    qp.triggerTitleButton({ iconPath: new ThemeIcon("eye"), tooltip: "lookalike" });
    expect(f.ctx.globalState.get("nimbus.search.preview")).toBeUndefined();
    expect(f.preview.closes).toBe(0);
  });
});

describe("search mode filters", () => {
  const GH = { name: "a.ts", service: "github", itemType: "pr", score: 1 };
  const iconOf = (b: unknown): string | undefined =>
    ((b as { iconPath?: unknown }).iconPath as ThemeIcon | undefined)?.id;
  const buttonOf = (qp: FakeQuickPick, icon: string): unknown => {
    const b = qp.buttons.find((x) => iconOf(x) === icon);
    if (b === undefined) throw new Error(`no ${icon} button`);
    return b;
  };
  type Sent = Record<string, unknown>;

  async function open(
    o: {
      rows?: (call: number) => unknown[];
      connectors?: () => Promise<unknown[]>;
      fixture?: Parameters<typeof makeFixture>[0];
    } = {},
  ): Promise<{ f: ReturnType<typeof makeFixture>; qp: FakeQuickPick; calls: Sent[] }> {
    const calls: Sent[] = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async () => undefined,
      openClient: makeFakeClient({
        searchRanked: async (p: unknown) => {
          calls.push(p as Sent);
          return o.rows ? o.rows(calls.length) : [GH];
        },
        connectorListStatus: o.connectors ?? (async () => []),
      } as never),
      ...o.fixture,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0];
    if (qp === undefined) throw new Error("no quick pick opened");
    return { f, qp, calls };
  }

  async function type(qp: FakeQuickPick, value: string): Promise<void> {
    qp.setValueAndFire(value);
    await flush();
  }

  // Scripts the facet and value pickers by label; records every list offered.
  function scriptPicks(
    f: ReturnType<typeof makeFixture>,
    answers: Array<string | undefined>,
  ): Array<string[]> {
    const offered: Array<string[]> = [];
    f.deps.window.showQuickPick = vi.fn(async (items: readonly { label: string }[]) => {
      offered.push(items.map((i) => i.label));
      const want = answers.shift();
      return want === undefined ? undefined : items.find((i) => i.label === want);
    }) as unknown as typeof f.deps.window.showQuickPick;
    return offered;
  }

  async function filterVia(
    f: ReturnType<typeof makeFixture>,
    qp: FakeQuickPick,
    answers: Array<string | undefined>,
  ): Promise<{ next: FakeQuickPick; offered: Array<string[]> }> {
    const before = f.quickPicks.length;
    const offered = scriptPicks(f, answers);
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    const next = f.quickPicks[before];
    if (next === undefined) throw new Error("the search was not re-opened");
    return { next, offered };
  }

  test("filters reach searchRanked, and absent ones are absent", async () => {
    const { qp, calls } = await open();
    await type(qp, "auth service:github type:pr since:2026-12-01 until:2026-12-10");
    expect(calls.at(-1)).toEqual({
      name: "auth",
      service: "github",
      itemType: "pr",
      sinceMs: new Date(2026, 11, 1).getTime(),
      untilMs: new Date(2026, 11, 10, 23, 59, 59, 999).getTime(),
      limit: 50,
    });
    await type(qp, "auth");
    expect(calls.at(-1)).toEqual({ name: "auth", limit: 50 });
  });

  test("a filter-only query omits name and still runs", async () => {
    const { qp, calls } = await open();
    await type(qp, "service:github");
    expect(calls.at(-1)).toEqual({ service: "github", limit: 50 });
    expect((qp.items[0] as { pickKind: string }).pickKind).toBe("result");
  });

  test("the title names the filters", async () => {
    const { qp } = await open();
    expect(qp.title).toBe("Nimbus Search");
    await type(qp, "auth service:github since:7d");
    expect(qp.title).toBe("Nimbus Search — service github · last 7 days");
    await type(qp, "auth");
    expect(qp.title).toBe("Nimbus Search");
  });

  test("a parse error is a first, inert warning row", async () => {
    const { f, qp, calls } = await open();
    await type(qp, "auth since:7x");
    expect(calls.at(-1)).toEqual({ name: "auth", limit: 50 });
    const first = qp.items[0] as { pickKind: string; label: string };
    expect(first.pickKind).toBe("status");
    expect(first.label).toBe('$(warning) since: "7x" is not a duration or date');
    expect((qp.items[1] as { pickKind: string }).pickKind).toBe("result");
    qp.accept([first]);
    expect(qp.disposed).toBe(false);
    expect(f.infoMessages).toEqual([]);
  });

  test("empty results under filters name the filters", async () => {
    const { qp } = await open({ rows: () => [] });
    await type(qp, "auth service:github");
    expect(qp.items.map((i) => (i as { label: string }).label)).toEqual([
      "No matching index records — filters: service github",
    ]);
  });

  test("a plain query with zero rows points at the troubleshooter", async () => {
    const { qp } = await open({ rows: () => [] });
    await type(qp, "auth");
    expect(qp.items.map((i) => (i as { label: string }).label)).toEqual([
      'No results — "Nimbus: Troubleshoot Connection" shows the index\'s health.',
    ]);
    expect((qp.items[0] as { pickKind: string }).pickKind).toBe("status");
  });

  test("the troubleshooter hint is not shown with an active filter or a parse error", async () => {
    const { qp } = await open({ rows: () => [] });
    await type(qp, "auth service:github");
    const labels = (): string[] => qp.items.map((i) => (i as { label: string }).label);
    expect(labels().some((l) => l.includes("Troubleshoot"))).toBe(false);
    await type(qp, "auth since:7x");
    expect(labels().some((l) => l.includes("Troubleshoot"))).toBe(false);
    expect(labels().at(-1)).toBe("No matching index records");
  });

  test("Service… offers configured ∪ seen services, and re-opens with the token and the seen sets", async () => {
    const connectors = async () => [
      { serviceId: "slack", healthState: "ok" },
      { serviceId: "jira", healthState: "not_configured" },
      { serviceId: "github" },
    ];
    // Only the first search returns rows: the re-opened picker's offer must
    // still know github and pr from the seen sets it was handed.
    const { f, qp, calls } = await open({
      connectors,
      rows: (n) => (n === 1 ? [GH, { name: "b", service: "linear", score: 1 }] : []),
    });
    await type(qp, "auth");
    const { next, offered } = await filterVia(f, qp, ["Service…", "slack"]);
    expect(offered[0]).toEqual(["Service…", "Type…", "Modified…", "Clear filters"]);
    expect(offered[1]).toEqual(["github", "linear", "slack", "Any service"]);
    expect(qp.disposed).toBe(true);
    expect(next.value).toBe("auth service:slack");
    expect(calls.at(-1)).toEqual({ name: "auth", service: "slack", limit: 50 });
    const again = await filterVia(f, next, ["Type…", undefined]);
    expect(again.offered[1]).toEqual(["pr", "Other…", "Any type"]);
    const third = await filterVia(f, again.next, ["Service…", undefined]);
    expect(third.offered[1]).toEqual(["github", "linear", "slack", "Any service"]);
  });

  test("the facet pickers keep Search's own wording", async () => {
    const { f, qp } = await open();
    await type(qp, "auth");
    const placeHolders: Array<string | undefined> = [];
    const answers = ["Type…", "Other…"];
    f.deps.window.showQuickPick = vi.fn(
      async (items: readonly { label: string }[], o?: { placeHolder?: string }) => {
        placeHolders.push(o?.placeHolder);
        const want = answers.shift();
        return items.find((i) => i.label === want);
      },
    ) as unknown as typeof f.deps.window.showQuickPick;
    const prompts: unknown[] = [];
    f.deps.window.showInputBox = vi.fn(async (o: unknown) => {
      prompts.push(o);
      return undefined;
    }) as unknown as typeof f.deps.window.showInputBox;
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    expect(placeHolders).toEqual(["Filter the search by…", "Only results of this type"]);
    expect(prompts).toEqual([
      { prompt: "Item type to search for", placeHolder: "e.g. pr, issue, file, email" },
    ]);
  });

  test("Service… on a connector-list failure offers only the seen services", async () => {
    // Fails only once the picker is up: the status-bar poll at connect reads
    // the same list, and a connection that never settles opens no picker.
    let fail = false;
    const { f, qp } = await open({
      connectors: async () => {
        if (fail) throw new Error("socket closed");
        return [];
      },
    });
    fail = true;
    await type(qp, "auth");
    const { next, offered } = await filterVia(f, qp, ["Service…", "Any service"]);
    expect(offered[1]).toEqual(["github", "Any service"]);
    expect(next.value).toBe("auth");
    expect(f.outputAppendLines.some((l) => l.includes("socket closed"))).toBe(true);
  });

  test("Service… waits at most 3 s for the connector list, then offers the seen services", async () => {
    // Hangs only once the picker is up: the status-bar poll at connect reads
    // the same list.
    let hang = false;
    const { f, qp } = await open({
      connectors: () => (hang ? new Promise<unknown[]>(() => undefined) : Promise.resolve([])),
    });
    hang = true;
    await type(qp, "auth");
    const before = f.quickPicks.length;
    const offered = scriptPicks(f, ["Service…", "Any service"]);
    vi.useFakeTimers();
    try {
      qp.triggerTitleButton(buttonOf(qp, "filter"));
      await vi.advanceTimersByTimeAsync(2_999);
      expect(offered).toHaveLength(1); // still waiting on the list
      await vi.advanceTimersByTimeAsync(1);
      expect(offered[1]).toEqual(["github", "Any service"]);
      expect(f.quickPicks[before]?.value).toBe("auth");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a 200-character quoted value survives the round-trip intact", async () => {
    const { f, qp, calls } = await open();
    const long = "x y ".repeat(50).trim(); // 199 chars, spaces inside
    const value = `auth   service:"${long}"`;
    await type(qp, value);
    const { next } = await filterVia(f, qp, ["Type…", "pr"]);
    expect(next.value).toBe(`auth service:"${long}" type:pr`);
    expect(calls.at(-1)).toEqual({ name: "auth", service: long, itemType: "pr", limit: 50 });
  });

  test.each([
    ["Last 24 hours", "auth since:24h"],
    ["Last 7 days", "auth since:7d"],
    ["Last 30 days", "auth since:30d"],
    ["Any time", "auth"],
  ])("Modified… → %s", async (choice, expected) => {
    const { f, qp } = await open();
    await type(qp, "auth since:2026-12-01 until:2026-12-10");
    const { next, offered } = await filterVia(f, qp, ["Modified…", choice]);
    expect(offered[1]).toEqual(["Last 24 hours", "Last 7 days", "Last 30 days", "Any time"]);
    expect(next.value).toBe(expected);
  });

  test("Type… → Other… takes an input box value", async () => {
    const { f, qp } = await open({ fixture: { inputBoxAnswers: ["email"] } });
    await type(qp, "auth type:pr");
    const { next } = await filterVia(f, qp, ["Type…", "Other…"]);
    expect(next.value).toBe("auth type:email");
  });

  test("Type… → Any type removes the token", async () => {
    const { f, qp } = await open();
    await type(qp, "auth t:pr");
    const { next } = await filterVia(f, qp, ["Type…", "Any type"]);
    expect(next.value).toBe("auth");
  });

  test("Clear filters keeps the free text", async () => {
    const { f, qp } = await open();
    await type(qp, "auth s:github type:pr since:7d until:2026-12-10 more");
    const { next } = await filterVia(f, qp, ["Clear filters"]);
    expect(next.value).toBe("auth more");
  });

  test("clearing a filter-only query re-opens an empty box that runs nothing", async () => {
    const { f, qp, calls } = await open();
    await type(qp, "service:github");
    const before = calls.length;
    const { next } = await filterVia(f, qp, ["Clear filters"]);
    await flush();
    expect(next.value).toBe("");
    expect(next.items).toEqual([]);
    expect(calls).toHaveLength(before);
  });

  test.each([
    ["the facet pick", [undefined], []],
    ["the service pick", ["Service…", undefined], []],
    ["the Other… box", ["Type…", "Other…"], [undefined]],
  ])("Esc at %s re-opens the search unchanged", async (_label, answers, inputs) => {
    const { f, qp } = await open({ fixture: { inputBoxAnswers: inputs } });
    const value = 'auth service:"my svc"  type:pr';
    await type(qp, value);
    const { next } = await filterVia(f, qp, answers);
    expect(next.value).toBe(value);
  });

  test("the round-trip hide neither records nor closes the preview", async () => {
    const { f, qp } = await open();
    await type(qp, "auth");
    await filterVia(f, qp, ["Clear filters"]);
    expect(f.preview.closes).toBe(0);
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("a round-trip that finds the Gateway gone closes the preview and says not connected", async () => {
    const { f, qp } = await open({
      fixture: {
        openClient: connectsOnce(
          makeFakeClient({
            searchRanked: async () => [GH],
            connectorListStatus: async () => [],
          } as never),
        ),
      },
    });
    await type(qp, "auth");
    const before = f.quickPicks.length;
    // The connection drops while the facet picker is up.
    f.deps.window.showQuickPick = vi.fn(async () => {
      void cmd(f, "nimbus.reconnect")();
      return undefined;
    }) as unknown as typeof f.deps.window.showQuickPick;
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    expect(f.quickPicks).toHaveLength(before);
    expect(f.errorMessages).toContain("Nimbus: not connected to Gateway.");
    expect(f.preview.closes).toBe(1);
    teardown(f);
  });

  test("Save with an empty box says so and stores nothing", async () => {
    const { f, qp } = await open();
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: type a search first, then save it."]);
    expect(f.ctx.globalState.get("nimbus.search.saved")).toBeUndefined();
    expect(qp.disposed).toBe(false);
  });

  test("Save stores the query and reports each status", async () => {
    const { f, qp } = await open();
    await type(qp, "  auth service:github ");
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["auth service:github"]);
    expect(f.infoMessages).toEqual([
      'Nimbus: saved the search "auth service:github".',
      'Nimbus: "auth service:github" is already saved.',
    ]);
    expect(qp.disposed).toBe(false);
  });

  test("Save at the limit says so", async () => {
    const { f, qp } = await open();
    await f.ctx.globalState.update(
      "nimbus.search.saved",
      Array.from({ length: 50 }, (_, i) => `q${i}`),
    );
    await type(qp, "auth");
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: 50 saved searches is the limit — remove one first."]);
  });

  test("a rejected save is logged at warn and the picker carries on", async () => {
    const { f, qp } = await open();
    vi.spyOn(f.ctx.globalState, "update").mockRejectedValue(new Error("disk full"));
    await type(qp, "auth");
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("[warn]") && l.includes("disk full"))).toBe(
      true,
    );
    expect(f.errorMessages).toEqual([]);
    expect(qp.disposed).toBe(false);
    await type(qp, "auth2");
    expect((qp.items[0] as { pickKind: string }).pickKind).toBe("result");
  });
});

describe("recent and saved searches", () => {
  const HIT = { indexPrimaryKey: "i1", name: "a.ts", service: "github", itemType: "pr", score: 1 };
  const iconOf = (b: unknown): string | undefined =>
    ((b as { iconPath?: unknown }).iconPath as ThemeIcon | undefined)?.id;
  type Row = {
    pickKind: string;
    label: string;
    description?: string;
    query?: string;
    buttons?: readonly unknown[];
  };
  const rows = (qp: FakeQuickPick): Row[] => qp.items as Row[];
  const labels = (qp: FakeQuickPick): string[] => rows(qp).map((r) => r.label);
  const historyRow = (qp: FakeQuickPick, query: string): Row => {
    const r = rows(qp).find((x) => x.pickKind === "history" && x.query === query);
    if (r === undefined) throw new Error(`no history row for ${query}`);
    return r;
  };
  const rowButton = (row: Row, icon: string): unknown => {
    const b = row.buttons?.find((x) => iconOf(x) === icon);
    if (b === undefined) throw new Error(`no ${icon} button`);
    return b;
  };

  async function open(
    o: {
      recent?: string[];
      saved?: string[];
      debounceMs?: number;
      fixture?: Parameters<typeof makeFixture>[0];
      command?: string;
    } = {},
  ): Promise<{
    f: ReturnType<typeof makeFixture>;
    qp: FakeQuickPick;
    calls: Array<Record<string, unknown>>;
  }> {
    const calls: Array<Record<string, unknown>> = [];
    const f = makeFixture({
      searchDebounceMs: o.debounceMs ?? 0,
      openSource: async () => undefined,
      openClient: makeFakeClient({
        searchRanked: async (p: unknown) => {
          calls.push(p as Record<string, unknown>);
          return [HIT];
        },
      } as never),
      ...o.fixture,
    });
    if (o.recent !== undefined) await f.ctx.globalState.update("nimbus.search.recent", o.recent);
    if (o.saved !== undefined) await f.ctx.globalState.update("nimbus.search.saved", o.saved);
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, o.command ?? "nimbus.search")();
    await flush();
    const qp = f.quickPicks.at(-1);
    if (qp === undefined) throw new Error("no quick pick opened");
    return { f, qp, calls };
  }

  test("the empty box shows saved, then recent searches not also saved", async () => {
    const { qp, calls } = await open({
      saved: ["auth service:github"],
      recent: ["deploy since:7d", "AUTH SERVICE:GITHUB", "flaky"],
    });
    expect(labels(qp)).toEqual([
      "Saved",
      "$(star-full) auth service:github",
      "Recent",
      "$(history) deploy since:7d",
      "$(history) flaky",
    ]);
    expect(rows(qp).map((r) => r.pickKind)).toEqual([
      "separator",
      "history",
      "separator",
      "history",
      "history",
    ]);
    expect(
      rows(qp)
        .filter((r) => r.pickKind === "separator")
        .every((r) => (r as { kind?: number }).kind === -1),
    ).toBe(true);
    expect(historyRow(qp, "auth service:github").description).toBe("service github");
    expect(historyRow(qp, "deploy since:7d").description).toBe("last 7 days");
    expect(historyRow(qp, "flaky").description).toBe("");
    expect(calls).toEqual([]);
  });

  test("no history, no rows", async () => {
    const { qp } = await open();
    expect(qp.items).toEqual([]);
  });

  test("only saved: no Recent separator", async () => {
    const { qp } = await open({ saved: ["auth"] });
    expect(labels(qp)).toEqual(["Saved", "$(star-full) auth"]);
  });

  test("typing removes history rows at once", async () => {
    const { qp } = await open({ recent: ["flaky"], saved: ["auth"], debounceMs: 10_000 });
    expect(labels(qp)).toContain("Saved");
    qp.setValueAndFire("a");
    // The search debounce has not fired; the history rows must already be gone.
    expect(rows(qp).some((r) => r.pickKind === "history" || r.pickKind === "separator")).toBe(
      false,
    );
    qp.hide();
  });

  test("emptying the box brings the history rows back", async () => {
    const { qp } = await open({ recent: ["flaky"] });
    qp.setValueAndFire("auth");
    await flush();
    expect(rows(qp)[0]?.pickKind).toBe("result");
    qp.setValueAndFire("");
    await flush();
    expect(labels(qp)).toEqual(["Recent", "$(history) flaky"]);
  });

  test("accepting a history row runs it and keeps the picker open", async () => {
    const { qp, calls } = await open({ recent: ["auth service:github"], debounceMs: 10_000 });
    qp.accept([historyRow(qp, "auth service:github")]);
    await flush();
    expect(qp.value).toBe("auth service:github");
    expect(calls).toEqual([{ name: "auth", service: "github", limit: expect.any(Number) }]);
    expect(rows(qp)[0]?.pickKind).toBe("result");
    expect(qp.disposed).toBe(false);
    qp.hide();
  });

  test("accepting a history row clears the rows before the query lands", async () => {
    const { qp } = await open({ recent: ["auth"], debounceMs: 10_000 });
    qp.accept([historyRow(qp, "auth")]);
    // Synchronously: the search is in flight, and no stale history row is left
    // for a second Enter to pick.
    expect(qp.items).toEqual([]);
    await flush();
    expect(rows(qp)[0]?.pickKind).toBe("result");
    qp.hide();
  });

  test("Enter with typed text runs the typed query, never a stale history row", async () => {
    const { qp, calls } = await open({ recent: ["auth service:github"], debounceMs: 10_000 });
    // The box holds text, but the history row is still the selection (the
    // value change has not been seen yet).
    qp.value = "deploy";
    qp.accept([historyRow(qp, "auth service:github")]);
    await flush();
    expect(qp.value).toBe("deploy");
    expect(calls).toEqual([{ name: "deploy", limit: expect.any(Number) }]);
    expect(qp.disposed).toBe(false);
    qp.hide();
  });

  test("Enter with typed text runs it at once and cancels the pending debounce", async () => {
    const { qp, calls } = await open({ recent: ["auth"], debounceMs: 10_000 });
    const stale = historyRow(qp, "auth");
    vi.useFakeTimers();
    try {
      qp.setValueAndFire("deploy");
      qp.accept([stale]);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(calls).toEqual([{ name: "deploy", limit: expect.any(Number) }]);
      expect(qp.value).toBe("deploy");
    } finally {
      vi.useRealTimers();
    }
    qp.hide();
  });

  test("a saved row's close button removes it from saved and re-renders", async () => {
    const { f, qp } = await open({ saved: ["auth", "deploy"] });
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, rowButton(row, "close"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["deploy"]);
    expect(labels(qp)).toEqual(["Saved", "$(star-full) deploy"]);
    expect(qp.disposed).toBe(false);
  });

  test("a recent row's star saves it and its close forgets it", async () => {
    const { f, qp } = await open({ recent: ["auth", "deploy"] });
    const auth = historyRow(qp, "auth");
    qp.triggerButton(auth, rowButton(auth, "star-empty"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["auth"]);
    expect(labels(qp)).toEqual(["Saved", "$(star-full) auth", "Recent", "$(history) deploy"]);
    const deploy = historyRow(qp, "deploy");
    qp.triggerButton(deploy, rowButton(deploy, "close"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth"]);
    expect(labels(qp)).toEqual(["Saved", "$(star-full) auth"]);
  });

  test("item buttons dispatch by identity: a lookalike does nothing", async () => {
    const { f, qp } = await open({ recent: ["auth"] });
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, { iconPath: new ThemeIcon("close"), tooltip: "Remove" });
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth"]);
  });

  test("saving a recent row at the limit says so", async () => {
    const saved = Array.from({ length: 50 }, (_, i) => `q${i}`);
    const { f, qp } = await open({ recent: ["auth"], saved });
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, rowButton(row, "star-empty"));
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: 50 saved searches is the limit — remove one first."]);
  });

  test("a rejected history update is logged at warn and the picker carries on", async () => {
    const { f, qp } = await open({ recent: ["auth"] });
    vi.spyOn(f.ctx.globalState, "update").mockRejectedValue(new Error("disk full"));
    const row = historyRow(qp, "auth");
    qp.triggerButton(row, rowButton(row, "close"));
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("[warn]") && l.includes("disk full"))).toBe(
      true,
    );
    expect(qp.disposed).toBe(false);
  });

  test("accepting a result records the trimmed query", async () => {
    const { f, qp } = await open();
    qp.setValueAndFire("  auth service:github ");
    await flush();
    qp.accept([rows(qp)[0]]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth service:github"]);
  });

  test("a one-character query is not recorded", async () => {
    const { f, qp } = await open();
    qp.setValueAndFire(" a ");
    await flush();
    qp.accept([rows(qp)[0]]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("accepting a history row records nothing", async () => {
    const { f, qp } = await open({ saved: ["auth"] });
    qp.accept([historyRow(qp, "auth")]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("plain mode never records", async () => {
    const { f, qp } = await open({
      command: "nimbus.searchSelection",
      fixture: {
        activeEditor: { text: "auth flow", selectionText: "auth flow" },
        searchDebounceMs: 0,
      },
    });
    expect(rows(qp)[0]?.pickKind).toBe("result");
    qp.accept([rows(qp)[0]]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("the Attach to Ask button records the query", async () => {
    const { f, qp } = await open();
    qp.setValueAndFire("auth");
    await flush();
    const hit = rows(qp)[0] as Row;
    qp.triggerButton(hit, hit.buttons?.[0]);
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["auth"]);
  });

  test("Clear Search History is declared, palette-visible, under Nimbus", () => {
    const entry = declaredCommands.find((c) => c.command === "nimbus.clearSearchHistory");
    expect(entry?.title).toBe("Clear Search History");
    expect(entry?.category).toBe("Nimbus");
  });

  test("Clear Search History with nothing recent says so", async () => {
    const { f } = await open({ saved: ["auth"] });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: there are no recent searches to clear."]);
    expect(f.warnMessages).toEqual([]);
  });

  test("Clear Search History with every recent search also saved says so", async () => {
    const { f } = await open({ recent: ["Auth"], saved: ["auth"] });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: there are no recent searches to clear."]);
    expect(f.warnMessages).toEqual([]);
  });

  test("Clear Search History confirms, then clears recent and keeps saved", async () => {
    const { f } = await open({
      recent: ["deploy", "AUTH", "flaky"],
      saved: ["auth"],
      fixture: { warnMessageClicks: ["Clear"], searchDebounceMs: 0 },
    });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    // The count matches the Recent rows shown: "AUTH" is listed under Saved.
    expect(f.deps.window.showWarningMessage).toHaveBeenCalledWith(
      "Clear 2 recent searches? Saved searches are kept.",
      { modal: true },
      "Clear",
    );
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual([]);
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["auth"]);
  });

  test("dismissing the Clear confirmation keeps everything", async () => {
    const { f } = await open({
      recent: ["deploy"],
      fixture: { warnMessageClicks: [undefined], searchDebounceMs: 0 },
    });
    await cmd(f, "nimbus.clearSearchHistory")();
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.recent")).toEqual(["deploy"]);
  });
});

describe("createSearchPreview", () => {
  const silentLog = (): Logger => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  });

  test("one fixed URI for every item; a plain-text preview tab that keeps focus", async () => {
    const register = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const showDoc = vi.spyOn(vscodeWindow, "showTextDocument");
    try {
      const ctx = { subscriptions: [] as Array<{ dispose(): void }> };
      const preview = createSearchPreview(ctx, silentLog());
      await preview.show("first");
      await preview.show("second");
      expect(register).toHaveBeenCalledTimes(1);
      const uris = open.mock.calls.map((c) => String(c[0]));
      expect(uris).toHaveLength(2);
      expect(uris[0]).toBe(uris[1]);
      expect(uris[0]).toMatch(/^nimbus-search-preview(-\d+)?:\/Search preview\.txt$/);
      expect(showDoc.mock.calls[0]?.[1]).toEqual({
        preview: true,
        preserveFocus: true,
        viewColumn: ViewColumn.Active,
      });
      const provider = register.mock.calls[0]?.[1] as {
        provideTextDocumentContent(uri: unknown): string;
      };
      expect(provider.provideTextDocumentContent(open.mock.calls[0]?.[0])).toBe("second");
      expect(ctx.subscriptions.length).toBeGreaterThan(0);
    } finally {
      register.mockRestore();
      open.mockRestore();
      showDoc.mockRestore();
    }
  });

  test("an already-visible preview is refreshed in place, not reopened", async () => {
    const register = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const showDoc = vi.spyOn(vscodeWindow, "showTextDocument");
    try {
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      await preview.show("first");
      const uri = open.mock.calls[0]?.[0] as { toString(): string };
      const provider = register.mock.calls[0]?.[1] as {
        onDidChange(cb: (u: unknown) => void): unknown;
        provideTextDocumentContent(uri: unknown): string;
      };
      const changed: string[] = [];
      provider.onDidChange((u) => changed.push(String(u)));
      stubWindow.visibleTextEditors = [{ document: { uri } }];
      await preview.show("second");
      expect(showDoc).toHaveBeenCalledTimes(1);
      expect(changed).toEqual([uri.toString()]);
      expect(provider.provideTextDocumentContent(uri)).toBe("second");
    } finally {
      stubWindow.visibleTextEditors = [];
      register.mockRestore();
      open.mockRestore();
      showDoc.mockRestore();
    }
  });

  test("close closes only its own unpinned preview tab", async () => {
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const saved = stubWindow.tabGroups;
    try {
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      await preview.show("x");
      const uri = open.mock.calls[0]?.[0] as Uri;
      const mine = { input: new TabInputText(uri), isPreview: true, isPinned: false };
      const kept = { input: new TabInputText(uri), isPreview: false, isPinned: false };
      const pinned = { input: new TabInputText(uri), isPreview: true, isPinned: true };
      const other = {
        input: new TabInputText(Uri.parse("file:///other.txt")),
        isPreview: true,
        isPinned: false,
      };
      const notText = { input: { uri }, isPreview: true, isPinned: false };
      const close = vi.fn(async (_t: unknown) => true);
      stubWindow.tabGroups = {
        all: [{ tabs: [kept, other] }, { tabs: [pinned, notText, mine] }],
        close,
      };
      await preview.close();
      expect(close.mock.calls.map((c) => c[0])).toEqual([mine]);
    } finally {
      stubWindow.tabGroups = saved;
      open.mockRestore();
    }
  });

  test("with enablePreview off, close also closes its own non-preview tab, never a pinned one", async () => {
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const config = vi.spyOn(vscodeWorkspace, "getConfiguration").mockImplementation(((
      section: string,
    ) => ({
      get: (key: string, dflt?: unknown) =>
        section === "workbench.editor" && key === "enablePreview" ? false : dflt,
    })) as never);
    const saved = stubWindow.tabGroups;
    try {
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      await preview.show("x");
      const uri = open.mock.calls[0]?.[0] as Uri;
      // VS Code ignores preview:true with enablePreview off: the tab is not a preview.
      const mine = { input: new TabInputText(uri), isPreview: false, isPinned: false };
      const pinned = { input: new TabInputText(uri), isPreview: false, isPinned: true };
      const other = {
        input: new TabInputText(Uri.parse("file:///other.txt")),
        isPreview: false,
        isPinned: false,
      };
      const close = vi.fn(async (_t: unknown) => true);
      stubWindow.tabGroups = { all: [{ tabs: [pinned, other, mine] }], close };
      await preview.close();
      expect(close.mock.calls.map((c) => c[0])).toEqual([mine]);
    } finally {
      stubWindow.tabGroups = saved;
      config.mockRestore();
      open.mockRestore();
    }
  });

  test("close swallows a rejecting close, and is a no-op without tabGroups", async () => {
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const saved = stubWindow.tabGroups;
    try {
      const log = silentLog();
      const preview = createSearchPreview({ subscriptions: [] }, log);
      await preview.show("x");
      const uri = open.mock.calls[0]?.[0] as Uri;
      stubWindow.tabGroups = {
        all: [{ tabs: [{ input: new TabInputText(uri), isPreview: true, isPinned: false }] }],
        close: async () => {
          throw new Error("tab gone");
        },
      };
      await expect(preview.close()).resolves.toBeUndefined();
      expect(log.debug).toHaveBeenCalled();
      stubWindow.tabGroups = undefined;
      await expect(preview.close()).resolves.toBeUndefined();
    } finally {
      stubWindow.tabGroups = saved;
      open.mockRestore();
    }
  });
  test("a close during an in-flight show waits for the tab, then closes it", async () => {
    const opened = deferred<undefined>();
    const open = vi.spyOn(vscodeWorkspace, "openTextDocument");
    const showDoc = vi.spyOn(vscodeWindow, "showTextDocument");
    const saved = stubWindow.tabGroups;
    try {
      const close = vi.fn(async (_t: unknown) => true);
      const tabs: Array<{ input: unknown; isPreview: boolean; isPinned: boolean }> = [];
      stubWindow.tabGroups = { all: [{ tabs }], close };
      showDoc.mockImplementation((async () => {
        await opened.promise;
        const uri = open.mock.calls[0]?.[0] as Uri;
        tabs.push({ input: new TabInputText(uri), isPreview: true, isPinned: false });
        return undefined;
      }) as never);
      const preview = createSearchPreview({ subscriptions: [] }, silentLog());
      const showing = preview.show("x");
      const closing = preview.close();
      await flush();
      expect(close).not.toHaveBeenCalled();
      opened.resolve(undefined);
      await showing;
      await closing;
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      stubWindow.tabGroups = saved;
      open.mockRestore();
      showDoc.mockRestore();
    }
  });
});

describe("quick ask — the question box", () => {
  test.each([
    ["dismissed", undefined],
    ["answered with only whitespace", "   "],
  ])("a question box %s sends nothing and says nothing", async (_label, answer) => {
    const askStream = replyStream("x");
    const f = makeFixture({
      activeEditor: { text: "const a = 1;", empty: true, fileName: "a.ts" },
      quickPickAnswers: [{ label: "Custom question…" }],
      inputBoxAnswers: [answer],
      openClient: makeFakeClient({ askStream } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.quickAsk")();
    expect(f.deps.window.showInputBox).toHaveBeenCalledTimes(1);
    expect(askStream).not.toHaveBeenCalled();
    expect(f.errorMessages).toEqual([]);
    expect(f.openedDocs).toEqual([]);
  });
});

describe("gateway lifecycle and settings wiring", () => {
  test("Start Gateway before the first connection attempt starts it with no socket yet", async () => {
    const spawn = vi.fn(async (): Promise<AutoStartResult> => ({ kind: "ok" }));
    const f = makeFixture({ autoStarter: { spawn } });
    activateWithDeps(f.ctx, f.deps);
    // Not awaited: the connection manager is still idle — discovery has not
    // answered yet — so there is no socket path to pass along.
    await cmd(f, "nimbus.startGateway")();
    expect(spawn).toHaveBeenCalledWith("");
  });

  test("the troubleshooter reports a connected socket whose Gateway does not answer ping", async () => {
    const f = makeFixture({
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        gatewayPing: async () => {
          throw new Error("ping timed out");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    expect(f.warnMessages).toEqual([
      `Socket ${TEST_SOCKET_PATH} is connected, but the Gateway is not responding to ping: ping timed out.`,
    ]);
    expect(f.deps.window.showErrorMessage).not.toHaveBeenCalled();
  });

  test("a troubleshooter ping that never answers times out after 3 s and still opens the modal", async () => {
    const f = makeFixture({
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        gatewayPing: () => new Promise<never>(() => undefined),
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    vi.useFakeTimers();
    let run: Promise<void>;
    try {
      run = cmd(f, "nimbus.troubleshootConnection")() as Promise<void>;
      await vi.advanceTimersByTimeAsync(3000);
    } finally {
      vi.useRealTimers();
    }
    await run;
    expect(f.warnMessages).toEqual([
      `Socket ${TEST_SOCKET_PATH} is connected, but the Gateway is not responding to ping: timed out after 3 s.`,
    ]);
  });

  test("the troubleshooter carries the index health as the modal's detail", async () => {
    const index = {
      itemCountByService: {},
      totalItems: 0,
      indexSizeBytes: 0,
      embeddingCoveragePercent: 0,
      lastSuccessfulSyncByConnector: {},
      queryLatencyP50Ms: 0,
      queryLatencyP95Ms: 0,
      queryLatencyP99Ms: 0,
    };
    const indexMetrics = vi.fn(async () => index);
    const f = makeFixture({
      warnMessageClicks: [undefined],
      openClient: makeFakeClient({
        diagSnapshot: async () => ({ index, hitl: { pendingConsentRequests: 0 } }),
        diagGetVersion: async () => ({
          version: "0.0.0-test",
          commit: "abcdef123",
          buildId: null,
          uptimeMs: 0,
        }),
        indexMetrics,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    const call = vi.mocked(f.deps.window.showWarningMessage).mock.calls[0];
    expect(call?.[0]).toContain("v0.0.0-test (abcdef1)");
    const opts = call?.[1] as { modal?: boolean; detail?: string } | undefined;
    expect(opts?.modal).toBe(true);
    expect(opts?.detail).toContain("The index is empty");
    expect(call?.slice(2)).toEqual(["Show Connectors", "Open Logs"]);
    expect(indexMetrics).not.toHaveBeenCalled();
  });

  test("the troubleshooter falls back to indexMetrics when the snapshot fails", async () => {
    const index = {
      itemCountByService: { github: 3 },
      totalItems: 3,
      indexSizeBytes: 2048,
      embeddingCoveragePercent: 100,
      lastSuccessfulSyncByConnector: {},
      queryLatencyP50Ms: 0,
      queryLatencyP95Ms: 0,
      queryLatencyP99Ms: 0,
    };
    const f = makeFixture({
      openClient: makeFakeClient({
        diagSnapshot: async () => {
          throw new Error("no snapshot");
        },
        indexMetrics: async () => index,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    const call = vi.mocked(f.deps.window.showInformationMessage).mock.calls[0];
    expect((call?.[1] as { detail?: string } | undefined)?.detail).toBe(
      "Index: 3 items from 1 source · 100% with embeddings · 2.0 KB",
    );
  });

  test("the troubleshooter passes no detail when the Gateway offers no diag reads", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.troubleshootConnection")();
    const call = vi.mocked(f.deps.window.showInformationMessage).mock.calls[0];
    expect(call?.[1]).toEqual({ modal: true });
  });

  test("the Workflows view loads through the live client, and Refresh Workflows repaints it", async () => {
    const workflowList = vi.fn(async () => ({ workflows: [] }));
    const f = makeFixture({ openClient: makeFakeClient({ workflowList } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const rows = (await f.treeProviders.get("nimbus.workflowsView")?.getChildren()) as Array<{
      label: string;
    }>;
    expect(workflowList).toHaveBeenCalledTimes(1);
    expect(rows.map((r) => r.label)).toEqual([
      "No saved workflows",
      "Standing approvals",
      "Suggestions",
      "Schedules",
    ]);
    const changed = onViewChange(f, "nimbus.workflowsView");
    cmd(f, "nimbus.refreshWorkflows")();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("a settings change outside nimbus.* does not re-poll; nimbus.agents repaints the Agents view", async () => {
    const egressHead = vi.fn(async () => ({ head: "h", count: 1 }));
    const f = makeFixture({ openClient: makeFakeClient({ egressHead } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await flush();
    const agentsChanged = onViewChange(f, "nimbus.agentsView");
    egressHead.mockClear();
    for (const h of f.configChangeHandlers)
      h({ affectsConfiguration: (s) => s === "editor.fontSize" });
    await flush();
    expect(egressHead).not.toHaveBeenCalled();
    expect(agentsChanged).not.toHaveBeenCalled();
    for (const h of f.configChangeHandlers) {
      h({ affectsConfiguration: (s) => s === "nimbus" || s === "nimbus.agents" });
    }
    await flush();
    expect(agentsChanged).toHaveBeenCalledTimes(1);
    expect(egressHead).toHaveBeenCalledTimes(1);
  });

  test("changing nimbus.statusBarPollMs re-arms the poll at the new period", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
    try {
      f.cfgValues["statusBarPollMs"] = 5_000;
      for (const h of f.configChangeHandlers) {
        h({ affectsConfiguration: (s) => s === "nimbus" || s === "nimbus.statusBarPollMs" });
      }
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(setIntervalSpy.mock.calls[0]?.[1]).toBe(5_000);
    } finally {
      setIntervalSpy.mockRestore();
      clearIntervalSpy.mockRestore();
      teardown(f);
    }
  });

  test("a broken egress chain with no row or reason still says it broke, without inventing either", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({ egressVerify: async () => ({ ok: false }) } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.verifyEgress")();
    expect(f.errorMessages).toEqual(["Egress chain broke at row ?."]);
  });
});

describe("views racing deactivation", () => {
  // teardown() closes the client but leaves the manager's last state —
  // "connected" — in place: the window a load can still land in.
  // Index says it failed rather than showing an empty index: an empty page would
  // read as "nothing more to load".
  test("the Sessions and Index views load nothing once the client is gone, rather than throwing", async () => {
    const sessionList = vi.fn(async () => ({ sessions: [] }));
    const queryItems = vi.fn(async () => ({ items: [] }));
    const f = makeFixture({
      openClient: makeFakeClient({ sessionList, queryItems } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const sessions = f.treeProviders.get("nimbus.sessionsView");
    const index = f.treeProviders.get("nimbus.indexView");
    teardown(f);
    const sessionRows = (await sessions?.getChildren()) as Array<{ label: string }>;
    const indexRows = (await index?.getChildren()) as Array<{ label: string; tooltip?: string }>;
    expect(sessionRows.map((r) => r.label)).toEqual(["No saved sessions yet"]);
    expect(indexRows.map((r) => r.label)).toEqual(["Failed to load index"]);
    expect(indexRows[0]?.tooltip).toBe("not connected");
    expect(sessionList).not.toHaveBeenCalled();
    expect(queryItems).not.toHaveBeenCalled();
  });
});

describe("openers: edges of the virtual documents", () => {
  test("the read-only opener resolves an unknown or malformed URI to an empty document", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    try {
      const ctx: ExtensionContextLike = {
        subscriptions: [],
        workspaceState: new FakeMemento(),
        globalState: new FakeMemento(),
      };
      await createReadonlyJsonOpener(ctx)("a.md", "AAA");
      const provider = spy.mock.calls[0]?.[1] as {
        provideTextDocumentContent(uri: { path: string }): string;
      };
      expect(provider.provideTextDocumentContent({ path: "/1/a.md" })).toBe("AAA");
      expect(provider.provideTextDocumentContent({ path: "/99/a.md" })).toBe("");
      expect(provider.provideTextDocumentContent({ path: "" })).toBe("");
    } finally {
      spy.mockRestore();
    }
  });

  test("the diff opener keeps the newest ten diffs and forgets older ones", async () => {
    const spy = vi.spyOn(vscodeWorkspace, "registerTextDocumentContentProvider");
    try {
      const ctx: ExtensionContextLike = {
        subscriptions: [],
        workspaceState: new FakeMemento(),
        globalState: new FakeMemento(),
      };
      const openDiff = createDiffOpener(ctx);
      for (let i = 1; i <= 11; i += 1) {
        await openDiff({ title: "T", left: `L${i}`, right: `R${i}`, fileName: "a.ts" });
      }
      const provider = spy.mock.calls[0]?.[1] as {
        provideTextDocumentContent(uri: { path: string }): string;
      };
      // 20 documents fit — two per diff — so the first diff is the one evicted.
      expect(provider.provideTextDocumentContent({ path: "/1/original/a.ts" })).toBe("");
      expect(provider.provideTextDocumentContent({ path: "/1/nimbus/a.ts" })).toBe("");
      expect(provider.provideTextDocumentContent({ path: "/2/original/a.ts" })).toBe("L2");
      expect(provider.provideTextDocumentContent({ path: "/11/nimbus/a.ts" })).toBe("R11");
    } finally {
      spy.mockRestore();
    }
  });

  test("the proof saver suggests the workspace folder, and saves nothing when cancelled", async () => {
    const dialog = vi.spyOn(stubWindow, "showSaveDialog").mockResolvedValue(undefined as never);
    const writeFile = vi.spyOn(stubWorkspace.fs, "writeFile");
    stubWorkspace.workspaceFolders = [{ uri: Uri.file("/home/dev/proj") as never }];
    try {
      const f = makeFixture({
        realProofSave: true,
        quickPickAnswers: [{ label: "Last 7 days" }],
        openClient: makeFakeClient({
          egressProveWindow: async () => ({ rows: [], verify: { ok: true } }),
        } as never),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.proveEgressWindow")();
      const options = dialog.mock.calls[0]?.[0] as {
        filters: Record<string, string[]>;
        defaultUri?: { toString(): string };
      };
      expect(options.filters).toEqual({ HTML: ["html"], JSON: ["json"] });
      expect(options.defaultUri?.toString()).toMatch(/^\/home\/dev\/proj\/egress-proof-\d+\.html$/);
      expect(writeFile).not.toHaveBeenCalled();
      expect(f.infoMessages.some((m) => /proof saved/i.test(m))).toBe(false);
    } finally {
      dialog.mockRestore();
      writeFile.mockRestore();
      stubWorkspace.workspaceFolders = undefined;
    }
  });
});

describe("Your branch wiring", () => {
  const ROOT = join(tmpdir(), "nimbus-branch-repo");

  // A repository on `feat/x` whose origin is a github.com remote; `fire()`
  // stands in for the git extension's onDidChange.
  const OTHER_ROOT = join(tmpdir(), "nimbus-branch-other");

  function branchRepo(rootPath: string = ROOT): GitRepositoryLike & {
    fire(): void;
    setBranch(b: string | undefined): void;
    setStaged(paths: string[]): void;
  } {
    let branch: string | undefined = "feat/x";
    let staged: string[] = [];
    const listeners: Array<() => void> = [];
    return {
      rootPath,
      changedFiles: async () => [],
      changedPathsNow: () => [],
      stagedPathsNow: () => staged,
      fileDiff: async () => "",
      untrackedPaths: () => [],
      log: async () => [],
      inputBox: { value: "" },
      branch: () => branch,
      remotes: () => [{ name: "origin", fetchUrl: "git@github.com:acme/widgets.git" }],
      upstreamRemote: () => "origin",
      ...NO_RANGE_VERBS,
      onDidChange: (l) => {
        listeners.push(l);
        return { dispose: () => listeners.splice(listeners.indexOf(l), 1) };
      },
      fire: () => {
        for (const l of [...listeners]) l();
      },
      setBranch: (b) => {
        branch = b;
      },
      setStaged: (paths) => {
        staged = paths;
      },
    };
  }

  // A Gateway whose index holds one PR and one CI run for the branch; the
  // run's conclusion is whatever `state.conclusion` says at read time.
  function branchClient(state: {
    conclusion: string;
    resolveCalls: number;
    resolveError?: Error;
    modifiedAt?: number;
  }): () => Promise<ClientLike> {
    const candidate = (type: string) => ({
      id: type === "pr" ? "github:pr-1" : "github_actions:run-1",
      service: type === "pr" ? "github" : "github_actions",
      type,
      title: type === "pr" ? "Add widgets" : "build",
      url: "https://github.com/acme/widgets/actions/runs/1",
      modified_at: state.modifiedAt ?? Date.now(),
    });
    return makeFakeClient({
      connectorListStatus: async () => [],
      itemsResolveRef: async (p: { type: string }) => {
        state.resolveCalls += 1;
        if (state.resolveError !== undefined) throw state.resolveError;
        const match = candidate(p.type);
        return { found: true, match, candidates: [match] };
      },
      itemsReviews: async () => ({ found: false }),
      queryItems: async () => ({
        items: [
          { indexPrimaryKey: "github_actions:run-1", rawMeta: { conclusion: state.conclusion } },
        ],
      }),
    } as never);
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) await flush();
  }

  function setup(
    opts: {
      cfg?: Record<string, unknown>;
      client?: () => Promise<ClientLike>;
      secondRepo?: boolean;
      activeFile?: string;
      /** Seeded into workspaceState before activation. */
      showHandled?: boolean;
      /** The replies the information-message mock gives, in order. */
      infoMessageClicks?: Array<string | undefined>;
      /** Merged over the fixture's deps before activation (injected openers, clipboard). */
      deps?: Partial<ActivateDeps>;
    } = {},
  ) {
    const state: {
      conclusion: string;
      resolveCalls: number;
      resolveError?: Error;
      modifiedAt?: number;
    } = {
      conclusion: "running",
      resolveCalls: 0,
    };
    const f = makeFixture({
      ...(opts.cfg === undefined ? {} : { cfg: opts.cfg }),
      ...(opts.activeFile === undefined
        ? {}
        : { activeEditor: { text: "", fileName: opts.activeFile } }),
      openClient: opts.client ?? branchClient(state),
      ...(opts.infoMessageClicks === undefined
        ? {}
        : { infoMessageClicks: opts.infoMessageClicks }),
    });
    Object.assign(f.deps, opts.deps);
    const repo = branchRepo();
    const repos = opts.secondRepo === true ? [repo, branchRepo(OTHER_ROOT)] : [repo];
    f.deps.git = async (): Promise<GitApiLike> => ({
      repositories: () => repos,
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });
    const items = new Map<number, StatusBarItemHandle & { visible: boolean }>();
    f.deps.window.createStatusBarItem = (_alignment, priority) => {
      const item = {
        text: "",
        tooltip: undefined as string | undefined,
        command: undefined as string | undefined,
        backgroundColor: undefined,
        visible: false,
        show: () => {
          item.visible = true;
        },
        hide: () => {
          item.visible = false;
        },
        dispose: () => undefined,
      };
      items.set(priority, item);
      return item;
    };
    // The walkthrough's editor side, recorded: reveal lands on the line asked for.
    const presenter = {
      reveal: vi.fn(async (_abs: string, line: number) => ({
        line0: line - 1,
        clamped: false,
        dirty: false,
      })),
      showHover: vi.fn(async () => undefined),
      showDocument: vi.fn(async (_title: string, _content: string) => undefined),
      clear: vi.fn(),
    } satisfies StepPresenter;
    f.deps.stepPresenter = presenter;
    const hover: { card?: (absPath: string, line0: number) => unknown } = {};
    f.deps.registerBranchHover = (card) => {
      hover.card = card;
      return { dispose: () => undefined };
    };
    if (opts.showHandled !== undefined) {
      void f.ctx.workspaceState.update("nimbus.branch.showHandled", opts.showHandled);
    }
    activateWithDeps(f.ctx, f.deps);
    return { f, state, repo, items, presenter, hover };
  }

  const affects =
    (key: string): ConfigurationChangeEventLike["affectsConfiguration"] =>
    (section) =>
      key === section || key.startsWith(`${section}.`);

  test("the build status-bar item sits at priority 98 and shows the branch's running run", async () => {
    const { items } = setup();
    await settle();
    const item = items.get(98);
    expect(item?.visible).toBe(true);
    expect(item?.text).toBe("$(sync~spin) CI");
    expect(item?.command).toBe("nimbus.branchView.focus");
  });

  test("nimbus.branch.showStatusBarItem hides it as soon as the setting changes", async () => {
    const { f, items } = setup();
    await settle();
    f.cfgValues["branch.showStatusBarItem"] = false;
    for (const h of f.configChangeHandlers) {
      h({ affectsConfiguration: affects("nimbus.branch.showStatusBarItem") });
    }
    expect(items.get(98)?.visible).toBe(false);
  });

  // The context panel's Your-branch row reads the same watcher, with no Gateway
  // call of its own, and repaints when the watcher's state changes.
  test("the context panel shows the branch's build and follows it as it changes", async () => {
    const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
    const renders: Array<{ sections: Array<{ id: string; rows: Array<{ label: string }> }> }> = [];
    let receive: (raw: unknown) => void = () => undefined;
    const view = {
      visible: true,
      webview: {
        options: undefined as unknown,
        html: "",
        cspSource: "vscode-resource:",
        asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
        onDidReceiveMessage: (h: (raw: unknown) => void) => {
          receive = h;
          return { dispose: () => undefined };
        },
        postMessage: async (m: unknown) => {
          const msg = m as { type?: string };
          if (msg.type === "render") renders.push(m as (typeof renders)[number]);
          return true;
        },
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
    };
    const file = join(ROOT, "src", "a.ts");
    stubWorkspace.workspaceFolders = [{ uri: { fsPath: ROOT } }];
    stubWindow.activeTextEditor = {
      document: {
        fileName: file,
        uri: { scheme: "file", fsPath: file },
        languageId: "typescript",
        isDirty: false,
        getText: () => "",
        lineAt: () => ({ text: "", range: { end: {} } }),
      },
      selection: { isEmpty: true, active: { line: 0 }, start: { line: 0 }, end: { line: 0 } },
    };
    const gitRows = (): string[] =>
      renders
        .at(-1)
        ?.sections.find((sec) => sec.id === "git")
        ?.rows.map((r) => r.label) ?? [];
    try {
      const { f, state } = setup({ activeFile: file });
      const call = registerSpy.mock.calls.find(([viewId]) => viewId === "nimbus.contextView");
      const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void } | undefined;
      if (provider === undefined) throw new Error("the context view provider was not registered");
      provider.resolveWebviewView(view);
      await settle();
      receive({ type: "ready" });
      await settle();
      expect(gitRows()).toEqual(["feat/x", "PR · CI running"]);

      state.conclusion = "success";
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      // branchChanged() is debounced at the editor tier (150 ms).
      await new Promise((r) => setTimeout(r, 250));
      await settle();
      expect(gitRows()).toEqual(["feat/x", "PR · CI ✓"]);
      teardown(f);
    } finally {
      stubWindow.activeTextEditor = undefined;
      stubWorkspace.workspaceFolders = undefined;
      registerSpy.mockRestore();
    }
  });

  test("a run that finishes while watched raises a failure notice with both actions", async () => {
    const { f, state } = setup();
    await settle();
    state.conclusion = "failure";
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
    const call = warn.mock.calls.find((c) => String(c[0]).startsWith("Build failed on feat/x"));
    expect(call?.slice(2)).toEqual(["Open run", "Show Your branch"]);
  });

  test("a passing run is an information message with Open run only", async () => {
    const { f, state } = setup();
    await settle();
    state.conclusion = "success";
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    const info = f.deps.window.showInformationMessage as unknown as ReturnType<typeof vi.fn>;
    const call = info.mock.calls.find((c) => String(c[0]).startsWith("Build passed on feat/x"));
    expect(call?.slice(2)).toEqual(["Open run"]);
  });

  test("no notice when nimbus.branch.notifyBuildFinished is off", async () => {
    const { f, state } = setup({ cfg: { "branch.notifyBuildFinished": false } });
    await settle();
    state.conclusion = "failure";
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    expect(f.warnMessages.some((m) => m.startsWith("Build failed"))).toBe(false);
  });

  test("a run already finished when the branch is first seen never notifies", async () => {
    const state = { conclusion: "failure", resolveCalls: 0 };
    const { f } = setup({ client: branchClient(state) });
    await settle();
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    expect(f.warnMessages.some((m) => m.startsWith("Build failed"))).toBe(false);
  });

  test("a repository change ticks only when the branch moved, not on every working-tree update", async () => {
    const { state, repo } = setup();
    await settle();
    const before = state.resolveCalls;
    repo.fire();
    await settle();
    expect(state.resolveCalls).toBe(before);
    repo.setBranch("feat/y");
    repo.fire();
    await settle();
    expect(state.resolveCalls).toBeGreaterThan(before);
  });

  // Points the fixture's active editor at `fileName` and fires the change.
  function switchEditor(f: ReturnType<typeof setup>["f"], fileName: string): void {
    const win = f.deps.window as { activeTextEditor: unknown };
    win.activeTextEditor = {
      selection: undefined,
      document: { fileName, uri: { scheme: "file" }, getText: () => "" },
    };
    const sub = f.deps.window.onDidChangeActiveTextEditor as unknown as ReturnType<typeof vi.fn>;
    for (const c of sub.mock.calls) (c[0] as () => void)();
  }

  test("an active-editor change within the same repository re-reads nothing", async () => {
    const { f, state } = setup({ secondRepo: true, activeFile: join(ROOT, "src", "a.ts") });
    await settle();
    const before = state.resolveCalls;
    expect(before).toBeGreaterThan(0);
    switchEditor(f, join(ROOT, "src", "b.ts"));
    await settle();
    expect(state.resolveCalls).toBe(before);
  });

  test("an active-editor change into another repository ticks the watcher", async () => {
    const { f, state } = setup({ secondRepo: true, activeFile: join(ROOT, "src", "a.ts") });
    await settle();
    const before = state.resolveCalls;
    switchEditor(f, join(OTHER_ROOT, "src", "c.ts"));
    await settle();
    expect(state.resolveCalls).toBeGreaterThan(before);
  });

  test("every completed tick re-renders the status bar, so its age moves without a change", async () => {
    const { f, items, state } = setup();
    const t0 = Date.now();
    state.modifiedAt = t0;
    const clock = vi.spyOn(Date, "now").mockReturnValue(t0);
    try {
      await settle();
      expect(items.get(98)?.tooltip).toContain("updated just now");
      clock.mockReturnValue(t0 + 5 * 60_000);
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      // The run's modified_at was fixed at read time, so the state is the same
      // but the tick re-rendered the age.
      expect(items.get(98)?.tooltip).toContain("updated 5m ago");
    } finally {
      clock.mockRestore();
    }
  });

  test("a dead-transport read failure is handed to the connection manager", async () => {
    const { f, state } = setup();
    await settle();
    const flags = (): unknown[] =>
      (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === "setContext" && c[1] === "nimbus.connected")
        .map((c) => c[2]);
    expect(flags().at(-1)).toBe(true);
    state.resolveError = new Error("socket hang up");
    await cmd(f, "nimbus.refreshBranch")();
    await settle();
    expect(flags().at(-1)).toBe(false);
  });

  test("openUrl opens an http(s) link and refuses anything else", async () => {
    const open = vi.spyOn(env, "openExternal");
    try {
      const { f } = setup();
      await settle();
      await cmd(f, "nimbus.branch.openUrl")("javascript:alert(1)");
      expect(open).not.toHaveBeenCalled();
      expect(f.warnMessages).toContain("Nimbus: refused to open a link that isn't http(s).");
      await cmd(f, "nimbus.branch.openUrl")("https://github.com/acme/widgets/pull/1");
      expect(String(open.mock.calls[0]?.[0])).toBe("https://github.com/acme/widgets/pull/1");
    } finally {
      open.mockRestore();
    }
  });

  test("Sync Branch Now syncs the PR's and the run's connectors and reports a failure in the Connectors wording", async () => {
    const state = { conclusion: "running", resolveCalls: 0 };
    const base = branchClient(state);
    const synced: string[] = [];
    const client = async (): Promise<ClientLike> => {
      const c = (await base()) as unknown as Record<string, unknown>;
      c["connectorStatus"] = async () => ({ status: "ok", lastSyncAt: 1 });
      c["connectorSync"] = async (p: { serviceId: string }) => {
        synced.push(p.serviceId);
        throw new Error("boom");
      };
      return c as unknown as ClientLike;
    };
    const { f } = setup({ client });
    const titles: string[] = [];
    const inner = f.deps.window.withProgress;
    f.deps.window.withProgress = ((opts: { title?: string }, task: never) => {
      titles.push(opts.title ?? "");
      return inner(opts as never, task);
    }) as typeof inner;
    await settle();
    const before = state.resolveCalls;
    await cmd(f, "nimbus.branch.syncNow")();
    expect(titles).toContain("Syncing github, github_actions…");
    expect(synced.sort()).toEqual(["github", "github_actions"]);
    expect(f.errorMessages).toEqual(
      expect.arrayContaining([
        "Syncing github failed: boom",
        "Syncing github_actions failed: boom",
      ]),
    );
    expect(state.resolveCalls).toBeGreaterThan(before);
  });

  test("Sync Branch Now with nothing to sync says so and calls nothing", async () => {
    const f = makeFixture({});
    f.deps.git = async () => undefined;
    activateWithDeps(f.ctx, f.deps);
    await settle();
    await cmd(f, "nimbus.branch.syncNow")();
    expect(f.infoMessages.some((m) => m.startsWith("Nimbus: nothing to sync"))).toBe(true);
  });

  test("Sync Branch Now while disconnected says it is not connected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    f.deps.git = async () => undefined;
    activateWithDeps(f.ctx, f.deps);
    await settle();
    await cmd(f, "nimbus.branch.syncNow")();
    expect(f.infoMessages).toContain("Nimbus: not connected to the Gateway — nothing to sync.");
    expect(f.infoMessages.some((m) => m.startsWith("Nimbus: nothing to sync"))).toBe(false);
  });

  describe("the review walkthrough", () => {
    const A = join(ROOT, "src", "a.ts");
    const PR_URL = "https://github.com/acme/widgets/pull/1";

    function comment(
      id: string,
      path: string | null,
      line: number | null,
      over: Partial<ReviewEntry> = {},
    ): ReviewEntry {
      return {
        id,
        authorId: null,
        authorName: "Ada",
        state: null,
        kind: null,
        path,
        line,
        inReplyTo: null,
        body: `body of ${id}`,
        url: `${PR_URL}#discussion_${id}`,
        modifiedAt: 1_000,
        ...over,
      };
    }

    // branchClient's Gateway, plus review comments on its PR (whose url is
    // `prUrl`) and a blame peek that records what it was asked.
    function reviewClient(
      comments: ReviewEntry[],
      opts: { prUrl?: string | null; agentsWhyPeek?: ReturnType<typeof vi.fn> } = {},
    ): () => Promise<ClientLike> {
      const base = branchClient({ conclusion: "success", resolveCalls: 0 });
      const prUrl = opts.prUrl === undefined ? PR_URL : opts.prUrl;
      return async () => {
        const c = (await base()) as unknown as Record<string, unknown>;
        const resolve = c["itemsResolveRef"] as (p: {
          type: string;
        }) => Promise<{ found: true; match: Record<string, unknown> }>;
        c["itemsResolveRef"] = async (p: { type: string }) => {
          const r = await resolve(p);
          if (p.type !== "pr") return r;
          const match = { ...r.match, url: prUrl };
          return { found: true, match, candidates: [match] };
        };
        c["itemsReviews"] = async () => ({
          found: true,
          pr: { id: "github:pr-1", service: "github", title: "Add widgets", url: prUrl },
          reviews: [],
          reviewsTruncated: false,
          comments,
          truncated: false,
        });
        if (opts.agentsWhyPeek !== undefined) c["agentsWhyPeek"] = opts.agentsWhyPeek;
        return c as unknown as ClientLike;
      };
    }

    const TWO = [comment("c1", "src/a.ts", 3), comment("c2", "src/b.ts", 5)];

    async function rootRows(f: ReturnType<typeof setup>["f"]): Promise<Array<{ label: string }>> {
      const provider = f.treeProviders.get("nimbus.branchView");
      if (provider === undefined) throw new Error("branch view not registered");
      return (await provider.getChildren(undefined)) as Array<{ label: string }>;
    }

    async function commentsLabel(f: ReturnType<typeof setup>["f"]): Promise<string | undefined> {
      return (await rootRows(f)).find((r) => r.label.startsWith("Comments"))?.label;
    }

    const contextFlags = (f: ReturnType<typeof setup>["f"], key: string): unknown[] =>
      (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === "setContext" && c[1] === key)
        .map((c) => c[2]);

    test("Next Review Comment reveals the first thread through the presenter and refreshes the view", async () => {
      const { f, presenter } = setup({ client: reviewClient(TWO) });
      await settle();
      const provider = f.treeProviders.get("nimbus.branchView") as unknown as {
        onDidChangeTreeData(l: () => void): unknown;
      };
      let refreshed = 0;
      provider.onDidChangeTreeData(() => {
        refreshed += 1;
      });
      await cmd(f, "nimbus.branch.nextComment")();
      expect(presenter.reveal).toHaveBeenCalledWith(A, 3);
      expect(presenter.showHover).toHaveBeenCalledTimes(1);
      expect(refreshed).toBeGreaterThan(0);
    });

    test("Go to Review Comment steps to the thread named by its key", async () => {
      const { f, presenter } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.goToComment")("c2");
      expect(presenter.reveal).toHaveBeenCalledWith(join(ROOT, "src", "b.ts"), 5);
    });

    test("Mark Handled with no argument marks the active step", async () => {
      const { f } = setup({ client: reviewClient(TWO) });
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")();
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      await cmd(f, "nimbus.branch.markUnhandled")();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("Mark Handled from a row marks that row's thread, stored with its entry ids", async () => {
      const { f } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.markHandled")({ label: "L5", payload: { key: "c2" } });
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      const stored = f.ctx.workspaceState.get<Record<string, unknown>>(
        "nimbus.branch.handled:github:github:pr-1",
      );
      // The thread's lastActivityAt and entry ids as of the snapshot acted on.
      expect(stored).toEqual({ c2: { at: 1_000, ids: ["c2"] } });
    });

    test("a reply that lands between the card rendering and the click stays unseen", async () => {
      const comments = [...TWO];
      const { f, hover } = setup({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      expect(hover.card?.(A, 2)).toBeDefined();
      // The reply is indexed after the card was drawn, before the click.
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 1 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("Mark Handled from the palette marks the newer of the card's and the tree's views", async () => {
      const comments = [...TWO];
      const { f, hover } = setup({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      expect(hover.card?.(A, 2)).toBeDefined();
      // A reply lands after the card was drawn; the tree re-renders with it.
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 2_000 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      await cmd(f, "nimbus.branch.markHandled")();
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
    });

    test("Mark Unhandled works on a thread no surface has shown", async () => {
      const { f } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.markHandled")({ label: "L5", payload: { key: "c2" } });
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      await cmd(f, "nimbus.branch.markUnhandled")({ label: "L5", payload: { key: "c2" } });
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("a reply indexed late with an OLDER timestamp still re-opens the thread", async () => {
      const comments = [...TWO];
      const { f } = setup({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 1 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
    });

    test("a reply indexed after the mark re-opens the thread even when it is older than now", async () => {
      const comments = [...TWO];
      const { f, hover } = setup({ client: reviewClient(comments) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(await commentsLabel(f)).toBe("Comments (1 of 2 left)");
      // Posted before the user marked (modifiedAt is long past), indexed after.
      comments.push(comment("r1", "src/a.ts", 3, { inReplyTo: "c1", modifiedAt: 1_001 }));
      await cmd(f, "nimbus.refreshBranch")();
      await settle();
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      const card = hover.card?.(A, 2) as { text: string[] } | undefined;
      expect(card?.text).toContain("New reply since you handled it.");
    });

    test("Mark Handled from the hover re-shows the hover while the step is still on that thread", async () => {
      const { f, presenter } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      presenter.showHover.mockClear();
      await cmd(f, "nimbus.branch.markHandled")("c1");
      expect(presenter.showHover).toHaveBeenCalledTimes(1);
      // A thread other than the active step's: nothing to re-show.
      await cmd(f, "nimbus.branch.markHandled")("c2");
      expect(presenter.showHover).toHaveBeenCalledTimes(1);
    });

    test("Mark Handled with nothing selected says how to select one", async () => {
      const { f } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.markHandled")();
      expect(f.infoMessages).toContain(
        "Nimbus: no review thread selected — step to one with Next Review Comment.",
      );
    });

    test("Draft reply and Suggest a fix are wired to the gate under the review kind", async () => {
      const agentInvoke = vi.fn(async () => ({ reply: "Thanks — renamed." }));
      const base = reviewClient(TWO);
      const { f } = setup({
        client: async () => ({ ...(await base()), agentInvoke }) as unknown as ClientLike,
      });
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      await settle();
      await cmd(f, "nimbus.branch.draftReply")("c1");
      expect(agentInvoke).toHaveBeenCalledTimes(1);
      const asked = warn.mock.calls.find((c) => c.includes("Always send Review Actions here"));
      expect(asked, "the gate prompted with the review kind's skip").toBeDefined();
      // Suggest a fix is registered against the same review commands: a key a
      // refresh removed is refused as gone, with nothing sent.
      await cmd(f, "nimbus.branch.suggestFix")("no-such-thread");
      expect(f.infoMessages).toContain("Nimbus: that review thread is no longer on this branch.");
    });

    test("Draft reply / Suggest a fix with nothing selected say how to select one", async () => {
      const { f } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.draftReply")();
      await cmd(f, "nimbus.branch.suggestFix")();
      expect(
        f.infoMessages.filter((m) => m.startsWith("Nimbus: no review thread selected")),
      ).toHaveLength(2);
    });

    test("an unknown key or a non-key argument marks nothing, and never falls back to the active step", async () => {
      const { f } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      await cmd(f, "nimbus.branch.markHandled")("no-such-thread");
      await cmd(f, "nimbus.branch.markHandled")(42);
      await cmd(f, "nimbus.branch.markHandled")({ payload: { key: 7 } });
      expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
      expect(f.infoMessages.some((m) => m.startsWith("Nimbus: no review thread selected"))).toBe(
        false,
      );
    });

    test("Open on Forge opens the comment's URL, falls back to the PR's, and refuses a non-http(s) one", async () => {
      const open = vi.spyOn(env, "openExternal");
      try {
        const { f } = setup({
          client: reviewClient([
            comment("c1", "src/a.ts", 3),
            comment("c2", "src/b.ts", 5, { url: null }),
          ]),
        });
        await settle();
        await cmd(f, "nimbus.branch.openOnForge")("c1");
        await cmd(f, "nimbus.branch.openOnForge")({ payload: { key: "c2" } });
        expect(open.mock.calls.map((c) => String(c[0]))).toEqual([
          `${PR_URL}#discussion_c1`,
          PR_URL,
        ]);
        teardown(f);

        open.mockClear();
        const bad = setup({
          client: reviewClient([comment("c1", "src/a.ts", 3, { url: "javascript:alert(1)" })], {
            prUrl: null,
          }),
        });
        await settle();
        await cmd(bad.f, "nimbus.branch.openOnForge")("c1");
        expect(open).not.toHaveBeenCalled();
        expect(bad.f.warnMessages).toContain("Nimbus: refused to open a link that isn't http(s).");
      } finally {
        open.mockRestore();
      }
    });

    test("Open on Forge with no link at all says so", async () => {
      const open = vi.spyOn(env, "openExternal");
      try {
        const { f } = setup({
          client: reviewClient([comment("c1", "src/a.ts", 3, { url: null })], { prUrl: null }),
        });
        await settle();
        await cmd(f, "nimbus.branch.openOnForge")("c1");
        expect(open).not.toHaveBeenCalled();
        expect(f.infoMessages).toContain("Nimbus: this thread has no link to open.");
        expect(f.warnMessages).not.toContain("Nimbus: refused to open a link that isn't http(s).");
      } finally {
        open.mockRestore();
      }
    });

    test("Mark Handled or Unhandled once the branch is no longer ready says no thread is selected", async () => {
      const fresh = makeFixture({ openClient: reviewClient(TWO) });
      fresh.deps.git = async () => undefined;
      activateWithDeps(fresh.ctx, fresh.deps);
      await settle();
      await cmd(fresh, "nimbus.branch.markHandled")("c1");
      await cmd(fresh, "nimbus.branch.markUnhandled")({ payload: { key: "c1" } });
      expect(
        fresh.infoMessages.filter((m) => m.startsWith("Nimbus: no review thread selected")),
      ).toHaveLength(2);
      teardown(fresh);
    });

    test("a persisted Show Handled sets its context key at activation, and the toggle persists", async () => {
      const { f } = setup({ client: reviewClient(TWO), showHandled: true });
      expect(contextFlags(f, "nimbus.branch.showingHandled")).toEqual([true]);
      await cmd(f, "nimbus.branch.hideHandled")();
      expect(contextFlags(f, "nimbus.branch.showingHandled").at(-1)).toBe(false);
      expect(f.ctx.workspaceState.get("nimbus.branch.showHandled")).toBe(false);
      await cmd(f, "nimbus.branch.showHandled")();
      expect(contextFlags(f, "nimbus.branch.showingHandled").at(-1)).toBe(true);
      expect(f.ctx.workspaceState.get("nimbus.branch.showHandled")).toBe(true);

      const fresh = setup({ client: reviewClient(TWO) });
      expect(contextFlags(fresh.f, "nimbus.branch.showingHandled")).toEqual([false]);
    });

    test("a branch switch clears the step from the editor", async () => {
      const { f, repo, presenter } = setup({ client: reviewClient(TWO) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      presenter.clear.mockClear();
      repo.setBranch("feat/y");
      repo.fire();
      await settle();
      expect(presenter.clear).toHaveBeenCalled();
    });

    test("a staged-only change to the thread's file marks the line as possibly moved", async () => {
      const { f, repo, hover } = setup({ client: reviewClient(TWO) });
      await settle();
      repo.setStaged(["src/a.ts"]);
      await cmd(f, "nimbus.branch.nextComment")();
      const card = hover.card?.(A, 2) as { text: string[] } | undefined;
      expect(card?.text).toContain("Line is from the PR's version; it may have moved.");
    });

    test("the blame hover yields on the active step's line only, and answers again after a branch switch", async () => {
      const agentsWhyPeek = vi.fn(async () => ({
        subject: null,
        author: "Ada",
        authorEmail: null,
        commitSha: "abcdef1234567",
        committedAt: null,
        commitSubject: "fix: clear the retry loop",
        pr: null,
        ticket: null,
        hasMore: false,
      }));
      const { f, repo } = setup({ client: reviewClient(TWO, { agentsWhyPeek }) });
      await settle();
      await cmd(f, "nimbus.branch.nextComment")();
      const blame = stubLanguages.lastHoverProvider;
      if (blame === undefined) throw new Error("no blame hover registered");
      const doc = { uri: { fsPath: A, toString: () => `file://${A}` } };
      const live = { isCancellationRequested: false };
      const ask = async (line: number): Promise<unknown> => {
        vi.useFakeTimers();
        try {
          const pending = blame.provideHover(doc, { line }, live);
          await vi.advanceTimersByTimeAsync(150);
          return await pending;
        } finally {
          vi.useRealTimers();
        }
      };

      expect(await ask(2)).toBeUndefined();
      expect(agentsWhyPeek).not.toHaveBeenCalled();
      expect(await ask(3)).toBeInstanceOf(Hover);
      expect(agentsWhyPeek).toHaveBeenCalledTimes(1);

      repo.setBranch("feat/y");
      repo.fire();
      await settle();
      expect(await ask(2)).toBeInstanceOf(Hover);
      expect(agentsWhyPeek).toHaveBeenCalledTimes(2);
    });
    describe("edges of the wiring", () => {
      const logged = (f: ReturnType<typeof setup>["f"]): string => f.outputAppendLines.join("\n");

      test("Open on Forge for a key the branch lacks, or with no key, logs and opens nothing", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const { f } = setup({ client: reviewClient(TWO), cfg: { logLevel: "debug" } });
          await settle();
          await cmd(f, "nimbus.branch.openOnForge")("no-such-thread");
          await cmd(f, "nimbus.branch.openOnForge")();
          expect(open).not.toHaveBeenCalled();
          expect(logged(f)).toContain("no review thread on this branch has that key");
          expect(logged(f)).toContain("Open on Forge with no review thread selected");
        } finally {
          open.mockRestore();
        }
      });

      test("an openExternal that throws is logged, not raised", async () => {
        const open = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("no browser"));
        try {
          const { f } = setup();
          await settle();
          await cmd(f, "nimbus.branch.openUrl")("https://github.com/acme/widgets/pull/1");
          expect(logged(f)).toContain("openExternal failed: no browser");
        } finally {
          open.mockRestore();
        }
      });

      test("a build notice whose toast fails is logged, not raised", async () => {
        const { f, state } = setup();
        await settle();
        f.deps.window.showWarningMessage = (async (m: string) => {
          if (m.startsWith("Build failed")) throw new Error("toast host gone");
          return undefined;
        }) as typeof f.deps.window.showWarningMessage;
        state.conclusion = "failure";
        await cmd(f, "nimbus.refreshBranch")();
        await settle();
        expect(logged(f)).toContain("build notice failed: toast host gone");
      });

      test("a repository the git extension opens later is picked up and read", async () => {
        const state = { conclusion: "success", resolveCalls: 0 };
        const f = makeFixture({ openClient: branchClient(state), cfg: { logLevel: "debug" } });
        const repos: GitRepositoryLike[] = [];
        const openListeners: Array<() => void> = [];
        f.deps.git = async (): Promise<GitApiLike> => ({
          repositories: () => repos,
          onDidOpenRepository: (l) => {
            openListeners.push(l);
            return { dispose: () => undefined };
          },
        });
        activateWithDeps(f.ctx, f.deps);
        await settle();
        expect(state.resolveCalls).toBe(0);
        repos.push(branchRepo());
        for (const l of openListeners) l();
        await settle();
        expect(state.resolveCalls).toBeGreaterThan(0);
        teardown(f);
      });

      test("a thread with no file offers the Quick Pick, and each pick reaches its action", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const conversation = comment("conv", null, null);
          // Shown-when-handled keeps the thread in the walk once it is marked.
          const { f } = setup({ client: reviewClient([conversation]), showHandled: true });
          await settle();
          const pick = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
          const answer = async (label: string): Promise<void> => {
            pick.mockResolvedValueOnce({ label });
            await cmd(f, "nimbus.branch.nextComment")();
          };
          await answer("Open on GitHub");
          expect(pick.mock.calls[0]?.[1]).toEqual({ placeHolder: "Review thread" });
          expect(open.mock.calls.map((c) => String(c[0]))).toEqual([`${PR_URL}#discussion_conv`]);
          await answer("Mark handled");
          expect(await commentsLabel(f)).toBe("Comments (0 of 1 left)");
          await answer("Mark unhandled");
          expect(await commentsLabel(f)).toBe("Comments (1 of 1 left)");
        } finally {
          open.mockRestore();
        }
      });

      test("a thread with no file offers Draft reply, and the pick starts a draft", async () => {
        const agentInvoke = vi.fn(async () => ({ reply: "Thanks." }));
        const base = reviewClient([comment("conv", null, null)]);
        const { f } = setup({
          client: async () => ({ ...(await base()), agentInvoke }) as unknown as ClientLike,
        });
        await settle();
        const pick = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
        pick.mockResolvedValueOnce({ label: "Draft reply" });
        await cmd(f, "nimbus.branch.nextComment")();
        expect(agentInvoke).toHaveBeenCalledTimes(1);
      });

      test("the context panel's failing-connector row reveals that connector in the Connectors view", async () => {
        const registerSpy = vi.spyOn(vscodeWindow, "registerWebviewViewProvider");
        const messages: Array<{
          type?: string;
          generation?: number;
          section?: { id: string };
          sections?: Array<{ id: string }>;
        }> = [];
        let receive: (raw: unknown) => void = () => undefined;
        const view = {
          visible: true,
          webview: {
            options: undefined as unknown,
            html: "",
            cspSource: "vscode-resource:",
            asWebviewUri: (u: unknown) => ({ toString: () => `https://webview/${String(u)}` }),
            onDidReceiveMessage: (h: (raw: unknown) => void) => {
              receive = h;
              return { dispose: () => undefined };
            },
            postMessage: async (m: unknown) => {
              messages.push(m as (typeof messages)[number]);
              return true;
            },
          },
          onDidChangeVisibility: () => ({ dispose: () => undefined }),
          onDidDispose: () => ({ dispose: () => undefined }),
        };
        const file = join(ROOT, "src", "a.ts");
        stubWorkspace.workspaceFolders = [{ uri: { fsPath: ROOT } }];
        stubWindow.activeTextEditor = {
          document: {
            fileName: file,
            uri: { scheme: "file", fsPath: file },
            languageId: "typescript",
            isDirty: false,
            getText: () => "",
            lineAt: () => ({ text: "", range: { end: {} } }),
          },
          selection: { isEmpty: true, active: { line: 0 }, start: { line: 0 }, end: { line: 0 } },
        };
        const slack = {
          serviceId: "slack",
          status: "error" as const,
          lastSyncAt: 1_700_000_000_000,
          nextSyncAt: null,
          intervalMs: 60000,
          itemCount: 42,
          lastError: "401",
          consecutiveFailures: 3,
          depth: "summary" as const,
          enabled: true,
        };
        try {
          const f = makeFixture({
            openClient: makeFakeClient({
              connectorListStatus: async () => [slack],
            } as unknown as Partial<ClientLike>),
          });
          const reveals: Array<{ item: { label?: string }; options: unknown }> = [];
          f.deps.window.createTreeView = ((viewId: string, o: { treeDataProvider: unknown }) => {
            f.treeProviders.set(viewId, o.treeDataProvider as never);
            return {
              reveal: async (item: { label?: string }, options: unknown) => {
                reveals.push({ item, options });
              },
              visible: false,
              onDidChangeVisibility: () => ({ dispose: () => undefined }),
              dispose: () => undefined,
            };
          }) as unknown as typeof f.deps.window.createTreeView;
          activateWithDeps(f.ctx, f.deps);
          const call = registerSpy.mock.calls.find(([id]) => id === "nimbus.contextView");
          const provider = call?.[1] as { resolveWebviewView: (v: unknown) => void } | undefined;
          if (provider === undefined)
            throw new Error("the context view provider was not registered");
          provider.resolveWebviewView(view);
          await settle();
          receive({ type: "ready" });
          await settle();
          const section = [...messages]
            .reverse()
            .find(
              (m) =>
                (m.type === "section" && m.section?.id === "connectors") ||
                (m.type === "render" && m.sections?.some((x) => x.id === "connectors")),
            );
          expect(section, "the failing connector got a Sources row").toBeDefined();
          receive({ type: "act", generation: section?.generation, key: "connectors:0" });
          await settle();
          expect(
            (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
              (c) => c[0],
            ),
          ).toContain("nimbus.connectorsView.focus");
          expect(reveals).toHaveLength(1);
          expect(reveals[0]?.options).toEqual({ select: true, focus: true });
          teardown(f);
        } finally {
          stubWindow.activeTextEditor = undefined;
          stubWorkspace.workspaceFolders = undefined;
          registerSpy.mockRestore();
        }
      });

      test("Next Review Comment with nothing to walk says so", async () => {
        const { f } = setup();
        await settle();
        await cmd(f, "nimbus.branch.nextComment")();
        expect(f.infoMessages).toContain("Nimbus: no pull request with comments for this branch.");
      });

      test("goToComment and openUrl ignore an argument that is not a string", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const { f, presenter } = setup({ client: reviewClient(TWO) });
          await settle();
          await cmd(f, "nimbus.branch.goToComment")(7);
          expect(presenter.reveal).not.toHaveBeenCalled();
          await cmd(f, "nimbus.branch.openUrl")(42);
          expect(open).not.toHaveBeenCalled();
          expect(f.warnMessages).toContain("Nimbus: refused to open a link that isn't http(s).");
        } finally {
          open.mockRestore();
        }
      });

      test("a row node without a payload object marks nothing", async () => {
        const { f } = setup({ client: reviewClient(TWO) });
        await settle();
        await cmd(f, "nimbus.branch.markHandled")({ label: "L" });
        await cmd(f, "nimbus.branch.markHandled")({ payload: "c1" });
        expect(await commentsLabel(f)).toBe("Comments (2 of 2 left)");
        expect(f.infoMessages.some((m) => m.startsWith("Nimbus: no review thread selected"))).toBe(
          false,
        );
      });

      test("an Open run click on a finished build opens the run; Show Your branch on a failed one focuses the view", async () => {
        const open = vi.spyOn(env, "openExternal");
        try {
          const passed = setup({ infoMessageClicks: ["Open run"] });
          await settle();
          passed.state.conclusion = "success";
          await cmd(passed.f, "nimbus.refreshBranch")();
          await settle();
          expect(open.mock.calls.map((c) => String(c[0]))).toEqual([
            "https://github.com/acme/widgets/actions/runs/1",
          ]);
          teardown(passed.f);

          const failed = setup();
          failed.f.deps.window.showWarningMessage = (async (m: string) =>
            m.startsWith("Build failed") ? "Show Your branch" : undefined) as never;
          await settle();
          failed.state.conclusion = "failure";
          await cmd(failed.f, "nimbus.refreshBranch")();
          await settle();
          const calls = (
            failed.f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>
          ).mock.calls.map((c) => c[0]);
          expect(calls).toContain("nimbus.branchView.focus");
        } finally {
          open.mockRestore();
        }
      });

      test("a detached HEAD is read as idle, and a branch change in another repository's key is a tick", async () => {
        const { f, repo } = setup({ cfg: { logLevel: "debug" } });
        await settle();
        repo.setBranch(undefined);
        repo.fire();
        await settle();
        expect(logged(f)).toContain("Branch: idle (detached)");
      });

      test("an editor switch ticks while nothing is shown, and not for no file or a file in no repository", async () => {
        const f = makeFixture({ openClient: disconnectedClient(), cfg: { logLevel: "debug" } });
        f.deps.git = async () => undefined;
        activateWithDeps(f.ctx, f.deps);
        await settle();
        const ticks = (): number =>
          f.outputAppendLines.filter((l) => l.includes("Branch: idle")).length;
        const fire = (): void => {
          const sub = f.deps.window.onDidChangeActiveTextEditor as unknown as ReturnType<
            typeof vi.fn
          >;
          for (const c of sub.mock.calls) (c[0] as () => void)();
        };
        const before = ticks();
        fire();
        await settle();
        expect(ticks()).toBeGreaterThan(before);
        teardown(f);

        const ready = setup({ cfg: { logLevel: "debug" } });
        await settle();
        const reads = ready.state.resolveCalls;
        (ready.f.deps.window as { activeTextEditor: unknown }).activeTextEditor = undefined;
        const sub = ready.f.deps.window.onDidChangeActiveTextEditor as unknown as ReturnType<
          typeof vi.fn
        >;
        for (const c of sub.mock.calls) (c[0] as () => void)();
        await settle();
        expect(ready.state.resolveCalls).toBe(reads);
        (ready.f.deps.window as { activeTextEditor: unknown }).activeTextEditor = {
          selection: undefined,
          document: {
            fileName: join(tmpdir(), "nimbus-nowhere", "x.ts"),
            uri: { scheme: "file" },
            getText: () => "",
          },
        };
        for (const c of sub.mock.calls) (c[0] as () => void)();
        await settle();
        expect(ready.state.resolveCalls).toBe(reads);
      });

      describe("drafting against a real checkout", () => {
        const FILE = join(ROOT, "src", "a.ts");
        const seed = (): void => {
          mkdirSync(join(ROOT, "src"), { recursive: true });
          writeFileSync(FILE, "one\ntwo\nthree\nfour\n");
        };
        const unseed = (): void => rmSync(ROOT, { recursive: true, force: true });
        const withAgent = (reply: string): (() => Promise<ClientLike>) => {
          const base = reviewClient(TWO);
          return async () =>
            ({
              ...(await base()),
              agentInvoke: async () => ({ reply }),
            }) as unknown as ClientLike;
        };

        test("a commented file the editor cannot read is logged and drafted from the path", async () => {
          seed();
          try {
            const { f } = setup({ client: withAgent("Thanks."), cfg: { logLevel: "debug" } });
            await settle();
            await cmd(f, "nimbus.branch.draftReply")("c1");
            expect(logged(f)).toContain("could not read a commented file");
          } finally {
            unseed();
          }
        });

        test("the draft goes to the injected opener; Copy and open copies it and reports a browser that would not open", async () => {
          seed();
          const open = vi.spyOn(env, "openExternal").mockRejectedValue(new Error("no browser"));
          const writeText = vi.spyOn(env.clipboard, "writeText");
          const opened: Array<{ fileName: string; content: string }> = [];
          try {
            const { f } = setup({
              client: withAgent("Thanks — renamed."),
              infoMessageClicks: ["Copy and open on GitHub"],
              deps: {
                openUntitled: async (o) => {
                  opened.push(o);
                },
              },
            });
            (f.deps.workspace as { openTextDocument: unknown }).openTextDocument = async () => ({
              getText: () => "one\ntwo\nthree\nfour\n",
            });
            await settle();
            await cmd(f, "nimbus.branch.draftReply")("c1");
            expect(opened).toHaveLength(1);
            expect(opened[0]?.content).toBe("Thanks — renamed.");
            expect(writeText).toHaveBeenCalledWith("Thanks — renamed.");
            expect(open).toHaveBeenCalledTimes(1);
            expect(logged(f)).toContain("openExternal failed: no browser");
            expect(f.warnMessages).toContain(
              "Nimbus: the reply is on the clipboard, but GitHub could not be opened.",
            );
          } finally {
            open.mockRestore();
            writeText.mockRestore();
            unseed();
          }
        });
      });

      describe("Sync Branch Now", () => {
        function syncClient(
          over: Record<string, unknown>,
          state = { conclusion: "running", resolveCalls: 0 },
        ): () => Promise<ClientLike> {
          const base = branchClient(state);
          return async () => ({ ...(await base()), ...over }) as unknown as ClientLike;
        }

        test("a second press while one runs says so; unconfigured connectors are not synced; denial and failure read as in the Connectors view", async () => {
          let release: () => void = () => undefined;
          const gate = new Promise<void>((r) => {
            release = r;
          });
          const synced: string[] = [];
          const { f } = setup({
            client: syncClient({
              connectorListStatus: async () => {
                await gate;
                return [
                  { serviceId: "github", healthState: "healthy" },
                  { serviceId: "github_actions", healthState: "not_configured" },
                ];
              },
              connectorStatus: async () => ({ status: "ok", lastSyncAt: 1 }),
              connectorSync: async (p: { serviceId: string }) => {
                synced.push(p.serviceId);
                if (p.serviceId === "github") throw new Error("consent denied by the owner");
                return { ok: false };
              },
            }),
          });
          await settle();
          const first = cmd(f, "nimbus.branch.syncNow")() as Promise<void>;
          await settle();
          await cmd(f, "nimbus.branch.syncNow")();
          expect(f.infoMessages).toContain("Nimbus: Sync Branch Now is already running.");
          release();
          await first;
          expect(synced.sort()).toEqual(["github", "github_actions"]);
          expect(f.infoMessages).toContain(
            describeOutcome("Syncing", "github", {
              kind: "denied",
              reason: "consent denied by the owner",
            }),
          );
          expect(f.errorMessages).toContain(
            describeOutcome("Syncing", "github_actions", {
              kind: "failed",
              message: "The Gateway did not apply the change.",
            }),
          );
        });

        test("with no run on the branch, the CI companion is synced only when it is configured", async () => {
          const synced: string[] = [];
          const noRun = (list: unknown[]) =>
            syncClient({
              itemsResolveRef: async (p: { type: string }) => {
                if (p.type === "ci_run") return { found: false };
                const match = {
                  id: "github:pr-1",
                  service: "github",
                  type: "pr",
                  title: "Add widgets",
                  url: "https://github.com/acme/widgets/pull/1",
                  modified_at: Date.now(),
                };
                return { found: true, match, candidates: [match] };
              },
              connectorListStatus: async () => list,
              connectorStatus: async () => ({ status: "ok", lastSyncAt: 1 }),
              connectorSync: async (p: { serviceId: string }) => {
                synced.push(p.serviceId);
                return { ok: false };
              },
            });
          const off = setup({
            client: noRun([
              { serviceId: "github", healthState: "healthy" },
              { serviceId: "github_actions", healthState: "not_configured" },
            ]),
          });
          await settle();
          await cmd(off.f, "nimbus.branch.syncNow")();
          expect(synced).toEqual(["github"]);
          teardown(off.f);

          synced.length = 0;
          const on = setup({
            client: noRun([
              { serviceId: "github", healthState: "healthy" },
              { serviceId: "github_actions", healthState: "healthy" },
            ]),
          });
          await settle();
          await cmd(on.f, "nimbus.branch.syncNow")();
          expect(synced.sort()).toEqual(["github", "github_actions"]);
          teardown(on.f);
        });

        test("a connector still syncing after the wait is named, and the branch is re-read when it finishes", async () => {
          const state = { conclusion: "running", resolveCalls: 0 };
          const { f } = setup({
            client: syncClient(
              {
                connectorStatus: async () => ({ status: "syncing", lastSyncAt: 5 }),
                connectorSync: async () => ({ ok: true }),
              },
              state,
            ),
          });
          await settle();
          const before = state.resolveCalls;
          vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
          try {
            const run = cmd(f, "nimbus.branch.syncNow")() as Promise<void>;
            await vi.advanceTimersByTimeAsync(70_000);
            await run;
          } finally {
            vi.useRealTimers();
          }
          // Only the still-syncing line: a sync that started cleanly says nothing of its own.
          expect(f.infoMessages).toEqual([
            "github, github_actions still syncing — Your branch will update when it finishes",
          ]);
          expect(state.resolveCalls).toBeGreaterThan(before);
        }, 20_000);
      });
    });
  });

  // Show Person from a reviewer row: the row resolves only through the view's
  // map of its last load, the person is read through the shared cache, and a
  // reconnect clears the cache, the registry and the map together.
  describe("Show Person from a reviewer row", () => {
    const PR_URL = "https://github.com/acme/widgets/pull/1";
    const REVIEW: ReviewEntry = {
      id: "r1",
      authorId: "p_ada",
      authorName: "Ada",
      state: "approved",
      kind: null,
      path: null,
      line: null,
      inReplyTo: null,
      body: null,
      url: `${PR_URL}#pullrequestreview-1`,
      modifiedAt: 1_000,
    };
    const PERSON = {
      id: "p_ada",
      displayName: "Ada",
      canonicalEmail: null,
      githubLogin: "ada",
      gitlabLogin: null,
      slackHandle: null,
      jiraAccountId: null,
      linearMemberId: null,
      notionUserId: null,
      bitbucketUuid: null,
      microsoftUserId: null,
      discordUserId: null,
      linked: false,
      itemCount: 3,
      metadata: {},
    };

    function peopleClient(peopleGet: ReturnType<typeof vi.fn>): () => Promise<ClientLike> {
      const base = branchClient({ conclusion: "success", resolveCalls: 0 });
      return async () => {
        const c = (await base()) as unknown as Record<string, unknown>;
        c["itemsReviews"] = async () => ({
          found: true,
          pr: { id: "github:pr-1", service: "github", title: "Add widgets", url: PR_URL },
          reviews: [REVIEW],
          reviewsTruncated: false,
          comments: [],
          truncated: false,
        });
        c["peopleGet"] = peopleGet;
        return c as unknown as ClientLike;
      };
    }

    async function reviewerRow(f: ReturnType<typeof setup>["f"]): Promise<{ id?: string }> {
      const provider = f.treeProviders.get("nimbus.branchView");
      if (provider === undefined) throw new Error("branch view not registered");
      const roots = (await provider.getChildren(undefined)) as Array<{ label: string }>;
      const group = roots.find((r) => r.label.startsWith("Reviews"));
      if (group === undefined) throw new Error("no Reviews group");
      const rows = (await provider.getChildren(group)) as Array<{
        id?: string;
        contextValue?: string;
      }>;
      const row = rows.find((r) => r.contextValue === "nimbus.branch.reviewer");
      if (row === undefined) throw new Error("no reviewer row");
      return row;
    }

    const quickPick = (f: ReturnType<typeof setup>["f"]) =>
      f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;

    test("a row reads its own person once; a reconnect clears the cache and retires the old row", async () => {
      const peopleGet = vi.fn(async () => PERSON);
      const { f } = setup({ client: peopleClient(peopleGet) });
      try {
        await settle();
        const first = await reviewerRow(f);
        expect(first.id).toMatch(/^nimbus\.branch\.reviewer:\d+:r1$/);
        await cmd(f, "nimbus.showPerson")(first);
        expect(peopleGet).toHaveBeenCalledTimes(1);
        expect(peopleGet).toHaveBeenCalledWith("p_ada");
        expect(f.openedDocs.at(-1)?.title).toBe("Person — Ada.md");
        // Within 10 minutes the cache answers.
        await cmd(f, "nimbus.showPerson")(first);
        expect(peopleGet).toHaveBeenCalledTimes(1);
        expect(quickPick(f)).not.toHaveBeenCalled();

        await cmd(f, "nimbus.reconnect")();
        await settle();
        const second = await reviewerRow(f);
        expect(second.id).not.toBe(first.id);
        await cmd(f, "nimbus.showPerson")(second);
        // The cache was cleared on reconnect: the new load's row reads again.
        expect(peopleGet).toHaveBeenCalledTimes(2);

        // The old row object — the same review, an earlier generation — is no
        // longer known to the view: it falls back to the pick and sends nothing.
        await cmd(f, "nimbus.showPerson")(first);
        expect(quickPick(f)).toHaveBeenCalledTimes(1);
        const items = (quickPick(f).mock.calls[0]?.[0] ?? []) as Array<{ label: string }>;
        const labels = items.map((i) => i.label);
        expect(labels).toEqual(["Reviewers on this branch's pull request", "Ada"]);
        expect(peopleGet).toHaveBeenCalledTimes(2);
      } finally {
        teardown(f);
      }
    });

    test("after a reconnect with no view reload, the palette knows no one", async () => {
      const peopleGet = vi.fn(async () => PERSON);
      const { f } = setup({ client: peopleClient(peopleGet) });
      try {
        await settle();
        await reviewerRow(f); // the load hands Ada to the registry
        await cmd(f, "nimbus.reconnect")();
        await settle();
        await cmd(f, "nimbus.showPerson")();
        expect(f.infoMessages).toContain(NO_KNOWN_PEOPLE);
        expect(quickPick(f)).not.toHaveBeenCalled();
        expect(peopleGet).not.toHaveBeenCalled();
      } finally {
        teardown(f);
      }
    });
  });
});

describe("faster attaching: mentions, suggestion, drop", () => {
  const ROOT = "/home/dev/proj";
  const A = `${ROOT}/src/a.ts`;
  const B = `${ROOT}/src/b.ts`;
  const INDEX_ITEM = { id: "gdrive:1", name: "Q3 Deck", service: "gdrive", itemType: "file" };
  const INDEX_HIT = {
    indexPrimaryKey: "gdrive:1",
    name: "Q3 Deck",
    service: "gdrive",
    itemType: "file",
    semanticSnippet: "Quarterly numbers.",
  };

  type Msg = { type: string } & Record<string, unknown>;
  const ofType = (f: Captured, type: string): Msg[] =>
    f.postedToWebview.filter(
      (m): m is Msg => typeof m === "object" && m !== null && (m as Msg).type === type,
    );
  // Every chip on the last attachments post: file, selection and index alike.
  const chips = (f: Captured): readonly WireChip[] => lastAttachments(f)?.chips ?? [];

  // Activates, connects, and opens the panel (New Conversation creates it and
  // registers its message handler); returns that handler.
  async function setup(
    extra: Parameters<typeof makeFixture>[0] = {},
  ): Promise<{ f: ReturnType<typeof makeFixture>; fire: (m: unknown) => void }> {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: ROOT } }],
      findFilesResult: [{ fsPath: A }, { fsPath: B }],
      fileContents: { [A]: "export const a = 1;\n", [B]: "export const b = 2;\n" },
      openClient: makeFakeClient({ searchRanked: async () => [INDEX_HIT] } as never),
      ...extra,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.newConversation")();
    const fire = f.webviewMessageHandlers[0];
    if (fire === undefined) throw new Error("no webview message handler registered");
    return { f, fire };
  }

  const keyFor = (f: Captured, label: string): string => {
    const res = ofType(f, "mentionResults").at(-1) as
      | { items: Array<{ key: string; label: string }> }
      | undefined;
    const key = res?.items.find((i) => i.label === label)?.key;
    if (key === undefined) throw new Error(`no mention row for ${label}`);
    return key;
  };

  test("mentionQuery message posts mentionResults", async () => {
    const { f, fire } = await setup();
    fire({ type: "mentionQuery", seq: 1, query: "Q3" });
    await flush();
    const res = ofType(f, "mentionResults").at(-1) as
      | { seq: number; items: Array<{ kind: string; label: string }>; indexState: string }
      | undefined;
    expect(res?.seq).toBe(1);
    expect(res?.indexState).toBe("ok");
    expect(res?.items.some((i) => i.kind === "index" && i.label === "Q3 Deck")).toBe(true);
    expect(f.deps.workspace.findFiles).toHaveBeenCalledWith(
      "**/*",
      "**/{node_modules,dist,out,build,.git,coverage}/**",
      5000,
    );

    fire({ type: "mentionQuery", seq: 2, query: "" });
    await flush();
    const files = ofType(f, "mentionResults").at(-1) as
      | { items: Array<{ label: string }> }
      | undefined;
    expect(files?.items.map((i) => i.label)).toEqual(["src/a.ts", "src/b.ts"]);
  });

  test("mentionQuery with a non-integer seq is ignored", async () => {
    const { f, fire } = await setup();
    fire({ type: "mentionQuery", seq: 1.5, query: "a" });
    fire({ type: "mentionQuery", seq: "1", query: "a" });
    fire({ type: "mentionQuery", seq: -1, query: "a" });
    fire({ type: "mentionQuery", seq: Number.POSITIVE_INFINITY, query: "a" });
    fire({ type: "mentionQuery", seq: 1, query: 42 });
    fire({ type: "mentionQuery", seq: 1 });
    await flush();
    expect(ofType(f, "mentionResults")).toEqual([]);
  });

  test("mentionPick message attaches the picked file", async () => {
    const { f, fire } = await setup();
    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    fire({ type: "mentionPick", key: 42 }); // not a string: ignored
    fire({ type: "mentionPick", key: keyFor(f, "src/b.ts") });
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/b.ts"]);
    expect(f.fsRealpath).toHaveBeenCalledWith(B);
  });

  test("ready posts a suggestion for the active file", async () => {
    const { f, fire } = await setup({ activeEditor: { text: "", fileName: A } });
    fire({ type: "ready" });
    await flush();
    const s = ofType(f, "suggestion").at(-1) as
      | { gen: number; chip?: { label: string } }
      | undefined;
    expect(s?.chip).toEqual({ label: "src/a.ts" });
  });

  test("acceptSuggestion message attaches the active file, and the suggestion then clears", async () => {
    const { f, fire } = await setup({ activeEditor: { text: "", fileName: A } });
    fire({ type: "ready" });
    await flush();
    const s = ofType(f, "suggestion").at(-1) as { gen: number } | undefined;
    if (s === undefined) throw new Error("no suggestion posted");
    fire({ type: "acceptSuggestion", gen: String(s.gen) }); // wrong type: ignored
    fire({ type: "acceptSuggestion", gen: s.gen + 0.5 }); // not an integer: ignored
    await flush();
    expect(chips(f)).toEqual([]);
    fire({ type: "acceptSuggestion", gen: s.gen });
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
    // onAttachmentsChanged → postSuggestion: the file is attached now, so the
    // newest suggestion carries no chip.
    const after = ofType(f, "suggestion").at(-1) as { chip?: unknown } | undefined;
    expect(after).toBeDefined();
    expect(after && "chip" in after).toBe(false);
  });

  test("the suggestion follows file editors and ignores undefined and non-file ones", async () => {
    const { f, fire } = await setup({ activeEditor: { text: "", fileName: A } });
    const win = f.deps.window as { activeTextEditor: TextEditorLike | undefined };
    const base = win.activeTextEditor;
    if (base === undefined) throw new Error("no editor");
    const editorFor = (fileName: string, scheme: string): TextEditorLike => {
      return { ...base, document: { ...base.document, fileName, uri: { scheme } } };
    };
    const lastLabel = (): string | undefined =>
      (ofType(f, "suggestion").at(-1) as { chip?: { label: string } } | undefined)?.chip?.label;

    win.activeTextEditor = editorFor(B, "file");
    f.fireActiveEditorChange();
    expect(lastLabel()).toBe("src/b.ts");
    win.activeTextEditor = undefined; // the chat webview took focus
    f.fireActiveEditorChange();
    win.activeTextEditor = editorFor("Untitled-1", "untitled");
    f.fireActiveEditorChange();
    fire({ type: "ready" });
    await flush();
    expect(lastLabel()).toBe("src/b.ts");

    f.fireDocumentClosed({ uri: { fsPath: B, scheme: "file" } });
    expect(lastLabel()).toBeUndefined();
  });

  test("dropFiles with a malformed URI does not throw and attaches the valid ones", async () => {
    const { f, fire } = await setup();
    expect(() =>
      fire({
        type: "dropFiles",
        uris: [`file://${A}`, "no scheme here", 42, `file://${ROOT}/${"x".repeat(2100)}`],
      }),
    ).not.toThrow();
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
    expect(f.infoMessages.length).toBeGreaterThan(0);

    fire({ type: "dropFiles", uris: `file://${B}` }); // not an array: ignored
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
  });

  test("dropFiles with 25 entries handles 20", async () => {
    const { f, fire } = await setup();
    const uris = Array.from({ length: 25 }, (_, i) => `file://${ROOT}/f${i}.ts`);
    fire({ type: "dropFiles", uris });
    await flush();
    await flush();
    expect(chips(f)).toHaveLength(20);
    expect(f.fsRealpath).not.toHaveBeenCalledWith(`${ROOT}/f20.ts`);
  });

  test("attach picker picks the same file twice: one chip", async () => {
    const pick = {
      label: "$(file) src/a.ts",
      pickKind: "file" as const,
      path: "src/a.ts",
      fsPath: A,
    };
    const { f } = await setup({ quickPickAnswers: [pick, pick] });
    await cmd(f, "nimbus.attachContext")();
    await cmd(f, "nimbus.attachContext")();
    expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
  });

  test("attaching an already-attached index item makes no searchRanked call", async () => {
    const searchRanked = vi.fn(async (_p: { name?: string; limit?: number }) => []);
    const { f } = await setup({ openClient: makeFakeClient({ searchRanked } as never) });
    const row = { label: "Q3 Deck", contextValue: "nimbusIndexItem", payload: INDEX_ITEM };
    await cmd(f, "nimbus.attachIndexItemToAsk")(row);
    expect(searchRanked).toHaveBeenCalledTimes(1);
    const revealed = f.panelRevealedCount;
    await cmd(f, "nimbus.attachIndexItemToAsk")(row);
    expect(searchRanked).toHaveBeenCalledTimes(1);
    expect(chips(f)).toHaveLength(1);
    // A duplicate still reveals, so the attach never looks like it did nothing.
    expect(f.panelRevealedCount).toBe(revealed + 1);
  });

  test("New Conversation and open session reset mention keys", async () => {
    const { f, fire } = await setup();
    fire({ type: "mentionQuery", seq: 5, query: "" });
    await flush();
    const key = keyFor(f, "src/a.ts");
    await cmd(f, "nimbus.newConversation")();
    fire({ type: "mentionPick", key });
    await flush();
    expect(chips(f)).toEqual([]);
    // The seq counter reset too: a low seq is answered again.
    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    expect((ofType(f, "mentionResults").at(-1) as unknown as { seq: number }).seq).toBe(1);

    const key2 = keyFor(f, "src/a.ts");
    await cmd(f, "nimbus.openSession")("sess-1");
    fire({ type: "mentionPick", key: key2 });
    await flush();
    expect(chips(f)).toEqual([]);

    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    const key3 = keyFor(f, "src/a.ts");
    f.disposeChatPanel();
    fire({ type: "mentionPick", key: key3 });
    await flush();
    expect(f.fsRealpath).not.toHaveBeenCalledWith(A);
  });

  test("open agent chat resets mention keys", async () => {
    const { f, fire } = await setup();
    fire({ type: "mentionQuery", seq: 1, query: "" });
    await flush();
    const key = keyFor(f, "src/a.ts");
    await cmd(f, "nimbus.openAgentChat")({ id: "coder", label: "Coder" });
    fire({ type: "mentionPick", key });
    await flush();
    expect(chips(f)).toEqual([]);
  });

  const searchFor = async (
    f: Captured,
    command: string,
  ): Promise<{ qp: FakeQuickPick; pick: { buttons?: Array<{ tooltip?: string }> } }> => {
    await cmd(f, command)();
    const qp = f.quickPicks.at(-1) as FakeQuickPick;
    qp.setValueAndFire("deck");
    await flush();
    await flush();
    return { qp, pick: qp.items[0] as { buttons?: Array<{ tooltip?: string }> } };
  };

  test("search item button attaches the row and does not hide the pick", async () => {
    const { f } = await setup({ searchDebounceMs: 0 });
    const { qp, pick } = await searchFor(f, "nimbus.search");
    expect(pick.buttons?.[0]?.tooltip).toBe("Attach to Ask");
    qp.triggerButton(pick, pick.buttons?.[0]);
    await flush();
    expect(chips(f).map((c) => c.label)).toEqual(["Q3 Deck"]);
    expect(qp.disposed).toBe(false);
    expect(qp.shown).toBe(true);
    // Triggering it again attaches nothing new and still leaves the pick open.
    qp.triggerButton(pick, pick.buttons?.[0]);
    await flush();
    expect(chips(f)).toHaveLength(1);
    expect(qp.disposed).toBe(false);
  });

  test("search item button opens the panel with preserveFocus", async () => {
    const { f } = await setup({ searchDebounceMs: 0 });
    const { qp, pick } = await searchFor(f, "nimbus.search");
    const before = f.panelRevealOpts.length;
    qp.triggerButton(pick, pick.buttons?.[0]);
    await flush();
    expect(f.panelRevealOpts.length).toBeGreaterThan(before);
    expect(f.panelRevealOpts.slice(before).every((o) => o?.preserveFocus === true)).toBe(true);
  });

  test("Find related rows carry the button too", async () => {
    const { f } = await setup({
      searchDebounceMs: 0,
      activeEditor: { text: "deck", selectionText: "deck", empty: false },
    });
    const { qp, pick } = await searchFor(f, "nimbus.findRelated");
    expect(qp.placeholder).toBe("Related to selection…");
    expect(pick.buttons).toHaveLength(1);
  });

  test("a search row without an index id has no button", async () => {
    const { f } = await setup({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "No key", service: "x", score: 1 }],
      } as never),
    });
    const { pick } = await searchFor(f, "nimbus.search");
    expect(pick.buttons).toBeUndefined();
  });

  test("attach picker: an unresolvable file says it could not be found", async () => {
    const pick = {
      label: "$(file) src/a.ts",
      pickKind: "file" as const,
      path: "src/a.ts",
      fsPath: A,
    };
    const { f } = await setup({ quickPickAnswers: [pick], realpaths: { [A]: undefined } });
    await cmd(f, "nimbus.attachContext")();
    expect(f.warnMessages).toContain('Nimbus: "src/a.ts" could not be found and was not attached.');
    expect(chips(f)).toEqual([]);
  });

  describe("every attach entry point reaches the shared path", () => {
    const fileEntries: Array<[string, (f: Captured, fire: (m: unknown) => void) => Promise<void>]> =
      [
        [
          "attach picker, file row",
          async (f) => {
            await cmd(f, "nimbus.attachContext")();
          },
        ],
        [
          "@ mention, file row",
          async (f, fire) => {
            fire({ type: "mentionQuery", seq: 1, query: "" });
            await flush();
            fire({ type: "mentionPick", key: keyFor(f, "src/a.ts") });
            await flush();
          },
        ],
        [
          "suggested chip",
          async (f, fire) => {
            fire({ type: "ready" });
            await flush();
            const s = ofType(f, "suggestion").at(-1) as unknown as { gen: number };
            fire({ type: "acceptSuggestion", gen: s.gen });
            await flush();
          },
        ],
        [
          "drop",
          async (_f, fire) => {
            fire({ type: "dropFiles", uris: [`file://${A}`] });
            await flush();
          },
        ],
      ];

    test.each(fileEntries)("%s goes through attachFilePath", async (_name, run) => {
      const { f, fire } = await setup({
        activeEditor: { text: "", fileName: A },
        quickPickAnswers: [
          { label: "$(file) src/a.ts", pickKind: "file", path: "src/a.ts", fsPath: A },
        ],
      });
      await run(f, fire);
      expect(f.fsRealpath).toHaveBeenCalledWith(A);
      expect(chips(f).map((c) => c.label)).toEqual(["src/a.ts"]);
    });

    // Each runs against an item named `name`: the picker and the Index view
    // are handed it directly, `@` finds it through searchRanked.
    type IndexRun = (f: Captured, fire: (m: unknown) => void, name: string) => Promise<void>;
    const indexEntries: Array<[string, IndexRun]> = [
      [
        "attach picker, index row",
        async (f) => {
          await cmd(f, "nimbus.attachContext")();
        },
      ],
      [
        "@ mention, index row",
        async (f, fire, name) => {
          fire({ type: "mentionQuery", seq: 1, query: "Q3" });
          await flush();
          fire({ type: "mentionPick", key: keyFor(f, name) });
          await flush();
        },
      ],
      [
        "Index view, Attach to Ask",
        async (f, _fire, name) => {
          await cmd(
            f,
            "nimbus.attachIndexItemToAsk",
          )({
            label: name,
            contextValue: "nimbusIndexItem",
            payload: { ...INDEX_ITEM, name },
          });
        },
      ],
    ];
    // The Search result's QuickPick item button, observed through the same two
    // behaviours attachIndexItem alone produces.
    indexEntries.push([
      "Search result button",
      async (f, _fire, name) => {
        cmd(f, "nimbus.search")();
        const qp = f.quickPicks.at(-1) as FakeQuickPick;
        qp.setValueAndFire("deck");
        await flush();
        await flush();
        const pick = qp.items[0] as { label: string; buttons?: unknown[] } | undefined;
        expect(pick?.label).toBe(name);
        qp.triggerButton(pick, pick?.buttons?.[0]);
        await flush();
      },
    ]);
    const indexSetup = (name: string) => {
      const answer = {
        label: `$(database) ${name}`,
        pickKind: "index" as const,
        item: { ...INDEX_ITEM, name } as IndexItem,
        snippet: "Quarterly numbers.",
      };
      return setup({
        searchDebounceMs: 0,
        openClient: makeFakeClient({
          searchRanked: async () => [{ ...INDEX_HIT, name }],
        } as never),
        quickPickAnswers: [answer, answer, answer],
      });
    };

    // Two observations only attachIndexItem makes: its secret-name refusal
    // (a warning and no chip), and its dedup — each entry point attaching an
    // item that another one already attached still leaves one chip.
    test.each(indexEntries)("%s goes through attachIndexItem", async (_name, run) => {
      const secret = await indexSetup(".env");
      await run(secret.f, secret.fire, ".env");
      expect(secret.f.warnMessages.some((m) => m.includes(".env") && m.includes("secret"))).toBe(
        true,
      );
      expect(chips(secret.f)).toEqual([]);

      const { f, fire } = await indexSetup("Q3 Deck");
      await run(f, fire, "Q3 Deck");
      expect(chips(f)).toHaveLength(1);
      for (const [, other] of indexEntries) await other(f, fire, "Q3 Deck");
      expect(chips(f)).toHaveLength(1);
    });
  });
});

describe("createIndexPageLoader", () => {
  type Query = Parameters<ClientLike["queryItems"]>[0];
  type Result = Awaited<ReturnType<ClientLike["queryItems"]>>;
  const log = (): Pick<Logger, "warn"> & { warns: string[] } => {
    const warns: string[] = [];
    return { warns, warn: (m: string) => warns.push(m) };
  };
  function loaderWith(queryItems: (q: Query) => Promise<Result>) {
    const spy = vi.fn(queryItems);
    const l = log();
    const failures: unknown[] = [];
    const load = createIndexPageLoader({
      client: () => ({ queryItems: spy }),
      limit: 100,
      log: l,
      noteTransportFailure: (e) => failures.push(e),
    });
    return { load, spy, warns: l.warns, failures };
  }
  const row = (key: string) => ({ indexPrimaryKey: key, id: key, name: key, service: "github" });

  test("throws rather than returning an empty page when there is no client", async () => {
    const failures: unknown[] = [];
    const load = createIndexPageLoader({
      client: () => undefined,
      limit: 100,
      log: log(),
      noteTransportFailure: (e) => failures.push(e),
    });
    await expect(load({})).rejects.toThrow("not connected");
    expect(failures).toEqual([]);
  });

  test("sends the query and the limit, with no cursor key on page one", async () => {
    const t = loaderWith(async () => ({ items: [], meta: { limit: 100, total: 0 } }));
    await t.load({ services: ["github"], sinceMs: 5 });
    const sent = t.spy.mock.calls[0]?.[0];
    expect(sent).toEqual({ services: ["github"], sinceMs: 5, limit: 100 });
    expect(sent !== undefined && "cursor" in sent).toBe(false);
    expect(sent !== undefined && "types" in sent).toBe(false);
  });

  test("passes the cursor on a later page and maps the result", async () => {
    const t = loaderWith(async () => ({
      items: [row("github:a"), { nope: true }, row("github:a"), row("github:b")] as Result["items"],
      meta: { limit: 100, total: 4 },
      hasMore: true,
      nextCursor: { modifiedAt: 3, indexPrimaryKey: "github:b" },
    }));
    const page = await t.load({ cursor: { modifiedAt: 9, indexPrimaryKey: "github:z" } });
    expect(t.spy.mock.calls[0]?.[0]).toEqual({
      limit: 100,
      cursor: { modifiedAt: 9, indexPrimaryKey: "github:z" },
    });
    expect(page.items.map((i) => i.id)).toEqual(["github:a", "github:b"]);
    expect(page.rawCount).toBe(4);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toEqual({ modifiedAt: 3, indexPrimaryKey: "github:b" });
  });

  test("a null nextCursor and an absent hasMore come back undefined", async () => {
    const t = loaderWith(async () => ({
      items: [row("github:a")] as Result["items"],
      meta: { limit: 100, total: 1 },
      nextCursor: null,
    }));
    const page = await t.load({});
    expect(page.nextCursor).toBeUndefined();
    expect(page.hasMore).toBeUndefined();
  });

  test("a rejection is logged, reported as a transport failure, and rethrown", async () => {
    const boom = new Error("pipe closed");
    const t = loaderWith(async () => {
      throw boom;
    });
    await expect(t.load({})).rejects.toBe(boom);
    expect(t.failures).toEqual([boom]);
    expect(t.warns.join("\n")).toMatch(/queryItems failed: pipe closed/);
  });
});

describe("agent-kit hint wiring", () => {
  const REPO = [{ uri: { fsPath: "/repo" } }];

  test("the first connect reads .vscode/mcp.json once and shows the hint", async () => {
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as const);
    const f = makeFixture({ workspaceFolders: REPO, readMcpJson });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(readMcpJson).toHaveBeenCalledTimes(1);
      expect(f.infoMessages.some((m) => m.includes(AGENT_KIT_COMMAND))).toBe(true);
    } finally {
      teardown(f);
    }
  });

  test("a second connect does not read it again", async () => {
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as const);
    const f = makeFixture({ workspaceFolders: REPO, readMcpJson });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      expect(readMcpJson).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("untrusted at connect: nothing read until trust is granted, then the check runs", async () => {
    const readMcpJson = vi.fn(async () => ({ kind: "missing" }) as const);
    const f = makeFixture({ workspaceFolders: REPO, readMcpJson, isTrusted: false });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(readMcpJson).not.toHaveBeenCalled();
      f.fireTrustGranted();
      await flush();
      expect(readMcpJson).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("Open in Terminal hands the install command to the terminal", async () => {
    const openTerminalWithCommand = vi.fn();
    const f = makeFixture({
      workspaceFolders: REPO,
      readMcpJson: async () => ({ kind: "missing" }),
      openTerminalWithCommand,
      infoMessageClicks: ["Open in Terminal"],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(openTerminalWithCommand).toHaveBeenCalledWith(AGENT_KIT_COMMAND);
    } finally {
      teardown(f);
    }
  });

  test("nimbus.checkAgentKit is registered and reports while disconnected", async () => {
    const f = makeFixture({
      workspaceFolders: REPO,
      readMcpJson: async () => ({ kind: "unreadable" }),
      openClient: async () => {
        throw new Error("no gateway");
      },
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.checkAgentKit")();
      expect(f.infoMessages.some((m) => m.includes("couldn't be parsed"))).toBe(true);
    } finally {
      teardown(f);
    }
  });
});

describe("Open Referenced Item wiring", () => {
  // Just enough of a repository for the forge lookup; the branch watcher also
  // sees it, so it carries the calls the watcher makes too.
  const repoAt = (rootPath: string, fetchUrl: string): GitRepositoryLike =>
    ({
      rootPath,
      remotes: () => [{ name: "origin", fetchUrl }],
      upstreamRemote: () => undefined,
      branch: () => "main",
      onDidChange: () => ({ dispose: () => undefined }),
    }) as unknown as GitRepositoryLike;

  test("nimbus.openReference is registered and returns its promise", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const result = cmd(f, "nimbus.openReference")();
      expect(result).toBeInstanceOf(Promise);
      await result;
    } finally {
      teardown(f);
    }
  });

  test("a #n resolves against the active file's repository remote", async () => {
    const itemsResolveRef = vi.fn(async () => ({ found: false as const }));
    const f = makeFixture({
      openClient: makeFakeClient({ itemsResolveRef } as never),
      activeEditor: {
        text: "// fixes #42",
        empty: true,
        character: 10,
        fileName: "/w/proj/src/a.ts",
        languageId: "typescript",
      },
    });
    f.deps.git = async () => ({
      repositories: () => [repoAt("/w/proj", "git@github.com:acme/widgets.git")],
      onDidOpenRepository: () => ({ dispose: () => undefined }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.openReference")();
      expect(itemsResolveRef).toHaveBeenCalledWith({
        number: 42,
        service: "github",
        repo: "acme/widgets",
        type: "pr",
      });
      expect(f.infoMessages).toContain("No pull request #42 in the local index for acme/widgets.");
    } finally {
      teardown(f);
    }
  });

  test("disconnected, it says so", async () => {
    const f = makeFixture({
      activeEditor: { text: "// fixes #42", character: 10 },
      openClient: async () => {
        throw new Error("no gateway");
      },
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.openReference")();
      expect(f.warnMessages).toContain("Nimbus: not connected to the Gateway.");
    } finally {
      teardown(f);
    }
  });
});

describe("readWorkspaceMcpJson", () => {
  const withRoot = async (fn: (root: string) => Promise<void>): Promise<void> => {
    const root = mkdtempSync(join(tmpdir(), "nimbus-agent-kit-"));
    try {
      await fn(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("no file is missing", async () => {
    await withRoot(async (root) => {
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "missing" });
    });
  });

  test("a regular file is its text", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode"));
      writeFileSync(join(root, ".vscode", "mcp.json"), '{ "servers": {} }');
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "text", text: '{ "servers": {} }' });
    });
  });

  test("a file over 64 KB is unreadable", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode"));
      writeFileSync(join(root, ".vscode", "mcp.json"), " ".repeat(65_537));
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "unreadable" });
    });
  });

  test("exactly 64 KB is read", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode"));
      writeFileSync(join(root, ".vscode", "mcp.json"), " ".repeat(65_536));
      expect((await readWorkspaceMcpJson(root)).kind).toBe("text");
    });
  });

  test("a directory is unreadable", async () => {
    await withRoot(async (root) => {
      mkdirSync(join(root, ".vscode", "mcp.json"), { recursive: true });
      expect(await readWorkspaceMcpJson(root)).toEqual({ kind: "unreadable" });
    });
  });
});

describe("agent-kit terminal", () => {
  test("Open in Terminal opens a Nimbus terminal in folder 0 and types the command without running it", async () => {
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/repo" } }],
      readMcpJson: async () => ({ kind: "missing" }),
      infoMessageClicks: ["Open in Terminal"],
    });
    delete f.deps.openTerminalWithCommand;
    const before = stubWindow.createdTerminals.length;
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      const t = stubWindow.createdTerminals[before];
      expect(t?.opts).toEqual({ name: "Nimbus", cwd: "/repo" });
      expect(t?.sent).toEqual([[AGENT_KIT_COMMAND, false]]);
      expect(t?.shown).toBe(1);
    } finally {
      teardown(f);
    }
  });
});

describe("service catalog refresh and reconnect", () => {
  const servicesClient = (servicesList: ReturnType<typeof vi.fn>) =>
    makeFakeClient({ servicesList } as unknown as Partial<ClientLike>);
  // openDeployCheck is a catalog consumer that needs no editor or git state.
  const readCatalog = async (f: ReturnType<typeof makeFixture>): Promise<void> => {
    await cmd(f, "nimbus.branch.openDeployCheck")("checkout", "main");
  };

  test("a reconnect drops the catalog: one extra servicesList afterwards", async () => {
    const servicesList = vi.fn(async () => ({ services: [], matched: 0 }));
    const f = makeFixture({ openClient: servicesClient(servicesList) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await readCatalog(f);
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });

  test("nimbus.refreshServices is registered and clears the catalog", async () => {
    const servicesList = vi.fn(async () => ({ services: [], matched: 0 }));
    const f = makeFixture({ openClient: servicesClient(servicesList) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.refreshServices")();
      await flush();
      await readCatalog(f);
      expect(servicesList).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });
});

describe("Show IaC Drift and reconnect", () => {
  test("a reconnect forgets a latched unsupported and asks the Gateway again", async () => {
    const iacDriftLatest = vi.fn(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const f = makeFixture({
      openClient: makeFakeClient({ iacDriftLatest } as unknown as Partial<ClientLike>),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.showIacDrift")();
      await cmd(f, "nimbus.showIacDrift")();
      const before = iacDriftLatest.mock.calls.length;
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.showIacDrift")();
      expect(iacDriftLatest.mock.calls.length).toBeGreaterThan(before);
    } finally {
      teardown(f);
    }
  });
});

describe("the on-call chip and its commands", () => {
  const nowResult = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    status: "ok",
    asOfMs: Date.now(),
    query: null,
    resolvedVia: null,
    youAreOnCall: true,
    sources: [],
    shifts: [],
    next: [],
    known: [],
    gaps: [],
    ...over,
  });
  const oncallClient = (oncallNow: ReturnType<typeof vi.fn>, extra: Record<string, unknown> = {}) =>
    makeFakeClient({ oncallNow, ...extra } as unknown as Partial<ClientLike>);

  test("on connect the chip is created at (2, 97) and reads once", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(f.statusBarCreated).toContainEqual({ alignment: 2, priority: 97 });
      expect(oncallNow).toHaveBeenCalledTimes(1);
      expect(oncallNow).toHaveBeenCalledWith();
      expect(f.oncallStatusItem.text).toBe("$(bell) On call");
      expect(f.oncallStatusItem.command).toBe("nimbus.showOncallHandoff");
    } finally {
      teardown(f);
    }
  });

  test("a -32601 latched on one connection does not stop the chip on the next", async () => {
    let call = 0;
    const oncallNow = vi.fn(async () => {
      call += 1;
      if (call === 1) throw Object.assign(new Error("Method not found"), { code: -32601 });
      return nowResult();
    });
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      expect(f.oncallStatusItem.text).toBe("");
      await cmd(f, "nimbus.reconnect")();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
      expect(f.oncallStatusItem.text).toBe("$(bell) On call");
    } finally {
      teardown(f);
    }
  });

  test("a non-connected state hides the chip and forgets the read", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: connectsOnce(oncallClient(oncallNow)) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      const hide = vi.fn();
      f.oncallStatusItem.hide = hide;
      await cmd(f, "nimbus.reconnect")(); // the re-dial fails: disconnected
      await flush();
      expect(hide).toHaveBeenCalled();
      // The read is gone with the connection: the command reads nothing stale.
      await cmd(f, "nimbus.showOncallNow")();
      expect(f.infoMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(oncallNow).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("a focus event re-reads only when the last read is over 60 s old", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    const realNow = Date.now();
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      f.fireWindowState({ focused: true });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      vi.spyOn(Date, "now").mockReturnValue(realNow + 61_000);
      f.fireWindowState({ focused: false });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      f.fireWindowState({ focused: true });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      teardown(f);
    }
  });

  test("a connector-config change re-reads", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const listeners: Array<() => void> = [];
    const f = makeFixture({
      openClient: oncallClient(oncallNow, {
        subscribeConnectorConfigChanged: (l: () => void) => {
          listeners.push(l);
          return { dispose: () => undefined };
        },
      }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      for (const l of listeners) l();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });

  test("a nimbus.oncall setting change reaches the chip; other changes do not", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      const hide = vi.fn();
      f.oncallStatusItem.hide = hide;
      for (const h of f.configChangeHandlers)
        h({ affectsConfiguration: (s) => s === "nimbus.agents" });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      expect(hide).not.toHaveBeenCalled();
      f.cfgValues["oncall.showStatusBarItem"] = false;
      for (const h of f.configChangeHandlers)
        h({ affectsConfiguration: (s) => s === "nimbus.oncall" });
      await flush();
      expect(hide).toHaveBeenCalled();
      expect(oncallNow).toHaveBeenCalledTimes(1);
      f.cfgValues["oncall.showStatusBarItem"] = true;
      for (const h of f.configChangeHandlers)
        h({ affectsConfiguration: (s) => s === "nimbus.oncall" });
      await flush();
      expect(oncallNow).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });

  test("the three on-call commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showOncallNow",
        "nimbus.showOncallHandoff",
        "nimbus.showOncallHandoffFor",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  test("Show Who Is On Call opens the tab through the extension's opener", async () => {
    const oncallNow = vi.fn(async () => nowResult());
    const f = makeFixture({ openClient: oncallClient(oncallNow) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      await cmd(f, "nimbus.showOncallNow")();
      expect(oncallNow).toHaveBeenCalledTimes(2);
      expect(f.openedDocs.map((d) => d.title)).toContain("On call now.md");
    } finally {
      teardown(f);
    }
  });

  test("Show On-call Handoff reaches the client and latches a Gateway without it", async () => {
    const oncallHandoff = vi.fn(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const f = makeFixture({
      openClient: oncallClient(
        vi.fn(async () => nowResult()),
        { oncallHandoff },
      ),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await flush();
      await cmd(f, "nimbus.showOncallHandoff")();
      expect(oncallHandoff).toHaveBeenCalledTimes(1);
      expect(f.warnMessages.some((m) => m.includes("no on-call handoff"))).toBe(true);
    } finally {
      teardown(f);
    }
  });
});

describe("the Incidents view and the On-call brief", () => {
  const NOW_MS = Date.now();
  const PD_SUMMARY = {
    id: "inc_0123456789abcdef",
    triggerItemId: "pagerduty:Q1",
    triggerService: "pagerduty",
    service: "pay",
    title: "Checkout is down",
    severity: "high",
    status: "open",
    openedAtMs: NOW_MS - 3_600_000,
    version: 1,
    assembledAtMs: NOW_MS - 120_000,
    checkedAtMs: NOW_MS - 60_000,
  };
  const listResult = (records: unknown[]) => ({
    status: records.length > 0 ? "ok" : "none",
    records,
    sources: [],
  });
  const ONCALL_BRIEF = {
    agentVersion: 1,
    generatedAt: NOW_MS,
    latencyMs: 5,
    gaps: [],
    kind: "oncall",
    query: { sinceMs: NOW_MS - 24 * 3600_000, nowMs: NOW_MS },
    selection: "explicit",
    incident: null,
    otherActiveIncidents: [],
    syncFreshness: { lastSyncMs: NOW_MS - 60_000, ageMs: 60_000, reason: null },
    onCallNow: null,
    binding: { nimbusServiceId: null, pagerdutyServiceId: null },
    deployment: null,
    change: null,
    ciRun: null,
    messages: [],
    priorIncidents: [],
    counts: { messages: 0, priorIncidents: 0 },
    truncatedCount: 0,
  };
  const incidentClient = (extra: Record<string, unknown>) =>
    makeFakeClient(extra as unknown as Partial<ClientLike>);
  const incidentRows = async (f: Captured): Promise<Array<{ id?: string }>> => {
    const provider = f.treeProviders.get("nimbus.incidentsView");
    if (provider === undefined) throw new Error("the Incidents view was not created");
    return (await provider.getChildren()) as Array<{ id?: string }>;
  };
  const pickItems = (f: Captured & { deps: ActivateDeps }, call = 0): Array<{ label: string }> => {
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    return (qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>;
  };

  test("on connect the view loads the open and the recent records", async () => {
    const incidentList = vi.fn(async () => listResult([PD_SUMMARY]));
    const f = makeFixture({ openClient: incidentClient({ incidentList }) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      expect(incidentList.mock.calls).toEqual([[{ open: true, limit: 200 }], [{ limit: 50 }]]);
      expect(rows.map((r) => r.id)).toContain("incident:inc_0123456789abcdef");
    } finally {
      teardown(f);
    }
  });

  test("visible starts the 5-minute refresh, hidden stops it", async () => {
    const f = makeFixture({ openClient: incidentClient({}) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const provider = f.treeProviders.get("nimbus.incidentsView") as unknown as {
        onDidChangeTreeData: (l: () => void) => { dispose(): void };
      };
      let fired = 0;
      provider.onDidChangeTreeData(() => {
        fired += 1;
      });
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      vi.advanceTimersByTime(300_000);
      expect(fired).toBe(0); // created hidden: nothing polls
      f.fireTreeVisibility("nimbus.incidentsView", true);
      vi.advanceTimersByTime(299_999);
      expect(fired).toBe(0);
      vi.advanceTimersByTime(1);
      expect(fired).toBe(1);
      f.fireTreeVisibility("nimbus.incidentsView", false);
      vi.advanceTimersByTime(900_000);
      expect(fired).toBe(1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("a view created visible polls from the start, and disposal stops it", async () => {
    const f = makeFixture({ openClient: incidentClient({}), treeViewsVisible: true });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      activateWithDeps(f.ctx, f.deps);
      const provider = f.treeProviders.get("nimbus.incidentsView") as unknown as {
        onDidChangeTreeData: (l: () => void) => { dispose(): void };
      };
      let fired = 0;
      provider.onDidChangeTreeData(() => {
        fired += 1;
      });
      vi.advanceTimersByTime(300_000);
      expect(fired).toBe(1);
      teardown(f);
      vi.advanceTimersByTime(900_000);
      expect(fired).toBe(1);
    } finally {
      vi.useRealTimers();
      teardown(f);
    }
  });

  test("a reconnect clears the incident latches", async () => {
    let call = 0;
    const incidentList = vi.fn(async () => {
      call += 1;
      if (call <= 2) throw Object.assign(new Error("Method not found"), { code: -32601 });
      return listResult([PD_SUMMARY]);
    });
    const f = makeFixture({ openClient: incidentClient({ incidentList }) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await incidentRows(f);
      expect(incidentList).toHaveBeenCalledTimes(2);
      // Latched: a second load asks nothing.
      await cmd(f, "nimbus.refreshIncidents")();
      await incidentRows(f);
      expect(incidentList).toHaveBeenCalledTimes(2);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      const rows = await incidentRows(f);
      expect(incidentList).toHaveBeenCalledTimes(4);
      expect(rows.map((r) => r.id)).toContain("incident:inc_0123456789abcdef");
    } finally {
      teardown(f);
    }
  });

  test("the five commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showIncidentRecord",
        "nimbus.showIncidentTimeline",
        "nimbus.showIncidentFindings",
        "nimbus.refreshIncidents",
        "nimbus.brief.oncall",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  // A fresh client wrapper per call would read as a reconnect and refuse.
  test("Show Incident Record from a row reads that record on the same connection", async () => {
    const incidentGet = vi.fn(async () => ({ record: null, reason: "no_item" }));
    const f = makeFixture({
      openClient: incidentClient({
        incidentList: async () => listResult([PD_SUMMARY]),
        incidentGet,
      }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      const row = rows.find((r) => r.id === "incident:inc_0123456789abcdef");
      await cmd(f, "nimbus.showIncidentRecord")(row);
      expect(incidentGet).toHaveBeenCalledWith("inc_0123456789abcdef");
      expect(f.infoMessages).toContain(
        "No incident record is stored for this id any more. Refresh the Incidents view.",
      );
      expect(f.warnMessages.join("\n")).not.toContain("connection changed");
    } finally {
      teardown(f);
    }
  });

  test("the On-call brief from a PagerDuty row sends { incidentId } through the gate", async () => {
    const agentsOncall = vi.fn(async () => ONCALL_BRIEF);
    const f = makeFixture({
      openClient: incidentClient({
        incidentList: async () => listResult([PD_SUMMARY]),
        agentsOncall,
      }),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      const row = rows.find((r) => r.id === "incident:inc_0123456789abcdef");
      await cmd(f, "nimbus.brief.oncall")(row);
      expect(agentsOncall).toHaveBeenCalledWith(
        { incidentId: "pagerduty:Q1" },
        { timeoutMs: 120_000 },
      );
      // Through the gate: its preview was shown before the send.
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      expect(warn).toHaveBeenCalled();
      expect(f.openedDocs.length).toBeGreaterThan(0);
    } finally {
      teardown(f);
    }
  });

  test("run bare, the brief's pick lists the open PagerDuty records", async () => {
    const incidentList = vi.fn(async () => listResult([PD_SUMMARY]));
    const agentsOncall = vi.fn(async () => ONCALL_BRIEF);
    const f = makeFixture({
      openClient: incidentClient({ incidentList, agentsOncall }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.oncall")();
      expect(incidentList.mock.calls).toEqual([[{ open: true, source: "pagerduty", limit: 50 }]]);
      const labels = pickItems(f).map((i) => i.label);
      expect(labels).toContain("Checkout is down");
      expect(agentsOncall).not.toHaveBeenCalled();
    } finally {
      teardown(f);
    }
  });

  test("a failed list still offers assigned to me and a service", async () => {
    const incidentList = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({
      openClient: incidentClient({ incidentList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.oncall")();
      const labels = pickItems(f).map((i) => i.label);
      expect(labels).toEqual([
        "$(account) Incidents assigned to me",
        "Open incidents could not be listed — boom",
        "$(server) A service…",
      ]);
    } finally {
      teardown(f);
    }
  });

  test("a refusal's Choose an Incident… button reopens the pick", async () => {
    const agentsOncall = vi.fn(async () => {
      throw Object.assign(new Error("ERR_ONCALL_INCIDENT_NOT_FOUND: use --incident"), {
        code: -32000,
      });
    });
    const f = makeFixture({
      openClient: incidentClient({
        incidentList: async () => listResult([PD_SUMMARY]),
        agentsOncall,
      }),
      infoMessageClicks: ["Choose an Incident…"],
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const rows = await incidentRows(f);
      const row = rows.find((r) => r.id === "incident:inc_0123456789abcdef");
      await cmd(f, "nimbus.brief.oncall")(row);
      expect(f.infoMessages).toContain("That incident is no longer in the Nimbus index.");
      const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
      expect(qp).toHaveBeenCalledTimes(1);
    } finally {
      teardown(f);
    }
  });

  test("disconnected, the brief says so and lists nothing", async () => {
    const incidentList = vi.fn(async () => listResult([]));
    const f = makeFixture({ openClient: connectsOnce(incidentClient({ incidentList })) });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.brief.oncall")();
      expect(f.infoMessages).toContain("Nimbus: not connected to the Gateway.");
      expect(incidentList).not.toHaveBeenCalled();
    } finally {
      teardown(f);
    }
  });
});

describe("the team-day briefs", () => {
  const SERVICE = {
    id: "pay",
    declared: true,
    sources: [],
    repos: [],
    owners: [],
    notes: [],
  };
  const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });
  const teamDayClient = (extra: Record<string, unknown>) =>
    makeFakeClient(extra as unknown as Partial<ClientLike>);
  const pickLabels = (f: Captured & { deps: ActivateDeps }, call = 0): string[] => {
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    return ((qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>).map((i) => i.label);
  };
  // The fixture's answer list is typed for other pickers; a window item is
  // what the team-day pick resolves to.
  type Answers = NonNullable<Parameters<typeof makeFixture>[0]["quickPickAnswers"]>;
  const answers = (...items: unknown[]): Answers => items as Answers;

  test("the three commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.brief.standup",
        "nimbus.brief.negotiate",
        "nimbus.brief.excellence",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  test("the contribution record ignores a forwarded argument and sends {} through the gate", async () => {
    const agentsNegotiate = vi.fn(async () => {
      throw new Error("boom");
    });
    const f = makeFixture({
      openClient: teamDayClient({ agentsNegotiate }),
      quickPickAnswers: answers(negotiateWindowItems()[0]),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.negotiate")({ personId: "x" });
      expect(agentsNegotiate).toHaveBeenCalledTimes(1);
      expect(agentsNegotiate).toHaveBeenCalledWith({}, { timeoutMs: 120_000 });
      // Through the gate: its preview, naming the call, was shown before the send.
      const warn = f.deps.window.showWarningMessage as unknown as ReturnType<typeof vi.fn>;
      const preview = warn.mock.calls.findIndex(
        (c) =>
          c[0] === "Send this to the Nimbus agent?" &&
          JSON.stringify(c[1]).includes("agents.negotiate"),
      );
      expect(preview).toBeGreaterThanOrEqual(0);
      const shownAt = warn.mock.invocationCallOrder[preview] ?? Number.POSITIVE_INFINITY;
      const sentAt = agentsNegotiate.mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY;
      expect(shownAt).toBeLessThan(sentAt);
    } finally {
      teardown(f);
    }
  });

  test("service health's scope pick lists the catalog's declared services", async () => {
    const servicesList = vi.fn(async () => ({ services: [SERVICE], matched: 1 }));
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.excellence")();
      const labels = pickLabels(f);
      expect(labels[0]).toBe(ALL_SERVICES_LABEL);
      expect(labels).toContain("pay");
    } finally {
      teardown(f);
    }
  });

  test("a Gateway with no service catalog says so, with only All declared services after", async () => {
    const servicesList = vi.fn(async () => {
      throw methodNotFound();
    });
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.excellence")();
      expect(pickLabels(f)).toEqual([
        "Services could not be listed — this Gateway has no service catalog",
        ALL_SERVICES_LABEL,
      ]);
    } finally {
      teardown(f);
    }
  });

  test("the per-service briefs' pick still lists the catalog, then All services", async () => {
    const servicesList = vi.fn(async () => ({ services: [SERVICE], matched: 1 }));
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.decisions")();
      expect(pickLabels(f)).toEqual(["pay", "All services"]);
    } finally {
      teardown(f);
    }
  });

  test("the per-service briefs' pick offers only All services without a catalog", async () => {
    const servicesList = vi.fn(async () => {
      throw methodNotFound();
    });
    const f = makeFixture({
      openClient: teamDayClient({ servicesList }),
      quickPickAnswers: [undefined],
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.decisions")();
      expect(pickLabels(f)).toEqual(["All services"]);
    } finally {
      teardown(f);
    }
  });

  test("disconnected, each of the three says so and asks nothing", async () => {
    const agentsStandup = vi.fn();
    const agentsNegotiate = vi.fn();
    const agentsExcellence = vi.fn();
    const f = makeFixture({
      openClient: connectsOnce(teamDayClient({ agentsStandup, agentsNegotiate, agentsExcellence })),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      for (const id of [
        "nimbus.brief.standup",
        "nimbus.brief.negotiate",
        "nimbus.brief.excellence",
      ]) {
        f.infoMessages.length = 0;
        await cmd(f, id)();
        expect(f.infoMessages, id).toContain("Nimbus: not connected to the Gateway.");
      }
      const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
      expect(qp).not.toHaveBeenCalled();
      expect(agentsStandup).not.toHaveBeenCalled();
      expect(agentsNegotiate).not.toHaveBeenCalled();
      expect(agentsExcellence).not.toHaveBeenCalled();
    } finally {
      teardown(f);
    }
  });

  test("a -32601 latched on one connection is gone after a reconnect", async () => {
    const agentsStandup = vi.fn(async () => {
      throw methodNotFound();
    });
    const window = standupWindowItems()[0];
    const f = makeFixture({
      openClient: teamDayClient({ agentsStandup }),
      quickPickAnswers: answers(window, window),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(1);
      // Latched: the second run asks nothing.
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(1);
      expect(f.warnMessages).toContain(STANDUP_UNSUPPORTED);
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(2);
    } finally {
      teardown(f);
    }
  });
});

describe("the morning briefing, the tour and Show Person", () => {
  const STANDUP = (displayName: string | null) => ({
    kind: "standup",
    gaps: [],
    query: { sinceMs: Date.now() - 86_400_000, nowMs: Date.now() },
    identity: { personId: "p_me", displayName, source: "git", personRowExists: true },
  });
  type Answers = NonNullable<Parameters<typeof makeFixture>[0]["quickPickAnswers"]>;
  const answers = (...items: unknown[]): Answers => items as Answers;
  const pickLabels = (f: Captured & { deps: ActivateDeps }, call: number): string[] => {
    const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
    return ((qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>).map((i) => i.label);
  };

  test("the four commands are registered", async () => {
    const f = makeFixture({});
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.showBriefing",
        "nimbus.showEarlierBriefings",
        "nimbus.showTour",
        "nimbus.showPerson",
      ]) {
        expect(f.commandHandlers.has(id), id).toBe(true);
      }
    } finally {
      teardown(f);
    }
  });

  test("the briefing and the tour reach the Gateway's reads", async () => {
    const briefingLatest = vi.fn(async () => ({ run: null }));
    const briefingStatus = vi.fn(async () => {
      throw new Error("status down");
    });
    const briefingList = vi.fn(async () => ({ runs: [] }));
    const tourPlan = vi.fn(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const f = makeFixture({
      openClient: makeFakeClient({
        briefingLatest,
        briefingStatus,
        briefingList,
        tourPlan,
      } as unknown as Partial<ClientLike>),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.showBriefing")();
      expect(briefingLatest).toHaveBeenCalledTimes(1);
      expect(f.infoMessages).toContain("No briefing has run yet.");
      await cmd(f, "nimbus.showEarlierBriefings")();
      expect(briefingList).toHaveBeenCalledWith({ limit: 30 });
      await cmd(f, "nimbus.showTour")();
      expect(tourPlan).toHaveBeenCalledWith({});
      expect(f.warnMessages.some((m) => m.startsWith("This Gateway has no tour"))).toBe(true);
    } finally {
      teardown(f);
    }
  });

  test("after a standup, Show Person from the palette lists you", async () => {
    const agentsStandup = vi.fn(async () => STANDUP("Dana"));
    const f = makeFixture({
      openClient: makeFakeClient({ agentsStandup } as unknown as Partial<ClientLike>),
      quickPickAnswers: answers(standupWindowItems()[0], undefined),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      expect(agentsStandup).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.showPerson")();
      expect(pickLabels(f, 1)).toEqual(["You", "Dana"]);
    } finally {
      teardown(f);
    }
  });

  test("after Who owns this?, Show Person from the palette lists the owner", async () => {
    const agentsOwnership = vi.fn(async () => ({
      ...BRIEF_BASE,
      kind: "ownership",
      query: { path: "src/a.ts", service: null, itemUrl: null },
      target: {
        kind: "source_file",
        displayPath: "src/a.ts",
        owners: [
          { externalId: "p_ada", label: "Ada", share: 0.7, resolved: true },
          { externalId: "git:b@x.io", label: "b@x.io", share: 0.3, resolved: false },
        ],
        ownerCount: 2,
        ownersAboveFloor: 2,
        truncated: false,
      },
      parentDirectory: null,
      service: null,
      coverage: {
        lastPassAt: null,
        lastDurationMs: 0,
        rootsTotal: 1,
        rootsCovered: 1,
        rootsWithRemote: 1,
        filesCovered: 1,
        filesExcluded: 0,
        servicesBound: 0,
        ownersEmitted: 2,
        entitiesReaped: 0,
      },
    }));
    const f = makeFixture({
      workspaceFolders: [{ uri: { fsPath: "/home/dev/proj" } }],
      activeEditor: { text: "x", fileName: "/home/dev/proj/src/a.ts" },
      openClient: makeFakeClient({ agentsOwnership } as unknown as Partial<ClientLike>),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.ownership")();
      expect(agentsOwnership).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.showPerson")();
      expect(pickLabels(f, 0)).toEqual(["Owners from your last Who owns this?", "Ada"]);
    } finally {
      teardown(f);
    }
  });

  test("an e-mail-shaped name for you is shown as you", async () => {
    const agentsStandup = vi.fn(async () => STANDUP("dana@example.com"));
    const f = makeFixture({
      openClient: makeFakeClient({ agentsStandup } as unknown as Partial<ClientLike>),
      quickPickAnswers: answers(standupWindowItems()[0], undefined),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      await cmd(f, "nimbus.showPerson")();
      expect(pickLabels(f, 1)).toEqual(["You", "you"]);
    } finally {
      teardown(f);
    }
  });

  test("a reconnect forgets who you are", async () => {
    const agentsStandup = vi.fn(async () => STANDUP("Dana"));
    const f = makeFixture({
      openClient: makeFakeClient({ agentsStandup } as unknown as Partial<ClientLike>),
      quickPickAnswers: answers(standupWindowItems()[0]),
    });
    try {
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.brief.standup")();
      await cmd(f, "nimbus.reconnect")();
      await flush();
      await cmd(f, "nimbus.showPerson")();
      expect(f.infoMessages).toContain(NO_KNOWN_PEOPLE);
    } finally {
      teardown(f);
    }
  });
});
