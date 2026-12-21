import type {
  IncidentDebtGap,
  IncidentDebtParams,
  IncidentDebtResult,
  IncidentDebtSymbol,
} from "@nimbus-dev/client";
import { redactAddresses } from "../email-shaped.js";
import { inlineCode, plainLine, proseLine } from "../markdown-text.js";
import { formatLocalDateTime, formatTabTime } from "../sidebar/relative-time.js";

// Pure: `Incident debt.md` — code tied to several incidents and untouched for a
// long time, from `incident.debt`. Every Gateway string is third-party text
// (incident titles, gap details), escaped onto one line with addresses
// replaced; a file is text, never a link, since its root is a path on the
// Gateway's machine. Reaches no model and writes nothing. No `vscode`.

export const DEBT_TITLE = "Incident debt.md";
export const DEBT_METHOD = "incident.debt";

const TEXT_MAX = 200;
const PATH_MAX = 300;

export interface DebtWindow {
  label: string;
  detail: string;
  params: IncidentDebtParams;
}

/** `since` must exceed `untouched`, or the Gateway answers `none` (`window_too_short`). */
export const DEBT_WINDOWS: readonly DebtWindow[] = [
  {
    label: "Last 90 days",
    detail: "incidents in the last 90 days, code untouched for 30 days",
    params: { since: 90, untouched: 30 },
  },
  {
    label: "Last year",
    detail: "incidents in the last year, code untouched for 180 days",
    params: {},
  },
  {
    label: "Last 2 years",
    detail: "incidents in the last 2 years, code untouched for 180 days",
    params: { since: 730 },
  },
];

/** Third-party text on one line: addresses replaced, then escaped. */
const said = (s: string, max = TEXT_MAX): string => proseLine(redactAddresses(s), max);

const plural = (n: number, one: string, many: string): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function symbolSection(s: IncidentDebtSymbol, now: number): string[] {
  const touched =
    s.lastTouchMs === null ? "before the history read" : formatTabTime(now, s.lastTouchMs);
  const out = [
    `## ${said(s.name)}`,
    "",
    `- **File:** ${inlineCode(plainLine(s.file, PATH_MAX))} under ${inlineCode(plainLine(s.root, PATH_MAX))}`,
    `- **Tied to:** ${plural(s.incidentCount, "incident", "incidents")}`,
    `- **Last touched:** ${touched}`,
  ];
  if (s.incidents.length > 0) {
    out.push(
      "",
      ...s.incidents.map((i) => `- ${said(i.title)} (opened ${formatLocalDateTime(i.openedAtMs)})`),
    );
  }
  const more = s.incidentCount - s.incidents.length;
  if (more > 0) out.push("", `${plural(more, "more incident", "more incidents")} not shown.`);
  return out;
}

/** The detail and any remediation; the category is the Gateway's internal code, as its CLI omits it. */
function gapLine(g: IncidentDebtGap): string {
  const fix =
    g.remediation === undefined || g.remediation.trim() === "" ? "" : ` ${said(g.remediation)}`;
  return `- ${said(g.detail)}${fix}`;
}

function statusSentence(r: IncidentDebtResult): string | undefined {
  switch (r.status) {
    case "ok":
      return undefined;
    case "none":
      return `Nothing qualified: no code was tied to ${plural(r.minIncidents, "incident", "incidents")} or more in the window and left untouched for ${r.untouchedDays} days.`;
    case "no_incidents":
      return `No incident records in the last ${r.windowDays} days, so there is nothing to tie code to.`;
    case "no_roots":
      return "The Gateway has no git-aware root configured, so it cannot tell when code was last touched.";
    default:
      return `The Gateway reported the status ${said(String(r.status), 60)}.`;
  }
}

export function renderDebt(r: IncidentDebtResult, now: number): string {
  const c = r.counts;
  const parts: string[] = [
    [
      `Code tied to at least ${plural(r.minIncidents, "incident", "incidents")} in the last ${r.windowDays} days whose file has gone ${r.untouchedDays} days without a commit, from the Gateway's incident records and \`git log\` on its machine.`,
      `Scanned ${plural(c.incidentsScanned, "incident record", "incident records")}, ${plural(c.rootsScanned, "root", "roots")} and ${plural(c.filesJudged, "file", "files")}.`,
    ].join("\n\n"),
  ];
  const sentence = statusSentence(r);
  if (sentence !== undefined) parts.push(sentence);
  for (const s of r.symbols) parts.push(symbolSection(s, now).join("\n"));
  if (r.omitted > 0) parts.push(`${r.omitted.toLocaleString("en-US")} more not shown.`);
  if (r.gaps.length > 0) {
    parts.push(["## What the scan may be missing", "", ...r.gaps.map(gapLine)].join("\n"));
  }
  return `${parts.join("\n\n")}\n`;
}
