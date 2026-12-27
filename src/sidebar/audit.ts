import type { AuditSummary } from "@nimbus-dev/client";

import { jsonText } from "../markdown-text.js";
import { asRecord } from "./parse-helpers.js";
import { formatRelativeTime } from "./relative-time.js";
import type { SidebarItem } from "./tree-view.js";

export type HitlStatus = "approved" | "rejected" | "not_required";

// The client's `auditList()` is typed as unknown[], so the extension parses
// rows defensively. This mirrors the Gateway's AuditEntry shape.
export interface AuditEntry {
  id: number;
  actionType: string;
  hitlStatus: HitlStatus;
  actionJson: string;
  timestamp: number;
}

function asHitlStatus(value: unknown): HitlStatus {
  return value === "approved" || value === "rejected" ? value : "not_required";
}

// Coerce one unknown audit row into a typed entry, or undefined when it lacks
// the fields a row needs to be rendered (an actionType and a timestamp).
export function parseAuditEntry(raw: unknown): AuditEntry | undefined {
  const rec = asRecord(raw);
  if (rec === undefined) return undefined;
  const actionType = rec["actionType"];
  const timestamp = rec["timestamp"];
  if (typeof actionType !== "string" || typeof timestamp !== "number") return undefined;
  return {
    id: typeof rec["id"] === "number" ? rec["id"] : 0,
    actionType,
    hitlStatus: asHitlStatus(rec["hitlStatus"]),
    actionJson: typeof rec["actionJson"] === "string" ? rec["actionJson"] : "",
    timestamp,
  };
}

const ICON_BY_STATUS: Record<HitlStatus, string> = {
  approved: "pass",
  rejected: "error",
  not_required: "dash",
};

export function iconForStatus(status: HitlStatus): string {
  return ICON_BY_STATUS[status];
}

const STATUS_LABEL: Record<HitlStatus, string> = {
  approved: "approved",
  rejected: "rejected",
  not_required: "no consent required",
};

export function auditEntryToItem(entry: AuditEntry, now: number): SidebarItem {
  return {
    label: entry.actionType,
    description: formatRelativeTime(now, entry.timestamp),
    tooltip: `${entry.actionType} · ${STATUS_LABEL[entry.hitlStatus]}`,
    iconId: iconForStatus(entry.hitlStatus),
    command: {
      command: "nimbus.openAuditEntry",
      title: "Open Audit Entry",
      arguments: [entry],
    },
  };
}

function prettyActionJson(actionJson: string): unknown {
  if (actionJson.length === 0) return null;
  try {
    return JSON.parse(actionJson);
  } catch {
    // Not valid JSON — surface the raw string rather than dropping it.
    return actionJson;
  }
}

// Build the read-only detail document for an audit entry: a stable title and a
// pretty-printed JSON body (with actionJson expanded inline). Accepts unknown
// so the command handler can pass a tree-item argument straight through.
export function formatAuditDetail(raw: unknown): { title: string; content: string } | undefined {
  const entry = parseAuditEntry(raw);
  if (entry === undefined) return undefined;
  const body = {
    id: entry.id,
    actionType: entry.actionType,
    hitlStatus: entry.hitlStatus,
    timestamp: entry.timestamp,
    timestampIso: new Date(entry.timestamp).toISOString(),
    action: prettyActionJson(entry.actionJson),
  };
  return {
    title: `audit-${entry.id}.json`,
    content: jsonText(body),
  };
}

const SUMMARY_OUTCOME_ORDER = ["approved", "rejected", "not_required"] as const;
const SUMMARY_TOP_SERVICES = 10;

function count(n: number): string {
  return n.toLocaleString("en-US");
}

// The Audit view's first row: the whole log's size, by outcome, with the
// busiest services in the tooltip. Undefined for an empty log. No command.
export function auditSummaryItem(summary: AuditSummary): SidebarItem | undefined {
  if (summary.total === 0) return undefined;
  const known: readonly string[] = SUMMARY_OUTCOME_ORDER;
  const outcomes = [
    ...SUMMARY_OUTCOME_ORDER.map(
      (key) => [key, summary.byOutcome[key] ?? 0, STATUS_LABEL[key]] as const,
    ),
    ...Object.keys(summary.byOutcome)
      .filter((key) => !known.includes(key))
      .sort((a, b) => a.localeCompare(b))
      .map((key) => [key, summary.byOutcome[key] ?? 0, key] as const),
  ];
  const description = outcomes
    .filter(([, n]) => n > 0)
    .map(([, n, label]) => `${count(n)} ${label}`)
    .join(" · ");
  const tooltip = Object.entries(summary.byService)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, SUMMARY_TOP_SERVICES)
    .map(([service, n]) => `${service}: ${count(n)}`)
    .join("\n");
  return {
    label: summary.total === 1 ? "1 action" : `${count(summary.total)} actions`,
    ...(description !== "" ? { description } : {}),
    ...(tooltip !== "" ? { tooltip } : {}),
  };
}
