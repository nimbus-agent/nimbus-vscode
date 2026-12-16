import type {
  ChangelogBrief,
  ConflictBrief,
  DecisionsBrief,
  GapNote,
  GhostBrief,
  GlossaryBrief,
  HuddleBrief,
  JanitorBrief,
  OwnershipBrief,
  PreflightBrief,
  WhyBrief,
} from "@nimbus-dev/client";

import { safeExternalUrl } from "../branch/safety.js";
import { escapeInline, inlineCode, oneLine, plainLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";

// Pure brief → markdown. Sink-agnostic by design: the editor surfaces pipe these
// strings into a read-only tab, the chat participant pipes the same strings into
// sink.markdown. One renderer, two sinks.

const LANE_HEADINGS: Record<WhyBrief["findings"][number]["lane"], string> = {
  authorship: "Authorship",
  pull_request: "Pull request",
  ticket: "Ticket",
  discussion: "Discussion",
  driver: "Driver",
  downstream: "Downstream",
};

// Shared with the chat participant's ops commands so a data gap reads the same
// wherever a brief is rendered. A thin brief must never read as a confident one.
export function gapsFooter(brief: {
  gaps: readonly { detail: string; remediation?: string }[];
}): string {
  if (brief.gaps.length === 0) return "";
  const parts = brief.gaps.map((g) => {
    const remediation = g.remediation === undefined ? "" : escapeInline(g.remediation);
    const suffix = remediation.length > 0 ? ` (${remediation})` : "";
    return `${escapeInline(g.detail)}${suffix}`;
  });
  return `\n\n_Data gaps: ${parts.join("; ")}_`;
}

/**
 * Gap text made one line and clamped at 500, as the newer tab renderers treat all
 * other Gateway prose. `gapsFooter` escapes it afterwards. Run after
 * `withoutFlagAdvice`, so detection and the log see the whole text.
 */
export function clampGaps(gaps: GapNote[]): GapNote[] {
  return gaps.map((g) =>
    g.remediation === undefined
      ? { ...g, detail: plainLine(g.detail, 500) }
      : { ...g, detail: plainLine(g.detail, 500), remediation: plainLine(g.remediation, 500) },
  );
}

/** The gaps of a brief that are safe to read: a string `detail`, and a string or absent `remediation`. */
export function gapNotes(v: unknown): GapNote[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (g): g is GapNote =>
      typeof g === "object" &&
      g !== null &&
      typeof (g as { detail?: unknown }).detail === "string" &&
      ((g as { remediation?: unknown }).remediation === undefined ||
        typeof (g as { remediation?: unknown }).remediation === "string"),
  );
}

export const FLAG_NOTE =
  "The Gateway left a note that refers to a terminal option; it is in the Nimbus log.";

/** What a tab renderer returns: the Markdown, and the Gateway notes it replaced, for the caller to log. */
export type RenderedBrief = { markdown: string; redacted: string[] };

const FLAG_ADVICE = /--(?:person|service|team)(?![A-Za-z-])/;

/**
 * A gap that tells the user to pass a terminal flag cannot be acted on in the editor.
 * The first such gap becomes `FLAG_NOTE`; later ones are dropped; every original is
 * returned (one line each) so the caller can log it.
 */
export function withoutFlagAdvice(gaps: readonly GapNote[]): {
  gaps: GapNote[];
  redacted: string[];
} {
  const kept: GapNote[] = [];
  const redacted: string[] = [];
  let noted = false;
  for (const g of gaps) {
    const remediation = g.remediation;
    const hit =
      FLAG_ADVICE.test(g.detail) || (remediation !== undefined && FLAG_ADVICE.test(remediation));
    if (!hit) {
      kept.push(g);
      continue;
    }
    const rem = remediation === undefined ? "" : ` (${oneLine(remediation)})`;
    redacted.push(`${oneLine(g.detail)}${rem}`);
    if (!noted) {
      noted = true;
      kept.push({ category: g.category, detail: FLAG_NOTE });
    }
  }
  return { gaps: kept, redacted };
}

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

export function renderWhy(brief: WhyBrief): string {
  const line = brief.query.line === null ? "" : `:${brief.query.line}`;
  const target = `\`${brief.query.ref}${line}\``;
  // subject.repoRoot is an absolute path on this machine. It is displayed
  // locally, not sent, but echoing it into a tab the user may paste elsewhere
  // leaks it just the same — so only symbol and filePath are rendered.
  const symbol =
    brief.subject?.symbol === null || brief.subject?.symbol === undefined
      ? ""
      : ` (\`${brief.subject.symbol}\`)`;
  if (brief.findings.length === 0) {
    return `No history found for ${target}${symbol}.${gapsFooter(brief)}`;
  }
  const lanes = new Map<string, string[]>();
  for (const f of brief.findings) {
    const heading = LANE_HEADINGS[f.lane];
    const label = f.url === null ? `**${f.title}**` : `[${f.title}](${f.url})`;
    const entry = f.detail.length > 0 ? `- ${label} — ${f.detail}` : `- ${label}`;
    lanes.set(heading, [...(lanes.get(heading) ?? []), entry]);
  }
  const sections = [...lanes].map(([heading, entries]) => `### ${heading}\n${entries.join("\n")}`);
  return `Why ${target}${symbol}:\n\n${sections.join("\n\n")}${gapsFooter(brief)}`;
}

