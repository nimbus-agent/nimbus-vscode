import type { BriefingRun, BriefingStatusResult } from "@nimbus-dev/client";
import { fenceFor, plainLine, proseLine, stripLineControls } from "../markdown-text.js";
import {
  formatLocalDateTime,
  formatRelativeTime,
  formatTabTime,
  formatWallTime,
  isValidInstant,
  localDateStamp,
} from "../sidebar/relative-time.js";

// The morning briefing's tab and the messages shown when no briefing has run.
// The header and every status line are the extension's, from the typed run; the
// Gateway's own Markdown is third-party text (it restates mail subjects, calendar
// entries and ticket titles) and sits in a fence, never as live Markdown.

export const RUN_NOW_NOTE =
  "The editor does not run it: it composes a new briefing and may raise a desktop notification.";

const NOTIFY_MAX = 80;
const BODY_MAX = 64_000;

const FIRED_BY = new Map<string, string>([
  ["schedule", "by schedule"],
  ["manual", "run by hand"],
]);

const COUNT_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["meetings", "meetings"],
  ["onCallShifts", "on-call shifts"],
  ["incidents", "incidents"],
  ["reviews", "reviews"],
  ["ticketsDue", "tickets due"],
  ["unreadMail", "unread mail"],
  ["unreadChat", "unread chat"],
  ["staleFlags", "stale flags"],
];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The tab's name: the run's local date, else the bare title. */
export function briefingTitle(firedAt: number): string {
  const stamp = isNum(firedAt) ? localDateStamp(firedAt) : undefined;
  return stamp === undefined ? "Morning briefing.md" : `Morning briefing — ${stamp}.md`;
}

function sourceText(firedBy: unknown): string {
  const raw = str(firedBy);
  const known = FIRED_BY.get(raw);
  if (known !== undefined) return known;
  const shown = proseLine(raw, 500);
  return shown === "" ? "unknown source" : shown;
}

function countsLine(counts: unknown): string | undefined {
  if (!isRec(counts)) return undefined;
  const parts = COUNT_LABELS.map(([key, label]) => {
    const v = counts[key];
    return isNum(v) ? `${v} ${label}` : `unknown ${label}`;
  });
  return parts.join(" · ");
}

const statusWord = (w: string): string => (w === "" ? "did not succeed" : w);

function tailAfterStatus(errorMsg: unknown, clamp: (s: string) => string): string {
  const msg = clamp(str(errorMsg));
  return msg === "" ? "" : `: ${msg}`;
}

function laterRunLine(
  run: BriefingRun,
  status: BriefingStatusResult,
  now: number,
): string | undefined {
  const last: unknown = status.lastRun;
  if (!isRec(last)) return undefined;
  const at = last.firedAt;
  if (!isNum(at) || !isNum(run.firedAt) || at <= run.firedAt) return undefined;
  if (last.status === "ok" || !isValidInstant(at)) return undefined;
  const word = statusWord(proseLine(str(last.status), 500));
  const tail = tailAfterStatus(last.errorMsg, (s) => proseLine(s, 500));
  return `A later run, ${formatRelativeTime(now, at)}, ${word}${tail}.`;
}

/**
 * The selected run's own outcome when it was not `ok` (a run opened from
 * *Show Earlier Briefings…* may be skipped or failed). Apart from
 * `laterRunLine`, which is about a different, later run.
 */
function runStatusLine(run: BriefingRun): string | undefined {
  if (run.status === "ok") return undefined;
  const word = statusWord(proseLine(str(run.status), 500));
  const tail = tailAfterStatus(run.errorMsg, (s) => proseLine(s, 500));
  return `This run ${word}${tail}.`;
}

