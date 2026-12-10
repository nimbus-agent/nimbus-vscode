import type { GitRepositoryLike } from "../../../src/scm/git-types.js";

// The branch-range members of GitRepositoryLike, inert: for fakes that never
// draft a pull request and only need to satisfy the type.
export const NO_RANGE_VERBS: Pick<
  GitRepositoryLike,
  | "upstream"
  | "headCommit"
  | "remoteBranches"
  | "localBranches"
  | "mergeBase"
  | "rangeFiles"
  | "rangeFileDiff"
  | "rangeLog"
> = {
  upstream: () => undefined,
  headCommit: () => undefined,
  remoteBranches: async () => [],
  localBranches: async () => [],
  mergeBase: async () => undefined,
  rangeFiles: async () => [],
  rangeFileDiff: async () => "",
  rangeLog: async () => [],
};