export function renderGhost(brief: GhostBrief): string {
  const target = `\`${brief.query.file}\``;
  if (brief.findings.length === 0) {
    return `No knowledge-holder signals found for ${target} in the local index.${gapsFooter(brief)}`;
  }
  const lines = brief.findings.map((f) => {
    const who = f.expert ?? "unattributed";
    const context = f.context.length === 0 ? "" : ` — ${plural(f.context.length, "related item")}`;
    return `- **${who}** — ${f.rank} confidence, contact ${f.suggestedContact}${context}`;
  });
  return `Who knew ${target}:\n${lines.join("\n")}${gapsFooter(brief)}`;
}

export function renderConflicts(brief: ConflictBrief, now: number): string {
  const target = `\`${brief.query.file}\``;
  if (brief.collisions.length === 0) {
    return `Nobody else is touching ${target} right now.${gapsFooter(brief)}`;
  }
  const lines = brief.collisions.map((c) => {
    const who = c.who ?? "unattributed";
    const kind = c.collisionType.replaceAll("_", " ");
    const when = formatRelativeTime(now, c.modifiedAt);
    return `- **${who}** — ${kind} in ${c.service}, ${when}: ${c.title}`;
  });
  return `Also touching ${target}:\n${lines.join("\n")}${gapsFooter(brief)}`;
}

