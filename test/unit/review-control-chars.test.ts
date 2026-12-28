import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";

import { renderCard } from "../../src/branch/card.js";
import { buildReplyPrompt, formatThread } from "../../src/branch/review-context.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import { buildPrDescriptionPrompt } from "../../src/scm/pr-description.js";
import { buildReviewDocument } from "../../src/scm/review.js";
import { dirty, expectClean, NOW } from "./control-chars-fixtures.js";

const entry = (over: Partial<ReviewEntry> = {}): ReviewEntry => ({
  id: "c1",
  authorId: null,
  authorName: dirty("bob"),
  state: null,
  kind: "inline",
  body: dirty("please rename"),
  modifiedAt: 1,
  url: null,
  path: "src/a.ts",
  line: 3,
  inReplyTo: null,
  ...over,
});
const thread: ReviewThread = {
  key: "c1",
  root: entry(),
  replies: [entry({ id: "r1", body: dirty("done") })],
  path: "src/a.ts",
  line: 3,
  lastActivityAt: 1,
};

describe("review threads, prompts and the local review", () => {
  it("the review card and the conversation it opens", () => {
    const card = renderCard({
      thread,
      position: 1,
      count: 1,
      state: "open" as never,
      now: NOW,
      service: "github",
      drift: false,
      hasUrl: false,
      canFix: false,
    });
    expectClean(card.text.join("\n"), "please rename");
  });

  it("the review thread and PR title quoted into a prompt", () => {
    const out = buildReplyPrompt({
      prTitle: dirty("Add pay"),
      service: "github",
      thread: formatThread(thread),
      path: "src/a.ts",
      excerpt: undefined,
      codeWithheld: undefined,
      drift: false,
    });
    expectClean(out, "please rename");
  });

  it("the commit messages quoted into a PR description prompt", () => {
    const out = buildPrDescriptionPrompt({
      branch: "b",
      base: "main",
      diffBlock: "diff",
      commits: { messages: [dirty("feat: a")], unavailable: false },
      template: dirty("## What"),
    });
    expectClean(out, "feat: a");
  });

  it("the review of local changes", () => {
    const out = buildReviewDocument(
      {
        repoLabel: "r",
        reviewed: ["a.ts"],
        omittedTooLarge: [],
        skippedSecret: [],
        nonTextual: [],
        untracked: [],
      },
      `${dirty("Summary")}\n  - nested`,
    );
    expectClean(out, "Summary");
    expect(out).toContain("\n  - nested\n");
  });
});
