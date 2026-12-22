import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createBranchView } from "../../src/branch/branch-view.js";
import { runTitle } from "../../src/branch/ci.js";
import type { HandledMark } from "../../src/branch/handled.js";
import { branchRows } from "../../src/branch/rows.js";
import type { BranchIdle } from "../../src/branch/state.js";
import { buildThreads } from "../../src/branch/threads.js";
import { cand, entry, NOW, ready, reviews } from "./helpers/branch-row-fixtures.js";

describe("branchRows", () => {
  it("renders the PR row and opens it through openUrl", () => {
    const [row] = branchRows(ready(), NOW);
    expect(row?.label).toBe("#7 Fix it");
    expect(row?.description).toBe("open · checked 3m ago");
    expect(row?.command).toMatchObject({
      command: "nimbus.branch.openUrl",
      arguments: ["https://github.com/o/r/pull/7"],
    });
  });

  it("marks the PR row so the pre-review action attaches to it", () => {
    const [row] = branchRows(ready(), NOW);
    expect(row?.contextValue).toBe("nimbus.branch.pr");
  });

  it("says draft for a draft PR that is open", () => {
    const [row] = branchRows(ready({ prDraft: true }), NOW);
    expect(row?.description).toBe("draft · open · checked 3m ago");
  });

  it("says draft for a draft PR with no state", () => {
    const { state: _s, ...bare } = cand();
    const [row] = branchRows(ready({ pr: bare, prDraft: true }), NOW);
    expect(row?.description).toBe("draft · checked 3m ago");
  });

  it.each(["closed", "merged"])("does not say draft on a %s PR", (state) => {
    const [row] = branchRows(ready({ pr: cand({ state }), prDraft: true }), NOW);
    expect(row?.description).toBe(`${state} · checked 3m ago`);
  });

  it.each([false, undefined])("does not say draft when prDraft is %s", (prDraft) => {
    const [row] = branchRows(ready({ prDraft }), NOW);
    expect(row?.description).toBe("open · checked 3m ago");
  });

  it("gives the PR row no command when its URL is refused", () => {
    const [row] = branchRows(ready({ pr: cand({ url: "javascript:alert(1)" }) }), NOW);
    expect(row?.command).toBeUndefined();
  });

  it("copes with a PR lacking number and state", () => {
    const { number: _n, state: _s, ...bare } = cand();
    const [row] = branchRows(ready({ pr: bare }), NOW);
    expect(row?.label).toBe("Fix it");
    expect(row?.description).toBe("checked 3m ago");
  });

  it.each([
    ["running", "loading~spin"],
    ["success", "pass"],
    ["failure", "error"],
    ["cancelled", "circle-slash"],
    ["unknown", "question"],
  ] as const)("run row for %s uses icon %s", (conclusion, icon) => {
    const rows = branchRows(
      ready({ run: { candidate: cand({ title: "build", number: 1 }), conclusion } }),
      NOW,
    );
    expect(rows[1]?.label).toBe("CI: build");
    expect(rows[1]?.iconId).toBe(icon);
    // modified_at is when the run last changed, not when Nimbus synced it.
    expect(rows[1]?.description).toBe(`${conclusion} · updated 3m ago`);
  });

  it("counts replies with the right plural", () => {
    const one = [
      entry({ id: "r", path: "src/a.ts", line: 1 }),
      entry({ id: "r1", path: "src/a.ts", line: 1, inReplyTo: "r" }),
    ];
    const two = [...one, entry({ id: "r2", path: "src/a.ts", line: 1, inReplyTo: "r" })];
    const replies = (comments: ReviewEntry[]) =>
      branchRows(ready({ reviews: reviews([], comments) }), NOW).find((r) =>
        r.label.startsWith("Comments"),
      )?.children?.[0]?.children?.[0]?.description;
    expect(replies(one)).toBe("1 reply");
    expect(replies(two)).toBe("2 replies");
  });

  it("shows each reviewer's latest review only", () => {
    const rows = branchRows(
      ready({
        reviews: reviews([
          entry({
            id: "a",
            authorId: "u1",
            authorName: "ann",
            state: "changes_requested",
            modifiedAt: 1,
          }),
          entry({ id: "b", authorId: "u1", authorName: "ann", state: "approved", modifiedAt: 2 }),
          entry({ id: "c", authorId: "u2", authorName: null, state: "commented", modifiedAt: 1 }),
          entry({ id: "d", authorId: "u3", authorName: "dan", state: null }),
        ]),
      }),
      NOW,
    );
    const group = rows.find((r) => r.label === "Reviews");
    expect(group?.children?.map((c) => c.label)).toEqual([
      "ann ✓ approved",
      "a reviewer 💬 commented",
    ]);
  });

  it("flags truncated reviews", () => {
    const r = reviews([entry({ id: "a", authorId: "u", state: "approved" })]);
    const rows = branchRows(ready({ reviews: { ...r, reviewsTruncated: true } }), NOW);
    expect(rows.find((x) => x.label === "Reviews")?.description).toBe("(newest 100)");
  });

  it("says merge request on GitLab when none is indexed", () => {
    const rows = branchRows(
      ready({ pr: undefined, forge: { service: "gitlab", repo: "g/sub/r", host: "gitlab.com" } }),
      NOW,
    );
    expect(rows[0]?.label).toBe("No merge request indexed for feat/x");
    expect(rows[0]?.tooltip).toMatch(/20 most recent merge requests/);
  });

  it("offers Sync now when no PR is indexed", () => {
    const rows = branchRows(ready({ pr: undefined }), NOW);
    expect(rows[0]?.label).toBe("No pull request indexed for feat/x");
    expect(rows[0]?.tooltip).toMatch(/20/);
    expect(rows[1]?.command?.command).toBe("nimbus.branch.syncNow");
  });

  it("puts an error row first", () => {
    const rows = branchRows(ready({ error: "boom" }), NOW);
    expect(rows[0]).toMatchObject({ label: "Couldn't refresh: boom", iconId: "warning" });
    expect(rows[1]?.label).toBe("#7 Fix it");
  });

  it.each<[BranchIdle, string | undefined]>([
    [{ kind: "no-repo" }, "Open a folder with a git repository"],
    [{ kind: "detached" }, "Detached HEAD — check out a branch"],
    [{ kind: "no-remote" }, "This repository has no remote"],
    [{ kind: "unknown-host", host: "git.x.io" }, "git.x.io isn't a forge Nimbus indexes"],
    [{ kind: "gateway-too-old" }, "This Gateway is too old for Your branch — update Nimbus"],
    [
      { kind: "reviews-forbidden" },
      "The Gateway refused review reads — reconnect to declare the editor",
    ],
    [{ kind: "disconnected" }, undefined],
  ])("idle %j", (reason, label) => {
    const rows = branchRows({ kind: "idle", reason, checkedAt: NOW }, NOW);
    expect(rows.map((r) => r.label)).toEqual(label === undefined ? [] : [label]);
  });

  it("unknown-host opens the forgeHosts setting", () => {
    const [row] = branchRows(
      { kind: "idle", reason: { kind: "unknown-host", host: "h" }, checkedAt: NOW },
      NOW,
    );
    expect(row?.command).toMatchObject({
      command: "workbench.action.openSettings",
      arguments: ["nimbus.branch.forgeHosts"],
    });
  });
});

