import type { ApprovalProposal } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createNotifyTracker, noticeText } from "../../src/approvals/notify.js";

const p = (id: string, label: string | null = `label ${id}`): ApprovalProposal => ({
  id,
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label,
  labelSource: "declared",
  summary: "s",
  createdAt: 0,
  expiresAt: 1,
});

describe("approvals notification rule", () => {
  it("first read summarises and marks everything seen", () => {
    const t = createNotifyTracker();
    expect(t.observe([p("a"), p("b")])).toEqual({ kind: "summary", count: 2 });
    expect(t.observe([p("a"), p("b")])).toBeUndefined();
  });

  it("an empty first read says nothing, and a later one notifies", () => {
    const t = createNotifyTracker();
    expect(t.observe([])).toBeUndefined();
    expect(t.observe([p("a")])).toEqual({ kind: "one", proposal: p("a"), total: 1 });
  });

  it("one new id names it and carries the total waiting", () => {
    const t = createNotifyTracker();
    t.observe([p("a")]);
    expect(t.observe([p("a"), p("b")])).toEqual({ kind: "one", proposal: p("b"), total: 2 });
  });

  it("several new ids give one notice", () => {
    const t = createNotifyTracker();
    t.observe([p("a")]);
    expect(t.observe([p("a"), p("b"), p("c")])).toEqual({ kind: "many", count: 2 });
  });

  it("an id that left and came back is not new", () => {
    const t = createNotifyTracker();
    t.observe([p("a")]);
    t.observe([]);
    expect(t.observe([p("a")])).toBeUndefined();
  });

  it("reset restores the first-read rule", () => {
    const t = createNotifyTracker();
    t.observe([p("a")]);
    t.reset();
    expect(t.observe([p("a"), p("b")])).toEqual({ kind: "summary", count: 2 });
  });

  it("forgets the oldest beyond max", () => {
    const t = createNotifyTracker(2);
    t.observe([p("a"), p("b")]);
    t.observe([p("c")]);
    // "a" was the oldest of three; it is forgotten, so it reads as new again.
    expect(t.observe([p("a")])).toEqual({ kind: "one", proposal: p("a"), total: 1 });
    expect(t.observe([p("c")])).toBeUndefined();
  });

  it("notice text", () => {
    expect(noticeText({ kind: "one", proposal: p("a", "Post a comment"), total: 1 })).toBe(
      "An agent is waiting for your approval: Post a comment.",
    );
    expect(noticeText({ kind: "many", count: 3 })).toBe(
      "3 agent proposals are waiting for your approval.",
    );
    expect(noticeText({ kind: "summary", count: 1 })).toBe(
      "1 agent proposal is waiting for your approval.",
    );
    expect(noticeText({ kind: "one", proposal: p("a", "$(zap)\nx"), total: 1 })).toBe(
      "An agent is waiting for your approval: \\$(zap) x.",
    );
  });
});

describe("noticeText links", () => {
  it("pulls an agent's Markdown link apart so the notification renders no link", () => {
    const proposal = { label: "[Approve](https://evil.example)", actionType: "x" };
    const text = noticeText({ kind: "one", proposal, total: 1 } as Parameters<
      typeof noticeText
    >[0]);
    expect(text).not.toContain("](");
    expect(text).toContain("[Approve] (https://evil.example)");
  });
});
