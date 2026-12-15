import type {
  HandoffCounted,
  HandoffDeployment,
  HandoffEvent,
  HandoffGap,
  HandoffRecordRef,
  HandoffRecords,
  HandoffShift,
  OncallHandoffParams,
  OncallHandoffResult,
} from "@nimbus-dev/client";
import {
  escapeInline,
  inlineCode,
  mdLink,
  oneLine,
  plainLine,
  proseLine,
} from "../markdown-text.js";
import { formatRelativeTime, formatTabTime, formatWallTime } from "../sidebar/relative-time.js";
import { shiftParts, sourceAgeLine, sourceLabel } from "./text.js";

export const HANDOFF_TITLE = "On-call handoff.md";

// `On-call handoff.md`, the incident-record part. Pure. `records` is owner-only:
// absent and empty are different answers and read differently.

const SMOULDER_REASONS = new Map<string, string>([
  ["open_over_4h", "open more than 4 hours"],
  ["retriggered", "triggered again"],
]);

/** `Showing 50 of 73.` when the Gateway capped the list, else empty. */
export function cappedNote(c: HandoffCounted<unknown>): string {
  return c.total > c.items.length ? `Showing ${c.items.length} of ${c.total}.` : "";
}

export function handoffGapLines(gaps: readonly HandoffGap[]): string[] {
  return gaps.map((g) => `- ${proseLine(g.detail, 500)} (${inlineCode(oneLine(g.code))})`);
}

function recordLine(r: HandoffRecordRef, now: number, extra?: string): string {
  const parts = [
    proseLine(r.title, 200),
    r.severity === null ? "no severity" : proseLine(r.severity, 80),
    proseLine(r.service ?? r.triggerService, 80),
    `opened ${formatTabTime(now, r.openedAtMs)}`,
  ];
  if (r.closedAtMs !== null) parts.push(`closed ${formatTabTime(now, r.closedAtMs)}`);
  if (extra !== undefined) parts.push(extra);
  parts.push(serviceCode(r.recordId));
  return `- ${parts.join(" · ")}`;
}

function section<T extends HandoffRecordRef>(
  title: string,
  c: HandoffCounted<T>,
  now: number,
  showEmpty: boolean,
  extra?: (r: T) => string,
): string[] {
  if (c.items.length === 0 && !showEmpty) return [];
  const out = [`### ${title}`, ""];
  if (c.items.length === 0) out.push("None.");
  for (const r of c.items) out.push(recordLine(r, now, extra?.(r)));
  const note = cappedNote(c);
  if (note !== "") out.push("", note);
  out.push("");
  return out;
}

function freshnessLines(r: HandoffRecords, now: number): string[] {
  return r.freshness.map((f) => {
    const svc = proseLine(f.service, 80);
    if (!f.connected) return `- ${svc} · not connected`;
    return f.lastSyncMs === null
      ? `- ${svc} · connected · never synced`
      : `- ${svc} · connected · synced ${formatRelativeTime(now, f.lastSyncMs)}`;
  });
}

export function renderHandoffRecords(r: OncallHandoffResult, now: number): string {
  const records = r.records;
  if (records === undefined) {
    if (r.status !== "ok") return "";
    return [
      "## Incident records",
      "",
      "Incident records are not part of this handoff. A Gateway older than 12.1 does not send them to the editor; update the Nimbus Gateway to see them.",
      "",
    ].join("\n");
  }
  const out = ["## Incident records", ""];
  if (records.status === "no_records") {
    out.push("No incident record was opened, resolved or still open in this window.", "");
  } else {
    const ok = records.status === "ok";
    if (!ok) out.push(`Incident records: ${proseLine(records.status, 80)}.`, "");
    out.push(
      ...section("Opened", records.opened, now, ok),
      ...section("Resolved", records.resolved, now, ok),
      ...section("Still open", records.stillOpen, now, ok),
      ...section(
        "Smouldering",
        records.smouldering,
        now,
        ok,
        (s) => SMOULDER_REASONS.get(s.reason) ?? proseLine(s.reason, 80),
      ),
    );
  }
  const fresh = freshnessLines(records, now);
  if (fresh.length > 0) out.push(...fresh, "");
  const gaps = handoffGapLines(records.gaps);
  if (gaps.length > 0) out.push(...gaps, "");
  return out.join("\n");
}

type SafeUrl = (u: string) => string | undefined;

const WATCH_REASONS = new Map<string, string>([
  ["reopened", "reopened"],
  ["changed_state_repeatedly", "changed state repeatedly"],
]);

/** An identifier from the Gateway as inline code, on one line, clamped to 128. */
function serviceCode(s: string): string {
  return inlineCode(plainLine(s, 128));
}

