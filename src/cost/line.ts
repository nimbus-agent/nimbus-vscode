import type { CostWhyCurrency, CostWhyReport } from "@nimbus-dev/client";
import { plainLine } from "../markdown-text.js";
import type { CostRead } from "./cache.js";

// The context panel's cost line under a service: the last 14 days against the
// 14 before, in the currency with the largest current amount. "No cost lines"
// is never shown as "costs nothing": an empty answer gets no row at all. Pure.

export const COST_FAILED = "Couldn't read the cost";
/** A rise of this many percent or more sets the `warning` icon id (provisional; not a setting). The context panel draws no icons today. */
export const COST_RISE_WARN_PCT = 20;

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

function byCode(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Currency codes, largest current amount first, ties by code. */
export function currenciesByAmount(byCurrency: CostWhyReport["byCurrency"]): string[] {
  return Object.keys(byCurrency).sort((a, b) => {
    const d = (byCurrency[b]?.current ?? 0) - (byCurrency[a]?.current ?? 0);
    return d !== 0 ? d : byCode(a, b);
  });
}

function movement(c: CostWhyCurrency): string {
  if (c.change === 0) return "unchanged";
  if (c.changePct === null) return "new this period";
  const sign = c.changePct > 0 ? "+" : "";
  return `${sign}${c.changePct.toFixed(1)}% vs the 14 days before`;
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
  return {
    label,
    ...(provisional ? { detail: "latest days provisional" } : {}),
    iconId: warn ? "warning" : "graph",
  };
}
