export const window = {
  createOutputChannel: (_name: string) => ({
    appendLine: (_msg: string) => undefined,
    show: (_preserveFocus?: boolean) => undefined,
    dispose: () => undefined,
  }),
  showInformationMessage: async () => undefined,
  showErrorMessage: async () => undefined,
  showWarningMessage: async () => undefined,
  showInputBox: async () => undefined,
  showQuickPick: async () => undefined,
  // The agent-kit "Open in Terminal": recorded so a test can see what was typed.
  createdTerminals: [] as Array<{ opts: unknown; sent: Array<[string, boolean]>; shown: number }>,
  createTerminal: (opts: unknown) => {
    const t = { opts, sent: [] as Array<[string, boolean]>, shown: 0 };
    window.createdTerminals.push(t);
    return {
      sendText: (text: string, addNewLine: boolean) => {
        t.sent.push([text, addNewLine]);
      },
      show: () => {
        t.shown += 1;
      },
      dispose: () => undefined,
    };
  },
  // Real VS Code invokes the task as `task(progress, token)` — progress FIRST.
  // A stub that called `task()` (or `task(token)`) could not expose an
  // argument-order bug even in principle, and one shipped: the workflow run
  // surface read `token.onCancellationRequested` off the Progress object.
  withProgress: async (
    _opts: unknown,
    task: (progress: unknown, token: unknown) => Promise<unknown>,
  ) =>
    task(
      { report: (_value: { message?: string; increment?: number }) => undefined },
      // A token that never fires: nothing in these tests cancels a send.
      { onCancellationRequested: () => ({ dispose: () => undefined }) },
    ),
  createQuickPick: () => {
    const sub = () => ({ dispose: () => undefined });
    return {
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
      onDidChangeValue: sub,
      onDidAccept: sub,
      onDidHide: sub,
      onDidTriggerItemButton: sub,
      onDidTriggerButton: sub,
      onDidChangeActive: sub,
      show: () => undefined,
      hide: () => undefined,
      dispose: () => undefined,
    };
  },
  registerTreeDataProvider: (_viewId: string, _provider: unknown) => ({ dispose: () => undefined }),
  // Every reveal a created TreeView is asked for, for a test to assert on.
  revealed: [] as Array<{ viewId: string; element: unknown; options: unknown }>,
  createTreeView: (viewId: string, _options: unknown) => ({
    reveal: async (element: unknown, options?: unknown) => {
      window.revealed.push({ viewId, element, options });
    },
    visible: false,
    onDidChangeVisibility: (_listener: (e: { visible: boolean }) => void) => ({
      dispose: () => undefined,
    }),
    dispose: () => undefined,
  }),
  // The last provider registered, so a test can resolve a WebviewView against
  // it the way VS Code does when the view is first shown.
  lastWebviewViewProvider: undefined as unknown,
  registerWebviewViewProvider: (_viewId: string, provider: unknown) => {
    window.lastWebviewViewProvider = provider;
    return { dispose: () => undefined };
  },
  // Assignable, so a test can seed it before driving a path that reads it —
  // mirrors workspace.workspaceFolders below. No test in this suite exercises
  // the context panel's live-editor path, so this stays undefined.
  activeTextEditor: undefined as
    | {
        document: {
          fileName: string;
          uri: { scheme: string; fsPath: string };
          languageId: string;
          isDirty: boolean;
          getText: (range?: unknown) => string;
          lineAt: (line: number) => { text: string; range: { end: unknown } };
        };
        selection: { isEmpty: boolean; active: unknown; start: unknown; end: unknown };
      }
    | undefined,
  onDidChangeActiveTextEditor: (_h: (e: unknown) => void) => ({ dispose: () => undefined }),
  // Assignable, so a test can make a document "already visible".
  visibleTextEditors: [] as Array<{ document: { uri: { toString(): string } } }>,
  // Assignable, so a test can seed tabs (or remove tabGroups altogether).
  tabGroups: {
    all: [] as Array<{
      tabs: Array<{ input: unknown; isPreview: boolean; isPinned: boolean }>;
    }>,
    close: async (_tab: unknown): Promise<boolean> => true,
  } as
    | {
        all: Array<{ tabs: Array<{ input: unknown; isPreview: boolean; isPinned: boolean }> }>;
        close: (tab: unknown) => Promise<boolean>;
      }
    | undefined,
  // Captured, so a test can fire it the way VS Code does when an editor closes
  // or is hidden — the step decoration is dropped with its editor.
  visibleEditorListeners: [] as Array<(editors: readonly unknown[]) => void>,
  onDidChangeVisibleTextEditors: (h: (editors: readonly unknown[]) => void) => {
    window.visibleEditorListeners.push(h);
    return {
      dispose: () => {
        const at = window.visibleEditorListeners.indexOf(h);
        if (at >= 0) window.visibleEditorListeners.splice(at, 1);
      },
    };
  },
  createTextEditorDecorationType: (options: unknown) => ({
    options,
    disposed: false,
    dispose(this: { disposed: boolean }) {
      this.disposed = true;
    },
  }),
  onDidChangeTextEditorSelection: (_h: (e: unknown) => void) => ({ dispose: () => undefined }),
  showTextDocument: async (doc: unknown, _opts?: unknown) => ({
    document: doc,
    edit: async (
      callback: (editBuilder: { insert: (pos: unknown, text: string) => void }) => void,
    ) => {
      callback({ insert: () => undefined });
      return true;
    },
  }),
  showSaveDialog: async (_opts?: unknown) => ({ fsPath: "/tmp/egress-proof.json", scheme: "file" }),
  createStatusBarItem: () => ({
    text: "",
    tooltip: "",
    command: "",
    backgroundColor: undefined,
    show: () => undefined,
    hide: () => undefined,
    dispose: () => undefined,
  }),
  // Every panel created, with the show options it was created with, and every
  // reveal it received, for a test to assert on.
  webviewPanels: [] as Array<{
    viewType: string;
    show: number | { viewColumn: number; preserveFocus?: boolean };
    reveals: unknown[][];
  }>,
  createWebviewPanel: (
    viewType: string,
    _title: string,
    show: number | { viewColumn: number; preserveFocus?: boolean },
    _options?: unknown,
  ) => {
    let html = "";
    const record = { viewType, show, reveals: [] as unknown[][] };
    window.webviewPanels.push(record);
    return {
      webview: {
        cspSource: "vscode-resource:",
        asWebviewUri: (uri: unknown) => ({ toString: () => `https://webview/${String(uri)}` }),
        get html(): string {
          return html;
        },
        set html(v: string) {
          html = v;
        },
        postMessage: async (_m: unknown) => true,
        onDidReceiveMessage: (_h: (m: unknown) => void) => ({ dispose: () => undefined }),
      },
      visible: true,
      active: true,
      reveal: (...args: unknown[]) => {
        record.reveals.push(args);
      },
      dispose: () => undefined,
      onDidDispose: (_h: () => void) => ({ dispose: () => undefined }),
      onDidChangeViewState: (_h: () => void) => ({ dispose: () => undefined }),
    };
  },
};
export const workspace = {
  getConfiguration: (_section: string) => ({
    get: (_key: string, dflt: unknown) => dflt,
  }),
  onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  registerTextDocumentContentProvider: (_scheme: string, _provider: unknown) => ({
    dispose: () => undefined,
  }),
  // lineCount: what a caller clamping a line reads; a test overrides the default.
  defaultLineCount: 1,
  openTextDocument: async (
    uri: unknown,
  ): Promise<{
    uri: unknown;
    lineCount?: number;
    languageId?: string;
    getText?: () => string;
  }> => ({
    uri,
    lineCount: workspace.defaultLineCount,
  }),
  onDidSaveTextDocument: (_h: (doc: unknown) => void) => ({ dispose: () => undefined }),
  onDidGrantWorkspaceTrust: (_h: () => void) => ({ dispose: () => undefined }),
  isTrusted: true,
  workspaceFolders: undefined as Array<{ uri: { fsPath: string } }> | undefined,
  // Every open document, focused or not. Assignable, so a test can seed it and
  // drive a path-based document lookup.
  textDocuments: [] as Array<{
    uri: { fsPath: string; scheme: string };
    isDirty: boolean;
    getText(): string;
  }>,
  fs: {
    writeFile: async (_uri: unknown, _content: Uint8Array) => undefined,
  },
};
export const commands = {
  registerCommand: () => ({ dispose: () => undefined }),
  executeCommand: async () => undefined,
};
export const chat = {
  createChatParticipant: (_id: string, _handler: unknown) => ({
    dispose: () => undefined,
  }),
};
export const lm = {
  registerTool: (_name: string, _tool: unknown) => ({ dispose: () => undefined }),
};
// The built-in git extension, as src/scm/real-git.ts reaches it. No extension by
// default — as in a window where git is disabled — so activation in the other
// suites resolves "git unavailable" quietly. A test that needs one stands it in
// with vi.spyOn(extensions, "getExtension").
export const extensions = {
  getExtension: (_id: string): unknown => undefined,
};
export class LanguageModelTextPart {
  constructor(public value: string) {}
}
export class LanguageModelToolResult {
  constructor(public content: unknown[]) {}
}
export const env = {
  openExternal: async () => true,
  clipboard: { writeText: async (_text: string): Promise<void> => undefined },
  isTelemetryEnabled: false,
};
export class ThemeColor {
  constructor(public id: string) {}
}
export class ThemeIcon {
  constructor(public id: string) {}
}
export enum QuickPickItemKind {
  Separator = -1,
  Default = 0,
}
// A text-editor tab's input; the preview opener matches on its uri.
export class TabInputText {
  constructor(public uri: { toString(): string }) {}
}

