// Pre-review of a branch before its pull request exists: its committed changes
// against a base the user picks, compared with the merged history in the local
// index. Over injected deps; no `vscode`. Reaches no model, so it sits outside
// the pre-flight gate.

import type { PrereviewDraft } from "@nimbus-dev/client";
import { sameFile } from "../briefs/params.js";
import type { GitApiLike, GitRepositoryLike } from "../scm/git-types.js";
import { branchRange, forgeOf } from "../scm/pick-base.js";
import type { WindowApi } from "../vscode-shim.js";
import { draftPaths, draftSize, type LineCounts } from "./draft-files.js";
import type { DraftNote } from "./prereview.js";
import type { BranchState } from "./state.js";

const CHANGED = "Nimbus: the branch changed while reading — try again.";
const MAX_TITLE = 300;

export interface DraftSourceDeps {
  git(): Promise<GitApiLike | undefined>;
  forgeHosts(): Readonly<Record<string, unknown>>;
  window: WindowApi;
}

type Ready = Extract<BranchState, { kind: "ready" }>;

export interface PreparedDraft {
  draft: PrereviewDraft;
  note: DraftNote;
}

/** Reads the branch once its base is known; undefined once a message was shown. */
export type ReadDraft = () => Promise<PreparedDraft | undefined>;

/** The size is extra: failing to read it leaves it out rather than losing the pre-review. */
async function sizeOrNone(...args: Parameters<typeof draftSize>): Promise<LineCounts | undefined> {
  try {
    return await draftSize(...args);
  } catch {
    return undefined;
  }
}

/** The base's own repository: a fork's branch is judged by its parent's history. */
function forgeFor(
  deps: DraftSourceDeps,
  repo: GitRepositoryLike,
  remote: string | undefined,
  state: Ready,
): { service: PrereviewDraft["service"]; repo: string } {
  const { service, repo: name } = forgeOf(repo, remote, deps.forgeHosts()) ?? state.forge;
  return { service, repo: name };
}

/**
 * Asks for the base, then hands back the read of the branch, so the caller can
 * put only the slow half behind its progress. Undefined once a message was shown
 * or the pick was dismissed.
 */
export async function prepareDraft(
  deps: DraftSourceDeps,
  state: Ready,
): Promise<ReadDraft | undefined> {
  const { window } = deps;
  const repos = (await deps.git())?.repositories() ?? [];
  const repo = repos.find((r) => sameFile(r.rootPath, state.repoRoot));
  // Every range read is against the live HEAD; this pins which one.
  const head = repo?.headCommit();
  if (repo === undefined || repo.branch() !== state.branch) {
    void window.showInformationMessage(CHANGED, {});
    return undefined;
  }
  const range = await branchRange(window, repo, state.branch, head);
  if (range === undefined) return undefined;
  const { branch, base, chosen, mergeBase } = range;

  return async () => {
    const changes = await repo.rangeFiles(mergeBase);
    const files = draftPaths(changes);
    if (files === undefined) {
      void window.showErrorMessage(
        `Nimbus: ${branch} changes more files than a pre-review can take (300).`,
      );
      return undefined;
    }
    if (files.length === 0) {
      void window.showInformationMessage(
        `Nimbus: ${branch} changes no files relative to ${base}.`,
        {},
      );
      return undefined;
    }
    const size = await sizeOrNone(repo, mergeBase, changes);
    const uncommitted = repo.changedPathsNow().length > 0 || repo.stagedPathsNow().length > 0;
    if (repo.headCommit() !== head || repo.branch() !== state.branch) {
      void window.showInformationMessage(CHANGED, {});
      return undefined;
    }
    return {
      draft: {
        ...forgeFor(deps, repo, chosen.remote, state),
        files,
        title: branch.slice(0, MAX_TITLE),
        ...size,
      },
      note: { base, uncommitted },
    };
  };
}
