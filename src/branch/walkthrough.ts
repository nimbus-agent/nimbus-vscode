// FIXTURE: second file with a review comment (test PR, will be closed).
import { type HandledMarks, handledState } from "./handled.js";
import type { BranchState } from "./state.js";
import type { ReviewThread } from "./threads.js";

// Order and stepping for Next / Previous review comment. Pure: the canonical
// order is `buildThreads`'s, and "handled" is the user's local mark, never the
// forge's resolved state.

/** Threads to walk: handled ones are dropped unless asked for; reopened always stay. */
export function visibleThreads(
  threads: readonly ReviewThread[],
  marks: HandledMarks,
  showHandled: boolean,
): ReviewThread[] {
  return threads.filter((t) => showHandled || handledState(t, marks) !== "handled");
}

/**
 * The thread after (dir 1) or before (dir -1) `current`, wrapping. A current
 * that is hidden (just marked handled) is placed by its position in `all`, so
 * stepping continues from where the user was instead of jumping to the start.
 */
export function step(
  all: readonly ReviewThread[],
  visible: readonly ReviewThread[],
  current: string | undefined,
  dir: 1 | -1,
): ReviewThread | undefined {
  const n = visible.length;
  if (n === 0) return undefined;
  const edge = dir === 1 ? visible[0] : visible[n - 1];
  if (current === undefined) return edge;

  const at = visible.findIndex((t) => t.key === current);
  if (at >= 0) return visible[(at + dir + n) % n];

  const pos = all.findIndex((t) => t.key === current);
  if (pos < 0) return edge;
  const visibleKeys = new Set(visible.map((t) => t.key));
  for (let i = pos + dir; i >= 0 && i < all.length; i += dir) {
    const t = all[i];
    if (t !== undefined && visibleKeys.has(t.key)) return t;
  }
  return edge; // ran off the end: wrap
}

/** Identity of what is being walked; a change means "reset the walkthrough". */
export function walkTarget(s: BranchState): string | undefined {
  if (s.kind !== "ready" || s.pr === undefined) return undefined;
  return `${s.repoRoot}\u0000${s.branch}\u0000${s.forge.service}:${s.pr.id}`;
}

export function leftCount(
  threads: readonly ReviewThread[],
  marks: HandledMarks,
): { left: number; total: number } {
  const left = threads.filter((t) => handledState(t, marks) !== "handled").length;
  return { left, total: threads.length };
}
