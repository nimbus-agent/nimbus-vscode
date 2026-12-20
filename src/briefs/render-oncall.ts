import type { OncallBrief } from "@nimbus-dev/client";
import { nameOr } from "../email-shaped.js";
import { inlineCode, mdLink, oneLine, plainLine, proseLine } from "../markdown-text.js";
import { shiftParts, sourceAgeLine } from "../oncall/text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { gapsFooter } from "./render.js";

export const ONCALL_BRIEF_TITLE = "On-call brief.md";

/** Each gap's detail and remediation, clamped unescaped before `gapsFooter` escapes them. */
const GAP_MAX = 500;

// `On-call brief.md`, from the structured `OncallBrief`. Pure. Only structured
// fields are read: never the synthesis text, and never an e-mail address
// (`assigneeEmails` is only counted, `resolvedByEmail` is not read). Every field
// is guarded, so an odd Gateway shape degrades to less text rather than a throw.

const SELECTION_LABELS = new Map<string, string>([
  ["explicit", "You chose this incident."],
  ["auto_assigned", "The newest active incident assigned to you."],
  ["auto_service", "The newest active incident on this service, whoever it is assigned to."],
]);

type Safe = (u: string) => string | undefined;
type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const prose = (v: unknown, max: number): string => (typeof v === "string" ? proseLine(v, max) : "");
/** A Gateway id as inline code, or "" when blank. */
const code = (v: unknown): string => {
  const s = typeof v === "string" ? oneLine(v) : "";
  return s === "" ? "" : inlineCode(s);
};

function link(r: Rec, safe: Safe, fallback: string): string {
  const text = prose(r.title, 200) || fallback;
  return mdLink(text, typeof r.url === "string" ? r.url : null, safe);
}

function freshness(f: unknown, now: number): string[] {
  const r = isRec(f) ? f : {};
  const last = num(r.lastSyncMs);
  let line: string;
  if (last !== null) {
    line = `PagerDuty last synced ${formatTabTime(now, last)}`;
  } else if (r.reason === "no_sync_record") {
    line = "PagerDuty has never been scheduled to sync";
  } else if (r.reason === "never_synced") {
    line = "PagerDuty has not finished a sync yet";
  } else {
    line = "PagerDuty's last sync time is unknown";
  }
  return [
    `${line}.`,
    "",
    "The incident's status is as PagerDuty last reported it to the index.",
    "",
  ];
}

function incidentSection(b: Rec, safe: Safe, now: number): string[] {
  const inc = isRec(b.incident) ? b.incident : {};
  const out = ["## Incident", "", `**${link(inc, safe, "(untitled incident)")}**`, ""];
  const meta = [inc.status, inc.severity, inc.urgency]
    .map((v) => prose(v, 80))
    .filter((s) => s !== "");
  if (meta.length > 0) out.push(meta.join(" · "), "");
  const facts: string[] = [`opened ${formatTabTime(now, num(inc.openedAtMs))}`];
  const n = Array.isArray(inc.assigneeEmails) ? inc.assigneeEmails.length : null;
  if (n !== null) {
    const who = n === 1 ? "person" : "people";
    facts.push(n === 0 ? "unassigned" : `assigned to ${n} ${who}`);
  }
  const svc = code(inc.pagerdutyServiceId);
  if (svc !== "") facts.push(`PagerDuty service ${svc}`);
  out.push(facts.join(" · "), "");
  const sel = typeof b.selection === "string" ? b.selection : "";
  const why = SELECTION_LABELS.get(sel) ?? prose(sel, 80);
  if (why !== "") out.push(why, "");
  const others = list(b.otherActiveIncidents)
    .map((o) => {
      const parts = [prose(o.title, 200)];
      if (num(o.openedAtMs) !== null) parts.push(`opened ${formatTabTime(now, num(o.openedAtMs))}`);
      parts.push(code(o.id));
      const kept = parts.filter((p) => p !== "");
      return kept.length === 0 ? "" : `- ${kept.join(" · ")}`;
    })
    .filter((l) => l !== "");
  if (others.length > 0) {
    out.push(
      "Also active:",
      "",
      ...others,
      "",
      "Not briefed here — pick it from On-call Brief to brief it instead.",
      "",
    );
  }
  return out;
}

const NAME_NOT_SHOWN = "someone (name not shown)";