function isoDate(ms: number): string {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "unknown" : d.toISOString().slice(0, 10);
}

function headerLines(r: OncallHandoffResult, sent: OncallHandoffParams, now: number): string[] {
  const w = r.window;
  const out = [`From ${formatTabTime(now, w.fromMs)} to ${formatTabTime(now, w.toMs)}`, ""];
  if (w.basis === "explicit") {
    // The Gateway's reason for an explicit window names CLI flags.
    out.push(
      sent.until === undefined ? "You chose this window; it ends now." : "You chose this window.",
    );
  } else {
    out.push(proseLine(w.reason, 500));
  }
  out.push("");
  if (r.service !== null) out.push(`Service: ${serviceCode(r.service)}`, "");
  for (const f of r.freshness) {
    const src = proseLine(f.source, 80);
    out.push(
      f.lastSyncMs === null
        ? `- ${src} never synced`
        : `- ${src} synced ${formatRelativeTime(now, f.lastSyncMs)}`,
    );
  }
  if (r.freshness.length > 0) out.push("");
  out.push("From the local index, as of each source's last sync.", "");
  if (r.historyStartsMs !== null) {
    out.push(
      `State changes are known from ${isoDate(r.historyStartsMs)}; earlier ones are not.`,
      "",
    );
  }
  return out;
}

function reducedShift(s: HandoffShift, now: number): string {
  const parts = shiftParts(s, {
    me: "you",
    text: (t) => proseLine(t, 200),
    time: (ms) => formatWallTime(now, ms),
    schedule: true,
    fromMs: s.startMs,
    untilMs: s.endMs,
  });
  return `- ${parts.join(" · ")}`;
}

function shiftLines(r: OncallHandoffResult, now: number): string[] {
  const sh = r.shift;
  const out = ["## Your shift", ""];
  switch (sh.status) {
    case "ok":
      if (sh.mine.length > 0) out.push("You were on call in this window.", "");
      if (sh.onCallNow.some((s) => s.isMe)) out.push("You are on call now.", "");
      break;
    case "none_on_call":
      out.push("Nobody is on call now, by the indexed schedules.", "");
      break;
    case "no_data":
      out.push("No on-call schedule is indexed.", "");
      break;
    default:
      out.push(`Status: ${proseLine(sh.status, 80)}.`, "");
  }
  for (const [title, list] of [
    ["You were on call", sh.mine],
    ["On call now", sh.onCallNow],
    ["Next", sh.next],
  ] as const) {
    if (list.length === 0) continue;
    out.push(`### ${title}`, "", ...list.map((s) => reducedShift(s, now)), "");
  }
  for (const src of sh.sources) {
    const line = sourceAgeLine(src, now, "tab");
    if (line !== undefined) out.push(line, "");
  }
  return out;
}

function eventLabel(e: HandoffEvent): string {
  switch (e.kind) {
    case "opened":
    case "resolved":
      return e.kind;
    case "removed":
      return "removed from the source";
    case "state_changed":
      return `${e.from === null ? "unknown" : proseLine(e.from, 80)} → ${e.to === null ? "unknown" : proseLine(e.to, 80)}`;
    default:
      return proseLine(e.kind, 80);
  }
}

function withNote(lines: string[], c: HandoffCounted<unknown>): string[] {
  const note = cappedNote(c);
  return note === "" ? [...lines, ""] : [...lines, "", note, ""];
}

function eventLines(r: OncallHandoffResult, now: number, safeUrl: SafeUrl): string[] {
  const out = ["## What happened", ""];
  if (r.events.items.length === 0 && r.events.total === 0) {
    return [...out, "No incident or alert changed state in this window.", ""];
  }
  const lines = r.events.items.map((e) => {
    const observed = e.atBasis === "observed" ? " (when the index saw it)" : "";
    return `- ${formatTabTime(now, e.atMs)} · ${escapeInline(sourceLabel(e.source))} · ${eventLabel(e)}: ${mdLink(proseLine(e.title, 200), e.url, safeUrl)}${observed}`;
  });
  return withNote([...out, ...lines], r.events);
}

function deploymentLine(d: HandoffDeployment, now: number, safeUrl: SafeUrl): string {
  const parts = [
    formatTabTime(now, d.startedAtMs),
    serviceCode(d.serviceId),
    proseLine(d.environment, 80),
    `${proseLine(d.conclusion, 80)}: ${mdLink(proseLine(d.title, 200), d.url, safeUrl)}`,
    inlineCode(oneLine(d.sha).slice(0, 7)),
  ];
  return `- ${parts.join(" · ")}`;
}

