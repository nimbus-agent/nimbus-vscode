import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { plainLine } from "../markdown-text.js";
import { formatRelativeTime, formatWallTime } from "../sidebar/relative-time.js";
import { ONCALL_STALE_MS, type OncallRead } from "./now-cache.js";
import { shiftParts, sourceAgeLine } from "./text.js";

// The on-call status-bar chip's text, tooltip and colour. Pure. Every Gateway
// string is one line and clamped; in the chip text `$(` is also escaped so a name
// cannot render as a codicon. The result is never logged: it names a person.

const MAX_TOOLTIP_SHIFTS = 10;
const MAX_NEXT_ON_NONE = 3;
const WARNING = " $(warning)";

export type ChipInput = {
  enabled: boolean;
  connected: boolean;
  read: OncallRead | undefined;
  lastGood: { result: OncallNowResult; at: number } | undefined;
};

export type ChipView = {
  text: string;
  tooltip: string;
  command: "nimbus.showOncallHandoff";
  backgroundColor: { id: string } | undefined;
};

/** A Gateway string for the chip text: one line, 40 chars, `$(` written `\$(`. */
export function chipName(s: string): string {
  return plainLine(s, 40).replaceAll("$(", "\\$(");
}

const tipText = (s: string): string => plainLine(s, 80);

function shiftLine(s: OncallShiftView, now: number, when: "until" | "from"): string {
  const parts = shiftParts(s, {
    me: "You",
    text: tipText,
    time: (ms) => formatWallTime(now, ms),
    schedule: true,
    ...(when === "until" ? { untilMs: s.endMs } : { fromMs: s.startMs }),
  });
  const [who, ...rest] = parts;
  return rest.length > 0 ? `${who} — ${rest.join(", ")}` : (who ?? "");
}

function base(r: OncallNowResult): { text: string; warn: boolean; red: boolean } | undefined {
  switch (r.status) {
    case "no_data":
    case "no_match":
      return undefined;
    case "none_on_call":
      return { text: "$(bell-slash) Nobody on call", warn: false, red: true };
    case "ok": {
      if (r.youAreOnCall) return { text: "$(bell) On call", warn: false, red: false };
      if (r.shifts.length === 0) {
        return { text: "$(bell) On call: no shift listed", warn: true, red: false };
      }
      const names = new Set(r.shifts.map((s) => s.userName));
      const [only] = [...names];
      return {
        text:
          names.size === 1 && only !== undefined
            ? `$(bell) ${chipName(only)}`
            : `$(bell) ${names.size} on call`,
        warn: false,
        red: false,
      };
    }
    default:
      return { text: `$(bell) On call: ${chipName(r.status)}`, warn: false, red: false };
  }
}

function tooltipOf(r: OncallNowResult, now: number, refresh: string | undefined): string {
  const asOf = formatRelativeTime(now, r.asOfMs);
  const lines: string[] = [
    r.status === "none_on_call"
      ? `Nobody on call (as of ${asOf}).`
      : `On call now (as of ${asOf}):`,
  ];
  for (const s of r.shifts.slice(0, MAX_TOOLTIP_SHIFTS))
    lines.push(`  ${shiftLine(s, now, "until")}`);
  if (r.shifts.length > MAX_TOOLTIP_SHIFTS) {
    lines.push(
      `and ${r.shifts.length - MAX_TOOLTIP_SHIFTS} more — Show Who Is On Call lists them all.`,
    );
  }
  if (r.status === "ok" && r.shifts.length === 0) {
    lines.push("The Gateway reported someone on call but listed no shift.");
  }
  if (r.status === "none_on_call") {
    if (r.next.length > 0) lines.push("Next on call:");
    for (const s of r.next.slice(0, MAX_NEXT_ON_NONE)) lines.push(`  ${shiftLine(s, now, "from")}`);
  } else if (r.next[0] !== undefined) {
    lines.push(`Next: ${shiftLine(r.next[0], now, "from")}`);
  }
  for (const src of r.sources) {
    const l = sourceAgeLine(src, now, "tooltip");
    if (l !== undefined) lines.push(l);
  }
  if (refresh !== undefined) lines.push(refresh);
  for (const g of r.gaps) lines.push(plainLine(g, 200));
  lines.push("Click for the shift handoff.");
  return lines.join("\n");
}

export function formatOncallChip(input: ChipInput, now: number): ChipView | undefined {
  const { read } = input;
  if (!input.enabled || !input.connected || read === undefined) return undefined;
  let result: OncallNowResult;
  let refresh: string | undefined;
  if (read.kind === "ok") {
    result = read.result;
  } else if (read.kind === "failed") {
    const good = input.lastGood;
    if (good === undefined || now - good.at > ONCALL_STALE_MS) return undefined;
    result = good.result;
    refresh = `Could not refresh: ${plainLine(read.message, 200)} — showing what was read ${formatRelativeTime(now, good.at)}.`;
  } else {
    return undefined;
  }
  const b = base(result);
  if (b === undefined) return undefined;
  const warn = b.warn || refresh !== undefined || result.sources.some((s) => s.stale);
  return {
    text: warn ? `${b.text}${WARNING}` : b.text,
    tooltip: tooltipOf(result, now, refresh),
    command: "nimbus.showOncallHandoff",
    backgroundColor: b.red ? { id: "statusBarItem.warningBackground" } : undefined,
  };
}
