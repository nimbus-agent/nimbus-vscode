import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { inlineCode, plainLine, proseLine } from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";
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
    const parts = shiftParts(s, {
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
  );
  out.push(...statusLines(r), "");
  out.push(...shiftSection("On call now", r.shifts, now, "until"));
  out.push(...shiftSection("Next", r.next, now, "from"));
  if (r.status !== "no_data" && r.gaps.length > 0) {
    out.push("## Gaps", "", ...r.gaps.map((g) => `- ${proseLine(g, 500)}`), "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
