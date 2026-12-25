// Generate Commit Message: the staged diff in, the Source Control box out.

import { errMsg } from "../../logging.js";
import { NO_REPLY_NOTICE } from "../../quick-ask.js";
import {
  buildCommitPrompt,
  buildEgressTrailer,
  COMMIT_LOG_FETCH,
  COMMIT_STYLE_EXAMPLES,
  composeInputBoxValue,
  filterStyleExamples,
  sanitizeCommitMessage,
} from "../commit-message.js";
import type { GitRepositoryLike } from "../git-types.js";
import { findRepoByRoot } from "../repo-select.js";
import {
  collectDiff,
  collectedToFiles,
  collectedToOmissions,
  type NothingReviewableReason,
  scopeSource,
  selectNothingReviewableReason,
  warnCollectedOmissions,
} from "./collected.js";
import {
  requireClient,
  resolveRepo,
  type ScmClientLike,
  type ScmCommandDeps,
  type ScmSend,
} from "./deps.js";

const EGRESS_TRAILER_WINDOW_MS = 24 * 60 * 60 * 1000;

// Opt-in (nimbus.scm.egressProofTrailer): append a signed proof-of-egress
// trailer covering the last 24h. Best-effort by contract — a missing signing
// key, an older client, or a prove failure must never block the message.
async function withEgressTrailer(
  message: string,
  client: ScmClientLike,
  deps: ScmCommandDeps,
): Promise<string> {
  if (!deps.egressProofTrailer() || client.egressProveWindow === undefined) return message;
  try {
    const proof = await client.egressProveWindow({
      since: Date.now() - EGRESS_TRAILER_WINDOW_MS,
      sign: true,
    });
    if (proof.receipt === undefined) {
      deps.log.warn("scm: egress trailer skipped — no signed receipt (signing key missing?)");
      return message;
    }
    return `${message}\n\n${buildEgressTrailer(proof.receipt)}`;
  } catch (e) {
    deps.log.warn(`scm: egress trailer skipped: ${errMsg(e)}`);
    return message;
  }
}

const COMMIT_NOTHING_REVIEWABLE_DETAIL: Record<NothingReviewableReason, string> = {
  secret: "one or more staged files were skipped as possibly secret-bearing",
  "non-textual": "the staged changes are binary or non-textual",
  "too-large": "the staged diff is too large to summarise",
};

// A repo with no commits yet rejects `git log` (VS Code's git extension throws
// through it) rather than resolving []. That must still reach buildCommitPrompt's
// deliberate "no examples → Conventional Commits" fallback instead of dying here
// with a raw git error after the diff work is already done.
async function recentHistory(
  deps: ScmCommandDeps,
  repo: GitRepositoryLike,
): Promise<readonly string[]> {
  try {
    return await repo.log(COMMIT_LOG_FETCH);
  } catch (e) {
    deps.log.debug(`scm: repo.log failed, falling back to no style examples: ${errMsg(e)}`);
    return [];
  }
}

/** Puts the draft in that repository's message box, asking before it overwrites anything. */
async function writeDraft(
  deps: ScmCommandDeps,
  repo: GitRepositoryLike,
  message: string,
): Promise<void> {
  // The send is uncancellable and can run a while; the folder may have closed
  // meanwhile. Re-find the repo before writing, and never drop the draft on the
  // floor if it is gone.
  const api = await deps.git();
  const live = api === undefined ? undefined : findRepoByRoot(api.repositories(), repo.rootPath);
  if (live === undefined) {
    void deps.window.showWarningMessage(
      "Nimbus: that repository closed while the message was being drafted — showing the draft instead.",
    );
    await deps.openReadonly("Nimbus commit message.md", message, "source");
    return;
  }
  if (live.inputBox.value.trim().length === 0) {
    live.inputBox.value = message;
    return;
  }
  const answer = await deps.window.showWarningMessage(
    "The Source Control message box already has text.",
    { modal: true },
    "Replace",
    "Append",
  );
  if (answer !== "Replace" && answer !== "Append") return;
  live.inputBox.value = composeInputBoxValue(
    live.inputBox.value,
    message,
    answer === "Replace" ? "replace" : "append",
  );
}

export async function generateCommitMessage(deps: ScmCommandDeps, invoke: ScmSend): Promise<void> {
  const repo = await resolveRepo(deps);
  if (repo === undefined) return;
  const client = requireClient(deps);
  if (client === undefined) return;
  const collected = await collectDiff(scopeSource(repo, "staged"), deps.skipSecretFiles());
  if (collected.empty) {
    void deps.window.showErrorMessage("Nimbus: nothing staged to describe.");
    return;
  }
  if (collected.reviewed.length === 0) {
    // Say which reason actually applied — "too large" for a staged PNG
    // would be a lie the user cannot act on.
    const detail = COMMIT_NOTHING_REVIEWABLE_DETAIL[selectNothingReviewableReason(collected)];
    void deps.window.showErrorMessage(`Nimbus: ${detail}.`);
    return;
  }
  warnCollectedOmissions(deps.window, collected);
  const examples = filterStyleExamples(await recentHistory(deps, repo), COMMIT_STYLE_EXAMPLES);
  const prompt = buildCommitPrompt({ diffBlock: collected.block, examples });
  const reply = await invoke(client, prompt, "Nimbus: drafting commit message…", {
    action: "Generate Commit Message",
    files: collectedToFiles(collected, "staged"),
    omissions: collectedToOmissions(collected),
  });
  if (reply === undefined) return;
  const message = sanitizeCommitMessage(reply);
  if (message.length === 0) {
    void deps.window.showInformationMessage(NO_REPLY_NOTICE, {});
    return;
  }
  await writeDraft(deps, repo, await withEgressTrailer(message, client, deps));
}
