type Thenable<T> = PromiseLike<T>;

// Mirrors vscode.ProgressLocation.Notification (=15); the concrete vscode enum
// is not importable from the pure shim, so the value is named here.
export const PROGRESS_LOCATION_NOTIFICATION = 15;

export interface DisposableLike {
  dispose(): void;
}

/** The slice of vscode.CancellationToken the extension uses. */
export interface CancellationTokenLike {
  onCancellationRequested(cb: () => void): DisposableLike;
}

/**
 * The slice of vscode.Progress<{ message?: string; increment?: number }> handed
 * to a withProgress task. Nothing here reports progress yet — the type exists
 * so the seam DESCRIBES the real API, whose task is called `(progress, token)`.
 * Typing the task as taking the token alone let a cast hide that the run
 * surface's "token" was really the Progress object.
 */
export interface ProgressLike {
  report(value: { message?: string; increment?: number }): void;
}

export interface OutputChannelHandle {
  appendLine(msg: string): void;
  show(preserveFocus?: boolean): void;
  dispose(): void;
}

export interface StatusBarItemHandle {
  text: string;
  tooltip: string | undefined;
  command: string | undefined;
  backgroundColor: { id: string } | undefined;
  show(): void;
  hide(): void;
  dispose(): void;
}

export interface QuickPickItemLike {
  label: string;
  description?: string;
  detail?: string;
  buttons?: ReadonlyArray<{ iconPath: unknown; tooltip?: string }>;
  /** vscode.QuickPickItemKind: Separator = -1, Default = 0. */
  kind?: number;
  /** Kept in the list whatever the user types in the filter. */
  alwaysShow?: boolean;
}

export interface QuickPickLike<T> {
  value: string;
  placeholder: string | undefined;
  // `string | undefined`, not optional: an optional key would not accept the
  // real QuickPick under exactOptionalPropertyTypes.
  title: string | undefined;
  /** Title-bar buttons; a click arrives through onDidTriggerButton as the same object. */
  buttons: readonly unknown[];
  items: readonly T[];
  activeItems: readonly T[];
  ignoreFocusOut: boolean;
  busy: boolean;
  matchOnDescription: boolean;
  matchOnDetail: boolean;
  readonly selectedItems: readonly T[];
  onDidChangeValue(cb: (value: string) => void): DisposableLike;
  onDidAccept(cb: () => void): DisposableLike;
  onDidHide(cb: () => void): DisposableLike;
  onDidTriggerItemButton(cb: (e: { item: T; button: unknown }) => void): DisposableLike;
  onDidTriggerButton(cb: (button: unknown) => void): DisposableLike;
  onDidChangeActive(cb: (items: readonly T[]) => void): DisposableLike;
  show(): void;
  hide(): void;
  dispose(): void;
}

export interface TreeItemCommandLike {
  command: string;
  title: string;
  arguments?: unknown[];
}

export interface TreeItemLike {
  id?: string;
  label: string;
  description?: string;
  tooltip?: string;
  contextValue?: string;
  // vscode.TreeItemCollapsibleState: None=0, Collapsed=1, Expanded=2.
  collapsibleState?: number;
  command?: TreeItemCommandLike;
  // A ThemeIcon id (codicon) on the pure side; applyThemeIcons swaps it for a
  // real vscode.ThemeIcon assigned to `iconPath` before registration.
  iconId?: string;
  iconPath?: unknown;
}

export interface TreeViewLike<T> extends DisposableLike {
  reveal(element: T, options?: { select?: boolean; focus?: boolean }): Thenable<void>;
  /** Whether the view is on screen now: expanded in a visible container. */
  readonly visible: boolean;
  /** Fires when the view is shown, or hidden or collapsed. */
  onDidChangeVisibility(listener: (e: { visible: boolean }) => void): DisposableLike;
}

