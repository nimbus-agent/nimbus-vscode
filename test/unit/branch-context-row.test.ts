import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import { branchRowInput } from "../../src/branch/context-row.js";
import type { HandledMarks } from "../../src/branch/handled.js";
import type { BranchState } from "../../src/branch/state.js";
import { buildThreads } from "../../src/branch/threads.js";

const PR: RefCandidate = {
  id: "p1",
  service: "github",
  type: "pr",
  title: "Fix it",
  url: "https://github.com/o/r/pull/7",
  modified_at: 1,
  number: 7,
  state: "open",
};

function comment(id: string, modifiedAt: number): ReviewEntry {
  return {
    id,
    authorId: null,
    authorName: "ann",
    state: null,
    kind: "comment",
    path: "src/a.ts",
    line: 3,
    inReplyTo: null,
    body: "hello",
    url: null,
    modifiedAt,
  };
}

function ready(o: Partial<Extract<BranchState, { kind: "ready" }>> = {}): BranchState {
  return {
    kind: "ready",
    repoRoot: "/w",
    branch: "feat/x",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: PR,
    prDraft: undefined,
    run: undefined,
    reviews: undefined,
    error: undefined,
    checkedAt: 1,
    ...o,
  };
}

const noMarks = (): HandledMarks => new Map();

describe("branchRowInput", () => {
  test("is undefined while the watcher is idle", () => {
    expect(
      branchRowInput({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 }, noMarks),
    ).toBeUndefined();
  });

  test("carries the repository, branch and PR, and no comment counts before reviews are read", () => {
    const input = branchRowInput(ready(), noMarks);
    expect(input).toEqual({ repoRoot: "/w", branch: "feat/x", pr: { number: 7, state: "open" } });
  });

  test("marks the PR a draft when it is one and still open", () => {
    expect(branchRowInput(ready({ prDraft: true }), noMarks)?.pr).toEqual({
      number: 7,
      state: "open",
      draft: true,
    });
  });

  test.each<[boolean | undefined, string]>([
    [true, "closed"],
    [true, "merged"],
    [false, "open"],
    [undefined, "open"],
  ])("no draft key for prDraft %s on a %s PR", (prDraft, state) => {
    const pr = branchRowInput(ready({ pr: { ...PR, state }, prDraft }), noMarks)?.pr;
    expect(pr).not.toHaveProperty("draft");
  });

  test("counts comments left through the same handled marks the view reads", () => {
    const threads = buildThreads([comment("c1", 10), comment("c2", 20)]);
    const key = threads[0]?.key ?? "";
    const marks = (prKey: string): HandledMarks =>
      prKey === "github:p1" ? new Map([[key, { at: threads[0]?.lastActivityAt ?? 0 }]]) : new Map();
    const input = branchRowInput(
      ready({ reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false } }),
      marks,
    );
    expect(input?.left).toBe(1);
    expect(input?.total).toBe(2);
  });

  test("carries the CI conclusion, and no PR key when there is no PR", () => {
    const input = branchRowInput(
      ready({
        pr: undefined,
        run: { candidate: { ...PR, type: "ci_run" }, conclusion: "failure" },
      }),
      noMarks,
    );
    expect(input).toEqual({ repoRoot: "/w", branch: "feat/x", ci: "failure" });
  });
});
