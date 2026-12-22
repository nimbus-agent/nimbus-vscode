// The comment rows: replies, bot comments and handled threads.

import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { branchRows, type CommentView } from "../../src/branch/rows.js";
import { entry, NOW, ready, reviews } from "./helpers/branch-row-fixtures.js";

describe("branchRows", () => {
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
});
