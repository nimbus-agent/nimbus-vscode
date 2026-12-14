import { realpath as nodeRealpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as vscode from "vscode";
import { toRelativeRef } from "../briefs/params.js";
import type { ConnectorHealthSummary } from "../connectors/health.js";
import type { IacDriftCache } from "../iac/drift-cache.js";
import { errMsg, type Logger } from "../logging.js";
import type { GitApiLike, GitRepositoryLike } from "../scm/git-types.js";
import { repoContaining } from "../scm/repo-select.js";
import type { SidebarConnection } from "../sidebar/tree-view.js";
import { renderWebviewDocument } from "../webview-document.js";
import { createController } from "./controller.js";
import { createDebouncer, DEBOUNCE_MS } from "./debounce.js";
import { goToProblem, type ProblemEditorLike } from "./go-to-problem.js";
import { type HostToContextView, validateInbound } from "./protocol.js";
import {
  createActionTable,
  type RowActionDeps,
  runRowAction,
  symbolLine,
  toWireSection,
} from "./row-actions.js";
import type { ServiceSignalDeps } from "./service-signal.js";
import { type BranchRowInput, type ContextClientLike, SIGNAL_CATALOG } from "./signals.js";
import {
  buildSnapshot,
  type DiagnosticSummary,
  type GitSummary,
  SELECTION_MAX_CHARS,
} from "./snapshot.js";

// Thin vscode-API glue — mirrors real-provider.ts and real-chat-panel.ts. Every
// decision (what the context is, which briefs fit, what may be executed, what
// to cache) lives in the pure modules beside this file, which carry the tests.
//
// PR 1 re-collected on every event, with no cache. PR 2 hands collection to
// controller.ts, which owns the cache, in-flight coalescing, the generation
// fence and invalidation — this file's job is now just: build a snapshot, and
// wire the events that should invalidate or re-collect.

const VIEW_ID = "nimbus.contextView";

export function registerContextView(deps: {
  log: Logger;
  // Async and possibly absent: this is the same accessor the SCM trio takes —
  // the built-in git extension may not have activated yet.
  git: () => Promise<GitApiLike | undefined>;
  /** Undefined while disconnected — Gateway-backed signals then sit out. */
  client: () => ContextClientLike | undefined;
  connection: SidebarConnection;
  searchLimit: () => number;
  contextEnabled: () => boolean;
  /** The mutable degraded-connector summary the status-bar poll maintains. */
  connectorHealth: () => ConnectorHealthSummary;
  /** The Your-branch row's inputs, from the branch watcher and handled marks. */
  branch: () => BranchRowInput | undefined;
  /** The Service signal's caches; absent, that section reports it needs the Gateway. */
  services?: ServiceSignalDeps;
  /** The Infrastructure drift cache; absent, that section never appears. */
  iac?: IacDriftCache;
  /** Reveals a connector's row in the Connectors view; absent, that view is focused. */
  revealConnector?: (serviceId: string) => Promise<void>;
}): vscode.Disposable & { recollect: () => void; branchChanged: () => void } {
  let view: vscode.WebviewView | undefined;
  // What each painted row does, for the generation on screen. Cleared whenever
  // the panel stops showing what was painted: a click on a button the user can
  // no longer see must not run anything.
  const actions = createActionTable();

  // The post boundary: the controller's sections still carry their actions;
  // the webview is sent slot keys only.
  const toWebview = (message: HostToContextView): unknown => {
    if (message.type === "render") {
      actions.render(message.generation, message.sections);
      return { ...message, sections: message.sections.map(toWireSection) };
    }
    if (message.type === "section") {
      actions.section(message.generation, message.section);
      return { ...message, section: toWireSection(message.section) };
    }
    actions.clear();
    return message;
  };

  const controller = createController({
    signals: SIGNAL_CATALOG,
    signalDeps: {
      client: deps.client,
      now: () => Date.now(),
      searchLimit: deps.searchLimit,
      connectorHealth: deps.connectorHealth,
      branch: deps.branch,
      ...(deps.services === undefined ? {} : { services: deps.services }),
      ...(deps.iac === undefined
        ? {}
        : {
            iac: { cache: deps.iac, realDir: realpathOrUndefined, platform: process.platform },
          }),
      files: { realpath: realpathOrUndefined, hasGitDir },
    },
    connection: deps.connection,
    post: (message) => {
      if (view === undefined) return;
      void view.webview.postMessage(toWebview(message));
    },
    isVisible: () => view?.visible === true,
    log: deps.log,
  });

  // Takes the repo directly rather than looking it up itself, so collect()
  // can resolve it once via repoContaining and reuse it for repoPath too —
  // one git lookup per collection, not two.
  const gitSummaryFor = (repo: GitRepositoryLike | undefined): GitSummary | undefined => {
    if (repo === undefined) return undefined;
    try {
      // changedPathsNow, NOT changedFiles("all"): this runs on every debounce
      // tick while the user works, and changedFiles shells out to `git diff`.
      // The git extension has already materialised its working-tree state, so
      // this is a read of data in hand — the same state untrackedPaths reads.
      //
      // Working tree UNION index. changedPathsNow is unstaged-only and, under
      // the default git.untrackedChanges: "mixed", includes untracked files;
      // stagedPathsNow is index-vs-HEAD. Either alone makes the count fall as
      // the user stages, which is the opposite of what "changed files" means.
      const changedPaths = [...new Set([...repo.changedPathsNow(), ...repo.stagedPathsNow()])];
      return { branch: repo.branch(), changedPaths, repoRoot: repo.rootPath };
    } catch (e: unknown) {
      // A failed read must not cost the branch row, which is already in hand.
      deps.log.warn(`context panel could not read changed files: ${errMsg(e)}`);
      return { branch: repo.branch(), changedPaths: undefined, repoRoot: repo.rootPath };
    }
  };

  // Bound the READ, not just the stored value. Ctrl+A on a large file makes
  // getText(selection) copy the whole document before buildSnapshot clamps it to
  // 300 chars. Five lines is far more than the clamp can consume, and the slice
  // covers the one-enormous-line case (a minified bundle).
  const SELECTION_READ_LINES = 5;
  const selectionText = (editor: vscode.TextEditor): string => {
    const sel = editor.selection;
    if (sel.isEmpty) return "";
    const lastLine = Math.min(sel.end.line, sel.start.line + SELECTION_READ_LINES);
    const end = lastLine === sel.end.line ? sel.end : editor.document.lineAt(lastLine).range.end;
    return editor.document
      .getText(new vscode.Range(sel.start, end))
      .slice(0, SELECTION_MAX_CHARS * 2);
  };

  const diagnosticsFor = (uri: vscode.Uri): DiagnosticSummary[] =>
    vscode.languages.getDiagnostics(uri).map((d) => ({
      message: d.message,
      severity: d.severity,
      line: d.range.start.line,
      character: d.range.start.character,
    }));

  // A LOCAL ordering token — distinct from the controller's own generation
  // counter, which stamps a snapshot only once it reaches controller.collect()
  // (i.e. AFTER this function's own await). Without this, two collect() calls
  // whose deps.git() lookups resolve out of order can have the
  // later-started (staler) call reach the controller second and take the
  // HIGHER generation, so its render overwrites the fresher one and every
  // later section reply fences against a stale answer. This restores true
  // call order before a snapshot ever reaches the controller.
  let collectSeq = 0;

  const collect = async (): Promise<void> => {
    if (view?.visible !== true) return;
    // The setting is read per collection, not captured: it can change under a
    // long-lived view, and the config listener below only exists to repaint
    // promptly, not to be the authority.
    if (!deps.contextEnabled()) {
      // Bump the fence even though this branch never reaches the controller:
      // a collect() already parked on the `await deps.git()` below, started
      // while the setting was still on, resumes after this returns and checks
      // `mine !== collectSeq` — without this bump that check still passes,
      // letting a stale collection reach the Gateway and repaint over the
      // "Context panel is off" notice this branch is about to post.
      collectSeq += 1;
      controller.invalidateAll();
      actions.clear();
      view.webview.postMessage({ type: "paused", reason: "disabled" }).then(undefined, () => {});
      return;
    }
    collectSeq += 1;
    const mine = collectSeq;
    const editor = vscode.window.activeTextEditor;
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    const repos = (await deps.git())?.repositories() ?? [];
    // fileName is the editor's absolute path — a local filesystem lookup, not
    // a payload; the repo-relative values derived from it below are what
    // reach the snapshot.
    const repo = repoContaining(repos, editor?.document.fileName);
    const git = gitSummaryFor(repo);
    if (mine !== collectSeq || view === undefined) return;
    const snapshot = buildSnapshot({
      // The controller owns the generation counter now; the snapshot carries
      // whatever it is told, and 0 here means "the controller will stamp it".
      generation: 0,
      ...(editor === undefined
        ? {}
        : {
            editor: {
              // Relative, never absolute: an absolute path names the user's home
              // directory, and this value is rendered.
              path: toRelativeRef(editor.document.fileName, roots),
              // Relative to the containing repository, not the workspace — see
              // ContextSnapshot.repoPath. Undefined when no repository
              // contains the file, matching repoContaining's own contract.
              ...(repo === undefined
                ? {}
                : { repoPath: toRelativeRef(editor.document.fileName, [repo.rootPath]) }),
              fileDir: dirname(editor.document.fileName),
              scheme: editor.document.uri.scheme,
              languageId: editor.document.languageId,
              line: editor.selection.active.line,
              selection: selectionText(editor),
              isDirty: editor.document.isDirty,
            },
          }),
      ...(git === undefined ? {} : { git }),
      ...(editor === undefined ? {} : { diagnostics: diagnosticsFor(editor.document.uri) }),
    });
    await controller.collect(snapshot);
  };

  const recollect = (): void => {
    void collect().catch((e: unknown) =>
      deps.log.warn(`context panel collect failed: ${errMsg(e)}`),
    );
  };

  // One debouncer per event source, at debounce.ts's tiers. Becoming visible and
  // the webview's ready handshake collect immediately: both are single events
  // the user is waiting on, not bursts.
  const onSelection = createDebouncer(DEBOUNCE_MS.selection, recollect);
  const onEditor = createDebouncer(DEBOUNCE_MS.editor, recollect);
  const onDiagnostics = createDebouncer(DEBOUNCE_MS.diagnostics, recollect);
  // Git is the fourth source, at the editor tier. It is NOT a rare, deliberate
  // event: the git extension fires onDidChange after every updateModelState(),
  // which its working-tree watcher triggers while the user types.
  //
  // invalidateAll, not invalidateSignal("git"): `git`'s cacheKey is undefined,
  // so its cache is permanently empty and clearing it clears nothing. What a
  // commit or a branch switch actually invalidates is BLAME — whose key is
  // path:line, with no mention of HEAD — so without this the panel would keep
  // reporting the pre-commit author and sha for every line already visited.
  // (Carrying HEAD on GitSummary and folding it into blame's key is the
  // narrower fix; it is a seam change, and has not been made.)
  const onGit = createDebouncer(DEBOUNCE_MS.editor, () => {
    controller.invalidateAll();
    recollect();
  });

  // The Your-branch watcher changed, or a review thread was marked handled.
  // Only a recollect — no invalidation: the branch row is read by the git
  // signal, which is never cached, so cached blame and related answers stay
  // valid and the row costs no round trip. Debounced at the editor tier so a
  // burst of watcher changes costs one collection.
  const onBranch = createDebouncer(DEBOUNCE_MS.editor, recollect);

  const actionDeps: RowActionDeps = {
    executeCommand: (id, ...args) => Promise.resolve(vscode.commands.executeCommand(id, ...args)),
    // The string as checked, not Uri.parse(url): parsing decodes the query and
    // the opener re-encodes it, which mangles `&` and `+` (see extension.ts's
    // pull-request hand-off). The extension host opens a string as given.
    openExternal: (url) => Promise.resolve(vscode.env.openExternal(url as unknown as vscode.Uri)),
    realpath: realpathOrUndefined,
    openFile: openFileAt,
    revealConnector:
      deps.revealConnector ??
      (async () => {
        await vscode.commands.executeCommand("nimbus.connectorsView.focus");
      }),
    warn: (message) => void vscode.window.showWarningMessage(message),
  };

  // A clicked row. Only a key the host itself attached, for the generation on
  // screen, while the panel is visible and on, runs anything.
  const act = (generation: number, key: string): void => {
    if (view?.visible !== true || !deps.contextEnabled()) {
      deps.log.debug(`context panel: ignored ${key} while the panel is not showing`);
      return;
    }
    const action = actions.resolve(generation, key);
    if (action === undefined) {
      deps.log.warn(`context panel: no action for ${key} at generation ${generation}`);
      return;
    }
    void runRowAction(action, actionDeps).catch((e: unknown) => {
      deps.log.error(`context panel row action failed: ${errMsg(e)}`);
    });
  };

  const provider: vscode.WebviewViewProvider = {
    resolveWebviewView(webviewView) {
      view = webviewView;
      const mediaRoot = vscode.Uri.joinPath(vscode.Uri.file(__dirname), "..", "media");
      webviewView.webview.options = { enableScripts: true, localResourceRoots: [mediaRoot] };
      webviewView.webview.html = renderHtml(webviewView.webview, mediaRoot);
      webviewView.webview.onDidReceiveMessage((raw: unknown) => {
        const result = validateInbound(raw);
        if (result.kind === "rejected") {
          deps.log.warn(`context panel refused a message: ${result.reason}`);
          return;
        }
        if (result.kind === "ready") {
          recollect();
          return;
        }
        if (result.kind === "act") {
          act(result.generation, result.key);
          return;
        }
        void vscode.commands
          .executeCommand(result.command, ...result.args)
          .then(undefined, (e: unknown) => {
            deps.log.error(`context panel command failed: ${errMsg(e)}`);
          });
      });
      // Collection is suspended entirely while the view is hidden; becoming
      // visible collects once for the current context.
      webviewView.onDidChangeVisibility(() => {
        if (!webviewView.visible) actions.clear();
        recollect();
      });
      // Drop the reference when the view goes away: a debounced collection can
      // still fire after disposal, and collect() gates on `view` being set.
      webviewView.onDidDispose(() => {
        view = undefined;
        actions.clear();
      });
    },
  };

  // Save: the indexer may pick the file up, so `related` can legitimately
  // change. Drop that path's entries, then collect.
  const onSave = (document: vscode.TextDocument): void => {
    const roots = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
    controller.invalidatePath(toRelativeRef(document.fileName, roots));
    recollect();
  };

  // Git state: branch switches and staging change what the git section says.
  //
  // Re-attached rather than attached once. The git extension discovers
  // repositories asynchronously, so the set can still be empty when this first
  // runs — subscribing only to what is there at activation is how this trigger
  // ends up never firing at all. Re-attaching on every open also covers a repo
  // closing: its listener is disposed with the rest.
  // Guards the two async paths below against a teardown that lands while
  // deps.git() is still pending: without it, a subscription can be created
  // AFTER dispose() has already run and never gets torn down.
  let gitWiringDisposed = false;
  const gitSubs: Array<{ dispose(): void }> = [];
  const attachGitListeners = async (): Promise<void> => {
    const api = await deps.git();
    for (const previous of gitSubs.splice(0)) previous.dispose();
    if (gitWiringDisposed) return;
    for (const repo of api?.repositories() ?? []) {
      gitSubs.push(repo.onDidChange(() => onGit.trigger()));
    }
  };

  let openSub: { dispose(): void } | undefined;
  // Awaited in sequence rather than nested inside a then() callback, with each
  // half still reporting its own failure: resolving the git extension and
  // subscribing to the repositories it opens later is "init"; the first attach
  // to the repositories it already has is "listeners".
  const wireGit = async (): Promise<void> => {
    const api = await deps.git();
    const sub = api?.onDidOpenRepository(() => {
      void attachGitListeners()
        // Same reasoning as onGit: a repository appearing can change the
        // branch, the changed-file count and every cached blame answer.
        .then(() => onGit.trigger())
        .catch((e: unknown) => deps.log.warn(`context panel git re-attach failed: ${errMsg(e)}`));
    });
    if (gitWiringDisposed) {
      sub?.dispose();
      return;
    }
    openSub = sub;
    try {
      await attachGitListeners();
    } catch (e: unknown) {
      deps.log.warn(`context panel git listeners failed: ${errMsg(e)}`);
    }
  };
  wireGit().catch((e: unknown) => deps.log.warn(`context panel git init failed: ${errMsg(e)}`));

  // A Problems row's target. Every decision is in go-to-problem.ts; this only
  // adapts the real editor to it.
  const problemEditor = (editor: vscode.TextEditor): ProblemEditorLike => ({
    scheme: editor.document.uri.scheme,
    fileName: editor.document.fileName,
    lineCount: editor.document.lineCount,
    lineLength: (line) => editor.document.lineAt(line).text.length,
    focus: async () => {
      await vscode.window.showTextDocument(editor.document, {
        preserveFocus: false,
        ...(editor.viewColumn === undefined ? {} : { viewColumn: editor.viewColumn }),
      });
    },
    select: (line, character) => {
      const at = new vscode.Position(line, character);
      editor.selection = new vscode.Selection(at, at);
      editor.revealRange(
        new vscode.Range(at, at),
        vscode.TextEditorRevealType.InCenterIfOutsideViewport,
      );
    },
  });

  const disposable = vscode.Disposable.from(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider),
    vscode.commands.registerCommand("nimbus.context.goToProblem", (arg: unknown) =>
      goToProblem(arg, {
        activeEditor: () => {
          const editor = vscode.window.activeTextEditor;
          return editor === undefined ? undefined : problemEditor(editor);
        },
        relativeRef: (fileName) =>
          toRelativeRef(
            fileName,
            (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
          ),
        quickFix: () => vscode.commands.executeCommand("editor.action.quickFix"),
        log: deps.log,
      }),
    ),
    vscode.window.onDidChangeActiveTextEditor(() => onEditor.trigger()),
    vscode.window.onDidChangeTextEditorSelection(() => onSelection.trigger()),
    vscode.languages.onDidChangeDiagnostics(() => onDiagnostics.trigger()),
    vscode.workspace.onDidSaveTextDocument((document) => onSave(document)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("nimbus.context.enabled")) return;
      // Turning it back on must not wait for the next cursor move, and turning
      // it off must clear what is on screen now.
      recollect();
    }),
    { dispose: () => onSelection.dispose() },
    { dispose: () => onEditor.dispose() },
    { dispose: () => onDiagnostics.dispose() },
    { dispose: () => onGit.dispose() },
    { dispose: () => onBranch.dispose() },
    { dispose: () => controller.dispose() },
    { dispose: () => actions.clear() },
    {
      dispose: () => {
        gitWiringDisposed = true;
        openSub?.dispose();
        for (const s of gitSubs.splice(0)) s.dispose();
      },
    },
  );

  // Exposed so a caller outside this module — extension.ts's connector-health
  // poll — can ask the panel to recollect when something it did not itself
  // observe changes (a connector going degraded or recovering). Reuses the
  // exact same debounced/gated path every other trigger in this file already
  // goes through: `recollect()` still no-ops while hidden, disabled, or
  // disposed, exactly as it does for the events wired above.
  return Object.assign(disposable, { recollect, branchChanged: () => onBranch.trigger() });
}