// Hover support. `isTrusted` is a plain field here, but it is load-bearing in
// the real API: without it the `command:` link in a peek hover is inert.
//
// `appendText` escapes as the real one does (markdown syntax characters
// backslash-escaped, a newline made a paragraph break), so a test can see that
// reviewer text carrying `[x](command:…)` cannot become a link.
export class MarkdownString {
  isTrusted: boolean | { readonly enabledCommands: readonly string[] } = false;
  supportHtml = false;
  constructor(public value: string = "") {}
  appendText(value: string): this {
    // VS Code's escapeMarkdownSyntaxTokens set, then `>` and newlines as its
    // appendText does. (Its spaces-to-&nbsp; step is left out: it changes no
    // markup, only how much space renders.)
    this.value += value
      .replace(/[\\`*_{}[\]()#+\-!~]/g, "\\$&")
      .replace(/>/g, "\\>")
      .replace(/\n/g, "\n\n");
    return this;
  }
  appendMarkdown(value: string): this {
    this.value += value;
    return this;
  }
}

export class Hover {
  constructor(public contents: unknown) {}
}

// Code-action support. `append` keeps the real API's empty-value guard, so
// `Empty.append("quickfix.nimbus.explain")` yields that string rather than a
// leading-dot variant.
export class CodeActionKind {
  static readonly Empty = new CodeActionKind("");
  static readonly QuickFix = new CodeActionKind("quickfix");
  constructor(public readonly value: string) {}
  append(parts: string): CodeActionKind {
    return new CodeActionKind(this.value ? `${this.value}.${parts}` : parts);
  }
}

export class CodeAction {
  command?: { command: string; title: string; arguments?: unknown[] };
  diagnostics?: unknown[];
  isPreferred?: boolean;
  // Declared, though real-provider.ts must never set it: a code action carrying
  // an `edit` is APPLIED the instant the user picks it. A test can only assert
  // it stayed undefined if the field exists to be read.
  edit?: unknown;
  constructor(
    public title: string,
    public kind?: CodeActionKind,
  ) {}
}

export interface CodeActionsProviderLike {
  provideCodeActions(
    document: unknown,
    range: unknown,
    context: { diagnostics: readonly unknown[] },
  ): CodeAction[] | undefined;
}

export interface HoverProviderLike {
  provideHover(document: unknown, position: unknown, token: unknown): Promise<unknown>;
}

export interface CodeLensProviderLike {
  onDidChangeCodeLenses?: (listener: () => void) => { dispose(): void };
  provideCodeLenses(document: unknown, token: unknown): unknown;
}
export class CodeLens {
  constructor(
    public range: Range,
    public command?: { title: string; command: string; arguments?: unknown[] },
  ) {}
}
// The real numeric values: the adapter maps them, so the stub must agree.
export enum SymbolKind {
  File = 0,
  Module = 1,
  Namespace = 2,
  Package = 3,
  Class = 4,
  Method = 5,
  Property = 6,
  Field = 7,
  Constructor = 8,
  Enum = 9,
  Interface = 10,
  Function = 11,
  Variable = 12,
  Constant = 13,
  Object = 18,
}
export enum ConfigurationTarget {
  Global = 1,
  Workspace = 2,
  WorkspaceFolder = 3,
}
export class EventEmitter<T> {
  private listeners: Array<(e: T) => void> = [];
  readonly event = (listener: (e: T) => void) => {
    this.listeners.push(listener);
    return { dispose: () => undefined };
  };
  fire(e: T): void {
    for (const l of this.listeners) l(e);
  }
  dispose(): void {
    this.listeners = [];
  }
}
export const languages = {
  // Captured for the same reason as lastCodeActionsProvider below: what
  // real-hover.ts guarantees is that the MarkdownString it hands back carries
  // `isTrusted` — without which the hover's "Why? →" command link is inert —
  // and nothing could observe that while the provider went straight in the bin.
  lastHoverProvider: undefined as HoverProviderLike | undefined,
  lastHoverSelector: undefined as unknown,
  // Every registration, in order: activation registers two hover providers
  // (the review card and the blame peek), and `lastHoverProvider` names only
  // the latest.
  hoverProviders: [] as Array<{ selector: unknown; provider: HoverProviderLike }>,
  registerHoverProvider: (selector: unknown, provider: unknown) => {
    languages.lastHoverSelector = selector;
    languages.lastHoverProvider = provider as HoverProviderLike;
    languages.hoverProviders.push({ selector, provider: provider as HoverProviderLike });
    return { dispose: () => undefined };
  },
  // Captured, not discarded, so a test can DRIVE the registered provider.
  // real-provider.ts guarantees every action carries a command and no `edit`,
  // and never sets `isPreferred` — both guarantees are the ABSENCE of an
  // assignment in glue, which nothing could observe while the provider went
  // straight in the bin. Read it as `languages.lastCodeActionsProvider`;
  // disposing does not clear it, so registration order is what decides.
  lastCodeActionsProvider: undefined as CodeActionsProviderLike | undefined,
  registerCodeActionsProvider: (_selector: unknown, provider: unknown, _metadata?: unknown) => {
    languages.lastCodeActionsProvider = provider as CodeActionsProviderLike;
    return { dispose: () => undefined };
  },
  // Captured so a test can drive real-code-lens.ts's provider directly.
  lastCodeLensSelector: undefined as unknown,
  lastCodeLensProvider: undefined as CodeLensProviderLike | undefined,
  registerCodeLensProvider: (selector: unknown, provider: unknown) => {
    languages.lastCodeLensSelector = selector;
    languages.lastCodeLensProvider = provider as CodeLensProviderLike;
    return { dispose: () => undefined };
  },
  getDiagnostics: (_uri: unknown) => [] as unknown[],
  onDidChangeDiagnostics: (_h: (e: unknown) => void) => ({ dispose: () => undefined }),
};
export const Uri = {
  // Splits the query and fragment, as the real vscode.Uri.parse does. This
  // matters: a virtual-document path carrying "?" or "#" comes back TRUNCATED,
  // and a content provider that keys its map on the untruncated path silently
  // serves "". That shipped once — the brief titles end in "?", so their
  // read-only tabs opened empty — precisely because this stub used to hand back
  // the whole string as `path` and no unit test could reproduce it.
  //
  // `authority` and `fsPath` are split out too (the drop handler reads both),
  // and a strict parse of a string with no scheme throws, as the real one does.
  // fsPath only drops the leading "/" before a drive letter; separators are
  // left alone so tests read the same on every platform.
  parse: (s: string, strict?: boolean) => {
    const m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(s);
    if (strict === true && m === null) throw new Error(`[UriError]: Scheme is missing: ${s}`);
    const scheme = s.split(":")[0] ?? "";
    let rest = s.slice(scheme.length + 1);
    const hash = rest.indexOf("#");
    const fragment = hash >= 0 ? rest.slice(hash + 1) : "";
    rest = hash >= 0 ? rest.slice(0, hash) : rest;
    const q = rest.indexOf("?");
    const query = q >= 0 ? rest.slice(q + 1) : "";
    rest = q >= 0 ? rest.slice(0, q) : rest;
    let authority = "";
    let path = rest;
    if (rest.startsWith("//")) {
      const slash = rest.indexOf("/", 2);
      authority = slash >= 0 ? rest.slice(2, slash) : rest.slice(2);
      path = slash >= 0 ? rest.slice(slash) : "";
    }
    let decoded = path;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      // Leave a malformed escape as written.
    }
    const fsPath = /^\/[A-Za-z]:/.test(decoded) ? decoded.slice(1) : decoded;
    return { toString: () => s, scheme, authority, path, fsPath, query, fragment };
  },
  // Builds a Uri from its parts WITHOUT parsing, as the real vscode.Uri.from
  // does: a "?" or "#" in `path` stays in the path.
  from: (c: {
    scheme: string;
    path?: string;
    authority?: string;
    query?: string;
    fragment?: string;
  }) => ({
    toString: () => `${c.scheme}:${c.path ?? ""}`,
    scheme: c.scheme,
    authority: c.authority ?? "",
    path: c.path ?? "",
    fsPath: c.path ?? "",
    query: c.query ?? "",
    fragment: c.fragment ?? "",
  }),
  file: (p: string) => ({ toString: () => p, fsPath: p, scheme: "file" }),
  joinPath: (base: { toString(): string }, ...segments: string[]) => ({
    toString: () => [base.toString(), ...segments].join("/"),
    scheme: "file",
  }),
};
// Combines several disposables into one, as the real vscode.Disposable.from
// does — used by real-context-view.ts to return a single Disposable for all
// of its event-listener registrations.
export class Disposable {
  constructor(private readonly onDispose: () => void) {}
  dispose(): void {
    this.onDispose();
  }
  static from(...disposables: ReadonlyArray<{ dispose(): void }>): Disposable {
    return new Disposable(() => {
      for (const d of disposables) d.dispose();
    });
  }
}
export class Position {
  constructor(
    public line: number,
    public character: number,
  ) {}
}
export class Range {
  constructor(
    public start: Position,
    public end: Position,
  ) {}
}
// vscode.Selection(anchor, active) — the line opener selects a whole line.
export class Selection extends Range {
  constructor(
    public anchor: Position,
    public active: Position,
  ) {
    super(anchor, active);
  }
}
export enum TextEditorRevealType {
  Default = 0,
  InCenter = 1,
  InCenterIfOutsideViewport = 2,
  AtTop = 3,
}
export enum ViewColumn {
  Beside = -2,
  Active = -1,
  One = 1,
}
export enum StatusBarAlignment {
  Left = 1,
  Right = 2,
}
