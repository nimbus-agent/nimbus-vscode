import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { nameOr } from "../email-shaped.js";
import { inlineCode, plainLine, proseLine, safeTitlePart } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
import { classifyMatch, NAME_HIDDEN } from "./service-line.js";
import { shiftParts, sourceAgeLine } from "./text.js";

// `On call now.md`. Pure. `youAreOnCall` is the Gateway's own answer, computed
// before its row cap; the sentence never reads the listed shifts.

const NO_NAME = "no schedule name";

function statusLines(r: OncallNowResult): string[] {
  switch (r.status) {
    case "ok":
      return [r.youAreOnCall ? "You are on call." : "You are not on call."];
    case "none_on_call":
      return ["Nobody is on call now, by the indexed schedules."];
    case "no_data":
      return ["No on-call schedule is indexed.", ...r.gaps.map((g) => `- ${proseLine(g, 500)}`)];
    case "no_match":
      return [
        "No schedule, policy or service matched.",
        ...(r.known.length > 0
          ? ["Known names:", ...r.known.map((k) => `- ${inlineCode(plainLine(k, 128))}`)]
          : []),
      ];
    default:
      return [`Status: ${proseLine(r.status, 80)}.`];
  }
}

function shiftSection(
  title: string,
  shifts: readonly OncallShiftView[],
  now: number,
  when: "until" | "from",
): string[] {
  if (shifts.length === 0) return [];
  const groups = new Map<string, string[]>();
  for (const s of shifts) {
    const name = s.scheduleName ?? s.policyName;
    const heading = name === null ? NO_NAME : proseLine(name, 200);
    // An e-mail-shaped or blank name is never shown; the rest is escaped below.
    const named = { ...s, userName: nameOr(s.userName, NAME_HIDDEN) };
    const parts = shiftParts(named, {
      me: "you",
      text: (t) => proseLine(t, 200),
      time: (ms) => formatTabTime(now, ms),
      schedule: false,
      ...(when === "until" ? { untilMs: s.endMs } : { fromMs: s.startMs }),
      services: s.serviceNames,
    });
    const lines = groups.get(heading) ?? [];
    lines.push(`- ${parts.join(" · ")}`);
    groups.set(heading, lines);
  }
  const out = [`## ${title}`, ""];
  for (const [heading, lines] of groups) out.push(`### ${heading}`, "", ...lines, "");
  return out;
}

export function renderOncallNow(r: OncallNowResult, now: number): string {
  const out: string[] = [`As of ${formatTabTime(now, r.asOfMs)}.`, ""];
  for (const src of r.sources) {
    const line = sourceAgeLine(src, now, "tab");
    if (line !== undefined) out.push(line, "");
  }
  out.push(
    "From the local index, as of the last sync — not PagerDuty or Jira Service Management live.",
    "",
    ...statusLines(r),
    "",
    ...shiftSection("On call now", r.shifts, now, "until"),
    ...shiftSection("Next", r.next, now, "from"),
  );
  if (r.status !== "no_data" && r.gaps.length > 0) {
    out.push("## Gaps", "", ...r.gaps.map((g) => `- ${proseLine(g, 500)}`), "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

/** `On call — <service>.md`, the service made safe for a tab title. */
export function oncallForTitle(service: string): string {
  const part = safeTitlePart(service);
  return `On call — ${part === "" ? "service" : part}.md`;
}

const VIA: Readonly<Record<string, string>> = {
  binding: "its service binding in nimbus.toml",
  service_id: "PagerDuty service id",
  service_name: "PagerDuty service name",
  schedule_or_policy: "schedule or policy name",
};

const NO_MATCH_HINT =
  "To tie a service to its rotation, add a `[ci.service.<id>]` binding with its PagerDuty services to nimbus.toml.";

function leadLine(r: OncallNowResult, service: string): string {
  const head = `Who is on call for ${inlineCode(plainLine(service, 128))}`;
  const via = r.resolvedVia;
  if (via === null) return `${head}.`;
  // Own properties only: an unknown rule named `constructor` is still unknown.
  const known = Object.hasOwn(VIA, via) ? VIA[via] : undefined;
  const how = known ?? `the Gateway's ${inlineCode(plainLine(via, 80))} rule`;
  const answered = r.status === "ok" || r.status === "none_on_call";
  const m = answered ? classifyMatch(r, service) : undefined;
  if (m === undefined || m.kind === "exact") {
    return `${head}, matched by ${how}.`;
  }
  const term = proseLine(service, 128);
  const named = m.name === undefined ? "" : ` ("${proseLine(m.name, 200)}")`;
  return `${head}, matched by ${how} — a loose match: it contains "${term}"${named}.`;
}

/** The on-call tab narrowed to one service: a lead line, then the usual body. */
export function renderOncallNowFor(r: OncallNowResult, service: string, now: number): string {
  const out = [leadLine(r, service), "", renderOncallNow(r, now).trimEnd()];
  if (r.status === "no_match") out.push("", NO_MATCH_HINT);
  return `${out.join("\n")}\n`;
}