function shiftLines(shifts: unknown, now: number): string[] {
  return list(shifts).map((s) => {
    const parts = shiftParts(
      {
        // An address is never shown as a name; schedule and policy names are untouched.
        userName: nameOr(typeof s.userName === "string" ? s.userName : null, NAME_NOT_SHOWN),
        isMe: s.isMe === true,
        scheduleName: typeof s.scheduleName === "string" ? s.scheduleName : null,
        policyName: typeof s.policyName === "string" ? s.policyName : null,
        level: num(s.level),
      },
      {
        me: "you",
        text: (t) => proseLine(t, 200) || "unnamed",
        time: (ms) => formatTabTime(now, ms),
        schedule: true,
        untilMs: num(s.endMs),
      },
    );
    return `- ${parts.join(" · ")}`;
  });
}

/** The who-is-on-call section, and the gaps it printed (so the footer does not repeat them). */
function onCallSection(v: unknown, now: number): string[] {
  const out = ["## Who is on call", ""];
  if (!isRec(v)) {
    out.push(
      "The incident carries no PagerDuty service id, so who is on call for it is unknown.",
      "",
    );
    return out;
  }
  const gaps = [
    ...new Set(
      (Array.isArray(v.gaps) ? v.gaps : [])
        .filter((g): g is string => typeof g === "string")
        .map((g) => proseLine(g, 500))
        .filter((g) => g !== ""),
    ),
  ];
  const shifts = list(v.shifts);
  switch (v.status) {
    case "ok":
      out.push(
        shifts.some((s) => s.isMe === true)
          ? "You are on call for this service."
          : "Someone is on call for this service.",
      );
      break;
    case "none_on_call":
      out.push("Nobody is on call for this service now, by the indexed schedules.");
      break;
    case "no_data":
      out.push("No on-call schedule is indexed.");
      break;
    case "no_match":
      out.push("No indexed schedule covers this service.");
      break;
    default:
      out.push(`Status: ${prose(v.status, 80) || "unknown"}.`);
  }
  out.push("");
  for (const src of list(v.sources)) {
    const line = sourceAgeLine(
      {
        source: typeof src.source === "string" ? src.source : "unknown",
        oldestFetchedMs: num(src.oldestFetchedMs),
        stale: src.stale === true,
      },
      now,
      "tab",
    );
    if (line !== undefined) out.push(line, "");
  }
  const now_ = shiftLines(v.shifts, now);
  if (now_.length > 0) out.push("On call now:", "", ...now_, "");
  const next = shiftLines(v.next, now);
  if (next.length > 0) out.push("Next:", "", ...next, "");
  if (gaps.length > 0) out.push(...gaps.map((g) => `- ${g}`), "");
  return out;
}

function bindingSection(b: Rec): { lines: string[]; bound: boolean } {
  if (!isRec(b.binding)) return { lines: [], bound: false };
  const pd =
    typeof b.binding.pagerdutyServiceId === "string" ? oneLine(b.binding.pagerdutyServiceId) : "";
  const nimbus =
    typeof b.binding.nimbusServiceId === "string" ? oneLine(b.binding.nimbusServiceId) : "";
  if (pd === "") {
    return {
      lines: [
        "This incident carries no PagerDuty service id, so the deploy, change and CI lanes below are empty by construction.",
        "",
      ],
      bound: false,
    };
  }
  if (nimbus === "") {
    return {
      lines: [
        `No configured Nimbus service claims PagerDuty service ${inlineCode(pd)}, so the deploy, change and CI lanes below are empty by construction.`,
        "",
      ],
      bound: false,
    };
  }
  return { lines: [], bound: true };
}

function deploymentSection(b: Rec, safe: Safe, now: number, bound: boolean): string[] {
  if (!isRec(b.deployment)) {
    return bound
      ? [
          "## The last deploy before it opened",
          "",
          "No deployment of this service started before the incident opened.",
          "",
        ]
      : [];
  }
  const d = b.deployment;
  const out = [
    "## The last deploy before it opened",
    "",
    `**${link(d, safe, "(untitled deployment)")}**`,
    "",
  ];
  const env = prose(d.environment, 80);
  const provider = prose(d.provider, 80);
  const where = env !== "" && provider !== "" ? `${env} via ${provider}` : env || provider;
  const sha = typeof d.sha === "string" ? code(oneLine(d.sha).slice(0, 7)) : "";
  const facts = [
    where,
    prose(d.conclusion, 80),
    sha,
    code(d.ref),
    `started ${formatTabTime(now, num(d.startedAtMs))}`,
    num(d.finishedAtMs) === null ? "" : `finished ${formatTabTime(now, num(d.finishedAtMs))}`,
  ].filter((p) => p !== "");
  out.push(facts.join(" · "), "", "Timing only — not shown to have caused the incident.", "");
  return out;
}

