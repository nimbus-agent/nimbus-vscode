import type {
  DeployPreflightResult,
  RefCandidate,
  ReviewEntry,
  ServiceView,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createBranchView } from "../../src/branch/branch-view.js";
import { runTitle } from "../../src/branch/ci.js";
import type { HandledMark } from "../../src/branch/handled.js";
import {
  branchRows,
  branchRowsAndReviewers,
  type CommentView,
  deployCheckArgs,
  REVIEWER_CONTEXT,
  type ReviewerPerson,
  reviewerRowId,
} from "../../src/branch/rows.js";
import type { BranchIdle, BranchState } from "../../src/branch/state.js";
import { buildThreads } from "../../src/branch/threads.js";
import type { ConnectionState } from "../../src/connection/connection-manager.js";
import type { DeployCheck } from "../../src/services/deploy-check.js";

const NOW = 1_000_000_000;
const ROOT = process.platform === "win32" ? "C:\\repo" : "/repo";

function cand(o: Partial<RefCandidate> = {}): RefCandidate {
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

function entry(o: Partial<ReviewEntry> & { id: string }): ReviewEntry {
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

function ready(o: Partial<Extract<BranchState, { kind: "ready" }>> = {}): BranchState {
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

function reviews(reviewList: ReviewEntry[], comments: ReviewEntry[] = [], truncated = false) {
  return {
    reviews: reviewList,
    reviewsTruncated: false,
    threads: buildThreads(comments),
    truncated,
  };
}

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

  describe("comments", () => {
    const comments = [
      entry({ id: "1", path: "src/a.ts", line: 10, body: `${"x".repeat(70)}\nsecond` }),
      entry({ id: "2", path: "src/a.ts", line: null, authorName: null, body: null }),
      entry({ id: "3", path: null, body: "general", url: "https://github.com/o/r/pull/7#c3" }),
      entry({ id: "4", path: "../../etc/passwd", line: 1 }),
    ];
    const rows = branchRows(ready({ reviews: reviews([], comments, true) }), NOW);
    const group = rows.find((r) => r.label === "Comments (4 of 4 left)");

    it("groups by path then Conversation, with a truncation row", () => {
      expect(group?.children?.map((c) => c.label)).toEqual([
        "../../etc/passwd",
        "src/a.ts",
        "Conversation",
        "Showing the newest 500 comments",
      ]);
    });

    it("labels thread rows and steps to them by key", () => {
      const file = group?.children?.find((c) => c.label === "src/a.ts");
      const first = file?.children?.[0];
      expect(first?.label).toBe(`L10 ann: "${"x".repeat(60)}…"`);
      expect(first?.command).toEqual({
        command: "nimbus.branch.goToComment",
        title: "Go to Comment",
        arguments: ["1"],
      });
      // On a line of a path inside the repository: Suggest a fix is offered.
      expect(first?.contextValue).toBe("nimbus.branch.thread.fixable");
      expect(first?.payload).toEqual({ key: "1" });
      expect(file?.children?.[1]?.label).toBe('a reviewer: "(no text)"');
    });

    it("keeps the refusal tooltip on a path outside the repo", () => {
      const bad = group?.children?.find((c) => c.label === "../../etc/passwd")?.children?.[0];
      expect(bad?.tooltip).toBe("Path is outside this repository — not opened");
    });

    it("steps to a conversation thread too, with no refusal tooltip", () => {
      const conv = group?.children?.find((c) => c.label === "Conversation")?.children?.[0];
      expect(conv?.command?.command).toBe("nimbus.branch.goToComment");
      expect(conv?.command?.arguments).toEqual(["3"]);
      expect(conv?.tooltip).toBeUndefined();
    });

    it("marks the comments group for its menu", () => {
      expect(group?.contextValue).toBe("nimbus.branch.comments");
    });
  });

  describe("bot comments", () => {
    const comments = [
      entry({ id: "h1", path: "src/a.ts", line: 3, authorName: "ann" }),
      entry({ id: "b1", path: "src/a.ts", line: 7, authorName: "coderabbitai[bot]", body: "nit" }),
      entry({ id: "b2", path: null, authorName: "sonarqubecloud[bot]", body: "Quality Gate" }),
      entry({ id: "h2", path: null, authorName: "bob", body: "looks good" }),
    ];
    const rows = branchRows(ready({ reviews: reviews([], comments) }), NOW);
    const group = rows.find((r) => r.label?.startsWith("Comments"));

    it("go in a Bots group of their own, after the people's, still counted", () => {
      expect(group?.label).toBe("Comments (4 of 4 left)");
      expect(group?.children?.map((c) => c.label)).toEqual(["src/a.ts", "Conversation", "Bots"]);
      expect(
        group?.children?.find((c) => c.label === "src/a.ts")?.children?.map((c) => c.payload),
      ).toEqual([{ key: "h1" }]);
    });

    it("keep their file and line in the label, and step like any thread", () => {
      const bots = group?.children?.find((c) => c.label === "Bots");
      expect(bots?.iconId).toBe("hubot");
      expect(bots?.children?.map((c) => c.label)).toEqual([
        'src/a.ts L7 coderabbitai[bot]: "nit"',
        'sonarqubecloud[bot]: "Quality Gate"',
      ]);
      expect(bots?.children?.[0]?.command?.arguments).toEqual(["b1"]);
    });

    it("leave no Bots group when there are none", () => {
      const plain = branchRows(ready({ reviews: reviews([], [comments[0] as ReviewEntry]) }), NOW);
      const g = plain.find((r) => r.label?.startsWith("Comments"));
      expect(g?.children?.map((c) => c.label)).toEqual(["src/a.ts"]);
    });
  });

  describe("handled threads", () => {
    const comments = [
      entry({ id: "1", path: "src/a.ts", line: 1, modifiedAt: 5 }),
      entry({ id: "2", path: "src/b.ts", line: 2, modifiedAt: 5 }),
    ];
    const view = (o: Partial<CommentView> = {}): CommentView => ({
      marks: new Map(),
      showHandled: false,
      activeKey: undefined,
      ...o,
    });
    const group = (v: CommentView, list: ReviewEntry[] = comments) =>
      branchRows(ready({ reviews: reviews([], list) }), NOW, v).find((r) =>
        r.label.startsWith("Comments"),
      );

    it("hides a handled thread, drops its empty file group and counts what is left", () => {
      const g = group(view({ marks: new Map([["1", { at: 10 }]]) }));
      expect(g?.label).toBe("Comments (1 of 2 left)");
      expect(g?.children?.map((c) => c.label)).toEqual(["src/b.ts"]);
    });

    it("shows no thread rows when all are handled and hidden", () => {
      const g = group(
        view({
          marks: new Map([
            ["1", { at: 10 }],
            ["2", { at: 10 }],
          ]),
        }),
      );
      expect(g?.label).toBe("Comments (0 of 2 left)");
      expect(g?.children).toEqual([]);
    });

    it("shows handled threads when asked, described and menu-tagged", () => {
      const g = group(view({ marks: new Map([["1", { at: 10 }]]), showHandled: true }));
      const row = g?.children?.[0]?.children?.[0];
      expect(row?.description).toBe("handled");
      expect(row?.contextValue).toBe("nimbus.branch.thread.handled.fixable");
      expect(g?.label).toBe("Comments (1 of 2 left)");
    });

    it("tags only threads Suggest a fix can act on as fixable", () => {
      const list = [
        entry({ id: "f", path: "src/f.ts", line: null, modifiedAt: 5 }),
        entry({ id: "s", path: ".env", line: 3, modifiedAt: 5 }),
        entry({ id: "c", path: null, line: null, modifiedAt: 5 }),
      ];
      const values = (group(view(), list)?.children ?? [])
        .flatMap((c) => c.children ?? [])
        .map((r) => r.contextValue);
      expect(values).toHaveLength(3);
      expect(values.every((v) => v === "nimbus.branch.thread")).toBe(true);
    });

    it("keeps a reopened thread visible and says why", () => {
      const g = group(view({ marks: new Map([["1", { at: 3 }]]) }));
      const row = g?.children?.[0]?.children?.[0];
      expect(row?.description).toBe("new reply since you handled it");
      expect(row?.contextValue).toBe("nimbus.branch.thread.fixable");
      expect(g?.label).toBe("Comments (2 of 2 left)");
    });

    it("joins the reply count and the reopened note", () => {
      const list = [
        entry({ id: "1", path: "src/a.ts", line: 1, modifiedAt: 1 }),
        entry({ id: "r1", path: "src/a.ts", line: 1, inReplyTo: "1", modifiedAt: 9 }),
        entry({ id: "r2", path: "src/a.ts", line: 1, inReplyTo: "1", modifiedAt: 9 }),
      ];
      const row = group(view({ marks: new Map([["1", { at: 5 }]]) }), list)?.children?.[0]
        ?.children?.[0];
      expect(row?.description).toBe("2 replies · new reply since you handled it");
    });

    it("puts the arrow icon on the active thread only", () => {
      const g = group(view({ activeKey: "2" }));
      expect(g?.children?.[0]?.children?.[0]?.iconId).toBe("comment");
      expect(g?.children?.[1]?.children?.[0]?.iconId).toBe("arrow-right");
    });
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

function svc(id: string): ServiceView {
  return {
    id,
    declared: true,
    sources: [],
    repos: [],
    owners: [],
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "none",
    notes: [],
  };
}

const okResult = {
  verdict: "ok",
  checks: {
    active_p1_incidents: { count: 0, findings: [], gap: null },
    failing_ci_runs: { count: 0, findings: [], gap: null },
    merge_conflicts: { count: 0, findings: [], gap: null },
  },
} as unknown as DeployPreflightResult;

const connected = {
  current: () => ({ kind: "connected" }) as never,
  onState: () => ({ dispose() {} }),
};

describe("Deploy check group", () => {
  it("sits right after the build row, before Reviews", () => {
    const rows = branchRows(
      ready({
        run: { candidate: cand(), conclusion: "success" },
        reviews: reviews([entry({ id: "r", state: "approved" })]),
      }),
      NOW,
      undefined,
      [svc("pay")],
    );
    expect(rows.map((r) => r.id ?? r.label)).toEqual([
      "#7 Fix it",
      "CI: Fix it",
      "nimbus.branch.deployCheck",
      "nimbus.branch.reviews",
    ]);
    expect(rows[2]).toMatchObject({
      label: "Deploy check",
      children: [],
      collapsible: true,
      expanded: true,
    });
  });

  it("is absent by default and for an idle state", () => {
    expect(branchRows(ready(), NOW).some((r) => r.id === "nimbus.branch.deployCheck")).toBe(false);
    expect(
      branchRows({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: NOW }, NOW, undefined, [
        svc("pay"),
      ]),
    ).toEqual([{ label: "Open a folder with a git repository", iconId: "info" }]);
  });

  function view(
    declared: (() => readonly ServiceView[] | undefined) | undefined,
    check: (s: ServiceView, b: string) => Promise<DeployCheck>,
    state: BranchState = ready(),
  ) {
    return createBranchView({
      connection: connected,
      watcher: { current: () => state },
      now: () => NOW,
      ...(declared === undefined ? {} : { deployCheck: { declaredServices: declared, check } }),
    });
  }

  it("root getChildren never calls check, and the group follows the build row", async () => {
    let calls = 0;
    const v = view(
      () => [svc("pay")],
      async () => {
        calls++;
        return { kind: "result", result: okResult };
      },
    );
    const rows = await v.getChildren(undefined);
    expect(rows.some((r) => r.id === "nimbus.branch.deployCheck")).toBe(true);
    expect(calls).toBe(0);
    v.dispose();
  });

  it("expanding calls check once per declared service, at most 3", async () => {
    const seen: string[] = [];
    const v = view(
      () => [svc("a"), svc("b"), svc("c"), svc("d")],
      async (s, b) => {
        seen.push(`${s.id}@${b}`);
        return { kind: "result", result: okResult };
      },
    );
    const group = (await v.getChildren(undefined)).find(
      (r) => r.id === "nimbus.branch.deployCheck",
    );
    if (group === undefined) throw new Error("no group");
    const kids = await v.getChildren(group);
    expect(seen).toEqual(["a@feat/x", "b@feat/x", "c@feat/x"]);
    expect(kids.map((k) => k.label)).toEqual(["a", "b", "c"]);
    expect(kids[0]?.description).toBe("ok");
    expect(kids[0]?.command).toMatchObject({
      command: "nimbus.branch.openDeployCheck",
      arguments: ["a", "feat/x"],
    });
    v.dispose();
  });

  it("a rejecting check yields one row, not a rejected getChildren", async () => {
    const v = view(
      () => [svc("a")],
      async () => {
        throw new Error("boom");
      },
    );
    const group = (await v.getChildren(undefined)).find(
      (r) => r.id === "nimbus.branch.deployCheck",
    );
    if (group === undefined) throw new Error("no group");
    const kids = await v.getChildren(group);
    expect(kids.map((k) => k.label)).toEqual(["Couldn't run the deploy check"]);
    v.dispose();
  });

  it("expanding Reviews or Comments still returns their eager children", async () => {
    const v = view(
      () => [svc("a")],
      async () => ({ kind: "result", result: okResult }),
      ready({
        reviews: reviews(
          [entry({ id: "r", state: "approved" })],
          [entry({ id: "c1", path: "src/a.ts", line: 3 })],
        ),
      }),
    );
    const root = await v.getChildren(undefined);
    const reviewsRow = root.find((r) => r.id === "nimbus.branch.reviews");
    const comments = root.find((r) => r.id === "nimbus.branch.comments");
    expect((await v.getChildren(reviewsRow as never)).length).toBe(1);
    expect((await v.getChildren(comments as never)).length).toBe(1);
    v.dispose();
  });

  it.each([
    ["cold", () => undefined],
    ["none", () => []],
  ])("no group when declaredServices is %s", async (_n, declared) => {
    const v = view(declared, async () => ({ kind: "not-declared" }));
    const rows = await v.getChildren(undefined);
    expect(rows.some((r) => r.id === "nimbus.branch.deployCheck")).toBe(false);
    v.dispose();
  });

  it("no group for an idle state", async () => {
    const v = view(
      () => [svc("a")],
      async () => ({ kind: "not-declared" }),
      { kind: "idle", reason: { kind: "no-repo" }, checkedAt: NOW },
    );
    const rows = await v.getChildren(undefined);
    expect(rows.some((r) => r.id === "nimbus.branch.deployCheck")).toBe(false);
    v.dispose();
  });
});

describe("deployCheckArgs", () => {
  it("accepts exactly two strings", () => {
    expect(deployCheckArgs(["pay", "main"])).toEqual(["pay", "main"]);
  });
  it.each([
    [undefined],
    [[]],
    [["pay"]],
    [["pay", 1]],
    [["pay", "main", "x"]],
    ["pay"],
    [{ 0: "a", 1: "b" }],
  ])("refuses %j", (raw) => {
    expect(deployCheckArgs(raw)).toBeUndefined();
  });
});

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
