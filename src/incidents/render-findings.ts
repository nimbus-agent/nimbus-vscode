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
export function findingsTitle(scope: FindingsScope, includeCleared = false): string {
  const tail = includeCleared ? " (with cleared)" : "";
  if (scope.kind === "service") {
    const part = safeTitlePart(scope.service);
    if (part !== "") return `Incident findings — ${part}${tail}.md`;
  }
  return `Incident findings${tail}.md`;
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

function isCleared(f: IncidentRadarFinding): boolean {
  return typeof (f as { clearedAtMs?: unknown }).clearedAtMs === "number";
}

function findingBlock(f: IncidentRadarFinding, now: number, showCleared: boolean): string {
  const key = plainLine(str(f.key), FIELD_MAX);
  const keyText = key === "" ? "(no key)" : inlineCode(key);
  const service = oneLine(str(f.service));
  const serviceText = service === "" ? "no service" : inlineCode(service);
  const cleared = showCleared && isCleared(f) ? ` · cleared ${time(now, f.clearedAtMs)}` : "";
  const head = `${keyText} · ${serviceText} · opened ${time(now, f.openedAtMs)} · last seen ${time(now, f.lastSeenAtMs)}${cleared}`;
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

function scopeLine(scope: FindingsScope, includeCleared: boolean): string | undefined {
  if (scope.kind === "unmapped") {
    return "This incident has no mapped service, so every finding is listed.";
  }
  if (scope.kind === "service") {
    const service = oneLine(scope.service);
    if (service === "") return undefined;
    const every = includeCleared
      ? "Show Incident Findings, Cleared Too from the view's overflow menu"
      : "Show Incident Findings from the view's title bar";
    return `For ${inlineCode(service)} only. The radar is not tied to one incident; ${every} lists every service.`;
  }
  return undefined;
}

/** One `##`/`###` heading per kind, radar first, each kind's findings sorted by `sortKey` descending. */
function kindSections(
  list: readonly IncidentRadarFinding[],
  now: number,
  level: "##" | "###",
  sortKey: (f: IncidentRadarFinding) => unknown,
  showCleared: boolean,
): string[] {
  const groups = new Map<string, IncidentRadarFinding[]>();
  for (const x of list) {
    const kind = str(x.kind);
    const g = groups.get(kind);
    if (g === undefined) groups.set(kind, [x]);
    else g.push(x);
  }
  const rank = (k: string): number => KIND_RANK.get(k) ?? 2;
  const kinds = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || codeUnitCompare(a, b));
  const parts: string[] = [];
  for (const kind of kinds) {
    const sorted = [...(groups.get(kind) ?? [])].sort(
      (a, b) => stamp(sortKey(b)) - stamp(sortKey(a)),
    );
    parts.push(`${level} ${kindHeading(kind)}`);
    for (const x of sorted) parts.push(findingBlock(x, now, showCleared));
  }
  return parts;
}

export function renderFindings(
  r: IncidentFindingsResult,
  scope: FindingsScope,
  now: number,
  includeCleared = false,
): string {
  const raw: unknown[] = Array.isArray(r.findings) ? r.findings : [];
  const all = raw.filter((x): x is IncidentRadarFinding => typeof x === "object" && x !== null);
  const wanted = scope.kind === "service" ? oneLine(scope.service).toLowerCase() : "";
  const inScope =
    wanted === "" ? all : all.filter((x) => oneLine(str(x.service)).toLowerCase() === wanted);

  const parts: string[] = [
    includeCleared
      ? "Findings of the incident radar, open and cleared — what the Gateway noticed and recorded; it acts on none of them."
      : "Open findings of the incident radar — what the Gateway noticed and recorded; it acts on none of them.",
  ];
  const sc = scopeLine(scope, includeCleared);
  if (sc !== undefined) parts.push(sc);

  const open = includeCleared ? inScope.filter((x) => !isCleared(x)) : inScope;
  const cleared = includeCleared ? inScope.filter(isCleared) : [];
  parts.push(...kindSections(open, now, "##", (x) => x.lastSeenAtMs, false));
  if (cleared.length > 0) {
    parts.push("## Cleared", ...kindSections(cleared, now, "###", (x) => x.clearedAtMs, true));
  }

  if (inScope.length === 0) parts.push(includeCleared ? "No findings." : "No open findings.");
  if (raw.length === FINDINGS_LIMIT) {
    parts.push(
      includeCleared
        ? `Showing ${FINDINGS_LIMIT}, open first — ${inlineCode("nimbus incident findings --all")} lists the rest.`
        : `Showing the ${FINDINGS_LIMIT} newest — ${inlineCode("nimbus incident findings")} lists the rest.`,
    );
  }
  return `${parts.join("\n\n")}\n`;
}
