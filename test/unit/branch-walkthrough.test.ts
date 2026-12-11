import type { RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { BranchState } from "../../src/branch/state.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import { leftCount, step, visibleThreads, walkTarget } from "../../src/branch/walkthrough.js";

function t(key: string, lastActivityAt = 1): ReviewThread {
  return {
    key,
    root: {} as ReviewThread["root"],
    replies: [],
    path: null,
    line: null,
    lastActivityAt,
  };
}

const [a, b, c, d] = [t("a"), t("b"), t("c"), t("d")] as [
  ReviewThread,
  ReviewThread,
  ReviewThread,
  ReviewThread,
];
const all = [a, b, c, d];
const keys = (xs: readonly ReviewThread[]) => xs.map((x) => x.key);

describe("visibleThreads", () => {
  const marks = new Map([
    ["b", { at: 5 }],
    ["c", { at: 0 }],
  ]); // b handled (activity 1 <= 5); c reopened (1 > 0)
  it("drops handled, keeps reopened, preserves order", () => {
    expect(keys(visibleThreads(all, marks, false))).toEqual(["a", "c", "d"]);
  });
  it("includes handled when asked", () => {
    expect(keys(visibleThreads(all, marks, true))).toEqual(["a", "b", "c", "d"]);
  });
  it("is empty when everything is handled", () => {
    const m = new Map(all.map((x) => [x.key, { at: 5 }] as const));
    expect(visibleThreads(all, m, false)).toEqual([]);
  });
});

describe("step", () => {
  it("returns undefined for no visible threads", () => {
    expect(step(all, [], "a", 1)).toBeUndefined();
  });
  it("starts at first going forward and last going back", () => {
    expect(step(all, all, undefined, 1)).toBe(a);
    expect(step(all, all, undefined, -1)).toBe(d);
  });
  it("moves to neighbours and wraps", () => {
    expect(step(all, all, "b", 1)).toBe(c);
    expect(step(all, all, "b", -1)).toBe(a);
    expect(step(all, all, "d", 1)).toBe(a);
    expect(step(all, all, "a", -1)).toBe(d);
  });
  it("steps from a hidden current by its place in the full order", () => {
    const visible = [a, c, d];
    expect(step(all, visible, "b", 1)).toBe(c);
    expect(step(all, visible, "b", -1)).toBe(a);
  });
  it("wraps from a hidden current at the ends", () => {
    expect(step(all, [a, b, c], "d", 1)).toBe(a);
    expect(step(all, [b, c, d], "a", -1)).toBe(d);
  });
  it("treats an unknown current as undefined", () => {
    expect(step(all, all, "zz", 1)).toBe(a);
    expect(step(all, all, "zz", -1)).toBe(d);
  });
});

describe("walkTarget", () => {
  const pr = (id: string) => ({ id }) as RefCandidate;
  const ready = (over: { repoRoot?: string; branch?: string; id?: string }): BranchState =>
    ({
      kind: "ready",
      repoRoot: over.repoRoot ?? "/r",
      branch: over.branch ?? "main",
      forge: { service: "github", repo: "o/r", host: "github.com" },
      pr: pr(over.id ?? "1"),
      run: undefined,
      reviews: undefined,
      error: undefined,
      checkedAt: 0,
    }) as BranchState;
  it("differs on branch, PR and repo root", () => {
    const base = walkTarget(ready({}));
    expect(base).toBeDefined();
    expect(walkTarget(ready({ branch: "x" }))).not.toBe(base);
    expect(walkTarget(ready({ id: "2" }))).not.toBe(base);
    expect(walkTarget(ready({ repoRoot: "/q" }))).not.toBe(base);
  });
  it("is undefined when idle or without a PR", () => {
    expect(walkTarget({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 })).toBeUndefined();
    expect(walkTarget({ ...ready({}), pr: undefined } as BranchState)).toBeUndefined();
  });
});

describe("leftCount", () => {
  it("counts open and reopened as left", () => {
    const marks = new Map([
      ["b", { at: 5 }],
      ["c", { at: 0 }],
    ]);
    expect(leftCount(all, marks)).toEqual({ left: 3, total: 4 });
  });
});
