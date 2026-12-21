import type { StandingFire, StandingRuleView, StandingScopeEntry } from "@nimbus-dev/client";
import { inlineCode, plainLine, proseLine, safeTitlePart } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { isRuleId } from "./client.js";
import { DELETED_WORKFLOW, windowText } from "./rows.js";

// Pure: a standing approval's read-only tab. No scope value is ever shown — a
// pinned value may be a recipient, a name, a message or a secret — only each
// field's name and what kind of binding the owner approved. No `vscode`.

export const FIRES_MAX = 200;
const TEXT_MAX = 200;

export function standingTitle(r: StandingRuleView): string {
  const part = r.workflowName === null ? "" : safeTitlePart(r.workflowName);
  return `Standing approval — ${part === "" ? DELETED_WORKFLOW : part}.md`;
}

function isIndex(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

function scopeKind(entry: StandingScopeEntry | unknown): string {
  if (typeof entry !== "object" || entry === null) return "an unrecognised scope entry";
  if ("const" in entry) return "a fixed value";
  const e = entry as { query?: unknown; column?: unknown; report?: unknown; part?: unknown };
  if (isIndex(e.query) && typeof e.column === "string") {
    return `column ${inlineCode(plainLine(e.column, TEXT_MAX))} of step ${e.query + 1}'s result`;
  }
  if (isIndex(e.report) && typeof e.part === "string") {
    return `the ${proseLine(e.part, TEXT_MAX)} of step ${e.report + 1}'s report`;
  }
  return "an unrecognised scope entry";
}

function header(r: StandingRuleView, now: number): string[] {
  const workflow =
    r.workflowName === null || plainLine(r.workflowName, TEXT_MAX) === ""
      ? `${DELETED_WORKFLOW} (pinned ${inlineCode(r.workflowSha256.slice(0, 12))})`
      : proseLine(r.workflowName, TEXT_MAX);
  const lines = [
    `- **Workflow:** ${workflow}, step ${r.stepIndex + 1}`,
    `- **Runs:** ${proseLine(r.actionType, TEXT_MAX)} through ${inlineCode(plainLine(r.toolId, TEXT_MAX))}${r.state === "live" ? ", without a prompt" : ""}`,
    `- **State:** ${proseLine(String(r.state), 40)} · ${r.actionsUsed} of ${r.maxActions} actions used`,
    `- **When:** ${proseLine(windowText(r), TEXT_MAX)}`,
    `- **Created:** ${formatTabTime(now, r.createdAt)} · **expires:** ${formatTabTime(now, r.expiresAt)}`,
  ];
  if (r.pausedAt !== null) lines.push(`- **Paused:** ${formatTabTime(now, r.pausedAt)}`);
  if (r.revokedAt !== null) lines.push(`- **Revoked:** ${formatTabTime(now, r.revokedAt)}`);
  lines.push(
    `- **Last fired:** ${r.lastFiredAt === null ? "never" : formatTabTime(now, r.lastFiredAt)}`,
    `- **Rule:** ${inlineCode(plainLine(r.id, 64))} · approved in audit row ${r.approvalAuditId}`,
  );
  return lines;
}

function scopeSection(r: StandingRuleView): string[] {
  const entries = Object.entries(r.scope ?? {});
  const out = ["## Scope", ""];
  if (entries.length === 0) out.push("No input field is bound.");
  for (const [field, entry] of entries) {
    out.push(`- ${inlineCode(plainLine(field, TEXT_MAX))}: ${scopeKind(entry)}`);
  }
  out.push("", "The pinned values are not shown here.");
  if (isRuleId(r.id))
    out.push(`To see them, run ${inlineCode(`nimbus approve show ${r.id}`)} at the terminal.`);
  return out;
}

function firesSection(fires: readonly StandingFire[] | undefined, now: number): string[] {
  const out = ["## Fires", ""];
  if (fires === undefined) return [...out, "The fire history could not be read."];
  if (fires.length === 0) return [...out, "This rule has not fired."];
  const newest = [...fires].sort((a, b) => b.firedAt - a.firedAt);
  for (const f of newest.slice(0, FIRES_MAX)) {
    const audit = f.audit === null ? "no audit row" : `audit row ${f.audit.id}`;
    out.push(
      `- ${formatTabTime(now, f.firedAt)} · ${proseLine(f.actionType, TEXT_MAX)} · ${audit}`,
    );
  }
  if (newest.length > FIRES_MAX) out.push("", `${newest.length - FIRES_MAX} more not shown.`);
  return out;
}

function terminalSection(r: StandingRuleView): string[] {
  if (!isRuleId(r.id)) return [];
  const lines = [`nimbus approve show ${r.id}`];
  if (r.state === "live")
    lines.push(`nimbus approve pause ${r.id}`, `nimbus approve revoke ${r.id}`);
  if (r.state === "paused")
    lines.push(`nimbus approve resume ${r.id}`, `nimbus approve revoke ${r.id}`);
  lines.push(`nimbus audit standing ${r.id}`);
  return [
    "## At the terminal",
    "",
    "Changing a standing approval stays at the terminal. Copy a line to run it there:",
    "",
    "```",
    ...lines,
    "```",
  ];
}

/** `fires` is `undefined` when that read failed. */
export function renderStandingRule(
  r: StandingRuleView,
  fires: readonly StandingFire[] | undefined,
  now: number,
): string {
  const parts = [header(r, now), scopeSection(r), firesSection(fires, now), terminalSection(r)];
  return `${parts
    .filter((p) => p.length > 0)
    .map((p) => p.join("\n"))
    .join("\n\n")}\n`;
}
