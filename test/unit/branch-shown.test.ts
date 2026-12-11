import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { handledState, markOf, prKeyOf } from "../../src/branch/handled.js";
import { markSource, type ShownThread, threadToMark } from "../../src/branch/shown.js";
import type { BranchState } from "../../src/branch/state.js";
import type { ReviewThread } from "../../src/branch/threads.js";

const entry = (id: string): ReviewEntry => ({ id }) as ReviewEntry;

function thread(key: string, replies: string[] = []): ReviewThread {
  return {
    key,
    root: entry(key),
    replies: replies.map(entry),
    path: null,
    line: null,
    lastActivityAt: 10,
  };
}

function ready(threads: ReviewThread[], prId = "pr1"): BranchState {
  return {
    kind: "ready",
    repoRoot: "/w",
    branch: "feat",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: { id: prId } as RefCandidate,
    prDraft: undefined,
    run: undefined,
    reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false },
    error: undefined,
    checkedAt: 1,
  };
}

const PR_KEY = prKeyOf("github", "pr1");

describe("threadToMark", () => {
  it("uses the snapshot when its PR is still current, even though current has a newer reply", () => {
    const shown: ShownThread = { prKey: PR_KEY, thread: thread("k") };
    const current = ready([thread("k", ["late"])]);
    expect(threadToMark(shown, current, "k")).toBe(shown);
  });

  it("refuses a snapshot from another PR", () => {
    const shown: ShownThread = { prKey: prKeyOf("github", "old"), thread: thread("k") };
    expect(threadToMark(shown, ready([thread("k")]), "k")).toBeUndefined();
  });

  it("falls back to the current state's thread with no snapshot", () => {
    const current = ready([thread("k", ["a"])]);
    expect(threadToMark(undefined, current, "k")).toEqual({
      prKey: PR_KEY,
      thread: thread("k", ["a"]),
    });
  });

  it("is undefined when no thread has that key, or the state is idle", () => {
    expect(threadToMark(undefined, ready([thread("x")]), "k")).toBeUndefined();
    const idle: BranchState = { kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 };
    expect(threadToMark({ prKey: PR_KEY, thread: thread("k") }, idle, "k")).toBeUndefined();
  });

  it("a mark taken from the snapshot leaves a reply it never showed re-opening the thread", () => {
    const shown: ShownThread = { prKey: PR_KEY, thread: thread("k") };
    const currentThread = thread("k", ["late"]);
    const picked = threadToMark(shown, ready([currentThread]), "k");
    if (picked === undefined) throw new Error("expected a thread");
    expect(handledState(currentThread, new Map([["k", markOf(picked.thread)]]))).toBe("reopened");
  });
});

describe("markSource", () => {
  it("a card link (string) and the palette (undefined) use the walk's snapshot", () => {
    expect(markSource("k")).toBe("walk");
    expect(markSource(undefined)).toBe("walk");
  });
  it("a tree row (SidebarItem) uses the view's", () => {
    expect(markSource({ label: "L5", payload: { key: "k" } })).toBe("view");
  });
});
