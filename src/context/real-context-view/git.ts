// The context panel's two uses of git: the summary of one repository, and the
// listeners that say a repository changed.

import { errMsg, type Logger } from "../../logging.js";
import type { GitApiLike, GitRepositoryLike } from "../../scm/git-types.js";
import type { GitSummary } from "../snapshot.js";

// Takes the repo directly rather than looking it up itself, so collect()
// can resolve it once via repoContaining and reuse it for repoPath too —
// one git lookup per collection, not two.
export function gitSummaryFor(
  repo: GitRepositoryLike | undefined,
  log: Logger,
): GitSummary | undefined {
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
    log.warn(`context panel could not read changed files: ${errMsg(e)}`);
    return { branch: repo.branch(), changedPaths: undefined, repoRoot: repo.rootPath };
  }
}

/** Calls `changed` when any repository changes, including ones opened later. */
export function watchRepositories(
  git: () => Promise<GitApiLike | undefined>,
  log: Logger,
  changed: () => void,
): { dispose(): void } {
  // Git state: branch switches and staging change what the git section says.
  //
  // Re-attached rather than attached once. The git extension discovers
  // repositories asynchronously, so the set can still be empty when this first
  // runs — subscribing only to what is there at activation is how this trigger
  // ends up never firing at all. Re-attaching on every open also covers a repo
  // closing: its listener is disposed with the rest.
  // Guards the two async paths below against a teardown that lands while
  // git() is still pending: without it, a subscription can be created
  // AFTER dispose() has already run and never gets torn down.
  let gitWiringDisposed = false;
  const gitSubs: Array<{ dispose(): void }> = [];
  const attachGitListeners = async (): Promise<void> => {
    const api = await git();
    for (const previous of gitSubs.splice(0)) previous.dispose();
    if (gitWiringDisposed) return;
    for (const repo of api?.repositories() ?? []) {
      gitSubs.push(repo.onDidChange(() => changed()));
    }
  };

  let openSub: { dispose(): void } | undefined;
  // Awaited in sequence rather than nested inside a then() callback, with each
  // half still reporting its own failure: resolving the git extension and
  // subscribing to the repositories it opens later is "init"; the first attach
  // to the repositories it already has is "listeners".
  const wireGit = async (): Promise<void> => {
    const api = await git();
    const sub = api?.onDidOpenRepository(() => {
      void attachGitListeners()
        // Same reasoning as onGit: a repository appearing can change the
        // branch, the changed-file count and every cached blame answer.
        .then(() => changed())
        .catch((e: unknown) => log.warn(`context panel git re-attach failed: ${errMsg(e)}`));
    });
    if (gitWiringDisposed) {
      sub?.dispose();
      return;
    }
    openSub = sub;
    try {
      await attachGitListeners();
    } catch (e: unknown) {
      log.warn(`context panel git listeners failed: ${errMsg(e)}`);
    }
  };
  wireGit().catch((e: unknown) => log.warn(`context panel git init failed: ${errMsg(e)}`));

  return {
    dispose: () => {
      gitWiringDisposed = true;
      openSub?.dispose();
      for (const s of gitSubs.splice(0)) s.dispose();
    },
  };
}
