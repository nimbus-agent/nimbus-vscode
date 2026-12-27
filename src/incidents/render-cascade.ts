// `Incident cascade.md`: the open incidents the Gateway groups as one cascade,
// rendered from the groups' structure. The ranking is evidence, never a cause.
// Every Gateway string is one line with addresses replaced, and none starts a
// line or a list item, so a `~~~` cannot open a fence. Pure: no `vscode`.

import type {
  IncidentCascadeGroup,
  IncidentCascadeMember,
  IncidentCascadeReason,
  IncidentListResult,
  IncidentSummary,
} from "@nimbus-dev/client";
import { redactAddresses } from "../email-shaped.js";
import { inlineCode, plainLine, proseLine } from "../markdown-text.js";
import { formatTabTime, isValidInstant } from "../sidebar/relative-time.js";
import { NO_DATA_ROW } from "./list.js";

export const CASCADE_TITLE = "Incident cascade.md";
export const CASCADE_NONE = "No cascade: no two open records opened within 30 minutes.";
export const CASCADE_UNREAD = "The Gateway could not read the open records to group them.";
export const CASCADE_UNSUPPORTED = "This Gateway does not report cascade groups.";
export const CASCADE_READ_LIMIT = 200;

const MAX_GROUPS = 50;
const MAX_MEMBERS = 50;
const TEXT_MAX = 200;
/** A dependency path longer than `PATH_MAX` names keeps its first `PATH_HEAD` and its last. */
const PATH_MAX = 10;
const PATH_HEAD = 8;

const HEADER =
  "Open incidents the Gateway groups because they opened within 30 minutes of each other, read from the local index. The ranking is evidence, not a cause. With more than 500 incidents open, the oldest are left out.";
const RELATION: ReadonlyMap<string, string> = new Map([
  ["declared", "Ranked by declared dependencies, then shared deployment, then open time."],
  [
    "none",
    "No dependency is declared among these services; ranked by shared deployment, then open time.",
  ],
]);
const REACH_CAPPED = "The dependency search stopped early, so a dependency may be missing.";

export type CascadeOutcome = { kind: "message"; text: string } | { kind: "tab"; markdown: string };

type Records = ReadonlyMap<string, IncidentSummary>;

const prose = (s: string): string => proseLine(redactAddresses(s), TEXT_MAX);

/** An id as inline code, or "" when nothing of it is left once cleaned. */
function code(id: string): string {
  const text = plainLine(redactAddresses(id), TEXT_MAX);
  return text === "" ? "" : inlineCode(text);
}

function pathText(path: readonly string[]): string | undefined {
  const names = path.map(prose).filter((n) => n !== "");
  const last = names.at(-1);
  if (names.length < 2 || last === undefined) return undefined;
  if (names.length === 2) return `${names[0]} depends on ${last}.`;
  const shown =
    names.length > PATH_MAX
      ? [...names.slice(0, PATH_HEAD), `… (${names.length - PATH_HEAD - 1} more) …`, last]
      : names;
  return `${shown.join(" → ")}, each depending on the next.`;
}

function dependencyText(r: IncidentCascadeReason): string | undefined {
  if (r.path !== undefined) return pathText(r.path);
  const n = r.dependents;
  if (n === undefined || n < 1) return undefined;
  return n === 1
    ? "1 other incident here is on a service that depends on this one."
    : `${n} other incidents here are on services that depend on this one.`;
}

function timeText(minutes: number | undefined, isRoot: boolean): string | undefined {
  const unranked = "no declared dependency or shared deployment ranks it.";
  if (isRoot) return `it opened first; ${unranked}`;
  if (minutes === undefined) return undefined;
  const n = Math.abs(minutes);
  const unit = n === 1 ? "minute" : "minutes";
  const side = minutes < 0 ? "before" : "after";
  const when = n === 0 ? "within a minute of" : `${n} ${unit} ${side}`;
  return `it opened ${when} the root candidate; ${unranked}`;
}

