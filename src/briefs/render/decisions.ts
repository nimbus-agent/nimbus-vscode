// The decisions brief.

import type { DecisionsBrief } from "@nimbus-dev/client";
import { escapeInline } from "../../markdown-text.js";
import { formatRelativeTime } from "../../sidebar/relative-time.js";
import { gapsFooter, plural, serviceScope, titledLink } from "./common.js";

type DecisionEntry = DecisionsBrief["entries"][number];

// Decision text is extracted from third-party content (PRs, ADRs, chat), so it
// is escaped, and only an http(s) evidence URL becomes a link.
function decisionBlock(e: DecisionEntry, now: number): string {
  const lines = [
    `- **${escapeInline(e.statement)}** — ${Math.round(e.confidence * 100)}% confidence, ${formatRelativeTime(now, e.decidedAt)}${e.hasAdr ? ", has an ADR" : ""}`,
  ];
  if (e.rationale !== null && e.rationale.length > 0) {
    lines.push(`  - Why: ${escapeInline(e.rationale)}`);
  }
  if (e.alternatives.length > 0) {
    lines.push(`  - Alternatives: ${e.alternatives.map((a) => escapeInline(a)).join("; ")}`);
  }
  if (e.evidence.length > 0) {
    lines.push(`  - Evidence: ${e.evidence.map((ev) => titledLink(ev.label, ev.url)).join(", ")}`);
  }
  return lines.join("\n");
}

export function renderDecisions(brief: DecisionsBrief, now: number): string {
  const scope = serviceScope(brief.query.service);
  const s = brief.stats;
  const stats = `_${plural(s.total, "decision")} known (${s.extracted} extracted, ${s.pending} pending, ${s.vetoed} vetoed)._`;
  const body =
    brief.entries.length === 0
      ? `No decisions found for ${scope}.`
      : brief.entries.map((e) => decisionBlock(e, now)).join("\n");
  return `Decisions for ${scope}:\n\n${body}\n\n${stats}${gapsFooter(brief)}`;
}
