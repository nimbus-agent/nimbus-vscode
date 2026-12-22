import type {
  CostChangeContext,
  CostChangeDeploy,
  CostWhyCurrency,
  CostWhyReport,
  CostWhyResult,
} from "@nimbus-dev/client";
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

describe("the spike and a deploy near it", () => {
  const SPIKE = "2026-12-19";
  const at = (iso: string): number => Date.parse(iso);
  const deploy = (time: string, o: Partial<CostChangeDeploy> = {}): CostChangeDeploy => ({
    sha: "abcdef0123456789",
    environment: "production",
    startedAtMs: at(time),
    finishedAtMs: null,
    conclusion: "success",
    url: null,
    runId: null,
    nearSpike: false,
    pr: null,
    ...o,
  });
  const pr = (number: number, repo: string | null = "acme/pay") => ({
    repo,
    number,
    title: "Secret title",
    url: null,
    author: "dana",
  });
  const context = (...deploys: CostChangeDeploy[]): CostChangeContext => ({
    serviceId: "pay",
    configured: true,
    deploys,
    deploysTruncated: 0,
    flags: [],
    flagsTruncated: 0,
    owners: [],
    gaps: [],
  });
  const spiked = (o: Partial<CostWhyCurrency> = {}): CostWhyCurrency =>
    cur({ current: 3040, previous: 2000, change: 1040, changePct: 52, spikeDay: SPIKE, ...o });
  const detail = (deploys: CostChangeDeploy[], o: Partial<CostWhyReport> = {}) =>
    costLine(ok(report({ byCurrency: { USD: spiked() }, context: [context(...deploys)], ...o })))
      ?.detail;

  it("names the pull request, the environment and the day, but no title or author", () => {
    expect(detail([deploy("2026-12-19T10:00:00Z", { pr: pr(42) })])).toBe(
      "spike 19 Dec · deploy near it: acme/pay#42 (production, 19 Dec)",
    );
  });

  it("names the commit when the pull request is not known", () => {
    const expected = "spike 19 Dec · deploy near it: abcdef0 (production, 19 Dec)";
    expect(detail([deploy("2026-12-19T10:00:00Z")])).toBe(expected);
    expect(detail([deploy("2026-12-19T10:00:00Z", { sha: " \n abcdef0123" })])).toBe(expected);
    expect(detail([deploy("2026-12-19T10:00:00Z", { pr: pr(42, null) })])).toBe(expected);
    expect(detail([deploy("2026-12-19T10:00:00Z", { pr: pr(42, " \n") })])).toBe(expected);
  });

  it("prefers the spike day, then the day before, then the day after", () => {
    const before = deploy("2026-12-18T23:00:00Z", { pr: pr(1) });
    const on = deploy("2026-12-19T01:00:00Z", { pr: pr(2) });
    const after = deploy("2026-12-20T00:00:00Z", { pr: pr(3) });
    expect(detail([after, before, on])).toContain("#2 (production, 19 Dec)");
    expect(detail([after, before])).toContain("#1 (production, 18 Dec)");
    expect(detail([after])).toContain("#3 (production, 20 Dec)");
  });

  it("within a day takes the closest to the rise: the latest up to it, the earliest after it", () => {
    const early = (d: string) => deploy(`${d}T01:00:00Z`, { pr: pr(1) });
    const late = (d: string) => deploy(`${d}T22:00:00Z`, { pr: pr(2) });
    for (const [day, want] of [
      ["2026-12-18", "#2"],
      ["2026-12-19", "#2"],
      ["2026-12-20", "#1"],
    ] as const) {
      expect(detail([early(day), late(day)]), day).toContain(want);
      expect(detail([late(day), early(day)]), day).toContain(want);
    }
  });

  it("breaks an equal time by commit, whatever the order", () => {
    const a = deploy("2026-12-19T10:00:00Z", { sha: "aaaaaaaaaa" });
    const b = deploy("2026-12-19T10:00:00Z", { sha: "bbbbbbbbbb" });
    expect(detail([b, a])).toContain("aaaaaaa (");
    expect(detail([a, b])).toContain("aaaaaaa (");
    const staging = { ...a, environment: "staging" };
    expect(detail([staging, a])).toContain("(production, ");
    expect(detail([a, staging])).toContain("(production, ");
  });

  it("uses the finish time when there is one", () => {
    const d = deploy("2026-12-17T23:59:00Z", { finishedAtMs: at("2026-12-18T00:01:00Z") });
    expect(detail([d])).toContain("(production, 18 Dec)");
  });

  it.each([
    ["two days before", deploy("2026-12-17T23:59:59Z")],
    ["two days after", deploy("2026-12-21T00:00:00Z")],
    ["a failed deploy", deploy("2026-12-19T10:00:00Z", { conclusion: "failure" })],
    ["a deploy with no name", deploy("2026-12-19T10:00:00Z", { sha: "" })],
    ["one near another currency's spike", deploy("2026-12-10T10:00:00Z", { nearSpike: true })],
    ["a time that is no date", deploy("2026-12-19T10:00:00Z", { startedAtMs: Number.NaN })],
  ])("names no deploy for %s, and does not say there was none", (_name, d) => {
    expect(detail([d])).toBe("spike 19 Dec");
  });

  it("looks in every service of the read", () => {
    const d = deploy("2026-12-19T10:00:00Z", { pr: pr(7) });
    expect(detail([], { context: [context(), context(d)] })).toContain("acme/pay#7");
  });

  it("uses the spike of the currency shown", () => {
    const byCurrency = {
      EUR: spiked({ current: 10, spikeDay: "2026-12-09" }),
      USD: spiked(),
    };
    const old = deploy("2026-12-09T10:00:00Z", { nearSpike: true });
    expect(detail([old], { byCurrency })).toBe("spike 19 Dec");
  });

  it("omits a blank environment and keeps outside text on one line", () => {
    expect(detail([deploy("2026-12-19T10:00:00Z", { environment: " " })])).toContain(
      "abcdef0 (19 Dec)",
    );
    expect(detail([deploy("2026-12-19T10:00:00Z", { environment: "a\nb" })])).toContain("(a b, ");
  });

  it("keeps the provisional note last", () => {
    expect(detail([], { provisionalFrom: "2026-12-18" })).toBe(
      "spike 19 Dec · latest days provisional",
    );
  });

  it.each([
    ["a rise below 20 %", spiked({ changePct: 19.9 })],
    ["a fall", spiked({ change: -5, changePct: -50 })],
    ["no earlier cost", spiked({ changePct: null })],
    ["no spike day", spiked({ spikeDay: null })],
    ["a malformed spike day", spiked({ spikeDay: "19/12" })],
    ["an impossible spike day", spiked({ spikeDay: "2026-13-45" })],
    ["a day its month does not have", spiked({ spikeDay: "2026-02-30" })],
  ])("says nothing about a spike for %s", (_name, c) => {
    const context1 = [context(deploy("2026-12-19T10:00:00Z"))];
    expect(
      costLine(ok(report({ byCurrency: { USD: c }, context: context1 })))?.detail,
    ).toBeUndefined();
  });
});
