// Ready Your-branch states to build rows from: candidates, review entries and the service catalog.

import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import type { BranchState } from "../../../src/branch/state.js";
import { buildThreads } from "../../../src/branch/threads.js";

export const NOW = 1_000_000_000;
const ROOT = process.platform === "win32" ? "C:\\repo" : "/repo";

export function cand(o: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: "p1",
    service: "github",
    type: "pr",
    title: "Fix it",
    url: "https://github.com/o/r/pull/7",
    modified_at: NOW - 180_000,
    number: 7,
    state: "open",
    ...o,
  };
}

export function entry(o: Partial<ReviewEntry> & { id: string }): ReviewEntry {
  return {
    authorId: null,
    authorName: "ann",
    state: null,
    kind: null,
    path: null,
    line: null,
    inReplyTo: null,
    body: "hello",
    url: null,
    modifiedAt: 1,
    ...o,
  };
}

export function ready(o: Partial<Extract<BranchState, { kind: "ready" }>> = {}): BranchState {
  return {
    kind: "ready",
    repoRoot: ROOT,
    branch: "feat/x",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: cand(),
    prDraft: undefined,
    run: undefined,
    reviews: undefined,
    error: undefined,
    checkedAt: NOW - 180_000,
    ...o,
  };
}

export function reviews(
  reviewList: ReviewEntry[],
  comments: ReviewEntry[] = [],
  truncated = false,
) {
  return {
    reviews: reviewList,
    reviewsTruncated: false,
    threads: buildThreads(comments),
    truncated,
  };
}