async function realpathOrUndefined(p: string): Promise<string | undefined> {
  try {
    return await nodeRealpath(p);
  } catch {
    return undefined;
  }
}

/** A `.git` directory, or the `.git` file a worktree has, marks a checkout. */
async function hasGitDir(dir: string): Promise<boolean> {
  try {
    await stat(join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

/** Opens a file at a zero-based line, clamped to the document so a stale index line cannot throw. */
export async function openFileAt(absPath: string, line: number, symbol?: string): Promise<void> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absPath));
  const n = symbolLine((k) => doc.lineAt(k).text, doc.lineCount, line, symbol);
  const at = new vscode.Position(n, 0);
  await vscode.window.showTextDocument(doc, { selection: new vscode.Range(at, at) });
}

// The panel's two mounts inside <main id="root">; webview/main.ts renders into
// them.
const CONTEXT_ROOT = `
  <!--
    aria-live is scoped to the informational half only, as real-chat-panel.ts
    scopes it to its own sections. The offers are focusable buttons: a live
    region containing interactive controls re-announces them on every change,
    and this panel's content changes whenever the cursor moves. The two mounts
    are also repainted independently, so a new diagnostic no longer destroys
    keyboard focus on an offer button.
  -->
  <section id="signals" aria-live="polite"></section>
  <section id="offers"></section>
`;

function renderHtml(webview: vscode.Webview, mediaRoot: vscode.Uri): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "context.js"));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaRoot, "context.css"));
  return renderWebviewDocument({
    cspSource: webview.cspSource,
    title: "Nimbus Context",
    styleUri: styleUri.toString(),
    scriptUri: scriptUri.toString(),
    root: CONTEXT_ROOT,
  });
}
