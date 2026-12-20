import type { CostWhyCurrency, CostWhyReport, CostWhyResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CostRead } from "../../src/cost/cache.js";
import { COST_FAILED, costLine, formatAmount } from "../../src/cost/line.js";

const cur = (o: Partial<CostWhyCurrency>): CostWhyCurrency => ({
  current: 0,
  previous: 0,
  change: 0,
  changePct: null,
  spikeDay: null,
  movers: [],
  moversTruncated: 0,
  ...o,
});

function report(o: Partial<CostWhyReport> = {}): CostWhyReport {
  return {
    empty: false,
    target: { kind: "service", name: "pay" },
    range: { fromDay: "2026-12-07", toDay: "2026-12-20", label: "last 14 days" },
    previous: { fromDay: "2026-11-23", toDay: "2026-12-06", label: "the 14 days before" },
    byCurrency: {
      USD: cur({ current: 3040, previous: 2520, change: 520, changePct: 20.6 }),
    },
    services: ["pay"],
    provisionalFrom: null,
    coverage: {},
    unassigned: {},
    freshness: [],
    excludedSources: [],
    notes: [],
    context: [],
    attribution: [],
    ...o,
  };
}

const ok = (result: CostWhyResult): CostRead => ({ kind: "ok", result, at: 0 });

describe("costLine", () => {
  it("one currency, a rise of 20 % or more: the warning icon", () => {
    expect(costLine(ok(report()))).toEqual({
      label: "Cost (14 days): $3,040 · +20.6% vs the 14 days before",
      iconId: "warning",
    });
  });

  it("below 20 %: graph", () => {
    const r = report({
      byCurrency: { USD: cur({ current: 3040, previous: 2535, change: 505, changePct: 19.9 }) },
    });
    expect(costLine(ok(r))?.iconId).toBe("graph");
  });

  it("a fall: a minus sign, graph", () => {
    const r = report({
      byCurrency: { USD: cur({ current: 700, previous: 1000, change: -300, changePct: -30 }) },
    });
    expect(costLine(ok(r))).toEqual({
      label: "Cost (14 days): $700 · -30.0% vs the 14 days before",
      iconId: "graph",
    });
  });

  it("no change: unchanged", () => {
    const r = report({
      byCurrency: { USD: cur({ current: 350, previous: 350, change: 0, changePct: 0 }) },
    });
    expect(costLine(ok(r))?.label).toBe("Cost (14 days): $350 · unchanged");
  });

  it("change 0 is checked before a null percent", () => {
    const r = report({ byCurrency: { USD: cur({ current: 0, previous: 0 }) } });
    expect(costLine(ok(r))?.label).toBe("Cost (14 days): $0.00 · unchanged");
  });

  it("nothing before: new this period, graph", () => {
    const r = report({
      byCurrency: { USD: cur({ current: 120, previous: 0, change: 120, changePct: null }) },
    });
    expect(costLine(ok(r))).toEqual({
      label: "Cost (14 days): $120 · new this period",
      iconId: "graph",
    });
  });

  it("several currencies: the largest, ties by code, and how many more", () => {
    const two = report({
      byCurrency: {
        USD: cur({ current: 500, previous: 500 }),
        EUR: cur({ current: 500, previous: 500 }),
      },
    });
    expect(costLine(ok(two))?.label).toBe("Cost (14 days): €500 · unchanged · +1 more currency");
    const three = report({
      byCurrency: {
        GBP: cur({ current: 10, previous: 10 }),
        USD: cur({ current: 900, previous: 900 }),
        EUR: cur({ current: 500, previous: 500 }),
      },
    });
    expect(costLine(ok(three))?.label).toBe(
      "Cost (14 days): $900 · unchanged · +2 more currencies",
    );
  });

  it("a product that answered for the service's name says so", () => {
    const r = report({ target: { kind: "product", name: "pay" } });
    expect(costLine(ok(r))?.label.startsWith('Cost (14 days, product "pay"): ')).toBe(true);
  });

  it("provisional days, on the report or on a source", () => {
    expect(costLine(ok(report({ provisionalFrom: "2026-12-18" })))?.detail).toBe(
      "latest days provisional",
    );
    const bySource = report({
      freshness: [{ source: "aws", lastDay: "2026-12-20", provisionalFrom: "2026-12-18" }],
    });
    expect(costLine(ok(bySource))?.detail).toBe("latest days provisional");
    expect(costLine(ok(report()))).not.toHaveProperty("detail");
  });

  it("no row when there is nothing to say", () => {
    expect(costLine(ok(report({ byCurrency: {} })))).toBeUndefined();
    const empty: CostWhyResult = {
      empty: true,
      range: report().range,
      previous: report().previous,
      context: [],
    };
    expect(costLine(ok(empty))).toBeUndefined();
    expect(costLine({ kind: "unknown-target" })).toBeUndefined();
    expect(costLine({ kind: "unsupported", message: "x" })).toBeUndefined();
    expect(costLine({ kind: "disconnected" })).toBeUndefined();
  });

  it("a failure is a row", () => {
    expect(costLine({ kind: "failed", message: "boom" })).toEqual({
      label: COST_FAILED,
      iconId: "error",
      failed: true,
    });
  });

  it("a currency Intl rejects is shown as written, made one line", () => {
    const r = report({ byCurrency: { "X\nY": cur({ current: 10, previous: 10 }) } });
    expect(costLine(ok(r))?.label).toBe("Cost (14 days): 10.00 X Y · unchanged");
  });
});

describe("formatAmount", () => {
  it("formats with the currency, no decimals from 100", () => {
    expect(formatAmount(3040, "USD")).toBe("$3,040");
    expect(formatAmount(12.5, "USD")).toBe("$12.50");
    expect(formatAmount(-520, "USD")).toBe("-$520");
  });
  it("falls back for a code Intl rejects", () => {
    expect(formatAmount(10, "XX1")).toBe("10.00 XX1");
    expect(formatAmount(1234.5, "XX1")).toBe("1235 XX1");
  });
});
