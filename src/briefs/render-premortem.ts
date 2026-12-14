import type { PremortemBrief } from "@nimbus-dev/client";

import { escapeInline, inlineCode, oneLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import { gapsFooter } from "./render.js";

// Pure pre-mortem brief → markdown. Every Gateway string is escaped; what the
// pre-mortem WROTE (paused watchers) comes first, because it has consequences.

type Watcher = PremortemBrief["watchers"][number];

const WATCHER_GROUPS: readonly { state: string; heading: string }[] = [
  { state: "created", heading: "Created now (paused)" },
  { state: "already_present", heading: "Already there" },
  { state: "suppressed", heading: "Not re-created — you deleted these before" },
];

const RISK_LABELS: Readonly<Record<string, string>> = {
  cycle_time: "Cycle time",
  size_overrun: "Size overrun",
  review_drag: "Review drag",
  incident_coupling: "Incident coupling",
  abandonment: "Abandonment",
};

const text = (s: string): string => escapeInline(oneLine(s));

function formatDate(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "an unknown date" : d.toISOString().slice(0, 10);
}

function watcherLine(w: Watcher): string {
  return `- ${text(w.service)} · ${text(w.riskKind)} ${inlineCode(oneLine(w.watcherId))}`;
}

function renderWatchers(brief: PremortemBrief): string {
  const lines: string[] = ["## What was written"];
  if (brief.watchers.length === 0) {
    const because = brief.services.length === 0 ? " because no affected service was found" : "";
    lines.push(`No watchers were proposed${because}.`);
  } else {
    const known = new Set(WATCHER_GROUPS.map((g) => g.state));
    const groups: { heading: string; items: Watcher[] }[] = WATCHER_GROUPS.map((g) => ({
      heading: g.heading,
      items: brief.watchers.filter((w) => w.state === g.state),
    }));
    const unknownStates = [
      ...new Set(brief.watchers.filter((w) => !known.has(w.state)).map((w) => String(w.state))),
    ];
    for (const s of unknownStates) {
      groups.push({ heading: text(s), items: brief.watchers.filter((w) => w.state === s) });
    }
    for (const g of groups) {
      if (g.items.length === 0) continue;
      lines.push(`### ${g.heading}`, ...g.items.map(watcherLine));
    }
  }
  lines.push(
    "",
    `Watchers are listed, paused and resumed at the terminal (${inlineCode("nimbus watch list")}).`,
  );
  return lines.join("\n");
}

function renderEpic(brief: PremortemBrief): string {
  if (brief.epic === null) {
    return "## Epic\nPre-mortem does not cover this tracker — only Jira epics and Linear projects. Nothing was analysed.";
  }
  const linear = brief.epic.tracker === "linear" ? " (Linear project)" : "";
  return `## Epic\n${text(brief.epic.key)} — ${text(brief.epic.title)}${linear}`;
}

function renderServices(brief: PremortemBrief): string {
  const origin = brief.query.serviceOverrides === null ? "derived from the epic" : "overridden";
  const list = brief.services.length === 0 ? "none found" : brief.services.map(text).join(", ");
  return `## Services\n${list} (${origin})`;
}

function renderRisks(brief: PremortemBrief): string {
  if (brief.risks.length === 0) {
    return "## Risks\nNo risks — the cohort is empty or no service was found.";
  }
  const lines = brief.risks.map((r) => {
    const label = Object.hasOwn(RISK_LABELS, r.kind) ? RISK_LABELS[r.kind] : text(String(r.kind));
    const value = r.value === null ? " — not enough comparable history to say" : "";
    const young = r.expectationOnly ? " (an expectation for a young epic, not a comparison)" : "";
    return `- **${label}** — ${text(r.summary)}${value}${young}`;
  });
  return `## Risks\n${lines.join("\n")}`;
}

function renderCohort(brief: PremortemBrief): string {
  const { members, scannedCount, oldestResolvedAtMs } = brief.cohort;
  const lines = members.map((m) => {
    const status =
      m.statusCategory === "done" || m.statusCategory === "canceled"
        ? m.statusCategory
        : text(String(m.statusCategory));
    const kids = `${m.childCount} ${m.childCount === 1 ? "child" : "children"}`;
    return `- ${text(m.key)} — ${text(m.title)} · resolved ${formatDate(m.resolvedAtMs)} · ${status} · ${kids} · score ${m.score.toFixed(2)}`;
  });
  const oldest =
    oldestResolvedAtMs === null ? "" : `; oldest resolved ${formatDate(oldestResolvedAtMs)}`;
  lines.push(`_scanned ${scannedCount}${oldest}_`);
  return `## Comparable epics\n${lines.join("\n")}`;
}

function renderThemes(brief: PremortemBrief, now: number): string {
  if (brief.themes.length === 0) return "";
  const lines = brief.themes.map((t) => {
    const pct = `${Math.round(t.confidence * 100)}%`;
    const seen = Number.isNaN(new Date(t.lastSeenAt).getTime())
      ? "an unknown date"
      : formatRelativeTime(now, t.lastSeenAt);
    return `- ${text(t.label)} · ${text(t.service)} · ${text(String(t.status))} · ${pct} confidence · ${t.evidenceCount} evidence · last seen ${seen}`;
  });
  return `## Recurring themes\n${lines.join("\n")}`;
}

export function renderPremortem(brief: PremortemBrief, now: number): string {
  const sections = [
    renderWatchers(brief),
    renderEpic(brief),
    renderServices(brief),
    renderRisks(brief),
    renderCohort(brief),
    renderThemes(brief, now),
  ].filter((s) => s.length > 0);
  return `${sections.join("\n\n")}${gapsFooter(brief)}`;
}
