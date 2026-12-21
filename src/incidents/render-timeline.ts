// The incident timeline tab: the Gateway's completeness caveats first, then one line
// per event, then the same terminal block as the record tab. Pure: no `vscode`.

import type { IncidentTimelineEvent, IncidentTimelineResult } from "@nimbus-dev/client";
import { inlineCode, oneLine, proseLine } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { isRecordId, remediationMarkdown } from "./remediate.js";

const TEXT_MAX = 500;
const FIELD_MAX = 200;

/**
 * `Incident <id> — timeline.md` for a record id (a safe URI segment), else
 * `Incident timeline.md`; with a stored version, ` v<N>` before `.md`.
 */
export function timelineTitle(id: string, version?: number): string {
  const v = version === undefined ? "" : ` v${version}`;
  return isRecordId(id) ? `Incident ${id} — timeline${v}.md` : `Incident timeline${v}.md`;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function eventLine(e: IncidentTimelineEvent, now: number): string {
  const when = typeof e.atMs === "number" ? formatTabTime(now, e.atMs) : "unknown time";
  const head = `${when} · ${proseLine(str(e.source), FIELD_MAX)} · ${proseLine(str(e.kind), FIELD_MAX)}`;
  const observed = e.atBasis === "observed" ? " (when the index saw it)" : "";
  const itemId = oneLine(str(e.itemId));
  const ruleId = oneLine(str(e.rule));
  const item = itemId === "" ? "" : ` · ${inlineCode(itemId)}`;
  const rule = ruleId === "" ? "" : ` · rule ${inlineCode(ruleId)}`;
  return `${head}: ${proseLine(str(e.text), TEXT_MAX)}${observed}${item}${rule}`;
}

export function renderTimeline(t: IncidentTimelineResult, now: number, advisory = false): string {
  const parts: string[] = [];
  const version =
    t.version === t.currentVersion
      ? `Version ${t.version}`
      : `Version ${t.version} of ${t.currentVersion}`;
  parts.push(`# ${version}`);
  const notes: unknown[] = Array.isArray(t.notes) ? t.notes : [];
  const noteLines = notes.filter((n): n is string => typeof n === "string" && oneLine(n) !== "");
  if (noteLines.length > 0) {
    parts.push(
      [
        "What this timeline may be missing:",
        ...noteLines.map((n) => `- ${proseLine(n, TEXT_MAX)}`),
      ].join("\n"),
    );
  }
  const events: unknown[] = Array.isArray(t.events) ? t.events : [];
  const lines = events
    .filter((e): e is IncidentTimelineEvent => typeof e === "object" && e !== null)
    .map((e) => `- ${eventLine(e, now)}`);
  parts.push(
    lines.length > 0 ? lines.join("\n") : "The record has no timeline events.",
    remediationMarkdown(str(t.recordId), advisory),
  );
  return `${parts.join("\n\n")}\n`;
}
