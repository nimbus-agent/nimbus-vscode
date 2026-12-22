// Reviewer rows, the view that resolves them, and thread author names.

import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createBranchView } from "../../src/branch/branch-view.js";
import {
  branchRows,
  branchRowsAndReviewers,
  REVIEWER_CONTEXT,
  type ReviewerPerson,
  reviewerRowId,
} from "../../src/branch/rows.js";
import type { BranchState } from "../../src/branch/state.js";
import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { entry, NOW, ready, reviews } from "./helpers/branch-row-fixtures.js";

describe("reviewer rows", () => {
  const reviewRowsOf = (list: ReviewEntry[], generation = 0) => {
    const out = branchRowsAndReviewers(
      ready({ reviews: reviews(list) }),
      NOW,
      undefined,
      [],
      generation,
    );
    return { rows: out.rows.find((r) => r.label === "Reviews")?.children ?? [], out };
  };

  it("builds the row id from the generation and the review id", () => {
    expect(reviewerRowId(3, "rv1")).toBe("nimbus.branch.reviewer:3:rv1");
    expect(REVIEWER_CONTEXT).toBe("nimbus.branch.reviewer");
  });

  it("gives a reviewer with a sendable id the row id, the context value and a person", () => {
    const { rows, out } = reviewRowsOf(
      [entry({ id: "rv1", authorId: "p_1", authorName: "Ann", state: "approved" })],
      2,
    );
    expect(rows[0]).toMatchObject({
      id: "nimbus.branch.reviewer:2:rv1",
      contextValue: "nimbus.branch.reviewer",
      label: "Ann ✓ approved",
    });
    expect(out.reviewers).toEqual([
      { rowId: "nimbus.branch.reviewer:2:rv1", personId: "p_1", label: "Ann" },
    ]);
  });

  it("defaults the generation to 0", () => {
    const out = branchRowsAndReviewers(
      ready({ reviews: reviews([entry({ id: "rv1", authorId: "p_1", state: "approved" })]) }),
      NOW,
    );
    expect(out.reviewers[0]?.rowId).toBe("nimbus.branch.reviewer:0:rv1");
  });

  it("keeps the row's click", () => {
    const { rows } = reviewRowsOf([
      entry({
        id: "rv1",
        authorId: "p_1",
        state: "approved",
        url: "https://github.com/o/r/pull/7",
      }),
    ]);
    expect(rows[0]?.command).toMatchObject({ command: "nimbus.branch.openUrl" });
  });

  it.each([
    ["null", null],
    ["blank", ""],
    ["git: alias", "git:a@b.c"],
    ["a space", "p 1"],
    ["a bidi override", "p\u202e1"],
  ])("gives a reviewer whose id is %s neither key and no person", (_what, authorId) => {
    const { rows, out } = reviewRowsOf([
      entry({ id: "rv1", authorId, authorName: "Ann", state: "approved" }),
    ]);
    expect(rows[0]?.label).toBe("Ann ✓ approved");
    expect(rows[0]?.id).toBeUndefined();
    expect(rows[0]?.contextValue).toBeUndefined();
    expect(out.reviewers).toEqual([]);
  });

  it("gives a review with a blank id neither key and no person", () => {
    const { rows, out } = reviewRowsOf([entry({ id: " ", authorId: "p_1", state: "approved" })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBeUndefined();
    expect(rows[0]?.contextValue).toBeUndefined();
    expect(out.reviewers).toEqual([]);
  });

  it("gives a shared review id to one row only", () => {
    const { rows, out } = reviewRowsOf([
      entry({ id: "rv1", authorId: "p_1", authorName: "Ann", state: "approved" }),
      entry({ id: "rv1", authorId: "p_2", authorName: "Bo", state: "commented" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["nimbus.branch.reviewer:0:rv1", undefined]);
    expect(rows[1]?.contextValue).toBeUndefined();
    expect(out.reviewers.map((p) => p.personId)).toEqual(["p_1"]);
  });

  it("skips a review with no known verb, row and person both", () => {
    const { rows, out } = reviewRowsOf([
      entry({ id: "rv1", authorId: "p_1", state: null }),
      entry({ id: "rv2", authorId: "p_2", state: "weird" }),
    ]);
    expect(rows).toEqual([]);
    expect(out.reviewers).toEqual([]);
  });

  it.each([
    ["null", null],
    ["blank", "  "],
    ["e-mail-shaped", "ann@example.com"],
  ])("labels a person whose name is %s as a reviewer", (_what, authorName) => {
    const { out } = reviewRowsOf([
      entry({ id: "rv1", authorId: "p_1", authorName, state: "approved" }),
    ]);
    expect(out.reviewers[0]?.label).toBe("a reviewer");
  });

  it.each([
    ["an address", "dana@acme.com"],
    ["an address split by a zero-width space", "dana@\u200Bacme.com"],
    ["only invisible characters", "\u200B"],
  ])("never shows a name that is %s, on the row or the person", (_what, authorName) => {
    const { rows, out } = reviewRowsOf([
      entry({ id: "rv1", authorId: "p_1", authorName, state: "approved" }),
      entry({ id: "rv2", authorId: null, authorName, state: "commented" }),
    ]);
    expect(rows.map((r) => r.label)).toEqual(["a reviewer ✓ approved", "a reviewer 💬 commented"]);
    expect(out.reviewers.map((p) => p.label)).toEqual(["a reviewer"]);
  });

  it("clamps the row's name to one line of 80", () => {
    const { rows } = reviewRowsOf([
      entry({ id: "rv1", authorId: "p_1", authorName: `A\n${"b".repeat(100)}`, state: "approved" }),
    ]);
    const label = String(rows[0]?.label ?? "");
    expect(label).not.toContain("\n");
    expect(label.endsWith(" ✓ approved")).toBe(true);
    expect(label.length).toBeLessThanOrEqual(81 + " ✓ approved".length);
  });

  it("clamps the person's label to one line of 80", () => {
    const { out } = reviewRowsOf([
      entry({ id: "rv1", authorId: "p_1", authorName: `A\n${"b".repeat(100)}`, state: "approved" }),
    ]);
    const label = out.reviewers[0]?.label ?? "";
    expect(label).not.toContain("\n");
    expect(label.length).toBeLessThanOrEqual(81);
  });

  it("branchRows returns the same rows", () => {
    const s = ready({
      reviews: reviews([entry({ id: "rv1", authorId: "p_1", state: "approved" })]),
    });
    expect(branchRows(s, NOW)).toEqual(branchRowsAndReviewers(s, NOW).rows);
  });
});

describe("createBranchView reviewers", () => {
  function fakeConnection() {
    const listeners: Array<(s: ConnectionState) => void> = [];
    let disposed = 0;
    return {
      connection: {
        current: () => ({ kind: "connected" }) as never,
        onState: (l: (s: ConnectionState) => void) => {
          listeners.push(l);
          return {
            dispose() {
              disposed += 1;
            },
          };
        },
      },
      fire: () => {
        for (const l of listeners) l({ kind: "connecting" } as ConnectionState);
      },
      subscriptions: () => listeners.length,
      disposed: () => disposed,
    };
  }

  const withReviews = (list: ReviewEntry[]) => ready({ reviews: reviews(list) });
  const ANN = entry({ id: "rv1", authorId: "p_1", authorName: "Ann", state: "approved" });
  const BO = entry({ id: "rv2", authorId: "p_2", authorName: "Bo", state: "commented" });

  function setup(initial: BranchState) {
    const conn = fakeConnection();
    let state = initial;
    const seen: (readonly ReviewerPerson[])[] = [];
    const view = createBranchView({
      connection: conn.connection,
      watcher: { current: () => state },
      now: () => NOW,
      onReviewers: (people) => seen.push(people),
    });
    const reviewerRow = async () =>
      (await view.getChildren(undefined)).find((r) => r.label === "Reviews")?.children?.[0];
    return {
      view,
      conn,
      seen,
      reviewerRow,
      set: (s: BranchState) => {
        state = s;
      },
    };
  }

  it("resolves a row of the last load to its person", async () => {
    const t = setup(withReviews([ANN]));
    const row = await t.reviewerRow();
    expect(t.view.reviewer(row)).toEqual({ personId: "p_1", label: "Ann" });
    t.view.dispose();
  });

  it.each([
    ["a forged id", { id: "p_1" }],
    ["a forged row id of another shape", { id: "nimbus.branch.reviewer:9:rv1" }],
    ["a string", "nimbus.branch.reviewer:0:rv1"],
    ["undefined", undefined],
    ["null", null],
    ["a non-string id", { id: 1 }],
  ])("resolves %s to nothing", async (_what, arg) => {
    const t = setup(withReviews([ANN]));
    await t.view.getChildren(undefined);
    expect(t.view.reviewer(arg)).toBeUndefined();
    t.view.dispose();
  });

  it("does not take the id from the prototype", async () => {
    const t = setup(withReviews([ANN]));
    const row = await t.reviewerRow();
    const inherited = Object.create({ id: row?.id }) as unknown;
    expect(t.view.reviewer(inherited)).toBeUndefined();
    t.view.dispose();
  });

  it("does not resolve a row from an earlier load whose review is gone", async () => {
    const t = setup(withReviews([ANN]));
    const old = await t.reviewerRow();
    t.set(withReviews([BO]));
    const now = await t.reviewerRow();
    expect(t.view.reviewer(old)).toBeUndefined();
    expect(t.view.reviewer(now)).toEqual({ personId: "p_2", label: "Bo" });
    t.view.dispose();
  });

  it("keeps a row's id across plain reloads", async () => {
    const t = setup(withReviews([ANN]));
    const first = await t.reviewerRow();
    const second = await t.reviewerRow();
    expect(second?.id).toBe(first?.id);
    expect(t.view.reviewer(first)).toEqual({ personId: "p_1", label: "Ann" });
    t.view.dispose();
  });

  it("hands each load's people to onReviewers", async () => {
    const t = setup(withReviews([ANN, BO]));
    await t.view.getChildren(undefined);
    expect(t.seen.at(-1)?.map((p) => p.personId)).toEqual(["p_1", "p_2"]);
  });

  it.each([
    ["an idle state", { kind: "idle", reason: { kind: "no-repo" }, checkedAt: NOW } as BranchState],
    ["no pull request", ready({ pr: undefined })],
    ["no reviews", ready({ reviews: reviews([]) })],
    ["no reviews read", ready()],
  ])("hands [] to onReviewers for %s", async (_what, s) => {
    const t = setup(s);
    await t.view.getChildren(undefined);
    expect(t.seen).toEqual([[]]);
  });

  it("forgets every row after a connection change, even when the review comes back (Review Focus 1)", async () => {
    const t = setup(withReviews([ANN]));
    const old = await t.reviewerRow();
    expect(t.view.reviewer(old)).toBeDefined();
    t.conn.fire();
    // Before the view reloads: the old row must not reach the old person.
    expect(t.view.reviewer(old)).toBeUndefined();
    // After a reload holding the same review, the old row still misses.
    const fresh = await t.reviewerRow();
    expect(fresh?.id).not.toBe(old?.id);
    expect(t.view.reviewer(old)).toBeUndefined();
    expect(t.view.reviewer(fresh)).toEqual({ personId: "p_1", label: "Ann" });
    t.view.dispose();
  });

  it("disposes its connection subscription with the view", () => {
    const t = setup(withReviews([ANN]));
    const subs = t.conn.subscriptions();
    expect(subs).toBe(2);
    t.view.dispose();
    expect(t.conn.disposed()).toBe(subs);
  });
});

describe("thread row author names", () => {
  it.each([
    ["an address", "dana@acme.com"],
    ["an address split by an invisible character", "dana@\u200Bacme.com"],
    ["a null name", null],
  ])("never shows %s", (_label, name) => {
    const rows = branchRows(
      ready({
        reviews: reviews([], [entry({ id: "1", path: "src/a.ts", line: 3, authorName: name })]),
      }),
      NOW,
    );
    const group = rows.find((r) => r.label.startsWith("Comments"));
    const label = group?.children?.[0]?.children?.[0]?.label ?? "";
    expect(label).not.toMatch(/acme/i);
    expect(label).toContain("a reviewer");
  });
});
