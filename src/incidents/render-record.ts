// The incident record tab: the extension's own header over the Gateway's stored
// Markdown, which is shown inside a code block, never as live Markdown. Pure: no `vscode`.

import type { IncidentGetResult, IncidentRecordDetail, IncidentVersion } from "@nimbus-dev/client";
import {
  fenceFor,
  inlineCode,
  oneLine,
  plainLine,
  proseLine,
  stripLineControls,
} from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { isRecordId, remediationMarkdown } from "./remediate.js";
import { type ProposalsSection, renderProposals } from "./render-proposals.js";

const RECORD_MAX = 64_000;
const CASCADE_MAX = 8_000;

/** `Incident <id>.md` for a record id (a safe URI segment), else `Incident record.md`. */
export function recordTitle(id: string): string {
  return isRecordId(id) ? `Incident ${id}.md` : "Incident record.md";
}

function fenced(text: string, max: number): string {
  const body = stripLineControls(text, max);
  const fence = fenceFor(body);
  return `${fence}markdown\n${body}\n${fence}`;
}

function versionLines(versions: IncidentVersion[], now: number): string[] {
  const sorted = [...versions].sort((a, b) => b.version - a.version);
  const total = sorted.length;
  return sorted.map((v) => {
    const label = total === 1 ? `Version ${v.version} of ${total}` : `Version ${v.version}`;
    const sha = inlineCode(oneLine(v.sha256).slice(0, 12));
    return `- ${label} · assembled ${formatTabTime(now, v.assembledAtMs)} · ${sha}`;
  });
}

/** `proposals` present only on a Gateway that lists them without storing: its section precedes the terminal one. */
export function renderRecord(
  d: IncidentRecordDetail,
  now: number,
  advisory = false,
  proposals?: ProposalsSection,
): string {
  const s = d.summary;
  const parts: string[] = [`# ${proseLine(s.title, 200)}`];
  const severity = s.severity === null ? "no severity" : proseLine(s.severity, 200);
  const service = proseLine(s.service ?? s.triggerService, 200);
  parts.push(
    `${proseLine(s.status, 200)} · ${severity} · ${service} · ${proseLine(s.triggerService, 200)}`,
    `Opened ${formatTabTime(now, s.openedAtMs)} · assembled ${formatTabTime(now, s.assembledAtMs)} · checked ${formatTabTime(now, s.checkedAtMs)}.`,
    `Record ${inlineCode(oneLine(s.id))} · trigger item ${inlineCode(oneLine(s.triggerItemId))}`,
  );
  if (!d.triggerStillIndexed) {
    parts.push(
      "The item that triggered this incident is no longer in the index; the record is what was assembled before it went.",
    );
  }
  parts.push(
    versionLines(d.versions, now).join("\n"),
    proposals === undefined ? "" : renderProposals(s.id, proposals, now),
    remediationMarkdown(s.id, advisory, proposals !== undefined),
    "As the Gateway assembled it:",
    fenced(d.markdown, RECORD_MAX),
  );
  const c: unknown = d.cascade;
  if (typeof c === "object" && c !== null && "markdown" in c && typeof c.markdown === "string") {
    parts.push("Where it sits among open incidents (live):", fenced(c.markdown, CASCADE_MAX));
  }
  return `${parts.filter((p) => p !== "").join("\n\n")}\n`;
}

/** A notification's text; the Gateway's parts of it (the id, an unknown reason) are clamped, not the sentence. */
export function recordMissingMessage(r: Extract<IncidentGetResult, { record: null }>): string {
  if (r.reason === "no_item") {
    return "No incident record is stored for this id any more. Refresh the Incidents view.";
  }
  if (r.reason === "not_assembled") {
    const id = r.triggerItemId === undefined ? undefined : plainLine(r.triggerItemId, 80);
    const item = id === undefined ? "" : ` Trigger item: ${id}.`;
    return `The Gateway has not assembled a record for this incident yet.${item}`;
  }
  return plainLine(r.reason, 80);
}
