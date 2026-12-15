import type { ExcellenceParams, ServiceView } from "@nimbus-dev/client";
import { parseServiceArg } from "../context/protocol.js";
import type { EgressMeta } from "../egress/preflight.js";
import { isEmailShaped } from "../email-shaped.js";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
import { codeUnitCompare } from "../services/repo-urn.js";
import type { QuickPickItemLike } from "../vscode-shim.js";

// Pure: the scope and window picks for "How are our services doing?", the
// params they build and the preview's meta. No `vscode`.

export type ExcellenceScope =
  | { kind: "all" }
  | { kind: "service"; service: string }
  | { kind: "team"; team: string };

export type ScopeList =
  | { ok: true; repo: readonly ServiceView[]; all: readonly ServiceView[] }
  | { ok: false; reason: string };

export const TEAM_LIMIT = 50;
export const ALL_SERVICES_LABEL = "$(list-flat) All declared services";

const SEPARATOR = -1;
const LINE_MAX = 80;
const TEAM_MAX_CHARS = 256;

type ScopeItem = QuickPickItemLike & { scope?: ExcellenceScope };

function text(s: string): string {
  return noCodicons(plainLine(s, LINE_MAX));
}

function separator(label: string): ScopeItem {
  return { label: text(label), kind: SEPARATOR };
}

function isTeamString(v: unknown): v is string {
  if (typeof v !== "string") return false;
  if (v.length < 1 || v.length > TEAM_MAX_CHARS) return false;
  if (oneLine(v) !== v || v.trim() !== v || v === "") return false;
  return !isEmailShaped(v);
}

function declaredIds(list: readonly ServiceView[], seen: Set<string>): string[] {
  const ids: string[] = [];
  for (const s of list) {
    if (s.declared !== true || seen.has(s.id)) continue;
    if (parseServiceArg({ service: s.id }) === undefined) continue;
    seen.add(s.id);
    ids.push(s.id);
  }
  return ids;
}

function serviceItems(ids: readonly string[]): ScopeItem[] {
  return ids.map((id) => ({ label: text(id), scope: { kind: "service", service: id } }));
}

function teamCounts(all: readonly ServiceView[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const s of all) {
    const owners = Array.isArray(s.owners) ? s.owners : [];
    const mine = new Set<string>();
    for (const o of owners) {
      const value: unknown = o?.value;
      if (isTeamString(value)) mine.add(value);
    }
    for (const t of mine) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  return counts;
}

function teamItems(all: readonly ServiceView[]): ScopeItem[] {
  const ranked = [...teamCounts(all)].sort((a, b) => b[1] - a[1] || codeUnitCompare(a[0], b[0]));
  return ranked.slice(0, TEAM_LIMIT).map(([team, n]) => ({
    label: text(team),
    description: text(`owns ${n} services`),
    scope: { kind: "team", team },
  }));
}

export function excellenceScopeItems(list: ScopeList): readonly ScopeItem[] {
  const all: ScopeItem = { label: ALL_SERVICES_LABEL, scope: { kind: "all" } };
  if (!list.ok) {
    return [separator(`Services could not be listed — ${list.reason}`), all];
  }
  const seen = new Set<string>();
  const repo = serviceItems(declaredIds(list.repo, seen));
  const other = serviceItems(declaredIds(list.all, seen));
  const teams = teamItems(list.all);
  const items: ScopeItem[] = [all];
  if (repo.length > 0) items.push(separator("Declared services in this repository"), ...repo);
  if (other.length > 0) items.push(separator("Other declared services"), ...other);
  if (teams.length > 0) {
    items.push(separator("Teams, from the service catalog's owners"), ...teams);
  }
  return items;
}

export type WindowChoice = QuickPickItemLike & { windowDays?: number; window: string };

export function excellenceWindowItems(): readonly WindowChoice[] {
  return [
    { label: "Last 30 days", description: "the Gateway's default", window: "30 days" },
    { label: "Last 7 days", description: "7", windowDays: 7, window: "7 days" },
    { label: "Last 90 days", description: "90", windowDays: 90, window: "90 days" },
  ];
}

export function excellenceParams(scope: ExcellenceScope, w: WindowChoice): ExcellenceParams {
  const params: ExcellenceParams = {};
  if (scope.kind === "service") params.service = scope.service;
  if (scope.kind === "team") params.team = scope.team;
  if (w.windowDays !== undefined) params.windowDays = w.windowDays;
  return params;
}

function scopeInput(scope: ExcellenceScope): string {
  switch (scope.kind) {
    case "all":
      return "scope: all declared services";
    case "service":
      return `scope: service ${plainLine(scope.service, 200)}`;
    case "team":
      return `scope: team ${plainLine(scope.team, 200)}`;
  }
}

export function excellenceMeta(scope: ExcellenceScope, w: WindowChoice): EgressMeta {
  return {
    action: "How are our services doing? (agents.excellence)",
    files: [],
    inputs: [scopeInput(scope), `window: ${w.window}`],
    omissions: [],
  };
}
