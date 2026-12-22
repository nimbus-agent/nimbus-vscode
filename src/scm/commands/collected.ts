// The diff a command sends, what was left out of it, and how both are said.

import type { EgressFile, EgressMeta } from "../../egress/preflight.js";
import { QUICK_ASK_MAX_CONTEXT_CHARS, redactPath } from "../../quick-ask.js";
import type { WindowApi } from "../../vscode-shim.js";
import {
  type OmittedFile,
  orderFiles,
  renderDiffBlock,
  SCM_MAX_DIFF_CHARS,
  selectWithinBudget,
} from "../diff.js";
import type { ChangedFile, DiffScope, GitRepositoryLike } from "../git-types.js";

export interface CollectedDiff {
  block: string;
  reviewed: string[];
  omittedTooLarge: string[];
  skippedSecret: string[];
  nonTextual: string[];
  /** True when git reported no changed files at all for this scope. */
  empty: boolean;
}

// A CollectedDiff, projected onto the pre-flight manifest. Paths here are
// already redacted — collectDiff produces them through relativeOrBasename.
export function collectedToFiles(collected: CollectedDiff, note: string): readonly EgressFile[] {
  return collected.reviewed.map((name) => ({ name, note }));
}

// The manifest for the two editor-context commands (Generate Tests/Docstrings),
// which send one file rather than a diff. Mirrors Quick Ask's rule: selection
// when there is one, whole file otherwise.
export function editorContextMeta(
  input: { fileName: string; hasSelection: boolean; truncated: boolean },
  action: string,
): EgressMeta {
  return {
    action,
    files: [
      {
        name: redactPath(input.fileName),
        note: input.hasSelection ? "selected code" : "whole file",
      },
    ],
    omissions: input.truncated
      ? [`Context truncated at ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`]
      : [],
  };
}

// "What leaves" is incomplete without "and what didn't". These mirror the
// toasts warnOmissions already raises, phrased for a manifest rather than a
// notification.
export function collectedToOmissions(collected: CollectedDiff): readonly string[] {
  const plural = (n: number): string => (n === 1 ? "" : "s");
  const out: string[] = [];
  const { omittedTooLarge, skippedSecret, nonTextual } = collected;
  if (omittedTooLarge.length > 0) {
    out.push(
      `${omittedTooLarge.length} file${plural(omittedTooLarge.length)} omitted (diff too large).`,
    );
  }
  if (skippedSecret.length > 0) {
    out.push(
      `${skippedSecret.length} possible secret file${plural(skippedSecret.length)} skipped.`,
    );
  }
  if (nonTextual.length > 0) {
    out.push(
      `${nonTextual.length} binary or non-textual file${plural(nonTextual.length)} not sent.`,
    );
  }
  return out;
}

/** Where a diff comes from: the working tree or index, or a branch range. */
export interface DiffSource {
  list(): Promise<readonly ChangedFile[]>;
  diff(path: string): Promise<string>;
}

export function scopeSource(repo: GitRepositoryLike, scope: DiffScope): DiffSource {
  return {
    list: () => repo.changedFiles(scope),
    diff: (path) => repo.fileDiff(scope, path),
  };
}

// List → classify/order → fetch each file's diff → budget-select → render.
// Nothing here parses a unified diff: paths come from git, not from headers.
export async function collectDiff(
  source: DiffSource,
  skipSecrets: boolean,
): Promise<CollectedDiff> {
  const changed = await source.list();
  if (changed.length === 0) {
    return {
      block: "",
      reviewed: [],
      omittedTooLarge: [],
      skippedSecret: [],
      nonTextual: [],
      empty: true,
    };
  }
  const { ordered, omitted } = orderFiles(changed, { skipSecrets });
  const entries: Array<{ path: string; diff: string }> = [];
  for (const file of ordered) {
    entries.push({ path: file.path, diff: await source.diff(file.path) }); // NOSONAR S9382: each diff is a `git diff` subprocess on the same repository, up to SCM_MAX_FILES of them — one at a time, not all at once
  }
  const selection = selectWithinBudget(entries, SCM_MAX_DIFF_CHARS);
  const all: OmittedFile[] = [...omitted, ...selection.omitted];
  const withReason = (...reasons: OmittedFile["reason"][]): string[] =>
    all.filter((o) => reasons.includes(o.reason)).map((o) => o.path);
  return {
    block: renderDiffBlock(selection.files),
    reviewed: selection.files.map((f) => f.path),
    // The file cap is a size-driven omission too, so it shares the bucket.
    omittedTooLarge: withReason("too-large", "file-cap"),
    skippedSecret: withReason("secret"),
    nonTextual: withReason("non-textual"),
    empty: false,
  };
}

// Same shaped cascade needed by generateCommitMessage and reviewChanges when
// every changed file was excluded from the diff: secret trumps non-textual (an
// all-secret .env dump is not "binary"), and non-textual only wins over
// too-large when nothing was *also* dropped for size — a diff that is both
// huge and contains a binary file is more actionably reported as "too large".
// Outside the preview too: with "Always send here" the preview never shows, and
// what was left out must still be said.
export function warnCollectedOmissions(
  window: Pick<WindowApi, "showWarningMessage">,
  collected: CollectedDiff,
): void {
  if (collected.omittedTooLarge.length > 0) {
    // Every changed file this command considered — not just reviewed +
    // too-large — so the count is not an understatement of what was left
    // out (a secret-skipped or non-textual file is still an omission).
    const total =
      collected.reviewed.length +
      collected.omittedTooLarge.length +
      collected.skippedSecret.length +
      collected.nonTextual.length;
    void window.showWarningMessage(
      `Nimbus: ${collected.omittedTooLarge.length} of ${total} files omitted — diff too large.`,
    );
  }
  if (collected.skippedSecret.length > 0) {
    void window.showWarningMessage(
      `Nimbus: skipped ${collected.skippedSecret.length} possible secret file(s): ${collected.skippedSecret.join(", ")}.`,
    );
  }
}

export type NothingReviewableReason = "secret" | "non-textual" | "too-large";

export function selectNothingReviewableReason(collected: CollectedDiff): NothingReviewableReason {
  if (collected.skippedSecret.length > 0) return "secret";
  if (collected.nonTextual.length > 0 && collected.omittedTooLarge.length === 0) {
    return "non-textual";
  }
  return "too-large";
}

// Phrased per command — the cascade is shared, the wording is not. Records
// rather than ternaries so a new NothingReviewableReason fails the typecheck
// here instead of silently falling into the "too large" branch.
//
// "secret" deliberately says "one or more" rather than "every": it wins whenever
// skippedSecret is non-empty, even when nonTextual or omittedTooLarge also hold
// files, so an "every file" claim would be false in the mixed case. The other
// two are exact — "non-textual" is only reached with the other buckets empty,
// and the "too-large" wording describes the diff rather than every file.
