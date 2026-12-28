import type {
  ConflictBrief,
  GhostBrief,
  HuddleBrief,
  JanitorBrief,
  PreflightBrief,
  WhyBrief,
} from "@nimbus-dev/client";

import { safeExternalUrl } from "../branch/safety.js";
import { escapeInline, inlineCode, oneLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import { gapsFooter, plural, titledLink } from "./render/common.js";

// Pure brief → markdown for read-only tabs. The briefs quote other services, so
// their text is escaped, or put in a code span on one line.

export { renderChangelog } from "./render/changelog.js";
export {
  clampGaps,
  FLAG_NOTE,
  gapNotes,
  gapsFooter,
  type RenderedBrief,
  renderedTab,
  withoutFlagAdvice,
} from "./render/common.js";
export { renderDecisions } from "./render/decisions.js";
export { renderGlossary } from "./render/glossary.js";
export { renderOwnership } from "./render/ownership.js";

/** `text` as a code span. One line, because a span ends at a blank line. */
function codeSpan(text: string): string {
  return inlineCode(oneLine(text));
}

const LANE_HEADINGS: Record<WhyBrief["findings"][number]["lane"], string> = {
  authorship: "Authorship",
  pull_request: "Pull request",
  ticket: "Ticket",
  discussion: "Discussion",
  driver: "Driver",
  downstream: "Downstream",
};

export function renderWhy(brief: WhyBrief): string {
  const line = brief.query.line === null ? "" : `:${brief.query.line}`;
  const target = codeSpan(`${brief.query.ref}${line}`);
  // subject.repoRoot is an absolute path on this machine. It is displayed
  // locally, not sent, but echoing it into a tab the user may paste elsewhere
  // leaks it just the same — so only symbol and filePath are rendered.
  const symbol =
    brief.subject?.symbol === null || brief.subject?.symbol === undefined
      ? ""
      : ` (${codeSpan(brief.subject.symbol)})`;
  if (brief.findings.length === 0) {
    return `No history found for ${target}${symbol}.${gapsFooter(brief)}`;
  }
  const lanes = new Map<string, string[]>();
  for (const f of brief.findings) {
    const heading = LANE_HEADINGS[f.lane];
    const label =
      safeExternalUrl(f.url) === undefined
        ? `**${escapeInline(f.title)}**`
        : titledLink(f.title, f.url);
    const detail = escapeInline(f.detail);
    const entry = detail.length > 0 ? `- ${label} — ${detail}` : `- ${label}`;
    lanes.set(heading, [...(lanes.get(heading) ?? []), entry]);
  }
  const sections = [...lanes].map(([heading, entries]) => `### ${heading}\n${entries.join("\n")}`);
  return `Why ${target}${symbol}:\n\n${sections.join("\n\n")}${gapsFooter(brief)}`;
}

export function renderGhost(brief: GhostBrief): string {
  const target = codeSpan(brief.query.file);
  if (brief.findings.length === 0) {
    return `No teammate context found for ${target}.${gapsFooter(brief)}`;
  }
  const lines = brief.findings.map((f) => {
    const who = escapeInline(f.expert ?? "unattributed");
    const context = f.context.length === 0 ? "" : ` — ${plural(f.context.length, "related item")}`;
    return `- **${who}** — ${escapeInline(f.rank)} confidence, contact ${escapeInline(f.suggestedContact)}${context}`;
  });
  return `Who knew ${target}:\n${lines.join("\n")}${gapsFooter(brief)}`;
}

type CollisionType = ConflictBrief["collisions"][number]["collisionType"];

/**
 * What a collision is called. A teammate's answer says neither whether a pull request is still open
 * nor whose ticket it is, so these words claim less than the type's own names.
 */
const COLLISION_WORDS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    open_pr: "pull request",
    assigned_ticket: "ticket",
    recent_commit: "commit",
    open_branch: "branch",
  } satisfies Record<CollisionType, string>),
);

export function renderConflicts(brief: ConflictBrief, now: number): string {
  const target = codeSpan(brief.query.file);
  if (brief.collisions.length === 0) {
    return `No teammate shared a pull request, ticket or commit that mentions ${target}.${gapsFooter(brief)}`;
  }
  const lines = brief.collisions.map((c) => {
    const who = escapeInline(c.who ?? "unattributed");
    const kind = escapeInline(
      COLLISION_WORDS.get(c.collisionType) ?? c.collisionType.replaceAll("_", " "),
    );
    const when = formatRelativeTime(now, c.modifiedAt);
    return `- **${who}** — ${kind} in ${escapeInline(c.service)}, ${when}: ${escapeInline(c.title)}`;
  });
  return `Teammates' work that mentions ${target}:\n${lines.join("\n")}${gapsFooter(brief)}`;
}