function knownReason(r: IncidentCascadeReason, isRoot: boolean): string | undefined {
  switch (r.kind) {
    case "declared_dependency":
      return dependencyText(r);
    case "shared_deployment": {
      const id = code(r.deploymentId ?? "");
      return id === "" ? undefined : `it shares the deployment ${id} with another incident here.`;
    }
    case "time_only":
      return timeText(r.minutesAfterRoot, isRoot);
    default:
      return undefined;
  }
}

/** Why a member has its place; "" when the Gateway gave no usable reason. */
function reasonLine(r: IncidentCascadeReason, isRoot: boolean): string {
  const known = knownReason(r, isRoot);
  if (known !== undefined) return `Why: ${known}`;
  const kind = prose(r.kind);
  return kind === "" ? "" : `Why: the Gateway's reason is ${kind}.`;
}

function roleText(role: string): string {
  if (role === "root") return "**Root candidate**";
  if (role === "downstream") return "Downstream";
  const text = prose(role);
  return text === "" ? "In this group" : `Role: ${text}`;
}

function serviceText(service: string | null | undefined): string {
  if (service === undefined) return "";
  return service === null ? "no service" : prose(service);
}

/** A member's bullet; what the Gateway left out of it comes from the same read's record. */
function memberLines(m: IncidentCascadeMember, records: Records, now: number): string {
  const rec = records.get(m.recordId);
  const opened = m.openedAtMs ?? rec?.openedAtMs ?? undefined;
  const head = [
    roleText(m.role),
    prose(m.title ?? rec?.title ?? ""),
    serviceText(m.service === undefined ? rec?.service : m.service),
    prose(m.source ?? rec?.triggerService ?? ""),
    opened === undefined || !isValidInstant(opened) ? "" : `opened ${formatTabTime(now, opened)}`,
    code(m.recordId),
  ].filter((p) => p !== "");
  const why = reasonLine(m.reason, m.role === "root");
  // A backslash before the newline is a Markdown line break.
  const whyLine = why === "" ? "" : `\\\n  ${why}`;
  return `- ${head.join(" · ")}${whyLine}`;
}

function moreLine(n: number, one: string): string {
  const noun = n === 1 ? one : `${one}s`;
  return `+${n} more ${noun}`;
}

function groupSection(g: IncidentCascadeGroup, n: number, records: Records, now: number): string {
  const root = g.members.find((m) => m.recordId === g.root);
  const title = prose(root?.title ?? records.get(g.root)?.title ?? "");
  const more = g.members.length - MAX_MEMBERS;
  return [
    title === "" ? `## Group ${n}` : `## Group ${n}: ${title}`,
    RELATION.get(g.relation) ?? "",
    g.members
      .slice(0, MAX_MEMBERS)
      .map((m) => memberLines(m, records, now))
      .join("\n"),
    more > 0 ? moreLine(more, "incident") : "",
    g.reachCapped ? REACH_CAPPED : "",
  ]
    .filter((p) => p !== "")
    .join("\n\n");
}

export function cascadeOutcome(r: IncidentListResult, now: number): CascadeOutcome {
  if (r.status === "no_data") return { kind: "message", text: NO_DATA_ROW };
  const { groups } = r;
  if (groups === undefined) return { kind: "message", text: CASCADE_UNSUPPORTED };
  if (groups === null) return { kind: "message", text: CASCADE_UNREAD };
  if (groups.length === 0) return { kind: "message", text: CASCADE_NONE };
  const records: Records = new Map(r.records.map((s) => [s.id, s]));
  const parts = [HEADER];
  groups.slice(0, MAX_GROUPS).forEach((g, i) => {
    parts.push(groupSection(g, i + 1, records, now));
  });
  const more = groups.length - MAX_GROUPS;
  if (more > 0) parts.push(moreLine(more, "group"));
  return { kind: "tab", markdown: `${parts.join("\n\n")}\n` };
}
