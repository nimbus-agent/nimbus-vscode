// `Incident cascade.md`: the open incidents the Gateway groups as one cascade.
// A group's shape is untyped (the client passes it through as-is), so a group
// is only ever shown inside a code fence — its own Markdown when it carries
// one, else its JSON — never as live Markdown. The incidents a group names are
// listed with titles taken from the same read's records. Pure: no `vscode`.

import type { IncidentListResult, IncidentSummary } from "@nimbus-dev/client";
import type { Logger } from "../logging.js";
import { fenceFor, inlineCode, plainLine, proseLine, stripLineControls } from "../markdown-text.js";
import { NO_DATA_ROW } from "./list.js";

export const CASCADE_TITLE = "Incident cascade.md";
export const CASCADE_NONE = "No cascade: no two open records opened within 30 minutes.";
export const CASCADE_UNREAD = "The Gateway could not read the open records to group them.";
export const CASCADE_UNSUPPORTED = "This Gateway does not report cascade groups.";
/** The open read's own limit; a read that hits it may leave a grouped incident untitled. */
export const CASCADE_READ_LIMIT = 200;

const MAX_GROUPS = 50;
const GROUP_MAX = 8_000;
const ID_MAX = 200;
const TITLE_MAX = 200;
const ID_KEYS = ["records", "ids", "recordIds"] as const;

export type CascadeOutcome = { kind: "message"; text: string } | { kind: "tab"; markdown: string };

type Group = Record<string, unknown>;

const isGroup = (g: unknown): g is Group =>
  typeof g === "object" && g !== null && !Array.isArray(g);

/** The record ids a group names under one of the known keys, as strings or `{ id }` objects. */
function groupIds(g: Group): string[] | undefined {
  for (const key of ID_KEYS) {
    const v = g[key];
    if (!Array.isArray(v)) continue;
    const ids: string[] = [];
    for (const x of v) {
      if (typeof x === "string") ids.push(x);
      else if (isGroup(x) && typeof x.id === "string") ids.push(x.id);
    }
    return ids;
  }
  return undefined;
}

function groupBody(g: Group): string {
  if (typeof g.markdown === "string") {
    const body = stripLineControls(g.markdown, GROUP_MAX);
    const fence = fenceFor(body);
    return `${fence}markdown\n${body}\n${fence}`;
  }
  let json: string | undefined;
  try {
    json = JSON.stringify(g, null, 2);
  } catch {
    json = undefined;
  }
  if (json === undefined) return "(could not show this group)";
  const body = stripLineControls(json, GROUP_MAX);
  const fence = fenceFor(body);
  return `${fence}json\n${body}\n${fence}`;
}

function groupSection(
  g: Group,
  n: number,
  titles: ReadonlyMap<string, string>,
  log: Logger,
): string {
  const parts = [`## Group ${n}`];
  const ids = groupIds(g);
  if (ids === undefined) {
    // The keys only: a group's values are third-party text.
    log.debug(
      `incident cascade: a group names no records; its keys: ${plainLine(Object.keys(g).slice(0, 20).join(", "), 200)}`,
    );
  } else if (ids.length > 0) {
    parts.push(
      ids
        .map((id) => {
          const code = inlineCode(plainLine(id, ID_MAX));
          const title = titles.get(id);
          return title === undefined ? `- ${code}` : `- ${proseLine(title, TITLE_MAX)} · ${code}`;
        })
        .join("\n"),
    );
  }
  parts.push(groupBody(g));
  return parts.join("\n\n");
}

export function cascadeOutcome(r: IncidentListResult, log: Logger): CascadeOutcome {
  if (r.status === "no_data") return { kind: "message", text: NO_DATA_ROW };
  if (!Object.hasOwn(r, "groups")) return { kind: "message", text: CASCADE_UNSUPPORTED };
  const raw: unknown = r.groups;
  if (!Array.isArray(raw)) return { kind: "message", text: CASCADE_UNREAD };
  if (raw.length === 0) return { kind: "message", text: CASCADE_NONE };
  const groups = raw.filter(isGroup);
  if (groups.length === 0) return { kind: "message", text: CASCADE_UNREAD };

  const records: unknown[] = Array.isArray(r.records) ? r.records : [];
  const titles = new Map<string, string>();
  for (const s of records) {
    if (isGroup(s) && typeof s.id === "string" && typeof s.title === "string") {
      titles.set(s.id, (s as IncidentSummary).title);
    }
  }
  const parts = [
    "Open incidents the Gateway groups as one cascade (opened within 30 minutes of each other). Read from the local index; each group is shown as the Gateway sent it.",
  ];
  if (records.length >= CASCADE_READ_LIMIT) {
    parts.push(
      `The read stopped at ${CASCADE_READ_LIMIT} open incidents, so some grouped incidents' titles may be missing.`,
    );
  }
  groups.slice(0, MAX_GROUPS).forEach((g, i) => {
    parts.push(groupSection(g, i + 1, titles, log));
  });
  const more = groups.length - MAX_GROUPS;
  if (more > 0) parts.push(`+${more} more ${more === 1 ? "group" : "groups"}`);
  return { kind: "tab", markdown: `${parts.join("\n\n")}\n` };
}
