import type { CostChangeDeploy, CostWhyCurrency, CostWhyReport } from "@nimbus-dev/client";
import { clampText, oneLine, plainLine } from "../markdown-text.js";
import type { CostRead } from "./cache.js";

// The context panel's cost line under a service: the last 14 days against the
// 14 before, in the currency with the largest current amount. "No cost lines"
// is never shown as "costs nothing": an empty answer gets no row at all. Pure.

export const COST_FAILED = "Couldn't read the cost";
/** A rise of this many percent or more sets the `warning` icon id (provisional; not a setting). The context panel draws no icons today. */
export const COST_RISE_WARN_PCT = 20;

const PROVISIONAL = "latest days provisional";

export interface CostLine {
  label: string;
  detail?: string;
  iconId: "graph" | "warning" | "error";
  failed?: true;
}

/** `amount` in `currency`, no decimals from 100 (either sign); a code `Intl` rejects is written after the number. */
export function formatAmount(amount: number, currency: string): string {
  const digits = Math.abs(amount) >= 100 ? 0 : 2;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${amount.toFixed(digits)} ${currency}`;
  }
}

/** Currency codes, largest current amount first, ties by code. */
export function currenciesByAmount(byCurrency: CostWhyReport["byCurrency"]): string[] {
  // The codes are an object's keys, so no two are equal.
  return Object.entries(byCurrency)
    .sort(([a, x], [b, y]) => y.current - x.current || (a < b ? -1 : 1))
    .map(([code]) => code);
}

function movement(c: CostWhyCurrency): string {
  if (c.change === 0) return "unchanged";
  if (c.changePct === null) return "new this period";
  const sign = c.changePct > 0 ? "+" : "";
  return `${sign}${c.changePct.toFixed(1)}% vs the 14 days before`;
}

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The start of a `YYYY-MM-DD` day in UTC, or undefined when it is not one. */
function dayStart(day: string | null): number | undefined {
  if (day === null || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const ms = Date.parse(`${day}T00:00:00Z`);
  // `Date.parse` rolls 30 February over into March rather than refusing it.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) return undefined;
  return ms;
}

function shortDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** The pull request, else the short commit; undefined when neither is known. */
function deployName(d: CostChangeDeploy): string | undefined {
  const repo = plainLine(d.pr?.repo ?? "", 60);
  const number = d.pr?.number ?? null;
  if (repo !== "" && number !== null) return `${repo}#${number}`;
  return clampText(oneLine(d.sha), 7).text || undefined;
}

type Near = { name: string; environment: string; ms: number; sha: string; rank: number };

/** The spike day, then the day before, then the day after, which cannot precede the rise. */
const DAY_RANK = new Map([
  [0, 0],
  [-1, 1],
  [1, 2],
]);

const compareText = (a: string, b: string): number => {
  if (a === b) return 0;
  return a < b ? -1 : 1;
};

function byCloseness(a: Near, b: Near): number {
  if (a.rank !== b.rank) return a.rank - b.rank;
  // Up to the spike day the latest is closest to the rise; after it, the earliest.
  const later = a.rank === 2 ? a.ms - b.ms : b.ms - a.ms;
  return later || compareText(a.sha, b.sha) || compareText(a.environment, b.environment);
}

/**
 * A successful deploy within a day of the spike. Not the Gateway's `nearSpike`:
 * with several currencies that is about the earliest spike of any of them.
 */
function deployNear(r: CostWhyReport, spikeMs: number): Near | undefined {
  const near = r.context.flatMap((c) =>
    c.deploys.flatMap((d): Near[] => {
      const ms = d.finishedAtMs ?? d.startedAtMs;
      const rank = DAY_RANK.get(Math.floor((ms - spikeMs) / DAY_MS));
      const name = deployName(d);
      if (rank === undefined || name === undefined || d.conclusion !== "success") return [];
      return [{ name, environment: plainLine(d.environment, 40), ms, sha: d.sha, rank }];
    }),
  );
  near.sort(byCloseness);
  return near[0];
}

/**
 * When the cost spiked, and one deploy near it. A matter of timing, never of
 * cause; and no deploy found is not said, since the Gateway's list may be cut.
 */
function spikeParts(r: CostWhyReport, c: CostWhyCurrency): string[] {
  const spikeMs = dayStart(c.spikeDay);
  if (spikeMs === undefined) return [];
  const spike = `spike ${shortDay(spikeMs)}`;
  const d = deployNear(r, spikeMs);
  if (d === undefined) return [spike];
  const where = d.environment === "" ? "" : `${d.environment}, `;
  return [spike, `deploy near it: ${d.name} (${where}${shortDay(d.ms)})`];
}

export function costLine(read: CostRead): CostLine | undefined {
  if (read.kind === "failed") return { label: COST_FAILED, iconId: "error", failed: true };
  if (read.kind !== "ok" || read.result.empty) return undefined;
  const r = read.result;
  const codes = currenciesByAmount(r.byCurrency);
  const code = codes[0];
  const c = code === undefined ? undefined : r.byCurrency[code];
  if (code === undefined || c === undefined) return undefined;
  const head =
    r.target.kind === "product"
      ? `Cost (14 days, product "${plainLine(r.target.name, 40)}")`
      : "Cost (14 days)";
  const more = codes.length - 1;
  const noun = more === 1 ? "currency" : "currencies";
  const tail = more === 0 ? "" : ` · +${more} more ${noun}`;
  const label = `${head}: ${plainLine(formatAmount(c.current, code), 40)} · ${movement(c)}${tail}`;
  const provisional =
    r.provisionalFrom !== null || r.freshness.some((f) => f.provisionalFrom !== null);
  const warn = c.change !== 0 && c.changePct !== null && c.changePct >= COST_RISE_WARN_PCT;
  // The Gateway names a spike day for any day above the earlier mean, so only a
  // rise worth a warning is called a spike.
  const notes = [...(warn ? spikeParts(r, c) : []), ...(provisional ? [PROVISIONAL] : [])];
  return {
    label,
    ...(notes.length > 0 ? { detail: notes.join(" · ") } : {}),
    iconId: warn ? "warning" : "graph",
  };
}
