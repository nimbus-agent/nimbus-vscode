import type { RefCandidate, ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { handledState, markOf, prKeyOf } from "../../src/branch/handled.js";
import { markSource, newerShown, type ShownThread, threadToMark } from "../../src/branch/shown.js";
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
  it("a card link (string) uses the walk's snapshot", () => {
    expect(markSource("k")).toBe("walk");
  });
  it("the palette (undefined) uses whichever surface showed the thread last", () => {
    expect(markSource(undefined)).toBe("either");
  });
  it("a tree row (SidebarItem) uses the view's", () => {
    expect(markSource({ label: "L5", payload: { key: "k" } })).toBe("view");
  });
});

describe("newerShown", () => {
  const at = (n: number, replies: string[] = []): ShownThread => ({
    prKey: PR_KEY,
    thread: { ...thread("k", replies), lastActivityAt: n },
  });
  it("prefers the snapshot with the later last activity", () => {
    const older = at(10);
    const newer = at(20, ["reply"]);
    expect(newerShown(older, newer)).toBe(newer);
    expect(newerShown(newer, older)).toBe(newer);
  });
  it("on equal activity, prefers the one that showed more entries", () => {
    const fewer = at(20, ["a"]);
    const more = at(20, ["a", "late-but-older"]);
    expect(newerShown(fewer, more)).toBe(more);
    expect(newerShown(more, fewer)).toBe(more);
  });
  it("takes whichever one exists", () => {
    const only = at(10);
    expect(newerShown(undefined, only)).toBe(only);
    expect(newerShown(only, undefined)).toBe(only);
    expect(newerShown(undefined, undefined)).toBeUndefined();
  });
});
