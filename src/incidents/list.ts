import type { IncidentListResult, IncidentSummary } from "@nimbus-dev/client";
import { noCodicons, plainLine } from "../markdown-text.js";
import { validateHandoffService } from "../oncall/handoff-window.js";
import { codeUnitCompare } from "../services/repo-urn.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import type { SidebarItem } from "../sidebar/tree-view.js";
import type { IncidentFailure } from "./errors.js";

// Pure: merges the two incident list reads into one load and its rows. The
// load's status is decided once, here, after the merge. No `vscode`.

export type ReadOutcome =
  | { ok: true; result: IncidentListResult }
  | { ok: false; failure: IncidentFailure };

export type IncidentLoad =
  | { kind: "rows"; open: IncidentSummary[]; recent: IncidentSummary[]; openCapped: boolean }
  | { kind: "no_data" }
  | { kind: "none" }
  | { kind: "unsupported"; message: string }
  | { kind: "failed"; message: string };

export const NO_DATA_ROW =
  "No incident source is connected. Connect PagerDuty, Jira Service Management, Sentry, Monte Carlo or Bigeye, then let a sync run.";
export const NONE_ROW =
  "No incident records yet. The Gateway assembles one when an incident from a connected source is indexed.";
export const OPEN_CAPPED_ROW =
  "Showing the newest 200 open incidents — nimbus incident list shows the rest.";

const OPEN_LIMIT = 200;
const GROUP_ID = "incident-group:recent";

function byNewest(a: IncidentSummary, b: IncidentSummary): number {
  if (a.openedAtMs === null && b.openedAtMs !== null) return 1;
  if (a.openedAtMs !== null && b.openedAtMs === null) return -1;
  if (a.openedAtMs !== null && b.openedAtMs !== null && a.openedAtMs !== b.openedAtMs) {
    return b.openedAtMs - a.openedAtMs;
  }
  return codeUnitCompare(a.id, b.id);
}

function pickFailure(open: ReadOutcome, recent: ReadOutcome): IncidentFailure {
  const failures = [open, recent].flatMap((r) => (r.ok ? [] : [r.failure]));
  return (
    failures.find((x) => x.kind === "unsupported") ?? failures[0] ?? { kind: "failed", message: "" }
  );
}

export function mergeIncidentReads(open: ReadOutcome, recent: ReadOutcome): IncidentLoad {
  if (!open.ok || !recent.ok) {
    const f = pickFailure(open, recent);
    return { kind: f.kind === "unsupported" ? "unsupported" : "failed", message: f.message };
  }
  if (open.result.status === "no_data" && recent.result.status === "no_data") {
    return { kind: "no_data" };
  }
  const byId = new Map<string, IncidentSummary>();
  for (const s of open.result.records) byId.set(s.id, s);
  for (const s of recent.result.records) if (!byId.has(s.id)) byId.set(s.id, s);
  if (byId.size === 0) return { kind: "none" };
  const all = [...byId.values()].sort(byNewest);
  return {
    kind: "rows",
    open: all.filter((s) => s.status === "open"),
    recent: all.filter((s) => s.status !== "open"),
    openCapped: open.result.records.length >= OPEN_LIMIT,
  };
}

export function incidentDescription(s: IncidentSummary, now: number): string {
  const age = s.openedAtMs === null ? "opened time unknown" : formatRelativeTime(now, s.openedAtMs);
  const parts = [
    plainLine(s.severity ?? "no severity", 40),
    plainLine(s.service ?? s.triggerService, 40),
    age,
  ];
  if (s.status === "closed") parts.push("closed");
  else if (s.status !== "open") parts.push("status unknown");
  return parts.join(" · ");
}

/** A Quick Pick item's label and description for a summary, with `$(` escaped. */
export function incidentPickText(
  s: IncidentSummary,
  now: number,
): { label: string; description: string } {
  return {
    label: noCodicons(plainLine(s.title, 80)),
    description: noCodicons(incidentDescription(s, now)),
  };
}

export const rowId = (id: string): string => `incident:${id}`;

function iconFor(status: string): string {
  if (status === "open") return "flame";
  if (status === "closed") return "pass";
  return "question";
}

function tooltip(s: IncidentSummary, now: number): string {
  return [
    plainLine(s.title, 200),
    `Status: ${plainLine(s.status, 40)}`,
    `Source: ${plainLine(s.triggerService, 40)}`,
    `Record: ${plainLine(s.id, 200)}`,
    `Opened: ${s.openedAtMs === null ? "unknown" : isoOrUnknown(s.openedAtMs)}`,
    `assembled ${formatRelativeTime(now, s.assembledAtMs)}`,
    `checked ${formatRelativeTime(now, s.checkedAtMs)}`,
  ].join("\n");
}

function isoOrUnknown(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toISOString();
}

/** `.pagerduty` for the On-call brief; `.service` when who is on call can be read for it. */
function contextValue(s: IncidentSummary): string {
  const base = s.triggerService === "pagerduty" ? "nimbus.incident.pagerduty" : "nimbus.incident";
  const hasService = s.service !== null && validateHandoffService(s.service) === undefined;
  return hasService ? `${base}.service` : base;
}

function row(s: IncidentSummary, now: number): SidebarItem {
  return {
    id: rowId(s.id),
    label: plainLine(s.title, 80),
    description: incidentDescription(s, now),
    tooltip: tooltip(s, now),
    iconId: iconFor(s.status),
    contextValue: contextValue(s),
    command: {
      command: "nimbus.showIncidentRecord",
      title: "Show Incident Record",
      arguments: [{ id: rowId(s.id) }],
    },
  };
}

export function incidentRows(load: IncidentLoad, now: number): SidebarItem[] {
  switch (load.kind) {
    case "no_data":
      return [{ label: NO_DATA_ROW, iconId: "info" }];
    case "none":
      return [{ label: NONE_ROW, iconId: "info" }];
    case "unsupported":
      return [{ label: load.message, iconId: "info" }];
    case "failed":
      return [
        { label: `Could not list incidents: ${plainLine(load.message, 80)}`, iconId: "error" },
      ];
    case "rows": {
      const rows = load.open.map((s) => row(s, now));
      if (load.recent.length > 0) {
        rows.push({
          id: GROUP_ID,
          label: `Recently closed (${load.recent.length})`,
          iconId: "history",
          children: load.recent.map((s) => row(s, now)),
        });
      }
      if (load.openCapped) rows.push({ label: OPEN_CAPPED_ROW, iconId: "info" });
      return rows;
    }
  }
}
