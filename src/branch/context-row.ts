import type { BranchRowInput } from "../context/signals.js";
import { type HandledMarks, prKeyOf } from "./handled.js";
import { showsDraft } from "./rows.js";
import type { BranchState } from "./state.js";
import { leftCount } from "./walkthrough.js";

// The context panel's Your-branch row, as data. Reads the watcher's state and
// the handled marks — the same two things the Your branch view reads, through
// the same leftCount, so the panel and the view can never disagree on how many
// comments are left. No Gateway call: the watcher already made them.
export function branchRowInput(
  s: BranchState,
  marks: (prKey: string) => HandledMarks,
): BranchRowInput | undefined {
  if (s.kind !== "ready") return undefined;
  const pr =
    s.pr === undefined
      ? undefined
      : {
          ...(s.pr.number === undefined ? {} : { number: s.pr.number }),
          ...(s.pr.state === undefined ? {} : { state: s.pr.state }),
          ...(showsDraft(s.prDraft, s.pr.state) ? { draft: true as const } : {}),
        };
  // Counts only once reviews have been read; and handled marks are keyed per
  // PR, so with no PR there is nothing to count against.
  const counts =
    s.reviews === undefined || s.pr === undefined
      ? undefined
      : leftCount(s.reviews.threads, marks(prKeyOf(s.forge.service, s.pr.id)));
  return {
    repoRoot: s.repoRoot,
    branch: s.branch,
    ...(pr === undefined ? {} : { pr }),
    ...(counts === undefined ? {} : { left: counts.left, total: counts.total }),
    ...(s.run === undefined ? {} : { ci: s.run.conclusion }),
  };
}
