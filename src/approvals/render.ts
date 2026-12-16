import type { ApprovalProposal, ApprovalsGetResult } from "@nimbus-dev/client";
import {
  escapeInline,
  fenceFor,
  inlineCode,
  noCodicons,
  oneLine,
  plainLine,
  safeTitlePart,
  stripLineControls,
} from "../markdown-text.js";
import { formatLocalDateTime, formatWallTime } from "../sidebar/relative-time.js";
import type { QuickPickItemLike } from "../vscode-shim.js";
import { proposalName, rawProposalName } from "./item.js";

// The waiting proposals as Quick Pick rows, and one proposal as a read-only
// Markdown tab. Pure. Everything from the agent is third-party text: one line
// and escaped, or inside a fence. The approve and decline commands are text,
// shown only for an id in the Gateway's own form, so nothing a shell would
// read differently can reach a terminal.

export const APPROVAL_ID = /^cap_[0-9a-f]{32}$/;

export function approveCommand(id: string): string | undefined {
  return APPROVAL_ID.test(id) ? `nimbus approvals ${id}` : undefined;
}

export function declineCommand(id: string): string | undefined {
  return APPROVAL_ID.test(id) ? `nimbus approvals ${id} --decline` : undefined;
}

function labelSourceText(source: string): string | undefined {
  if (source === "kit") return "label from the agent kit";
  if (source === "declared") return "label from the agent";
  return undefined;
}

export type ApprovalPickItem = QuickPickItemLike & { id: string };

export function pickItems(proposals: readonly ApprovalProposal[], now: number): ApprovalPickItem[] {
  return proposals.map((p) => {
    const parts = [
      noCodicons(plainLine(p.actionType, 80)),
      `expires ${formatWallTime(now, p.expiresAt)}`,
    ];
    const source = labelSourceText(p.labelSource);
    if (source !== undefined) parts.push(source);
    return {
      id: p.id,
      label: proposalName(p),
      description: parts.join(" · "),
      detail: noCodicons(plainLine(p.summary, 200)),
    };
  });
}

export function detailTitle(d: ApprovalsGetResult): string {
  const part = safeTitlePart(rawProposalName(d));
  return `Approval — ${part === "" ? "proposal" : part}.md`;
}

function fenced(text: string): string {
  const fence = fenceFor(text);
  return `${fence}\n${text}\n${fence}`;
}

function detailLabelSource(d: ApprovalsGetResult): string {
  if (d.label === null || d.label.trim() === "") return "no label";
  if (d.labelSource === "kit") return "from the agent kit";
  if (d.labelSource === "declared") return "from the agent";
  return "source not stated";
}

export function renderDetail(d: ApprovalsGetResult, readAt: number): string {
  const source = detailLabelSource(d);
  const facts = [
    `- Label: ${source}`,
    `- Action: ${inlineCode(oneLine(d.actionType))}`,
    `- State: ${inlineCode(oneLine(d.state))}`,
    `- Wave: ${d.wave === null ? "none" : String(d.wave)}`,
  ];
  if (d.typedConfirm) facts.push("- Approving asks you to type a confirmation.");
  const expires =
    d.expiresAt === null
      ? "no expiry"
      : `${formatLocalDateTime(d.expiresAt)} (${formatWallTime(readAt, d.expiresAt)})`;
  facts.push(`- Created: ${formatLocalDateTime(d.createdAt)}`, `- Expires: ${expires}`);

  const approve = approveCommand(d.id);
  const decline = declineCommand(d.id);
  const commands =
    approve === undefined || decline === undefined
      ? "The command is not shown: this proposal's id is not in the form the Gateway uses."
      : fenced(`${approve}\n${decline}`);

  return [
    `# ${escapeInline(rawProposalName(d))}`,
    "",
    `Read ${formatLocalDateTime(readAt)} — a snapshot; the queue may have moved since.`,
    "",
    ...facts,
    "",
    "## Summary",
    "",
    escapeInline(oneLine(d.summary)),
    "",
    "## What the agent sent",
    "",
    fenced(stripLineControls(d.inputLines.join("\n"), 20_000)),
    "",
    "## Note from the Gateway",
    "",
    escapeInline(d.note),
    "",
    "## To approve or decline, at a terminal",
    "",
    commands,
    "",
  ].join("\n");
}