function freshnessLines(
  run: BriefingRun,
  status: BriefingStatusResult | undefined,
  opts: { now: number; laterRunLine: boolean },
): string[] {
  const lines: string[] = [];
  if (isNum(run.firedAt)) {
    const then = localDateStamp(run.firedAt);
    if (then !== undefined && then !== localDateStamp(opts.now)) {
      lines.push(`This briefing is from ${formatLocalDateTime(run.firedAt)}, not today.`);
    }
  }
  if (status === undefined) return lines;
  if (opts.laterRunLine) {
    const later = laterRunLine(run, status, opts.now);
    if (later !== undefined) lines.push(later);
  }
  if (isNum(status.nextFireMs) && isValidInstant(status.nextFireMs)) {
    lines.push(`The next is due ${formatWallTime(opts.now, status.nextFireMs)}.`);
  }
  return lines;
}

function bodySection(markdown: unknown): string[] {
  const raw = typeof markdown === "string" ? markdown : "";
  if (raw.trim() === "") return ["This run stored no text."];
  const text = stripLineControls(raw, BODY_MAX);
  const fence = fenceFor(text);
  return ["As the Gateway composed it:", "", `${fence}markdown`, text, fence];
}

export function renderBriefing(
  run: BriefingRun,
  status: BriefingStatusResult | undefined,
  opts: { now: number; laterRunLine: boolean },
): string {
  const when = formatTabTime(opts.now, isNum(run.firedAt) ? run.firedAt : null);
  const out: string[] = ["# Morning briefing", "", `${when} · ${sourceText(run.firedBy)}`, ""];
  const own = runStatusLine(run);
  if (own !== undefined) out.push(own, "");
  const headline = proseLine(str(run.headline), 500);
  if (headline !== "") out.push(headline, "");
  const counts = countsLine(run.counts);
  if (counts !== undefined) out.push(counts, "");
  out.push("Built from the local index, as of each source's last sync, without a model.", "");
  const fresh = freshnessLines(run, status, opts);
  for (const line of fresh) out.push(line, "");
  out.push(...bodySection(run.markdown), "");
  out.push(
    "To run one now, at the terminal:",
    "",
    "```sh",
    "nimbus briefing now",
    "```",
    "",
    RUN_NOW_NOTE,
    "",
  );
  return out.join("\n");
}

/** Whether the status records a last run whose outcome was `ok`. */
export function lastRunSucceeded(status: BriefingStatusResult | undefined): boolean {
  const last: unknown = status?.lastRun;
  return isRec(last) && last.status === "ok";
}

function lastRunAt(last: Record<string, unknown>, now: number): string {
  return isNum(last.firedAt) && isValidInstant(last.firedAt)
    ? formatRelativeTime(now, last.firedAt)
    : "at an unknown time";
}

/**
 * Plain text (a notification draws no Markdown): why no briefing opened. A
 * status that records a successful run is never contradicted with "has run yet".
 */
export function noRunMessage(status: BriefingStatusResult | undefined, now: number): string {
  const never = "No briefing has run yet.";
  if (status === undefined) return never;
  if (status.demo === true) {
    return "This Gateway runs a demo index, which has no briefing schedule.";
  }
  if (status.enabled !== true) {
    return "The morning briefing is off in this Gateway's config (the [briefing] section of nimbus.toml). nimbus briefing status shows its settings.";
  }
  const last: unknown = status.lastRun;
  if (isRec(last) && last.status === "ok") {
    return `The last run, ${lastRunAt(last, now)}, succeeded, but the Gateway sent no briefing for it. Run the command again.`;
  }
  if (isRec(last)) {
    const word = statusWord(plainLine(str(last.status), NOTIFY_MAX));
    const tail = tailAfterStatus(last.errorMsg, (s) => plainLine(s, NOTIFY_MAX));
    return `No briefing has succeeded yet. The last run, ${lastRunAt(last, now)}, ${word}${tail}.`;
  }
  if (isNum(status.nextFireMs) && isValidInstant(status.nextFireMs)) {
    return `${never} The next is due ${formatWallTime(now, status.nextFireMs)}.`;
  }
  return never;
}