function changeSection(b: Rec, safe: Safe, now: number): string[] {
  const out: string[] = [];
  if (isRec(b.change)) {
    const c = b.change;
    out.push("## The change in it", "", `**${link(c, safe, "(untitled change)")}**`, "");
    const add = num(c.additions);
    const del = num(c.deletions);
    const files = num(c.changedFiles);
    const lines = [add === null ? "" : `+${add}`, del === null ? "" : `−${del}`].filter(
      (p) => p !== "",
    );
    const fileNoun = files === 1 ? "file" : "files";
    const stat = [lines.join(" "), files === null ? "" : `${files} ${fileNoun}`].filter(
      (p) => p !== "",
    );
    const facts = [
      num(c.mergedAtMs) === null ? "" : `merged ${formatTabTime(now, num(c.mergedAtMs))}`,
      stat.join(", "),
    ].filter((p) => p !== "");
    if (facts.length > 0) out.push(facts.join(" · "), "");
    out.push("That is a diffstat, not the diff.", "");
  }
  if (isRec(b.ciRun)) {
    const r = b.ciRun;
    out.push("## Its CI run", "", `**${link(r, safe, "(untitled run)")}**`, "");
    const facts = [prose(r.conclusion, 80), `ran ${formatTabTime(now, num(r.atMs))}`].filter(
      (p) => p !== "",
    );
    out.push(facts.join(" · "), "");
  }
  return out;
}

function shownOf(listed: number, total: unknown): string {
  const t = num(total);
  return t === null ? `${listed} shown` : `${listed} of ${t} shown`;
}

function messagesSection(b: Rec, safe: Safe, now: number): string[] {
  const out = ["## Chat about the service", ""];
  const msgs = list(b.messages);
  if (msgs.length === 0) {
    out.push("No chat about this service in the last 24 hours.", "");
    return out;
  }
  for (const m of msgs) {
    const parts = [
      formatTabTime(now, num(m.atMs)),
      prose(m.service, 80),
      link(m, safe, "(untitled message)"),
    ].filter((p) => p !== "");
    out.push(`- ${parts.join(" · ")}`);
  }
  const counts = isRec(b.counts) ? b.counts : {};
  out.push("", `${shownOf(msgs.length, counts.messages)}.`, "");
  return out;
}

function priorEnd(p: Rec, now: number): string {
  const resolved = num(p.resolvedAtMs);
  if (resolved !== null) return `resolved ${formatTabTime(now, resolved)}`;
  return p.closed === true ? "closed" : "still open";
}

function priorSection(b: Rec, safe: Safe, now: number): string[] {
  const prior = list(b.priorIncidents);
  if (prior.length === 0) return [];
  const out = ["## Earlier incidents", ""];
  for (const p of prior) {
    out.push(
      `- ${link(p, safe, "(untitled incident)")} · opened ${formatTabTime(now, num(p.openedAtMs))} · ${priorEnd(p, now)}`,
    );
  }
  const counts = isRec(b.counts) ? b.counts : {};
  const total = num(counts.priorIncidents);
  out.push("", total === null ? `${prior.length} listed.` : `${prior.length} of ${total}.`, "");
  return out;
}

export function renderOncall(
  b: OncallBrief,
  now: number,
  safeUrl: (u: string) => string | undefined,
): string {
  const r = b as unknown as Rec;
  const binding = bindingSection(r);
  const out: string[] = [
    ...freshness(r.syncFreshness, now),
    ...incidentSection(r, safeUrl, now),
    ...onCallSection(r.onCallNow, now),
    ...binding.lines,
    ...deploymentSection(r, safeUrl, now, binding.bound),
    ...changeSection(r, safeUrl, now),
    ...messagesSection(r, safeUrl, now),
    ...priorSection(r, safeUrl, now),
  ];
  const cut = num(r.truncatedCount);
  if (cut !== null && cut > 0) {
    const entries = cut === 1 ? "entry was" : "entries were";
    out.push(`${cut} more ${entries} cut for length.`, "");
  }
  const gaps = (Array.isArray(r.gaps) ? r.gaps : [])
    .filter(isRec)
    .map((g) => ({
      detail: typeof g.detail === "string" ? plainLine(g.detail, GAP_MAX) : "",
      ...(typeof g.remediation === "string" && oneLine(g.remediation) !== ""
        ? { remediation: plainLine(g.remediation, GAP_MAX) }
        : {}),
    }))
    .filter((g) => g.detail !== "");
  return `${out.join("\n").trimEnd()}${gapsFooter({ gaps })}\n`;
}
