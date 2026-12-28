// What a test of `activateWithDeps` starts from: every VS Code and Gateway seam faked, with the record of
// what activation did to each, plus the small steps a test takes around it.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import type { AutoStarter } from "../../../src/connection/auto-start.js";
import type {
  ConfigurationChangeEventLike,
  ExtensionContextLike,
  StatusBarItemHandle,
} from "../../../src/vscode-shim.js";
import { FakeMemento } from "../helpers/fake-memento.js";
import { makeFakeChatPanel } from "./fake-chat-panel.js";
import { makeFakeCommands } from "./fake-commands.js";
import { type ActivateDeps, type ClientLike, makeFakeClient } from "./fake-gateway-client.js";
import type { FakeQuickPick } from "./fake-quick-pick.js";
import { makeFakeStreamDocs } from "./fake-stream-docs.js";
import type { RegisteredProvider } from "./fake-tree-views.js";
import { type FakeWindowOptions, makeFakeWindow } from "./fake-window.js";
import { type FakeWorkspaceOptions, makeFakeWorkspace } from "./fake-workspace.js";

export interface Captured {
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
  // ChatController lives inside activation/chat-session.ts's closure.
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

export interface FixtureOptions extends FakeWindowOptions, FakeWorkspaceOptions {
  openClient?: () => Promise<ClientLike>;
  discoverSocket?: () => Promise<{ socketPath: string; source: string }>;
  autoStarter?: AutoStarter;
  panelVisible?: boolean;
  panelActive?: boolean;
  realChatPanel?: boolean;
  realAuditDetail?: boolean;
  realProofSave?: boolean;
  saveJsonResult?: { fsPath: string } | undefined;
  openSource?: (item: { url?: string }) => Promise<void>;
  searchDebounceMs?: number;
  /** Overrides the fake `fs.realpath` per path (identity otherwise); undefined = cannot resolve. */
  realpaths?: Record<string, string | undefined>;
  /** Paths the fake `fs.isDirectory` reports as directories. */
  directories?: readonly string[];
  /** Replaces the recording preview; the real opener is tested on its own. */
  searchPreview?: ActivateDeps["searchPreview"];
  /** The agent-kit reader; defaults to "unreadable", which never raises the hint. */
  readMcpJson?: ActivateDeps["readMcpJson"];
  openTerminalWithCommand?: ActivateDeps["openTerminalWithCommand"];
}

export const TEST_SOCKET_PATH = join(tmpdir(), `nimbus-test-${process.pid}.sock`);

// A no-op auto-starter so tests never spawn a real `nimbus` process or poll a
// real socket. The real implementation is covered in auto-start.test.ts.
const okAutoStarter: AutoStarter = { spawn: async () => ({ kind: "ok" }) };

export function makeFixture(opts: FixtureOptions): Captured & { deps: ActivateDeps } {
  const ctx: ExtensionContextLike = {
    subscriptions: [],
    workspaceState: new FakeMemento(),
    globalState: new FakeMemento(),
  };
  const preview = { shows: [] as string[], closes: 0 };
  const saveJsonCalls: Array<{ defaultName: string; content: string }> = [];
  const openedDocs: Array<{ title: string; content: string }> = [];
  const fsRealpath = vi.fn(async (p: string): Promise<string | undefined> => {
    const map = opts.realpaths ?? {};
    return p in map ? map[p] : p;
  });
  const win = makeFakeWindow(opts);
  const ws = makeFakeWorkspace(opts);
  const registry = makeFakeCommands();
  const chat = makeFakeChatPanel(opts);

  const deps: ActivateDeps = {
    window: win.window,
    workspace: ws.workspace,
    commands: registry.commands,
    discoverSocket:
      (opts.discoverSocket as ActivateDeps["discoverSocket"]) ??
      (async () => ({ socketPath: TEST_SOCKET_PATH, source: "default" }) as never),
    openClient: opts.openClient ?? makeFakeClient(),
    autoStarter: opts.autoStarter ?? okAutoStarter,
    chatPanelFactory: chat.chatPanelFactory,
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
    streamDocs: makeFakeStreamDocs(openedDocs),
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
    commandHandlers: registry.commandHandlers,
    statusItem: win.statusItem,
    egressStatusItem: win.egressStatusItem,
    oncallStatusItem: win.oncallStatusItem,
    statusBarCreated: win.statusBarCreated,
    fireWindowState: win.fireWindowState,
    outputAppendLines: win.outputAppendLines,
    get outputShownGetter(): number {
      return win.outputShown();
    },
    errorMessages: win.errorMessages,
    warnMessages: win.warnMessages,
    infoMessages: win.infoMessages,
    configChangeHandlers: ws.configChangeHandlers,
    cfgValues: ws.cfgValues,
    webviewMessageHandlers: chat.webviewMessageHandlers,
    postedToWebview: chat.postedToWebview,
    panelRevealOpts: chat.panelRevealOpts,
    panelOpenOpts: chat.panelOpenOpts,
    get panelRevealedCount(): number {
      return chat.panelRevealed();
    },
    disposeChatPanel: chat.disposeChatPanel,
    openedDocs,
    treeProviders: win.treeProviders,
    saveJsonCalls,
    quickPicks: win.quickPicks,
    preview,
    fsRealpath,
    fireActiveEditorChange: win.fireActiveEditorChange,
    fireDocumentClosed: ws.fireDocumentClosed,
    fireTrustGranted: ws.fireTrustGranted,
    fireTreeVisibility: win.fireTreeVisibility,
    deps,
  };
}

export const flush = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};

export function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// Wait for the connection manager's `void connection.start()` to settle.
export async function waitForConnect(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0));
}

export function cmd(f: Captured, id: string): (...args: unknown[]) => unknown {
  const h = f.commandHandlers.get(id);
  if (h === undefined) throw new Error(`command ${id} not registered`);
  return h;
}

/** Every value activation gave the context key `key`, oldest first. */
export const contextFlags = (f: { deps: ActivateDeps }, key: string): unknown[] =>
  (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => c[0] === "setContext" && c[1] === key)
    .map((c) => c[2]);

/** The labels offered by the Quick Pick shown on call number `call`. */
export const pickLabels = (f: { deps: ActivateDeps }, call = 0): string[] => {
  const qp = f.deps.window.showQuickPick as unknown as ReturnType<typeof vi.fn>;
  return ((qp.mock.calls[call]?.[0] ?? []) as Array<{ label: string }>).map((i) => i.label);
};

// Disposes everything activation registered. Among other things this stops the
// connection manager, whose reconnect backoff would otherwise keep a 3s timer
// alive past the test that made the connection fail.
export function teardown(f: Captured): void {
  for (const s of f.ctx.subscriptions) s.dispose();
}
