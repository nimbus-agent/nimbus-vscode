import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { nameOr } from "../email-shaped.js";
import { plainLine } from "../markdown-text.js";
import { formatWallTime } from "../sidebar/relative-time.js";
import type { OncallRead } from "./now-cache.js";

// Who is on call for one service, as one context-panel line. Pure. The editor
// decides for itself whether the Gateway's match was exact: its `resolvedVia`
// names the step that matched, not whether that step matched by equality or by
// containment, and a loose match is shown labelled with what it matched.

export type OncallMatch =
  | { kind: "exact" }
  | { kind: "loose"; what: "schedule" | "policy" | "service"; name: string | undefined };

export const NAME_HIDDEN = "someone (name not shown)";
const MAX_NAMES = 2;
const NAME_MAX = 60;

const norm = (s: string): string => s.trim().toLowerCase();

/** Only for `ok` / `none_on_call`; reads `resolvedVia` and every shift in `shifts` then `next`. */
export function classifyMatch(r: OncallNowResult, term: string): OncallMatch {
  const t = norm(term);
  const all = [...r.shifts, ...r.next];
  const contains = (n: string | null): n is string => n !== null && norm(n).includes(t);
  switch (r.resolvedVia) {
    case "binding":
    case "service_id":
      return { kind: "exact" };
    case "service_name": {
      const names = all.flatMap((s) => s.serviceNames);
      if (names.some((n) => norm(n) === t)) return { kind: "exact" };
      return { kind: "loose", what: "service", name: names.find(contains) };
    }
    case "schedule_or_policy": {
      if (
        all.some(
          (s) =>
            (s.scheduleName !== null && norm(s.scheduleName) === t) ||
            (s.policyName !== null && norm(s.policyName) === t),
        )
      ) {
        return { kind: "exact" };
      }
      const schedule = all.map((s) => s.scheduleName).find(contains);
      if (schedule !== undefined) return { kind: "loose", what: "schedule", name: schedule };
      const policy = all.map((s) => s.policyName).find(contains);
      if (policy !== undefined) return { kind: "loose", what: "policy", name: policy };
      return { kind: "loose", what: "schedule", name: undefined };
    }
    default:
      return { kind: "loose", what: "service", name: undefined };
  }
}

export function shiftName(s: Pick<OncallShiftView, "userName" | "isMe">): string {
  if (s.isMe) return "you";
  const name = nameOr(s.userName, NAME_HIDDEN);
  return name === NAME_HIDDEN ? name : plainLine(name, NAME_MAX);
}

export interface OncallLine {
  label: string;
  detail?: string;
  iconId: string;
  failed?: true;
}

function namesPart(r: OncallNowResult): string {
  if (r.shifts.length === 0) return r.youAreOnCall ? "you" : "no shift listed";
  // Hidden people are counted, not collapsed: three hidden names are three people.
  const all = r.shifts.map(shiftName);
  const hidden = all.filter((n) => n === NAME_HIDDEN).length;
  // Each entry carries how many people it stands for, so +N counts people.
  const entries = [...new Set(all.filter((n) => n !== NAME_HIDDEN))].map((text) => ({
    text,
    people: 1,
  }));
  if (hidden === 1) entries.push({ text: NAME_HIDDEN, people: 1 });
  if (hidden > 1) entries.push({ text: `${hidden} people (names not shown)`, people: hidden });
  const shown = entries
    .slice(0, MAX_NAMES)
    .map((e) => e.text)
    .join(", ");
  const left = entries.slice(MAX_NAMES).reduce((n, e) => n + e.people, 0);
  return left > 0 ? `${shown} +${left}` : shown;
}

function untilPart(r: OncallNowResult, now: number): string {
  const ends = r.shifts.map((s) => s.endMs).filter((ms): ms is number => ms !== null);
  return ends.length === 0 ? "" : ` (until ${formatWallTime(now, Math.min(...ends))})`;
}

function matchText(m: OncallMatch): string | undefined {
  if (m.kind === "exact") return undefined;
  return m.name === undefined ? "loose match" : `${m.what} "${plainLine(m.name, NAME_MAX)}"`;
}

function detailOf(parts: (string | undefined)[]): { detail?: string } {
  const kept = parts.filter((p): p is string => p !== undefined);
  return kept.length === 0 ? {} : { detail: kept.join(" · ") };
}

/** undefined = no row (no_data, unsupported, disconnected, -32602, unknown status). */
export function oncallServiceLine(
  read: OncallRead,
  service: string,
  now: number,
): OncallLine | undefined {
  if (read.kind === "failed") {
    return read.code === -32602
      ? undefined
      : { label: "Couldn't read who is on call", iconId: "error", failed: true };
  }
  if (read.kind !== "ok") return undefined;
  const r = read.result;
  const svc = plainLine(service, NAME_MAX);
  if (r.status === "no_match") return { label: `No rotation matched to ${svc}`, iconId: "bell" };
  if (r.status !== "ok" && r.status !== "none_on_call") return undefined;
  const first = r.next[0];
  const next = first === undefined ? undefined : `next: ${shiftName(first)}`;
  const stale = r.sources.some((s) => s.stale) ? "schedule data may be old" : undefined;
  const match = matchText(classifyMatch(r, service));
  if (r.status === "none_on_call") {
    return {
      label: `Nobody on call for ${svc}`,
      ...detailOf([match === undefined ? undefined : `matched ${match}`, next, stale]),
      iconId: "warning",
    };
  }
  const head = match === undefined ? "On call" : `On call (${match})`;
  return {
    label: `${head}: ${namesPart(r)}${untilPart(r, now)}`,
    ...detailOf([next, stale]),
    iconId: "bell",
  };
}
