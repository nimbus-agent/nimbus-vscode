/**
 * Keeps *Your branch* current: the git extension's events, the build status bar
 * and notice, and the ticks on connection, editor and settings changes.
 */

import { createBuildNotifier } from "../branch/notify.js";
import { chooseRemote } from "../branch/remote.js";
import { safeExternalUrl } from "../branch/safety.js";
import type { BranchState } from "../branch/state.js";
import { createBuildStatusBarController } from "../branch/status-bar.js";
import { errMsg } from "../logging.js";
import type { GitRepositoryLike } from "../scm/git-types.js";
import { repoContaining } from "../scm/repo-select.js";
import type { DisposableLike } from "../vscode-shim.js";
import type { ContextSlot } from "./context-slot.js";
import type { Core } from "./core.js";
import type { ForgeLookup } from "./forge-lookup.js";
import type { YourBranch } from "./your-branch.js";

export function watchYourBranch(deps: {
  core: Core;
  branch: YourBranch;
  gitApi: ForgeLookup["gitApi"];
  contextPanel: ContextSlot;
}): void {
  const { core, branch, gitApi, contextPanel } = deps;
  const { ctx, window, workspace, commands, settings, log, connection, openExternalUrl } = core;
  const { watcher: branchWatcher, view: branchView, walk, repositories } = branch;
  const branchActiveFile = branch.activeFile;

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
    for (const repo of repositories()) {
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
    branch.setGit(api);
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

  const buildStatusItem = window.createStatusBarItem(2, 98);
  const buildStatusBar = createBuildStatusBarController(buildStatusItem, () => Date.now());
  ctx.subscriptions.push(buildStatusBar);
  // Replaced on every connection change: a reconnect re-baselines, so a run
  // that finished while the Gateway was away is not announced as news.
  let buildNotifier = createBuildNotifier(() => Date.now());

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
      ? await window.showInformationMessage(notice.message, {}, ...actions)
      : await window.showWarningMessage(notice.message, {}, ...actions);
    if (pick === OPEN_RUN && url !== undefined) await openExternalUrl(url);
    else if (pick === SHOW_BRANCH) await commands.executeCommand("nimbus.branchView.focus");
  };

  // An editor switch matters to the watcher only when it lands in another
  // repository (or while nothing is shown yet): within one repository the
  // branch is the same, and a file outside every repository keeps the last one.
  const branchEditorMovedRepo = (): boolean => {
    const s = branchWatcher.current();
    if (s.kind !== "ready") return true;
    const file = branchActiveFile();
    if (file === undefined) return false;
    const root = repoContaining(repositories(), file)?.rootPath;
    return root !== undefined && root !== s.repoRoot;
  };

  const branchSubs = [
    // On every completed tick, not only on a change: checkedAt is outside the
    // watcher's change test, so the "checked" / "updated" ages would freeze.
    branchWatcher.onTick(() => branchView.refresh()),
    branchWatcher.onTick((s) => buildStatusBar.update(s, settings.branchShowStatusBarItem())),
    // A branch or PR change (or the thread vanishing) ends the step.
    branchWatcher.onChange((s) => walk.onStateChange(s)),
    branchWatcher.onChange(() => contextPanel.branchChanged()),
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
    window.onDidChangeActiveTextEditor(() => {
      if (branchEditorMovedRepo()) void branchWatcher.tick();
    }),
    workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("nimbus.branch")) return;
      // The watcher publishes only on a state change, so a toggled setting
      // is applied here; forgeHosts can change what the remote resolves to.
      buildStatusBar.update(branchWatcher.current(), settings.branchShowStatusBarItem());
      void branchWatcher.tick();
    }),
  ];
  for (const sub of branchSubs) ctx.subscriptions.push(sub);
}
