/**
 * *Your branch*: its watcher, the review walkthrough over its threads with the local
 * handled marks, and the view itself.
 */

import { looksBinaryFile } from "../branch/binary-file.js";
import { createBranchView } from "../branch/branch-view.js";
import { createHandledStore, type HandledMarks, prKeyOf } from "../branch/handled.js";
import { createStepPresenter } from "../branch/real-branch.js";
import { createWalkController, type StepPresenter } from "../branch/walk-controller.js";
import { createBranchWatcher } from "../branch/watcher.js";
import { sameFile } from "../briefs/params.js";
import type { GitApiLike } from "../scm/git-types.js";
import { createThreadActions, NO_THREAD } from "./branch-threads.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";
import type { ServiceCaches } from "./service-caches.js";

export function createYourBranch(deps: {
  core: Core;
  caches: ServiceCaches;
  contextPanel: ContextSlot;
  overrides: Pick<ActivateDeps, "stepPresenter">;
  /** The review actions are built later; only ever called from a Quick Pick. */
  draftReply: (key: string) => Promise<void>;
}) {
  const { core, caches, contextPanel, overrides, draftReply } = deps;
  const { ctx, window, commands, settings, log, connection, connectedClient } = core;
  const { catalog: catalogCache, cost: costCache, declaredServices, knownPeople } = caches;
  const { deployCheck: deployCheckCache } = caches;

  // Your branch. Every read is the LOCAL index (items.resolve, items.reviews,
  // index.queryItems) — no forge request and no model — so, like the
  // Connectors view, none of it goes through the egress gate.
  //
  // The git API resolves asynchronously; until it does the watcher sees no
  // repositories and says so.
  let branchGit: GitApiLike | undefined;
  const branchActiveFile = (): string | undefined => {
    const editor = window.activeTextEditor;
    return editor?.document.uri.scheme === "file" ? editor.document.fileName : undefined;
  };
  const branchWatcher = createBranchWatcher({
    client: connectedClient,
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
    void commands.executeCommand("setContext", "nimbus.branch.showingHandled", showHandled());
  };
  syncShowHandledContext();
  const ownStepPresenter = (): StepPresenter => {
    const real = createStepPresenter(log);
    ctx.subscriptions.push(real);
    return real;
  };
  const stepPresenter = overrides.stepPresenter ?? ownStepPresenter();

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
  const { setThreadHandled, openThreadOnForge } = createThreadActions({
    core,
    watcher: branchWatcher,
    handledStore,
    stepPresenter,
    contextPanel,
    walk: () => walk,
    view: () => branchView,
  });
  const walk = createWalkController({
    state: () => branchWatcher.current(),
    marks: (prKey) => handledStore.marks(prKey),
    showHandled,
    fileChanged: branchFileChanged,
    looksBinary: looksBinaryFile,
    presenter: stepPresenter,
    pickAction: async (items) =>
      (
        await window.showQuickPick(
          items.map((label) => ({ label })),
          { placeHolder: "Review thread" },
        )
      )?.label,
    onAction: (action, key) => {
      if (action === "open") return openThreadOnForge(key);
      // Built further down, after the openers it needs; only ever called later,
      // from a Quick Pick the user answers.
      if (action === "draft") return draftReply(key);
      return setThreadHandled(key, action === "mark", false, "walk");
    },
    // The view's arrow-right row follows the step.
    onActiveChange: () => branchView.refresh(),
    info: (msg) => {
      void window.showInformationMessage(msg, {});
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

  // A cost read that outlived the panel's 2 s wait lands through the second:
  // repaint so its line shows without waiting for the next cursor move.
  // recollect() no-ops while the panel is hidden, disabled or disposed.
  ctx.subscriptions.push(
    catalogCache.onDidFill(() => branchView.refresh()),
    costCache.onDidFill(() => contextPanel.recollect()),
  );

  const setShowHandled = async (on: boolean): Promise<void> => {
    await ctx.workspaceState.update(SHOW_HANDLED_KEY, on);
    syncShowHandledContext();
    branchView.refresh();
  };

  return {
    watcher: branchWatcher,
    view: branchView,
    walk,
    handledStore,
    activeFile: branchActiveFile,
    fileChanged: branchFileChanged,
    repositories: () => branchGit?.repositories() ?? [],
    setGit: (api: GitApiLike): void => {
      branchGit = api;
    },
    setThreadHandled,
    openThreadOnForge,
    setShowHandled,
    noThreadMessage: NO_THREAD,
  };
}

export type YourBranch = ReturnType<typeof createYourBranch>;
