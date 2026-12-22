import { escapeInline, plainLine } from "../markdown-text.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";

// Shared on-call wording. Pure. Every Gateway string reaches the caller through
// an injected `text` or `plainLine`, never raw.

const SOURCE_LABELS = new Map<string, string>([
  ["pagerduty", "PagerDuty"],
  ["jsm", "Jira Service Management"],
]);

export function sourceLabel(source: string): string {
  return SOURCE_LABELS.get(source) ?? plainLine(source, 80);
}

export type ShiftLike = {
  userName: string;
  isMe: boolean;
  scheduleName: string | null;
  policyName: string | null;
  level: number | null;
};

/** `[who, schedule?, level?, from?, until?, services?]`; the caller joins the parts. */
export function shiftParts(
  s: ShiftLike,
  o: {
    me: string;
    text(s: string): string;
    time(ms: number): string;
    schedule: boolean;
    fromMs?: number | null;
    untilMs?: number | null;
    services?: readonly string[];
  },
): string[] {
  const parts = [s.isMe ? o.me : o.text(s.userName)];
  if (o.schedule) {
    const name = s.scheduleName ?? s.policyName;
    parts.push(name === null ? "no schedule name" : o.text(name));
  }
  if (s.level !== null) parts.push(`level ${s.level}`);
  if (o.fromMs !== undefined && o.fromMs !== null) parts.push(`from ${o.time(o.fromMs)}`);
  if (o.untilMs !== undefined && o.untilMs !== null) parts.push(`until ${o.time(o.untilMs)}`);
  if (o.services !== undefined) {
    parts.push(o.services.length > 0 ? o.services.map(o.text).join(", ") : "no service mapped");
  }
  return parts;
}

type SourceAge = { source: string; oldestFetchedMs: number | null; stale: boolean };

export function sourceAgeLine(src: SourceAge, now: number, form: "tab"): string;
export function sourceAgeLine(src: SourceAge, now: number, form: "tooltip"): string | undefined;
export function sourceAgeLine(
  src: SourceAge,
  now: number,
  form: "tooltip" | "tab",
): string | undefined {
  const label = sourceLabel(src.source);
  if (form === "tooltip") {
    if (!src.stale) return undefined;
    return src.oldestFetchedMs === null
      ? `${label} schedules never fetched — may be out of date.`
      : `${label} schedules last fetched ${formatRelativeTime(now, src.oldestFetchedMs)} — may be out of date.`;
  }
  const tabLabel = escapeInline(label);
  if (src.oldestFetchedMs === null) return `${tabLabel} schedules never fetched`;
  const base = `${tabLabel} schedules fetched ${formatRelativeTime(now, src.oldestFetchedMs)}`;
  return src.stale ? `${base} — older than an hour, may be out of date` : base;
}
