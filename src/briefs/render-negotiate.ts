import type { GapNote, NegotiateBrief } from "@nimbus-dev/client";
import { inlineCode, mdLink, oneLine, plainLine, proseLine } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import {
  clampGaps,
  gapNotes,
  gapsFooter,
  type RenderedBrief,
  withoutFlagAdvice,
} from "./render.js";
import { whoLines } from "./render-self.js";

// `My contribution record.md`, from the structured `NegotiateBrief`. Pure. The record
// is about the user only; `subject.personId` is never rendered, an e-mail-shaped name
// is never shown, and a local directory path is never pasted. Every field is guarded,
// so an odd Gateway shape degrades to less text rather than a throw.

type Safe = (u: string) => string | undefined;
type Rec = Record<string, unknown>;

export const OTHER_SUBJECT =
  "Nimbus returned a contribution record about someone other than you. The editor shows only your own; nothing of it was opened.";

export const UNRESOLVED_SELF =
  "Nimbus could not tell which indexed person you are, so no contribution could be counted — not a record of nothing. The contribution record finds you only through `git config user.email` on the Gateway's machine — make it the address your commits use — or through an OS user name equal to your indexed GitHub login. It does not read `me_person_id` under `[user]` yet, so setting that, which fixes your standup, does not fix this.";

const NOT_MEASURED = "Could not be measured — the data gaps below say why.";
const DAY_MS = 86_400_000;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const count = (v: unknown): string => {
  const n = num(v);
  return n === null ? "unknown" : String(n);
};
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];

function isAbsoluteLabel(s: string): boolean {
  return s.startsWith("/") || s.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(s);
}

/** "(merge state known for C of T)" only when the aggregate covered less than it should. */
function coverage(v: unknown, what: string): string {
  if (!isRec(v)) return "";
  const covered = num(v.covered);
  const total = num(v.total);
  if (covered === null || total === null || covered >= total) return "";
  return ` (${what} for ${covered} of ${total})`;
}

function agentActions(v: unknown): string {
  if (!isRec(v)) return "";
  const parts: string[] = [];
  const excluded = num(v.excluded) ?? 0;
  const unmatched = num(v.unmatched) ?? 0;
  if (excluded > 0) parts.push(`${excluded} excluded as made by an agent`);
  if (unmatched > 0) parts.push(`${unmatched} more may be`);
  return parts.join("; ");
}

function evidence(v: unknown, safe: Safe): string[] {
  if (!isRec(v)) return [];
  const refs = Array.isArray(v.refs) ? v.refs.filter(isRec) : [];
  const out = refs.map((r) => {
    const title = typeof r.title === "string" ? proseLine(r.title, 200) : "";
    return `- ${mdLink(title || "(untitled)", typeof r.url === "string" ? r.url : null, safe)}`;
  });
  const total = num(v.total);
  if (total !== null && total > refs.length) out.push(`- and ${total - refs.length} more`);
  return out;
}

function lane(heading: string, v: unknown, build: (r: Rec) => string[], safe: Safe): string[] {
  const out = [`## ${heading}`, ""];
  if (!isRec(v)) return [...out, NOT_MEASURED, ""];
  const lines = build(v);
  const agents = agentActions(v.agentActions);
  if (agents !== "") lines.push(`${agents}.`);
  const refs = evidence(v.evidence, safe);
  const body = [...lines.flatMap((l) => [l, ""]), ...refs];
  return [...out, ...body, ...(refs.length > 0 ? [""] : [])];
}

function authored(r: Rec): string[] {
  const merged = `merged ${count(r.merged)}${coverage(r.mergedCoverage, "merge state known")}`;
  const lines = [`Pull requests authored: ${count(r.count)}; ${merged}.`];
  const s = r.stats;
  if (isRec(s)) {
    const size = `+${count(s.additions)} −${count(s.deletions)} across ${count(s.changedFiles)} files — a diffstat, not the diff`;
    lines.push(`${size}${coverage(r.statsCoverage, "size known")}.`);
  } else {
    lines.push("Size unknown.");
  }
  return lines;
}

function reviewed(r: Rec): string[] {
  const split = `approved ${count(r.approved)}, changes requested ${count(r.changesRequested)}, other or unknown ${count(r.otherOrUnknown)}`;
  return [`Pull requests reviewed: ${count(r.count)} — ${split}.`];
}

function tickets(r: Rec): string[] {
  const closed = `closed by a pull request you authored ${count(r.closedByAuthoredPr)}`;
  return [`Tickets: opened ${count(r.opened)}, ${closed}.`];
}

function incidents(r: Rec): string[] {
  const lines = [`Incidents: resolved ${count(r.resolved)}, assigned ${count(r.assigned)}.`];
  const unattributable = num(r.unattributable) ?? 0;
  if (unattributable > 0) {
    lines.push(
      `${unattributable} incidents in the window carry no person, so they cannot be attributed to anyone.`,
    );
  }
  const errors = num(r.errorIssuesAssigned) ?? 0;
  if (errors > 0) lines.push(`${errors} Sentry issues assigned (not counted as incident work).`);
  return lines;
}

function decisions(r: Rec): string[] {
  const lines = [`Decisions: authored ${count(r.authored)}.`];
  const unattributable = num(r.unattributable) ?? 0;
  if (unattributable > 0) lines.push(`${unattributable} decisions in the window have no author.`);
  return lines;
}

