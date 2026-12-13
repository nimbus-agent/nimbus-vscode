import type { ConsentDecision, ConsentDecisionStatus } from "@nimbus-dev/client";

import { escapeInline } from "../markdown-text.js";

// The approval-history window and decision filters, the paging rule, and the
// Markdown rendering. Pure: the command does the Gateway reads.

const DAY_MS = 86_400_000;

export type ApprovalWindow = { label: string; sinceMs?: number };

export function approvalWindows(now: number): ApprovalWindow[] {
  return [
    { label: "Last 24 hours", sinceMs: now - DAY_MS },
    { label: "Last 7 days", sinceMs: now - 7 * DAY_MS },
    { label: "Last 30 days", sinceMs: now - 30 * DAY_MS },
    { label: "All time" },
  ];
}

export type DecisionFilter = { label: string; decision?: ConsentDecisionStatus };

export const DECISION_FILTERS: readonly DecisionFilter[] = [
  { label: "All decisions" },
  { label: "Approved", decision: "approved" },
  { label: "Rejected", decision: "rejected" },
  { label: "Approved by a standing rule", decision: "standing_approved" },
];

/**
 * Whether to read another page. Defensive against a misbehaving Gateway: stops
 * on a null cursor, an empty page, a cursor that did not move strictly down, or
 * once `cap` decisions are held.
 */
export function shouldContinuePaging(
  page: {
    hasMore: boolean;
    nextCursor: { id: number } | null;
    decisions: readonly unknown[];
  },
  prevCursorId: number | undefined,
  held: number,
  cap: number,
): boolean {
  if (!page.hasMore || page.nextCursor === null) return false;
  if (page.decisions.length === 0) return false;
  if (prevCursorId !== undefined && page.nextCursor.id >= prevCursorId) return false;
  return held < cap;
}

/** The start of the note for paging that stopped while the Gateway reported more. */
export const PAGING_STOPPED_EARLY = "The Gateway's paging stopped early";

export function decisionLabel(d: string): string {
  return d === "standing_approved" ? "approved by a standing rule" : d;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * `YYYY-MM-DD HH:mm`. `offsetMin` (minutes east of UTC) pins the zone for tests;
 * without it the runtime's local zone is used.
 */
export function formatLocalTime(ms: number, offsetMin?: number): string {
  if (offsetMin !== undefined) {
    const d = new Date(ms + offsetMin * 60_000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
  }
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function renderApprovalHistory(input: {
  decisions: readonly ConsentDecision[];
  filterLabel: string;
  readAt: number;
  moreOnGateway: boolean;
  /** The Gateway's paging stopped while it still reported more. */
  partial: boolean;
  timeZoneOffsetMin?: number;
}): string {
  const tz = input.timeZoneOffsetMin;
  const out: string[] = [
    "# Approval history",
    "",
    `${escapeInline(input.filterLabel)} · read ${formatLocalTime(input.readAt, tz)}`,
    "",
    "Metadata only: approval history returns the decision, not the action's contents.",
    "",
  ];
  if (input.moreOnGateway) {
    out.push(
      "Showing the newest 1,000 decisions; the Gateway holds more. Narrow the window to see older ones.",
      "",
    );
  }
  if (input.partial) out.push(`${PAGING_STOPPED_EARLY}; older decisions were not checked.`, "");
  out.push("| When | Action | Decision | Answered by |", "| --- | --- | --- | --- |");
  for (const d of input.decisions) {
    out.push(
      `| ${formatLocalTime(d.timestamp, tz)} | ${escapeInline(d.actionType)} | ${escapeInline(decisionLabel(d.decision))} | ${escapeInline(d.answerSource ?? "unknown")} |`,
    );
  }
  return `${out.join("\n")}\n`;
}
