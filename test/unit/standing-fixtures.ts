import type { StandingFire, StandingRuleView, StandingSuggestion } from "@nimbus-dev/client";

export const NOW = Date.parse("2026-12-20T12:00:00Z");
export const DAY = 86_400_000;
export const ID = "sr_0123456789abcdef";

export function rule(over: Partial<StandingRuleView> = {}): StandingRuleView {
  return {
    id: ID,
    state: "live",
    workflowId: "wf_1",
    workflowName: "nightly-report",
    workflowSha256: "abcdef0123456789abcdef0123456789",
    stepIndex: 1,
    actionType: "slack.post",
    toolId: "slack_post_message",
    scope: {},
    window: null,
    createdAt: NOW - 10 * DAY,
    expiresAt: NOW + 3 * DAY,
    maxActions: 5,
    actionsUsed: 2,
    lastFiredAt: NOW - DAY,
    pausedAt: null,
    revokedAt: null,
    approvalAuditId: 42,
    ...over,
  };
}

export function fire(i: number, over: Partial<StandingFire> = {}): StandingFire {
  return {
    fireId: `sf_${String(i).padStart(16, "0")}`,
    ruleId: ID,
    firedAt: NOW - (1000 - i) * 60_000,
    actionType: "slack.post",
    matchedScopeSha256: "x",
    audit: { id: 1000 + i, timestamp: NOW, rowHash: "h" },
    ...over,
  };
}

export function suggestion(over: Partial<StandingSuggestion> = {}): StandingSuggestion {
  return {
    id: "sg_1",
    workflowId: "wf_1",
    workflowName: "nightly-report",
    workflowSha256: "abc",
    stepIndex: 2,
    stepLabel: "post summary",
    toolId: "slack_post_message",
    streak: 4,
    createdAt: NOW - DAY,
    status: "open",
    ...over,
  };
}
