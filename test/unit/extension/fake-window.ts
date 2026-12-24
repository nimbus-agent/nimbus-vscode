// The VS Code window double: scripted answers to its dialogs and pickers, and a record of everything
// activation said or created through it.
import { vi } from "vitest";
import type { IndexItem } from "../../../src/sidebar/index.js";
import type { SessionSummary as SessionRow } from "../../../src/sidebar/sessions.js";
import type {
  CancellationTokenLike,
  ProgressLike,
  QuickPickLike,
  WindowApi,
} from "../../../src/vscode-shim.js";
import { type ActiveEditorSeed, fakeActiveEditor } from "./fake-active-editor.js";
import { type FakeQuickPick, makeFakeQuickPick } from "./fake-quick-pick.js";
import { makeFakeStatusBar } from "./fake-status-bar.js";
import { makeFakeTreeViews } from "./fake-tree-views.js";

export type QuickPickAnswer =
  | { label: string; preset?: { label: string; prompt: string; edit?: true } }
  | { label: string; pickKind: "file"; path: string; fsPath: string }
  | { label: string; description?: string; pickKind: "index"; item: IndexItem; snippet: string }
  | { label: string; pickKind: "status" }
  | { label: string; session: SessionRow }
  | undefined;

export interface FakeWindowOptions {
  inputBoxAnswers?: Array<string | undefined>;
  quickPickAnswers?: QuickPickAnswer[];
  infoMessageClicks?: Array<string | undefined>;
  /** The button clicked on each error message, in order; none when absent. */
  errorMessageClicks?: Array<string | undefined>;
  warnMessageClicks?: Array<string | undefined>;
  activeEditor?: ActiveEditorSeed;
  /** What every created TreeView's `visible` reads at creation. Defaults to false. */
  treeViewsVisible?: boolean;
  /**
   * Filled with every callback a cancellable withProgress body registers on the
   * cancellation token. A test fires them to stand in for the user clicking
   * Cancel on the progress notification — and their mere presence proves the
   * body was handed the token rather than the progress reporter.
   */
  cancelSubscribers?: Array<() => void>;
}

export function makeFakeWindow(opts: FakeWindowOptions) {
  const outputAppendLines: string[] = [];
  let outputShown = 0;
  const errorMessages: string[] = [];
  const warnMessages: string[] = [];
  const infoMessages: string[] = [];
  const inputAnswers = [...(opts.inputBoxAnswers ?? [])];
  const quickPickAnswers = [...(opts.quickPickAnswers ?? [])];
  const infoClicks = [...(opts.infoMessageClicks ?? [])];
  const errorClicks = [...(opts.errorMessageClicks ?? [])];
  // Answers for the pre-flight gate's modal. Defaults to "Send" so tests about
  // Quick Ask / SCM behaviour are not all rewritten to click through a gate
  // they are not testing. Pass [undefined] to exercise a dismissal — see
  // "pre-flight gate blocks a send", which covers that path directly.
  const warnClicks = [...(opts.warnMessageClicks ?? [])];
  const nextWarnClick = (): string | undefined =>
    warnClicks.length > 0 ? warnClicks.shift() : "Send";
  const quickPicks: FakeQuickPick[] = [];
  const cancelSubscribers = opts.cancelSubscribers ?? [];
  const activeEditorListeners: Array<() => void> = [];
  const windowStateListeners: Array<(e: { focused: boolean }) => void> = [];
  const statusBar = makeFakeStatusBar();
  const treeViews = makeFakeTreeViews(opts.treeViewsVisible ?? false);

  const window: WindowApi = {
    createOutputChannel: () => ({
      appendLine: (m: string) => outputAppendLines.push(m),
      show: () => {
        outputShown += 1;
      },
      dispose: () => undefined,
    }),
    createStatusBarItem: statusBar.createStatusBarItem,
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
      return errorClicks.shift();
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
    registerTreeDataProvider: treeViews.registerTreeDataProvider,
    createTreeView: treeViews.createTreeView,
    onDidChangeActiveTextEditor: vi.fn((listener: () => void) => {
      activeEditorListeners.push(listener);
      return { dispose: () => undefined };
    }),
    activeTextEditor: fakeActiveEditor(opts.activeEditor),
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

  return {
    window,
    errorMessages,
    warnMessages,
    infoMessages,
    outputAppendLines,
    outputShown: (): number => outputShown,
    quickPicks,
    statusBarCreated: statusBar.statusBarCreated,
    statusItem: statusBar.statusItemAt(100),
    /** The egress badge, `createStatusBarItem(2, 99)`. */
    egressStatusItem: statusBar.statusItemAt(99),
    /** The on-call chip, `createStatusBarItem(2, 97)`. */
    oncallStatusItem: statusBar.statusItemAt(97),
    treeProviders: treeViews.treeProviders,
    fireTreeVisibility: treeViews.fireTreeVisibility,
    /** Fires every onDidChangeWindowState listener, as VS Code does. */
    fireWindowState: (e: { focused: boolean }): void => {
      for (const l of windowStateListeners) l(e);
    },
    /** Fires every onDidChangeActiveTextEditor listener, as VS Code does. */
    fireActiveEditorChange: (): void => {
      for (const l of activeEditorListeners) l();
    },
  };
}