export function renderHuddle(brief: HuddleBrief, now: number): string {
  if (brief.contributions.length === 0) {
    return `Nothing to huddle about in this window.${gapsFooter(brief)}`;
  }
  const blocks = brief.contributions.map((c) => {
    const who = c.who ?? "unattributed";
    const counts: string[] = [];
    if (c.prs.length > 0) counts.push(plural(c.prs.length, "PR"));
    if (c.tickets.length > 0) counts.push(plural(c.tickets.length, "ticket"));
    if (c.incidents.length > 0) counts.push(plural(c.incidents.length, "incident"));
    const items = [...c.prs, ...c.tickets, ...c.incidents].map(
      (i) => `  - ${i.title} (${i.service}, ${formatRelativeTime(now, i.modifiedAt)})`,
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
  const target = `\`${brief.query.resourceRef}\``;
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
      lines.push(`- **${peer.who ?? "unattributed"}** — last seen ${when}`);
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
      `Suggested cleanup: \`${brief.cleanupAction}\``,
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
  const target = `\`${brief.query.ref}\` in \`${brief.query.namespace}\``;
  const headline = preflightHeadline(brief, target);
  if (brief.downstreams.length === 0) {
    return `${headline}\n\nNo downstreams answered, so nothing was actually checked.${gapsFooter(brief)}`;
  }
  const lines = brief.downstreams.map(
    (d) => `- **${d.who ?? d.peerId}** — ${PREFLIGHT_STATUS[d.status]}: ${d.summary}`,
  );
  return `${headline}\n${lines.join("\n")}${gapsFooter(brief)}`;
}

type OwnershipTarget = NonNullable<OwnershipBrief["target"]>;

// Every string below comes from the Gateway or the service catalog. Bare text
// goes through `escapeInline`; a value shown as code goes into a code span
// sized by `inlineCode`, on one line, since escapes are literal inside one.
function codeValue(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping controls is the point
  return inlineCode(text.replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f]/g, ""));
}

function ownershipTarget(view: OwnershipTarget): string {
  const owners =
    view.owners.length === 0
      ? ["- no owners recorded"]
      : view.owners.map((o) => {
          const share = `${Math.round(o.share * 100)}%`;
          return `- **${escapeInline(o.label)}** — ${share}${o.resolved ? "" : " (not matched to a person)"}`;
        });
  const ofTotal = view.ownerCount === null ? "" : ` of ${view.ownerCount}`;
  const more =
    view.truncated === true ? [`_Showing the top ${view.owners.length}${ofTotal}._`] : [];
  return [codeValue(view.displayPath), ...owners, ...more].join("\n");
}

function ownershipService(service: NonNullable<OwnershipBrief["service"]>): string {
  if ("ambiguous" in service) {
    return `Service: this repository is bound to more than one — ${service.ambiguous.map((s) => codeValue(s)).join(", ")}.`;
  }
  const owners = service.owners ?? [];
  const who =
    owners.length === 0
      ? "no owners recorded"
      : owners.map((o) => escapeInline(o.value)).join(", ");
  return `Service ${codeValue(service.id)}: ${who}`;
}

// Only `no_match` says a path has no CODEOWNERS owner. Every other non-found
// status means the answer is unknown, and must never read as "unowned".
function ownershipCodeowners(answer: NonNullable<OwnershipBrief["codeowners"]>): string {
  switch (answer.status) {
    case "found":
      return `CODEOWNERS: ${answer.owners.map(escapeInline).join(", ")} (${codeValue(answer.file)}, line ${answer.line})`;
    case "no_match":
      return `CODEOWNERS: no CODEOWNERS rule matches this path (${codeValue(answer.file)}).`;
    case "fetch_failed":
      return `CODEOWNERS: not checked — the file could not be fetched (${escapeInline(answer.detail)}).`;
    case "no_file":
      return "CODEOWNERS: not checked — the repository has no CODEOWNERS file the index knows of.";
    case "not_fetched":
      return "CODEOWNERS: not checked — the file has not been fetched yet.";
    case "not_bound":
      return "CODEOWNERS: not checked — this path is not bound to a repository.";
    case "unsupported_provider":
      return "CODEOWNERS: not checked — the repository's provider is not supported.";
    case "no_repo":
      return "CODEOWNERS: not checked — no repository was found for this path.";
    default: {
      const exhaustive: never = answer;
      return exhaustive;
    }
  }
}

export function renderOwnership(brief: OwnershipBrief): string {
  const sections: string[] = [];
  if (brief.target === null) {
    const asked = brief.query.path ?? brief.query.service ?? brief.query.itemUrl;
    sections.push(
      asked === null
        ? "The request resolved to nothing in the index."
        : `${codeValue(asked)} resolved to nothing in the index.`,
    );
  } else {
    sections.push(ownershipTarget(brief.target));
  }
  if (brief.parentDirectory !== null) {
    sections.push(`Parent directory:\n${ownershipTarget(brief.parentDirectory)}`);
  }
  if (brief.service !== null) sections.push(ownershipService(brief.service));
  if (brief.codeowners !== undefined && brief.codeowners !== null) {
    sections.push(ownershipCodeowners(brief.codeowners));
  }
  const c = brief.coverage;
  sections.push(
    `_Coverage: ${c.rootsCovered} of ${c.rootsTotal} roots, ${c.filesCovered} files, ${c.servicesBound} services bound._`,
  );
  return `Who owns this:\n\n${sections.join("\n\n")}${gapsFooter(brief)}`;
}

type DecisionEntry = DecisionsBrief["entries"][number];

// Decision text is extracted from third-party content (PRs, ADRs, chat), so it
// is escaped, and only an http(s) evidence URL becomes a link.
function evidenceLink(e: DecisionEntry["evidence"][number]): string {
  const label = escapeInline(e.label);
  const url = safeExternalUrl(e.url);
  return url === undefined ? label : `[${label}](${url})`;
}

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
    lines.push(`  - Evidence: ${e.evidence.map((ev) => evidenceLink(ev)).join(", ")}`);
  }
  return lines.join("\n");
}

export function renderDecisions(brief: DecisionsBrief, now: number): string {
  const scope =
    brief.query.service === null
      ? "all services"
      : `service \`${escapeInline(brief.query.service)}\``;
  const s = brief.stats;
  const stats = `_${plural(s.total, "decision")} known (${s.extracted} extracted, ${s.pending} pending, ${s.vetoed} vetoed)._`;
  const body =
    brief.entries.length === 0
      ? `No decisions found for ${scope}.`
      : brief.entries.map((e) => decisionBlock(e, now)).join("\n");
  return `Decisions for ${scope}:\n\n${body}\n\n${stats}${gapsFooter(brief)}`;
}

type GlossaryEntryRow = GlossaryBrief["entries"][number];

function glossaryEntry(e: GlossaryEntryRow, full: boolean): string {
  const head = `- **${escapeInline(e.term)}** — in ${plural(e.docFreq, "document")}, across ${plural(e.serviceSpread, "service")}`;
  const lines = [head];
  if (e.definition === null || e.definition.length === 0) {
    lines.push("  - No definition yet.");
  } else {
    const sourceSuffix =
      e.definitionSource === null ? "" : ` _(${escapeInline(e.definitionSource)})_`;
    lines.push(`  - ${escapeInline(e.definition)}${sourceSuffix}`);
  }
  if (full) {
    if (e.synonyms.length > 0) {
      lines.push(`  - Also called: ${e.synonyms.map((s) => escapeInline(s)).join(", ")}`);
    }
    if (e.nearMisses.length > 0) {
      lines.push(
        `  - Not to be confused with: ${e.nearMisses.map((s) => escapeInline(s)).join(", ")}`,
      );
    }
    if (e.topSources.length > 0) {
      const links = e.topSources.map((s) => {
        const url = safeExternalUrl(s.url);
        const title = escapeInline(s.title);
        return url === undefined ? title : `[${title}](${url})`;
      });
      lines.push(`  - Sources: ${links.join(", ")}`);
    }
  }
  return lines.join("\n");
}

