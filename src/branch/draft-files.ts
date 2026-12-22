// What a branch without a pull request changes, as the pre-review reads it.
// Pure over the git seam; no `vscode`.

import type { ChangedFile, GitRepositoryLike } from "../scm/git-types.js";

// The Gateway's own limits on a draft (Nimbus 12.14.0).
const MAX_FILES = 300;
const MAX_PATH_CHARS = 131_072;
/** Line counts cost one `git diff` per file, so they are read only for a small branch. */
const MAX_COUNTED = 50;
const AT_ONCE = 4;

/**
 * Every changed path, a rename's old one included. Undefined when there are more
 * than the Gateway takes: it reads a missing path as "not changed", so a cut
 * list would make its answer wrong.
 */
export function draftPaths(changes: readonly ChangedFile[]): string[] | undefined {
  const paths = new Set<string>();
  for (const c of changes) {
    if (c.originalPath !== undefined) paths.add(c.originalPath);
    paths.add(c.path);
  }
  const all = [...paths];
  const chars = all.reduce((n, p) => n + p.length, 0);
  return all.length > MAX_FILES || chars > MAX_PATH_CHARS ? undefined : all;
}

export interface LineCounts {
  additions: number;
  deletions: number;
}

/** Added and removed lines of one file's unified diff; a binary file has none. */
export function countDiffLines(diff: string): LineCounts {
  const counts = { additions: 0, deletions: 0 };
  let inHunk = false;
  for (const line of diff.split("\n")) {
    // Before the first hunk, `+++` and `---` name the file.
    if (line.startsWith("@@")) inHunk = true;
    else if (inHunk && line.startsWith("+")) counts.additions++;
    else if (inHunk && line.startsWith("-")) counts.deletions++;
  }
  return counts;
}

/**
 * The branch's size, or undefined when it would be costly or wrong to say: many
 * files, or a rename, whose one-path diff reads as a whole new file.
 */
export async function draftSize(
  repo: Pick<GitRepositoryLike, "rangeFileDiff">,
  mergeBase: string,
  changes: readonly ChangedFile[],
): Promise<LineCounts | undefined> {
  if (changes.length > MAX_COUNTED || changes.some((c) => c.originalPath !== undefined)) {
    return undefined;
  }
  const total = { additions: 0, deletions: 0 };
  for (let i = 0; i < changes.length; i += AT_ONCE) {
    const diffs = await Promise.all(
      changes.slice(i, i + AT_ONCE).map((c) => repo.rangeFileDiff(mergeBase, c.path)),
    );
    for (const counts of diffs.map(countDiffLines)) {
      total.additions += counts.additions;
      total.deletions += counts.deletions;
    }
  }
  return total;
}
