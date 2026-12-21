import type { IncidentDebtResult, IncidentDebtSymbol } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { DEBT_TITLE, DEBT_WINDOWS, renderDebt } from "../../src/incidents/debt.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const DAY = 86_400_000;

function sym(over: Partial<IncidentDebtSymbol> = {}): IncidentDebtSymbol {
  return {
    name: "chargeCard",
    file: "src/pay.ts",
    root: "C:/code/pay",
    incidentCount: 3,
    lastTouchMs: NOW - 400 * DAY,
    incidents: [
      { id: "inc_1", title: "Payments down", openedAtMs: NOW - 10 * DAY },
      { id: "inc_2", title: "Card errors", openedAtMs: NOW - 20 * DAY },
      { id: "inc_3", title: "Timeouts", openedAtMs: NOW - 30 * DAY },
    ],
    ...over,
  };
}

function result(over: Partial<IncidentDebtResult> = {}): IncidentDebtResult {
  return {
    status: "ok",
    windowDays: 365,
    untouchedDays: 180,
    minIncidents: 2,
    symbols: [sym()],
    omitted: 0,
    gaps: [],
    counts: { incidentsScanned: 12, rootsScanned: 1, filesJudged: 40 },
    ...over,
  };
}

describe("the windows", () => {
  it("each sends since greater than untouched; the year sends nothing", () => {
    expect(DEBT_WINDOWS.map((w) => w.params)).toEqual([
      { since: 90, untouched: 30 },
      {},
      { since: 730 },
    ]);
    expect(DEBT_WINDOWS.map((w) => w.label)).toEqual(["Last 90 days", "Last year", "Last 2 years"]);
    for (const w of DEBT_WINDOWS) expect(w.detail).toMatch(/untouched for \d+ days/);
  });
});

describe("renderDebt", () => {
  it("the window, thresholds and counts, then each symbol", () => {
    const out = renderDebt(result(), NOW);
    expect(DEBT_TITLE).toBe("Incident debt.md");
    expect(out).toContain("365 days");
    expect(out).toContain("180 days");
    expect(out).toContain("at least 2 incidents");
    expect(out).toContain("12 incident records");
    expect(out).toContain("## chargeCard");
    expect(out).toContain("`src/pay.ts`");
    expect(out).toContain("`C:/code/pay`");
    expect(out).toContain("3 incidents");
    expect(out).toContain("Payments down");
  });

  it("a last touch before the history read says so", () => {
    expect(renderDebt(result({ symbols: [sym({ lastTouchMs: null })] }), NOW)).toContain(
      "before the history read",
    );
  });

  it("more incidents than shown are counted from incidentCount", () => {
    const out = renderDebt(result({ symbols: [sym({ incidentCount: 14 })] }), NOW);
    expect(out).toContain("11 more incidents not shown");
  });

  it("omitted symbols are counted", () => {
    expect(renderDebt(result({ omitted: 4 }), NOW)).toContain("4 more not shown");
  });

  it("titles, names and gap details are escaped with addresses replaced", () => {
    const out = renderDebt(
      result({
        symbols: [
          sym({
            name: "# x [l](http://e)",
            incidents: [{ id: "i", title: "paged ann@example.com *now*", openedAtMs: NOW }],
          }),
        ],
        gaps: [
          {
            category: "git_failed",
            detail: "git log for bob@example.com failed",
            remediation: "run `rm -rf`",
          },
        ],
      }),
      NOW,
    );
    expect(out).not.toContain("ann@example.com");
    expect(out).not.toContain("bob@example.com");
    expect(out).not.toContain("[l](http://e)");
    expect(out).not.toContain(" *now*");
    // The category is the Gateway's internal code: the detail says it in words.
    expect(out).not.toContain("git\\_failed");
    expect(out).toContain("- git log for (an address) failed");
    expect(out).not.toContain("`rm -rf`");
  });

  it.each([
    ["no_incidents", "No incident records"],
    ["no_roots", "no git-aware root"],
    ["none", "Nothing qualified"],
  ])("status %s says so in a sentence", (status, words) => {
    const out = renderDebt(result({ status, symbols: [] }), NOW);
    expect(out).toContain(words);
  });

  it("an unknown status is named, escaped", () => {
    const out = renderDebt(result({ status: "*odd*", symbols: [] }), NOW);
    expect(out).toContain("\\*odd\\*");
  });
});