describe("createBranchView", () => {
  it("renders the watcher's current state once connected", async () => {
    const view = createBranchView({
      connection: {
        current: () => ({ kind: "connected" }) as never,
        onState: () => ({ dispose() {} }),
      },
      watcher: { current: () => ready() },
      now: () => NOW,
    });
    const rows = await view.getChildren(undefined);
    expect(rows[0]?.label).toBe("#7 Fix it");
    view.dispose();
  });

  it("remembers the threads it rendered, by key", async () => {
    const threads = buildThreads([entry({ id: "1", path: "src/a.ts", line: 3 })]);
    let state = ready({
      reviews: { reviews: [], reviewsTruncated: false, threads, truncated: false },
    });
    const view = createBranchView({
      connection: {
        current: () => ({ kind: "connected" }) as never,
        onState: () => ({ dispose() {} }),
      },
      watcher: { current: () => state },
      now: () => NOW,
    });
    expect(view.shown("1")).toBeUndefined();
    await view.getChildren(undefined);
    state = ready({ pr: undefined });
    expect(view.shown("1")).toEqual({ prKey: "github:p1", thread: threads[0] });
    view.dispose();
  });
});

describe("F5 findings", () => {
  it("drops the Gateway's conclusion suffix from the CI title, so the state is said once", () => {
    const rows = branchRows(
      ready({ run: { candidate: cand({ title: "Fix it — success" }), conclusion: "success" } }),
      NOW,
    );
    expect(rows[1]?.label).toBe("CI: Fix it");
    expect(rows[1]?.description).toBe("success · updated 3m ago");
  });

  it("keeps a title whose dash is not followed by a run state", () => {
    const rows = branchRows(
      ready({ run: { candidate: cand({ title: "Fix it — again" }), conclusion: "success" } }),
      NOW,
    );
    expect(rows[1]?.label).toBe("CI: Fix it — again");
  });

  it("skips HTML comments when previewing a thread's first line", () => {
    const body =
      "<!-- coderabbit-ai-generated:v1 -->\n\n<!-- a\nmulti-line note -->\n**Summary** here";
    const rows = branchRows(
      ready({ reviews: reviews([], [entry({ id: "b", authorName: "coderabbitai[bot]", body })]) }),
      NOW,
    );
    const bots = rows
      .find((r) => r.label.startsWith("Comments"))
      ?.children?.find((c) => c.label === "Bots");
    expect(bots?.children?.[0]?.label).toBe('coderabbitai[bot]: "**Summary** here"');
  });

  it("reads (no text) for a body that is only HTML comments", () => {
    const rows = branchRows(
      ready({
        reviews: reviews([], [entry({ id: "b", path: "src/a.ts", line: 1, body: "<!-- x -->" })]),
      }),
      NOW,
    );
    const g = rows.find((r) => r.label.startsWith("Comments"));
    expect(g?.children?.[0]?.children?.[0]?.label).toBe('L1 ann: "(no text)"');
  });

  it("gives the Comments group and its rows ids that survive a handled mark", () => {
    const comments = [
      entry({ id: "1", path: "src/a.ts", line: 1, modifiedAt: 5 }),
      entry({ id: "2", path: "src/b.ts", line: 2, modifiedAt: 5 }),
      entry({ id: "3", authorName: "ci[bot]", modifiedAt: 5 }),
      entry({ id: "4", modifiedAt: 5 }),
    ];
    const rowsFor = (marks: Map<string, HandledMark>) =>
      branchRows(
        ready({ reviews: reviews([entry({ id: "r", state: "approved" })], comments) }),
        NOW,
        { marks, showHandled: true, activeKey: undefined },
      );
    const ids = (rows: ReturnType<typeof branchRows>): string[] =>
      rows.flatMap((r) => [...(r.id === undefined ? [] : [r.id]), ...ids(r.children ?? [])]);
    const before = rowsFor(new Map());
    const after = rowsFor(new Map([["1", { at: 10 }]]));
    const group = (rows: ReturnType<typeof branchRows>) =>
      rows.find((r) => r.contextValue === "nimbus.branch.comments");
    expect(group(before)?.label).not.toBe(group(after)?.label);
    expect(group(before)?.id).toBe(group(after)?.id);
    expect(ids(before)).toEqual(ids(after));
    // Every group and thread row is keyed, and no two share an id.
    expect(new Set(ids(before)).size).toBe(ids(before).length);
    expect(ids(before)).toEqual(
      expect.arrayContaining([
        "nimbus.branch.comments",
        "nimbus.branch.reviews",
        "nimbus.branch.file:src/a.ts",
        "nimbus.branch.conversation",
        "nimbus.branch.bots",
        "nimbus.branch.thread:1",
        "nimbus.branch.thread:3",
      ]),
    );
  });
});

describe("runTitle", () => {
  it.each([
    ["Fix it — success", "Fix it"],
    ["Fix it (in_progress)", "Fix it"],
    ["Fix it (queued)", "Fix it"],
    ["Fix it (v2)", "Fix it (v2)"],
    ["Fix it — again", "Fix it — again"],
  ])("%s → %s", (title, shown) => {
    expect(runTitle(title)).toBe(shown);
  });
});