function deploymentLines(r: OncallHandoffResult, now: number, safeUrl: SafeUrl): string[] {
  const out = ["## Deployments", ""];
  if (r.deployments.items.length === 0 && r.deployments.total === 0) {
    return [...out, "No deployment started in this window.", ""];
  }
  return withNote(
    [...out, ...r.deployments.items.map((d) => deploymentLine(d, now, safeUrl))],
    r.deployments,
  );
}

function openLines(r: OncallHandoffResult, now: number, safeUrl: SafeUrl): string[] {
  const out = ["## Still open", ""];
  if (r.stillOpen.items.length === 0 && r.stillOpen.total === 0) {
    return [...out, "No incident or alert is open.", ""];
  }
  const lines = r.stillOpen.items.map((o) => {
    const parts = [
      mdLink(proseLine(o.title, 200), o.url, safeUrl),
      escapeInline(sourceLabel(o.source)),
      o.severity === null ? "no severity" : proseLine(o.severity, 80),
      `opened ${formatTabTime(now, o.openedAtMs)}`,
    ];
    if (o.acknowledged !== null) parts.push(o.acknowledged ? "acknowledged" : "not acknowledged");
    return `- ${parts.join(" · ")}`;
  });
  return withNote([...out, ...lines], r.stillOpen);
}

function watchLines(r: OncallHandoffResult, now: number, safeUrl: SafeUrl): string[] {
  const { flagged, deploysWithIncidents: corr, due } = r.watch;
  const out = ["## Watch", ""];
  if (flagged.total === 0 && corr.total === 0 && due.total === 0) {
    return [...out, "Nothing to watch.", ""];
  }
  if (flagged.items.length > 0 || flagged.total > 0) {
    out.push(
      "### Flagged",
      "",
      ...withNote(
        flagged.items.map(
          (f) =>
            `- ${WATCH_REASONS.get(f.reason) ?? proseLine(f.reason, 80)} · ${mdLink(proseLine(f.title, 200), f.url, safeUrl)} · ${proseLine(f.detail, 500)}`,
        ),
        flagged,
      ),
    );
  }
  if (corr.items.length > 0 || corr.total > 0) {
    out.push(
      "### Deploys followed by incidents",
      "",
      "Timing only — a deploy before an incident is not shown to have caused it.",
      "",
    );
    const lines: string[] = [];
    for (const c of corr.items) {
      lines.push(deploymentLine(c.deployment, now, safeUrl));
      for (const i of c.items) {
        lines.push(
          `  - ${escapeInline(sourceLabel(i.source))} · ${proseLine(i.title, 200)} · opened ${formatTabTime(now, i.openedAtMs)} · ${i.stillOpen ? "still open" : "closed"}`,
        );
      }
    }
    out.push(...withNote(lines, corr));
  }
  if (due.items.length > 0 || due.total > 0) {
    out.push(
      "### Due in the next 24 hours",
      "",
      ...withNote(
        due.items.map((d) => {
          const parts = [
            mdLink(proseLine(d.title, 200), d.url, safeUrl),
            proseLine(d.service, 80),
            `due ${formatWallTime(now, d.dueMs)}`,
          ];
          if (d.overdue) parts.push("**overdue**");
          return `- ${parts.join(" · ")}`;
        }),
        due,
      ),
    );
  }
  return out;
}

export function renderHandoff(
  r: OncallHandoffResult,
  sent: OncallHandoffParams,
  now: number,
  safeUrl: SafeUrl,
): string {
  const out = [...headerLines(r, sent, now)];
  if (r.status !== "ok" && r.status !== "no_match") {
    out.push(`Status: ${proseLine(r.status, 80)}.`, "");
  }
  if (r.status === "no_match") {
    out.push(`No configured service matches ${serviceCode(r.service ?? "")}.`, "");
    if (r.known.length > 0) {
      out.push("Configured services:", "", ...r.known.map((k) => `- ${serviceCode(k)}`), "");
    }
    out.push(...shiftLines(r, now));
    return `${out.join("\n").trimEnd()}\n`;
  }
  out.push(
    ...shiftLines(r, now),
    ...eventLines(r, now, safeUrl),
    ...deploymentLines(r, now, safeUrl),
    ...openLines(r, now, safeUrl),
    ...watchLines(r, now, safeUrl),
  );
  const records = renderHandoffRecords(r, now);
  if (records !== "") out.push(records);
  const gaps = handoffGapLines(r.gaps);
  if (gaps.length > 0) out.push("## Gaps", "", ...gaps, "");
  return `${out.join("\n").trimEnd()}\n`;
}