export interface TreeDataProviderLike<T> {
  getTreeItem(element: T): TreeItemLike;
  getChildren(element?: T): T[] | Promise<T[]>;
  /** Needed by TreeView.reveal: the row a child was loaded under; undefined at the root. */
  getParent?(element: T): T | undefined;
  // Mirrors vscode.TreeDataProvider.onDidChangeTreeData — a vscode.Event<T | T[] |
  // undefined | null | void>. VS Code subscribes (calling with just the listener)
  // to learn when to refresh; the trailing Event args go unused here.
  onDidChangeTreeData?: (
    listener: (e: T | T[] | undefined) => void,
    thisArgs?: unknown,
    disposables?: DisposableLike[],
  ) => DisposableLike;
}

export interface TextEditorLike {
  document: {
    getText(range?: unknown): string;
    fileName: string;
    languageId: string;
    /** Scheme only. Briefs run against files in a repo; see real-hover.ts. */
    uri: { scheme: string };
    /** One line's text, zero-based; Open Referenced Item reads the cursor's line. */
    lineAt(line: number): { text: string };
  };
  // `active` is the cursor end of the selection — zero-based, straight from
  // vscode.Selection. agentsWhy({ref, line}) needs it; nothing else does yet.
  // `start`/`end` are the ordered range endpoints — zero-based too — that the
  // attach-selection command needs to stamp a selection Attachment's
  // startLine/endLine (`active` alone is just the cursor end, not the range).
  // `character` (zero-based) lets Quick Ask widen a selection to whole lines and
  // tell a selection ending at column 0 of a line from one that includes it.
  // `active.character` is the cursor column Open Referenced Item looks under.
  selection: {
    isEmpty: boolean;
    active: { line: number; character: number };
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

export interface MessageOptionsLike {
  modal?: boolean;
  /** Secondary text under the main message. Modal dialogs only; plain text. */
  detail?: string;
}

export interface WindowApi {
  createOutputChannel(name: string): OutputChannelHandle;
  createStatusBarItem(alignment: 1 | 2, priority: number): StatusBarItemHandle;
  showInformationMessage(
    msg: string,
    opts: MessageOptionsLike,
    ...items: string[]
  ): Thenable<string | undefined>;
  showErrorMessage(
    msg: string,
    opts?: MessageOptionsLike,
    ...items: string[]
  ): Thenable<string | undefined>;
  showWarningMessage(
    msg: string,
    opts?: MessageOptionsLike,
    ...items: string[]
  ): Thenable<string | undefined>;
  showInputBox(opts?: {
    title?: string;
    prompt?: string;
    value?: string;
    placeHolder?: string;
    /** Masks the input. Set for every credential field; never logged. */
    password?: boolean;
    /** Keeps a half-entered credential alive when focus wanders. */
    ignoreFocusOut?: boolean;
    validateInput?: (value: string) => string | undefined;
  }): Thenable<string | undefined>;
  showQuickPick<T extends QuickPickItemLike>(
    items: readonly T[],
    opts: { placeHolder?: string; canPickMany: true },
  ): Thenable<T[] | undefined>;
  showQuickPick<T extends QuickPickItemLike>(
    items: readonly T[],
    opts?: { placeHolder?: string; matchOnDescription?: boolean; matchOnDetail?: boolean },
  ): Thenable<T | undefined>;
  createQuickPick<T extends QuickPickItemLike>(): QuickPickLike<T>;
  registerTreeDataProvider<T>(viewId: string, provider: TreeDataProviderLike<T>): DisposableLike;
  /** As registerTreeDataProvider, keeping the view so a row can be revealed. */
  createTreeView<T>(
    viewId: string,
    options: { treeDataProvider: TreeDataProviderLike<T> },
  ): TreeViewLike<T>;
  activeTextEditor: TextEditorLike | undefined;
  /** Fires when focus moves to another editor (or to none). */
  onDidChangeActiveTextEditor(listener: () => void): DisposableLike;
  // Mirrors the real API exactly: the task is invoked as `task(progress, token)`
  // — the reporter FIRST, vscode's CancellationToken second. Most callers ignore
  // both (their sends are not cancellable); a cancellable: true caller reads the
  // token to learn the user hit Cancel. Do not "simplify" this to the token
  // alone: activate() reaches the real window through an `unknown` cast, so this
  // declaration is the only thing that can catch a call site forwarding the
  // wrong argument, and once it did not, every workflow run died on
  // `token.onCancellationRequested is not a function`.
  withProgress<R>(
    options: { location: number; title?: string; cancellable?: boolean },
    task: (progress: ProgressLike, token: CancellationTokenLike) => Thenable<R>,
  ): Thenable<R>;
  /** The window gaining or losing focus; the on-call chip re-reads on focus. Optional, like any addition older fakes lack. */
  onDidChangeWindowState?(listener: (e: { focused: boolean }) => void): DisposableLike;
}

export interface WorkspaceConfigSection {
  get<T>(key: string, defaultValue: T): T;
}

export interface ConfigurationChangeEventLike {
  affectsConfiguration(section: string): boolean;
}

export interface WorkspaceFolderLike {
  /** `scheme` is absent in older fakes; the real `Uri` always has one. */
  uri: { fsPath: string; scheme?: string };
  /** The folder's display name; absent in older fakes, so fall back to the path's basename. */
  name?: string;
}

/**
 * The slice of vscode.TextDocument needed to re-read an OPEN document by path,
 * whether or not it has focus. `fsPath` is a local filesystem path and stays
 * inside the extension host — nothing built from it may reach a payload.
 */
export interface OpenTextDocumentLike {
  getText(range?: unknown): string;
  uri: { fsPath: string };
}

/** An open document as `workspace.textDocuments` lists it: also whether it has unsaved edits. */
export interface TextDocumentLike extends OpenTextDocumentLike {
  readonly isDirty: boolean;
  readonly uri: { fsPath: string; scheme: string };
}

export interface WorkspaceApi {
  getConfiguration(section: string): WorkspaceConfigSection;
  onDidChangeConfiguration(handler: (e: ConfigurationChangeEventLike) => void): DisposableLike;
  /** False in Restricted Mode — the pre-flight gate is never suppressed there. */
  isTrusted: boolean;
  /** Leak-check needles. Undefined when no folder is open (a loose file). */
  workspaceFolders: readonly WorkspaceFolderLike[] | undefined;
  /**
   * Every document VS Code currently holds open, focused or not. Focus is the
   * wrong identity for "is this still the file the request was about" — the user
   * moves around while a request is in flight — so lookups here match on path.
   */
  textDocuments: readonly TextDocumentLike[];
  /**
   * Reads a file that need not be open. `textDocuments` above only covers what
   * VS Code already holds; an attachment usually names a file that is not open.
   * Real VS Code returns the live buffer when the path is already open, so this
   * alone is enough to prefer unsaved edits over the on-disk bytes.
   */
  openTextDocument(fsPath: string): Thenable<OpenTextDocumentLike>;
  /** Workspace file search for the attach picker. `max` caps the result set. */
  findFiles(
    include: string,
    exclude: string | undefined,
    max: number,
  ): Thenable<Array<{ fsPath: string }>>;
  /**
   * Ask's suggested chip forgets a file once its document closes. Optional,
   * like any addition older fakes lack.
   */
  onDidCloseTextDocument?(
    listener: (d: { uri: { fsPath: string; scheme: string } }) => void,
  ): DisposableLike;
  /** A Restricted-Mode window becoming trusted; the agent-kit hint re-checks then. */
  onDidGrantWorkspaceTrust?(listener: () => void): DisposableLike;
}

export interface MementoLike {
  get<T>(key: string, defaultValue?: T): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface CommandsApi {
  executeCommand<T>(command: string, ...args: unknown[]): Thenable<T | undefined>;
  registerCommand(command: string, handler: (...args: unknown[]) => unknown): DisposableLike;
}

export interface ExtensionContextLike {
  subscriptions: DisposableLike[];
  workspaceState: MementoLike;
  /** Per-user, across workspaces: what follows the person, not the project. */
  globalState: MementoLike;
}
