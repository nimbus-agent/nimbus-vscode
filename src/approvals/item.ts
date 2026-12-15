import type { ApprovalProposal } from "@nimbus-dev/client";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
import { formatRelativeTime, formatWallTime } from "../sidebar/relative-time.js";
import type { ApprovalsRead } from "./queue-cache.js";

// The approvals status-bar item's text and tooltip. Pure. Agent-written text
// is one line, clamped, and `$(` is escaped so a label cannot draw a codicon.

export const APPROVALS_STALE_MS = 600_000;
const GATEWAY_CAP = 200;
const MAX_TOOLTIP = 10;

export type Named = Pick<ApprovalProposal, "label" | "actionType">;

/** The label when it has any text, else the action type. One line, unescaped: for Markdown and titles. */
export function rawProposalName(p: Named): string {
  const label = p.label === null ? "" : oneLine(p.label).trim();
  return label !== "" ? label : oneLine(p.actionType);
}

/** For the item, a notification and the pick: clamped, codicons escaped. */
export function proposalName(p: Named): string {
  return noCodicons(plainLine(rawProposalName(p), 60));
}

/** Proposals still waiting by the clock, whatever the last read said. */
export function waiting(proposals: readonly ApprovalProposal[], now: number): ApprovalProposal[] {
  return proposals.filter((p) => p.expiresAt > now);
}

export type ApprovalsItemView = {
  text: string;
  tooltip: string;
  command: "nimbus.showApprovals";
};

export function formatApprovalsItem(
  read: ApprovalsRead | undefined,
  lastGood: { proposals: ApprovalProposal[]; at: number } | undefined,
  now: number,
): ApprovalsItemView | undefined {
  let source: { proposals: ApprovalProposal[]; at: number } | undefined;
  let stale = false;
  if (read?.kind === "ok") source = read;
  else if (
    read?.kind === "failed" &&
    lastGood !== undefined &&
    now - lastGood.at < APPROVALS_STALE_MS
  ) {
    source = lastGood;
    stale = true;
  }
  if (source === undefined) return undefined;
  const live = waiting(source.proposals, now);
  if (live.length === 0) return undefined;

  // `+` only while every one of a capped list is still waiting: the cap may hide more.
  const count = live.length >= GATEWAY_CAP ? `${GATEWAY_CAP}+` : String(live.length);
  const lines: string[] = [];
  if (stale) {
    lines.push(
      `The last check failed — showing the count from ${formatRelativeTime(now, source.at)}.`,
    );
  }
  for (const p of live.slice(0, MAX_TOOLTIP)) {
    lines.push(`${proposalName(p)} — expires ${formatWallTime(now, p.expiresAt)}`);
  }
  if (live.length > MAX_TOOLTIP) lines.push(`and ${live.length - MAX_TOOLTIP} more`);
  lines.push("Click to see them.");
  return {
    text: `$(inbox) ${count} waiting${stale ? " $(warning)" : ""}`,
    tooltip: lines.join("\n"),
    command: "nimbus.showApprovals",
  };
}
