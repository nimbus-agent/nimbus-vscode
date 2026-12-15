import type {
  HandoffCounted,
  HandoffGap,
  HandoffRecordRef,
  HandoffRecords,
  OncallHandoffResult,
} from "@nimbus-dev/client";
import { inlineCode, oneLine, proseLine } from "../markdown-text.js";
import { formatRelativeTime, formatTabTime } from "../sidebar/relative-time.js";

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
  parts.push(inlineCode(oneLine(r.recordId)));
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
