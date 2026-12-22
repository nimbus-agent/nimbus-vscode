import type {
  IncidentDerivedProposal,
  IncidentProposal,
  IncidentProposalsResult,
} from "@nimbus-dev/client";
import { redactAddresses } from "../email-shaped.js";
import { redactJson } from "../extensions/render.js";
import { fenceFor, proseLine, stripLineControls } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { isRecordId } from "./remediate.js";

// Pure: the record tab's *Remediation proposals* section, from a
// proposals read that stored nothing. Every Gateway string is
// escaped with addresses replaced; an input is fenced JSON, cut. A command
// line is text to copy, shown only for a well-formed record and proposal id.
// No `vscode`.

export type ProposalsSection =
  | { kind: "read"; result: IncidentProposalsResult }
  | { kind: "failed" }
  | { kind: "stored" };

export const PROPOSALS_FAILED = "The proposals could not be read.";
export const PROPOSALS_STORED =
  "This Gateway stored the proposals when the editor listed them; update the Nimbus Gateway.";
export const PROPOSALS_NONE = "Nothing to propose for this incident.";

const HEADING = "## Remediation proposals";
const PROPOSAL_ID = /^prp_[0-9a-f]{16}$/;
const GROUP_MAX = 50;
const INPUT_MAX = 2_000;
const TEXT_MAX = 200;

function text(s: string): string {
  return proseLine(redactAddresses(s), TEXT_MAX);
}

function fence(body: string, lang: string): string {
  const f = fenceFor(body);
  return `${f}${lang}\n${body}\n${f}`;
}

function inputBlock(input: unknown): string {
  const json = JSON.stringify(redactJson(input), null, 2) ?? "null";
  return fence(stripLineControls(json, INPUT_MAX), "json");
}

function headline(p: IncidentProposal | IncidentDerivedProposal): string {
  const target = p.evidence === null ? "target unknown" : text(p.evidence.target);
  const confidence = p.confidence === null ? "unknown" : String(p.confidence);
  return `**${text(p.kind)}** · ${target} · confidence ${confidence}`;
}

function reversibility(p: IncidentProposal): string {
  const parts = [
    p.reversibleIf === undefined ? text(p.reversibility) : `reversible if ${text(p.reversibleIf)}`,
  ];
  if (p.irreversibleReason !== null) parts.push(`irreversible: ${text(p.irreversibleReason)}`);
  return parts.join(" · ");
}

function storedRow(recordId: string, p: IncidentProposal, now: number): string {
  const lines = [
    `${headline(p)} · ${reversibility(p)}`,
    `Status ${text(p.status)} · expires ${formatTabTime(now, p.expiresAtMs)} · ${p.undoable ? "undoable" : "not undoable"}`,
  ];
  const blocks = [lines.join("  \n")];
  if (isRecordId(recordId) && PROPOSAL_ID.test(p.id)) {
    blocks.push(fence(`nimbus incident remediate ${recordId} --pick ${p.id} --dry-run`, "sh"));
  }
  blocks.push(inputBlock(p.input));
  return blocks.join("\n\n");
}

function derivedRow(recordId: string, p: IncidentDerivedProposal): string {
  const how = isRecordId(recordId)
    ? `Stored when you run \`nimbus incident remediate ${recordId}\` at the terminal.`
    : "Stored when you run nimbus incident remediate at the terminal.";
  return [`${headline(p)}  \n${how}`, inputBlock(p.input)].join("\n\n");
}

function unavailableRow(u: IncidentProposalsResult["unavailable"][number]): string {
  const app = u.app === undefined ? "" : ` (${text(u.app)})`;
  return `- **${text(u.kind)}**: ${text(u.reason)}${app}`;
}

/** A group's heading, its first 50 rendered rows (joined by `join`), and a count of the rest. */
function group<T>(
  heading: string,
  rows: readonly T[],
  render: (r: T) => string,
  join = "\n\n",
): string[] {
  if (rows.length === 0) return [];
  const shown = rows.slice(0, GROUP_MAX).map(render);
  const more = rows.length - shown.length;
  return [heading, shown.join(join), ...(more > 0 ? [`${more} more not shown.`] : [])];
}

export function renderProposals(recordId: string, s: ProposalsSection, now: number): string {
  if (s.kind === "failed") return `${HEADING}\n\n${PROPOSALS_FAILED}`;
  if (s.kind === "stored") return `${HEADING}\n\n${PROPOSALS_STORED}`;
  const r = s.result;
  const stored = [...r.proposals].sort((a, b) => b.createdAtMs - a.createdAtMs);
  const derived = r.derived ?? [];
  const parts = [
    ...group("### Stored", stored, (p) => storedRow(recordId, p, now)),
    ...group("### Not stored yet", derived, (p) => derivedRow(recordId, p)),
    ...group("### Could not be proposed", r.unavailable, unavailableRow, "\n"),
  ];
  if (parts.length === 0) return `${HEADING}\n\n${PROPOSALS_NONE}`;
  return [HEADING, ...parts].join("\n\n");
}
