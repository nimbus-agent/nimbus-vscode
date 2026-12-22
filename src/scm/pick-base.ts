// The base a branch is compared with, and where the branch left it. Shared by
// Draft Pull Request Description and the pre-review of a branch that has no
// pull request yet, so both ask and refuse in the same words.

import { type ForgeRepo, parseRemote } from "../branch/remote.js";
import { headerSafe } from "../branch/review-context.js";
import type { WindowApi } from "../vscode-shim.js";
import { type BaseCandidate, baseCandidates, preselect } from "./base-branch.js";
import type { GitRepositoryLike } from "./git-types.js";

/** The forge repository one of `repo`'s remotes points at. */
export function forgeOf(
  repo: GitRepositoryLike,
  remote: string | undefined,
  hosts: Readonly<Record<string, unknown>>,
): ForgeRepo | undefined {
  if (remote === undefined) return undefined;
  const url = repo.remotes().find((r) => r.name === remote)?.fetchUrl;
  return url ? parseRemote(url, hosts) : undefined;
}

async function candidates(repo: GitRepositoryLike, current: string): Promise<BaseCandidate[]> {
  const upstream = repo.upstream();
  // One read per remote, independent of each other; Promise.all keeps the
  // remotes in the order the repository lists them.
  const remotes = await Promise.all(
    repo.remotes().map(async (r) => ({
      remote: r.name,
      branches: await repo.remoteBranches(r.name),
    })),
  );
  const input = { remotes, current, ...(upstream === undefined ? {} : { upstream }) };
  // Local branches only when no remote one is left once the branch's own
  // upstream is excluded — a fresh repo may have pushed nothing else.
  const remote = baseCandidates({ ...input, local: [] });
  return remote.length > 0
    ? remote
    : baseCandidates({ ...input, local: await repo.localBranches() });
}

async function pickBase(
  window: WindowApi,
  repo: GitRepositoryLike,
  current: string,
  branch: string,
): Promise<BaseCandidate | undefined> {
  const cands = await candidates(repo, current);
  if (cands.length === 0) {
    void window.showErrorMessage("Nimbus: no branch to compare against.");
    return undefined;
  }
  if (cands.length === 1) return cands[0];
  const first = preselect(cands, repo.upstream()?.remote);
  const ordered = first === undefined ? cands : [first, ...cands.filter((c) => c !== first)];
  const picked = await window.showQuickPick(
    ordered.map((c) => ({ label: c.label, cand: c })),
    { placeHolder: `Compare ${branch} against…` },
  );
  return picked?.cand;
}

/** The base picked and where the branch left it; undefined once a message was shown. */
export async function branchRange(
  window: WindowApi,
  repo: GitRepositoryLike,
  rawBranch: string,
  head: string | undefined,
) {
  const branch = headerSafe(rawBranch);
  const chosen = await pickBase(window, repo, rawBranch, branch);
  if (chosen === undefined) return undefined;
  const base = headerSafe(chosen.label);
  const mergeBase = await repo.mergeBase(chosen.ref);
  if (mergeBase === undefined) {
    void window.showErrorMessage(`Nimbus: ${branch} shares no history with ${base}.`);
    return undefined;
  }
  if (mergeBase === head) {
    void window.showInformationMessage(`Nimbus: ${branch} has no commits ahead of ${base}.`, {});
    return undefined;
  }
  return { branch, base, chosen, mergeBase };
}
