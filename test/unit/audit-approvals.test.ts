import type { ConsentDecision } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";

import {
  approvalWindows,
  DECISION_FILTERS,
  decisionLabel,
  formatLocalTime,
  renderApprovalHistory,
  shouldContinuePaging,
} from "../../src/audit/approvals.js";

const NOW = 1_000_000_000_000;

function dec(over: Partial<ConsentDecision> = {}): ConsentDecision {
  return {
    auditId: 1,
    actionType: "github|x",
    decision: "approved",
    answerSource: "human",
    timestamp: 1e12,
    ...over,
  };
}

function render(decisions: ConsentDecision[], moreOnGateway = false, partial = false): string {
  return renderApprovalHistory({
    decisions,
    filterLabel: "Last 7 days",
    readAt: NOW,
    moreOnGateway,
    partial,
    timeZoneOffsetMin: 0,
  });
}

describe("approvalWindows", () => {
  it("lists the four windows", () => {
    const w = approvalWindows(NOW);
    expect(w.map((x) => x.label)).toEqual([
      "Last 24 hours",
      "Last 7 days",
      "Last 30 days",
      "All time",
    ]);
    expect(w[1]?.sinceMs).toBe(NOW - 7 * 86_400_000);
    expect(w[3]).toEqual({ label: "All time" });
  });
});

describe("DECISION_FILTERS", () => {
  it("has the four labels", () => {
    expect(DECISION_FILTERS.map((f) => f.label)).toEqual([
      "All decisions",
      "Approved",
      "Rejected",
      "Approved by a standing rule",
    ]);
  });
});

describe("shouldContinuePaging", () => {
  const page = { hasMore: true, nextCursor: { id: 50 }, decisions: [1] as unknown[] };
  it("stops when hasMore is false", () => {
    expect(shouldContinuePaging({ ...page, hasMore: false }, undefined, 0, 1000)).toBe(false);
  });
  it("stops on a null cursor", () => {
    expect(shouldContinuePaging({ ...page, nextCursor: null }, undefined, 0, 1000)).toBe(false);
  });
  it("stops on an empty page", () => {
    expect(shouldContinuePaging({ ...page, decisions: [] }, undefined, 0, 1000)).toBe(false);
  });
  it("stops when the cursor does not move down", () => {
    expect(shouldContinuePaging(page, 50, 0, 1000)).toBe(false);
    expect(shouldContinuePaging(page, 40, 0, 1000)).toBe(false);
  });
  it("stops at the cap", () => {
    expect(shouldContinuePaging(page, 60, 1000, 1000)).toBe(false);
  });
  it("continues when the cursor moves down", () => {
    expect(shouldContinuePaging(page, 60, 100, 1000)).toBe(true);
    expect(shouldContinuePaging(page, undefined, 100, 1000)).toBe(true);
  });
});

describe("formatLocalTime", () => {
  it("formats with a pinned offset", () => {
    expect(formatLocalTime(1e12, 0)).toBe("2001-09-09 01:46");
    expect(formatLocalTime(1e12, 120)).toBe("2001-09-09 03:46");
  });
});

describe("decisionLabel", () => {
  it("maps the closed set", () => {
    expect(decisionLabel("standing_approved")).toBe("approved by a standing rule");
    expect(decisionLabel("approved")).toBe("approved");
    expect(decisionLabel("rejected")).toBe("rejected");
  });
});

describe("renderApprovalHistory", () => {
  it("renders a row with escaped action", () => {
    expect(render([dec()])).toContain("| 2001-09-09 01:46 | github\\|x | approved | human |");
  });
  it("states it is metadata only", () => {
    expect(render([dec()])).toContain(
      "Metadata only: approval history returns the decision, not the action's contents.",
    );
  });
  it("renders null source and standing rule", () => {
    const out = render([dec({ answerSource: null, decision: "standing_approved" })]);
    expect(out).toContain("| approved by a standing rule | unknown |");
  });
  it("keeps a multi-line action on one row", () => {
    const out = render([dec({ actionType: "a\nb" })]);
    expect(out).toContain("| a b |");
  });
  it("adds the more-on-gateway note only when asked", () => {
    const note =
      "Showing the newest 1,000 decisions; the Gateway holds more. Narrow the window to see older ones.";
    expect(render([dec()], true)).toContain(note);
    expect(render([dec()], false)).not.toContain(note);
  });
  it("says when the Gateway's paging stopped early", () => {
    const sentence = "The Gateway's paging stopped early; older decisions were not checked.";
    expect(render([dec()], false, true)).toContain(sentence);
    expect(render([dec()], false, false)).not.toContain(sentence);
  });
});
