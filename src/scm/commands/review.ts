// Review Changes: the whole working diff in, a read-only review out.

import { repoLabel } from "../repo-select.js";
import { buildReviewDocument, buildReviewPrompt, type ReviewCoverage } from "../review.js";
import {
  collectDiff,
  collectedToFiles,
  collectedToOmissions,
  type NothingReviewableReason,
  scopeSource,
  selectNothingReviewableReason,
  warnCollectedOmissions,
} from "./collected.js";
import { requireClient, resolveRepo, type ScmCommandDeps, type ScmSend } from "./deps.js";

const REVIEW_NOTHING_REVIEWABLE_DETAIL: Record<NothingReviewableReason, string> = {
  secret: "one or more changed files were skipped as possibly secret-bearing",
  "non-textual": "every changed file is binary or non-textual",
  "too-large": "the changed diff is too large to review",
};

function noReviewMessage(untracked: number): string {
  if (untracked === 0) return "Nimbus: no local changes to review.";
  if (untracked === 1) {
    return "Nimbus: nothing to review — 1 untracked file isn't in the diff. Stage it to make it eligible for review.";
  }
  return `Nimbus: nothing to review — ${untracked} untracked files aren't in the diff. Stage them to make them eligible for review.`;
}

export async function reviewChanges(
  deps: ScmCommandDeps,
  invoke: ScmSend,
  preferFile?: string,
): Promise<void> {
  const repo = await resolveRepo(deps, preferFile);
  if (repo === undefined) return;
  const client = requireClient(deps);
  if (client === undefined) return;
  // Scope "all": staged and unstaged together. "Review my changes"
  // returning nothing because the user staged their work first would be a
  // bad first experience.
  const collected = await collectDiff(scopeSource(repo, "all"), deps.skipSecretFiles());
  if (collected.empty) {
    // A brand-new file is in no diff, so it alone leaves this empty — yet the
    // context panel counts it as uncommitted and offers this very command.
    // Say why nothing ran rather than claim there are no changes.
    const untracked = repo.untrackedPaths().length;
    void deps.window.showInformationMessage(noReviewMessage(untracked), {});
    return;
  }
  if (collected.reviewed.length === 0) {
    // Say which reason actually applied — mirrors generateCommitMessage's
    // cascade, phrased for review rather than for committing. This branch
    // never renders the coverage header, so the reason is all the user sees.
    const detail = REVIEW_NOTHING_REVIEWABLE_DETAIL[selectNothingReviewableReason(collected)];
    void deps.window.showErrorMessage(`Nimbus: nothing reviewable — ${detail}.`);
    return;
  }
  warnCollectedOmissions(deps.window, collected);
  const reply = await invoke(
    client,
    buildReviewPrompt(collected.block),
    "Nimbus: reviewing changes…",
    {
      action: "Review Changes",
      files: collectedToFiles(collected, "staged + unstaged"),
      omissions: collectedToOmissions(collected),
    },
  );
  if (reply === undefined) return;
  // Untracked content is never sent — only counted and named here, so the
  // reader cannot mistake a brand-new file for a reviewed one.
  const coverage: ReviewCoverage = {
    repoLabel: repoLabel(repo),
    reviewed: collected.reviewed,
    omittedTooLarge: collected.omittedTooLarge,
    skippedSecret: collected.skippedSecret,
    nonTextual: collected.nonTextual,
    untracked: repo.untrackedPaths(),
  };
  await deps.openReadonly("Nimbus review.md", buildReviewDocument(coverage, reply));
}