function writing(r: Rec): string[] {
  const parts = `docs ${count(r.docs)}, notes ${count(r.notes)}, messages ${count(r.messages)}`;
  return [`Writing: ${parts}.`];
}

/** An id, service or name from the Gateway as inline code, clamped. */
const codeOf = (s: string): string => inlineCode(plainLine(s, 200));

/** The absolute-path test runs on the whole normalised text, before the clamp. */
function directoryLabel(d: string): string {
  return isAbsoluteLabel(oneLine(d)) ? "(a repository root)" : codeOf(d);
}

function ownership(r: Rec, now: number): string[] {
  const services = strings(r.services).map(codeOf);
  const dirs = strings(r.directories).map(directoryLabel);
  const lines = [
    `Services: ${services.length > 0 ? services.join(", ") : "none recorded"}.`,
    `Directories: ${dirs.length > 0 ? dirs.join(", ") : "none recorded"}${r.truncated === true ? " (the first 50)" : ""}.`,
  ];
  const at = num(r.lastPassAt);
  lines.push(
    at === null
      ? "The ownership pass has never run."
      : `Ownership is as of the ownership pass ${formatTabTime(now, at)}.`,
  );
  return lines;
}

function sources(v: unknown): string[] {
  if (!isRec(v)) return [];
  const out: string[] = [];
  if (v.personalDocsConfigured === false) {
    const key = typeof v.personalDocsConfigKey === "string" ? oneLine(v.personalDocsConfigKey) : "";
    const named = key === "" ? "" : ` (${codeOf(key)} in nimbus.toml)`;
    out.push(`No personal documents are configured${named}.`);
  }
  const recognised = strings(v.personalDocsRecognised).map(codeOf);
  if (recognised.length > 0) out.push(`Personal documents recognised: ${recognised.join(", ")}.`);
  const unrecognised = strings(v.personalDocsUnrecognised).map(codeOf);
  if (unrecognised.length > 0)
    out.push(`Configured but matched nothing: ${unrecognised.join(", ")}.`);
  return out.flatMap((l) => [l, ""]);
}

function header(query: Rec, unavailable: string[]): string[] {
  const since = num(query.sinceMs);
  const days = since === null ? "" : `, the last ${Math.round(since / DAY_MS)} days`;
  const out = [
    `Your contribution record${days}.`,
    "",
    "What the index can attribute to you, with the items behind each count — evidence for a conversation, not a measure of your work.",
    "",
  ];
  if (unavailable.length > 0) {
    out.push(
      `Not in the index at all: ${unavailable.map((s) => proseLine(s, 500)).join(", ")}.`,
      "",
    );
  }
  return out;
}

/**
 * The identity gaps of an unresolved self, withheld from the tab: their text
 * names a config key, so it goes to the log as redacted notes.
 */
function splitIdentityGaps(gaps: GapNote[]): { gaps: GapNote[]; redacted: string[] } {
  const isIdentity = (g: GapNote) => String(g.category) === "missing_user_identity";
  const redacted = gaps.filter(isIdentity).map((g) => {
    const rem = g.remediation === undefined ? "" : ` (${oneLine(g.remediation)})`;
    return `${oneLine(g.detail)}${rem}`;
  });
  return { gaps: gaps.filter((g) => !isIdentity(g)), redacted };
}

/** Who the record is about, then every lane. */
function recordLines(brief: Rec, subject: Rec, now: number, safeUrl: Safe): string[] {
  return [
    ...whoLines(
      typeof subject.displayName === "string" ? subject.displayName : null,
      typeof subject.source === "string" ? subject.source : "",
      {},
    ),
    ...lane("Pull requests authored", brief.authoredPrs, authored, safeUrl),
    ...lane("Pull requests reviewed", brief.reviewedPrs, reviewed, safeUrl),
    ...lane("Tickets", brief.tickets, tickets, safeUrl),
    ...lane("Incidents", brief.incidents, incidents, safeUrl),
    ...lane("Ownership", brief.ownership, (r) => ownership(r, now), safeUrl),
    ...lane("Decisions", brief.decisions, decisions, safeUrl),
    ...lane("Writing", brief.writing, writing, safeUrl),
  ];
}

export function renderNegotiate(
  b: NegotiateBrief,
  now: number,
  safeUrl: Safe,
): RenderedBrief | undefined {
  const brief = (isRec(b) ? b : {}) as Rec;
  const subject = isRec(brief.subject) ? brief.subject : {};
  if (subject.isOther === true) return undefined;
  const out = header(isRec(brief.query) ? brief.query : {}, strings(brief.unavailableEvidence));
  let gaps = gapNotes(brief.gaps);
  const redacted: string[] = [];
  if (subject.personId === null) {
    out.push(UNRESOLVED_SELF, "");
    const split = splitIdentityGaps(gaps);
    redacted.push(...split.redacted);
    gaps = split.gaps;
  } else {
    out.push(...recordLines(brief, subject, now, safeUrl));
  }
  const src = sources(brief.sources);
  if (src.length > 0) out.push("## Sources", "", ...src);
  const flagged = withoutFlagAdvice(gaps);
  redacted.push(...flagged.redacted);
  const footer = gapsFooter({ gaps: clampGaps(flagged.gaps) });
  return {
    markdown: `${out.join("\n").trimEnd()}${footer}\n`,
    redacted: redacted.map((x) => plainLine(x, 500)),
  };
}
