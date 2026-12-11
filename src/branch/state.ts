import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import type { CiConclusion } from "./ci.js";
import type { ForgeRepo } from "./remote.js";
import type { ReviewThread } from "./threads.js";

/** Why there is nothing to show for the current branch. */
export type BranchIdle =
  | { kind: "no-repo" }
  | { kind: "detached" }
  | { kind: "no-remote" }
  | { kind: "unknown-host"; host: string }
  | { kind: "disconnected" }
  | { kind: "gateway-too-old" }
  | { kind: "reviews-forbidden" };

export interface BranchRun {
  readonly candidate: RefCandidate;
  readonly conclusion: CiConclusion;
}

export interface BranchReviews {
  readonly reviews: readonly ReviewEntry[];
  readonly reviewsTruncated: boolean;
  readonly threads: readonly ReviewThread[];
  readonly truncated: boolean;
}

/** One immutable snapshot of the current branch, as the local index knows it. */
export type BranchState =
  | { kind: "idle"; reason: BranchIdle; checkedAt: number }
  | {
      kind: "ready";
      repoRoot: string;
      branch: string;
      forge: ForgeRepo;
      pr: RefCandidate | undefined;
      /** GitHub only: true or false from the PR's indexed item; undefined when unknown. */
      prDraft: boolean | undefined;
      run: BranchRun | undefined;
      reviews: BranchReviews | undefined;
      error: string | undefined;
      checkedAt: number;
    };
