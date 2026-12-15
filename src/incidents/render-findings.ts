// The incident findings tab: what the radar noticed and recorded, grouped by kind.
// Pure: no `vscode`.

import type { IncidentFindingsResult, IncidentRadarFinding } from "@nimbus-dev/client";
import {
  fenceFor,
  inlineCode,
  oneLine,
  plainLine,
  proseLine,
  safeTitlePart,
  stripLineControls,
} from "../markdown-text.js";
import { codeUnitCompare } from "../services/repo-urn.js";
import { formatTabTime } from "../sidebar/relative-time.js";

/** How many findings the tab asks for; getting exactly this many means there may be more. */
export const FINDINGS_LIMIT = 500;

const DETAIL_MAX = 4096;
const FIELD_MAX = 200;
const KIND_RANK = new Map([
  ["radar", 0],
  ["anomaly", 1],
]);

export type FindingsScope =
  | { kind: "all" }
  | { kind: "service"; service: string }
  | { kind: "unmapped" };

/** `Incident findings — <service>.md` for a service scope, else `Incident findings.md`. */
export function findingsTitle(scope: FindingsScope): string {
  if (scope.kind === "service") {
    const part = safeTitlePart(scope.service);
    if (part !== "") return `Incident findings — ${part}.md`;
  }
  return "Incident findings.md";
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function time(now: number, v: unknown): string {
  return formatTabTime(now, typeof v === "number" ? v : null);
}

function stamp(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : Number.NEGATIVE_INFINITY;
}

function detailJson(detail: unknown): string {
  let json: string | undefined;
  try {
    json = JSON.stringify(detail, null, 2);
  } catch {
    json = undefined;
  }
  return stripLineControls(json ?? "(no detail)", DETAIL_MAX);
}

function findingBlock(f: IncidentRadarFinding, now: number): string {
  const key = plainLine(str(f.key), FIELD_MAX);
  const keyText = key === "" ? "(no key)" : inlineCode(key);
  const service = oneLine(str(f.service));
  const serviceText = service === "" ? "no service" : inlineCode(service);
  const head = `${keyText} · ${serviceText} · opened ${time(now, f.openedAtMs)} · last seen ${time(now, f.lastSeenAtMs)}`;
  const body = detailJson(f.detail);
  const fence = fenceFor(body);
  return `${head}\n\n${fence}json\n${body}\n${fence}`;
}

function kindHeading(kind: string): string {
  if (kind === "radar") return "Expectation radar";
  if (kind === "anomaly") return "Anomalies";
  const text = proseLine(kind, FIELD_MAX);
  return text === "" ? "Unknown kind" : text;
}

function scopeLine(scope: FindingsScope): string | undefined {
  if (scope.kind === "unmapped") {
    return "This incident has no mapped service, so every finding is listed.";
  }
  if (scope.kind === "service") {
    const service = oneLine(scope.service);
    if (service === "") return undefined;
    return `For ${inlineCode(service)} only. The radar is not tied to one incident; Show Incident Findings from the view's title bar lists every service.`;
  }
  return undefined;
}

export function renderFindings(
  r: IncidentFindingsResult,
  scope: FindingsScope,
  now: number,
): string {
  const raw: unknown[] = Array.isArray(r.findings) ? r.findings : [];
  const all = raw.filter((x): x is IncidentRadarFinding => typeof x === "object" && x !== null);
  const wanted = scope.kind === "service" ? oneLine(scope.service).toLowerCase() : "";
  const inScope =
    wanted === "" ? all : all.filter((x) => oneLine(str(x.service)).toLowerCase() === wanted);

  const parts: string[] = [
    "Open findings of the incident radar — what the Gateway noticed and recorded; it acts on none of them.",
  ];
  const sc = scopeLine(scope);
  if (sc !== undefined) parts.push(sc);

  const groups = new Map<string, IncidentRadarFinding[]>();
  for (const x of inScope) {
    const kind = str(x.kind);
    const list = groups.get(kind);
    if (list === undefined) groups.set(kind, [x]);
    else list.push(x);
  }
  const rank = (k: string): number => KIND_RANK.get(k) ?? 2;
  const kinds = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || codeUnitCompare(a, b));
  for (const kind of kinds) {
    const list = [...(groups.get(kind) ?? [])].sort(
      (a, b) => stamp(b.lastSeenAtMs) - stamp(a.lastSeenAtMs),
    );
    parts.push(`## ${kindHeading(kind)}`);
    for (const x of list) parts.push(findingBlock(x, now));
  }

  if (inScope.length === 0) parts.push("No open findings.");
  if (raw.length === FINDINGS_LIMIT) {
    parts.push(
      `Showing the ${FINDINGS_LIMIT} newest — ${inlineCode("nimbus incident findings")} lists the rest.`,
    );
  }
  return `${parts.join("\n\n")}\n`;
}