function glossaryStats(brief: GlossaryBrief): string {
  const s = brief.stats;
  const parts = [`${s.total} known`];
  if (s.hidden !== undefined) parts.push(`${s.hidden} hidden`);
  parts.push(`${s.manual} manual`);
  if (s.agent !== undefined) parts.push(`${s.agent} agent-captured`);
  parts.push(`${s.pending} pending`, `${s.vetoed} vetoed`);
  return `_Glossary: ${parts.join(", ")}._`;
}

function renderGlossaryTerm(brief: GlossaryBrief, term: string | undefined): string {
  if (brief.entries.length === 0) {
    return `**${term ?? "That term"}** is not in the glossary.`;
  }
  const header = brief.matchedVia === "synonym" ? "Matched _(matched as a synonym)_.\n\n" : "";
  const entriesText = brief.entries.map((e) => glossaryEntry(e, true)).join("\n");
  return `${header}${entriesText}`;
}

export function renderGlossary(brief: GlossaryBrief): string {
  const stats = glossaryStats(brief);
  const term = brief.query.term === null ? undefined : escapeInline(brief.query.term);
  let body: string;
  if (brief.mode === "miss") {
    const suggestionLines = brief.suggestions.map((s) => `- ${escapeInline(s)}`).join("\n");
    const suggestions =
      brief.suggestions.length === 0 ? "" : `\n\nDid you mean:\n${suggestionLines}`;
    body = `**${term ?? "That term"}** is not in the glossary.${suggestions}`;
  } else if (brief.mode === "term") {
    body = renderGlossaryTerm(brief, term);
  } else if (brief.entries.length === 0) {
    body = "The glossary is empty.";
  } else {
    body = `Glossary terms:\n\n${brief.entries.map((e) => glossaryEntry(e, false)).join("\n")}`;
  }
  return `${body}\n\n${stats}${gapsFooter(brief)}`;
}

type ChangelogRow = ChangelogBrief["mergedPrs"][number];

function changelogLane(
  heading: string,
  noun: string,
  suffix: string,
  rows: readonly ChangelogRow[],
  total: number,
  now: number,
): string {
  // The suffix follows the pluralised noun: "2 incidents opened", not "2 incident openeds".
  const counted = `${plural(total, noun)}${suffix}`;
  const count = rows.length === total ? counted : `${counted} (showing ${rows.length})`;
  if (rows.length === 0 && total === 0) return `### ${heading}\n_None in this window._`;
  const lines = rows.map((r) => {
    const url = safeExternalUrl(r.url);
    const title = escapeInline(r.title);
    const label = url === undefined ? title : `[${title}](${url})`;
    return `- ${label} — ${escapeInline(r.service)}, ${formatRelativeTime(now, r.atMs)}`;
  });
  return `### ${heading}\n${count}\n${lines.join("\n")}`.trimEnd();
}

export function renderChangelog(brief: ChangelogBrief, now: number): string {
  const scope =
    brief.query.service === null
      ? "all services"
      : `service \`${escapeInline(brief.query.service)}\``;
  const c = brief.counts;
  const lanes = [
    changelogLane("Merged PRs", "merged PR", "", brief.mergedPrs, c.mergedPrs, now),
    changelogLane("Deployments", "deployment", "", brief.deployments, c.deployments, now),
    changelogLane(
      "Incidents opened",
      "incident",
      " opened",
      brief.incidentsOpened,
      c.incidentsOpened,
      now,
    ),
    changelogLane(
      "Incidents resolved",
      "incident",
      " resolved",
      brief.incidentsResolved,
      c.incidentsResolved,
      now,
    ),
  ];
  const notes: string[] = [];
  if (brief.nonGithubMergedPrs > 0) {
    notes.push(
      `${plural(brief.nonGithubMergedPrs, "merged PR")} on a forge that records no merge time are not counted`,
    );
  }
  if (brief.indexTimedCount > 0) {
    notes.push(
      `${brief.indexTimedCount} ${brief.indexTimedCount === 1 ? "entry" : "entries"} dated by when the index last wrote it, which can sit in the wrong window`,
    );
  }
  const footer = notes.length === 0 ? "" : `\n\n_${notes.join("; ")}._`;
  return `What changed lately in ${scope}:\n\n${lanes.join("\n\n")}${footer}${gapsFooter(brief)}`;
}
