// The `vscode.window` namespace of the stub.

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