export function renderHuddle(brief: HuddleBrief, now: number): string {
  if (brief.contributions.length === 0) {
    return `Nothing to huddle about in this window.${gapsFooter(brief)}`;
  }
  const blocks = brief.contributions.map((c) => {
    const who = escapeInline(c.who ?? "unattributed");
    const counts: string[] = [];
    if (c.prs.length > 0) counts.push(plural(c.prs.length, "PR"));
    if (c.tickets.length > 0) counts.push(plural(c.tickets.length, "ticket"));
    if (c.incidents.length > 0) counts.push(plural(c.incidents.length, "incident"));
    const items = [...c.prs, ...c.tickets, ...c.incidents].map(
      (i) =>
        `  - ${escapeInline(i.title)} (${escapeInline(i.service)}, ${formatRelativeTime(now, i.modifiedAt)})`,
    );
    const header = `- **${who}** — ${counts.length === 0 ? "no activity" : counts.join(", ")}`;
    return items.length === 0 ? header : `${header}\n${items.join("\n")}`;
  });
  return `Team huddle:\n${blocks.join("\n")}${gapsFooter(brief)}`;
}

// A downstream that did not answer is NOT a pass. This brief exists to inform
// deploy decisions, and a silent absence of failure is not a green light — so
// the two non-answers name themselves as unknown.
const PREFLIGHT_STATUS: Record<PreflightBrief["downstreams"][number]["status"], string> = {
  pass: "pass",
  fail: "FAIL",
  declined: "declined (no answer)",
  not_configured: "not configured (unknown)",
};

export function renderJanitor(brief: JanitorBrief): string {
  const target = codeSpan(brief.query.resourceRef);
  const window = plural(brief.query.idleDays, "day");
  const lines: string[] = [
    brief.idle
      ? `${target} looks idle after ${window} with no activity.`
      : `${target} is still active within the last ${window}.`,
  ];

  if (brief.peersTouched.length > 0) {
    lines.push("", "### Recently touched by");
    for (const peer of brief.peersTouched) {
      const when =
        peer.lastSeenDaysAgo === null
          ? "at an unknown time"
          : `${plural(peer.lastSeenDaysAgo, "day")} ago`;
      lines.push(`- **${escapeInline(peer.who ?? "unattributed")}** — last seen ${when}`);
    }
  }
  if (brief.peersClear > 0) {
    lines.push("", `${plural(brief.peersClear, "peer")} reported no recent activity.`);
  }

  // Rendered, never run. Output is a suggestion, never an applied edit — the
  // rule the SCM trio already follows.
  if (brief.cleanupAction !== null) {
    lines.push(
      "",
      `Suggested cleanup: ${codeSpan(brief.cleanupAction)}`,
      "",
      "_Nimbus never performs this. Run it yourself if you agree._",
    );
  }
  if (brief.proposalSuppressed) {
    lines.push("", "_No cleanup proposed: the agent suppressed it._");
  }
  return `${lines.join("\n")}${gapsFooter(brief)}`;
}

function preflightHeadline(brief: PreflightBrief, target: string): string {
  if (brief.anyFailed) return `Not safe to deploy ${target}: a downstream check failed.`;
  if (brief.anyIncomplete) return `Inconclusive for ${target}: some downstreams did not report.`;
  return `No failures reported for ${target}.`;
}

export function renderPreflight(brief: PreflightBrief): string {
  const target = `${codeSpan(brief.query.ref)} in ${codeSpan(brief.query.namespace)}`;
  const headline = preflightHeadline(brief, target);
  if (brief.downstreams.length === 0) {
    return `${headline}\n\nNo downstreams answered, so nothing was actually checked.${gapsFooter(brief)}`;
  }
  const lines = brief.downstreams.map(
    (d) =>
      `- **${escapeInline(d.who ?? d.peerId)}** — ${PREFLIGHT_STATUS[d.status]}: ${escapeInline(d.summary)}`,
  );
  return `${headline}\n${lines.join("\n")}${gapsFooter(brief)}`;
}
