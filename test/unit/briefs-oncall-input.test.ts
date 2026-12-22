import type { IncidentSummary } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  type OncallChoice,
  oncallMeta,
  oncallParams,
  oncallPickItems,
  targetForSummary,
  validateOncallService,
} from "../../src/briefs/oncall-input.js";

const NOW = 1_700_000_000_000;

function summary(over: Partial<IncidentSummary>): IncidentSummary {
  return {
    id: "inc_1",
    title: "Checkout is down",
    status: "open",
    severity: "P1",
    service: "pay",
    triggerService: "pagerduty",
    triggerItemId: "pagerduty:Q1",
    openedAtMs: NOW - 60_000,
    ...over,
  } as unknown as IncidentSummary;
}

const choices = (items: ReturnType<typeof oncallPickItems>): OncallChoice[] =>
  items.flatMap((i) => (i.choice === undefined ? [] : [i.choice]));

describe("oncallPickItems", () => {
  test("offers me, each PagerDuty record, and a service", () => {
    const items = oncallPickItems({ ok: true, records: [summary({})] }, NOW);
    expect(items[0]?.label).toBe("$(account) Incidents assigned to me");
    expect(items[0]?.detail).toContain("git config user.email");
    expect(items[0]?.detail).toContain("me_person_id");
    expect(items[0]?.detail).not.toContain("mePersonId");
    expect(items[0]?.detail).not.toContain("OS user name");
    expect(items[1]).toMatchObject({ kind: -1, label: "Open PagerDuty incidents" });
    expect(items.at(-1)?.label).toBe("$(server) A service…");
    expect(choices(items)).toEqual([
      { kind: "me" },
      { kind: "incident", incidentId: "pagerduty:Q1", title: "Checkout is down" },
      { kind: "service" },
    ]);
  });

  test("never offers a Jira or Sentry record", () => {
    const items = oncallPickItems(
      {
        ok: true,
        records: [
          summary({ triggerService: "jira", triggerItemId: "jira:1" }),
          summary({ triggerService: "sentry", triggerItemId: "sentry:2" }),
        ],
      },
      NOW,
    );
    expect(choices(items).map((c) => c.kind)).toEqual(["me", "service"]);
    expect(items[1]?.label).toBe("No open PagerDuty incidents in the index");
  });

  test("a failed list keeps me and service, with the reason", () => {
    const items = oncallPickItems({ ok: false, reason: "boom" }, NOW);
    expect(items[1]).toMatchObject({
      kind: -1,
      label: "Open incidents could not be listed — boom",
    });
    expect(choices(items).map((c) => c.kind)).toEqual(["me", "service"]);
    const long = oncallPickItems({ ok: false, reason: "r".repeat(300) }, NOW);
    expect(long[1]?.label).toBe(`Open incidents could not be listed — ${"r".repeat(80)}…`);
    const icon = oncallPickItems({ ok: false, reason: "$(alert) down" }, NOW);
    expect(icon[1]?.label).toBe("Open incidents could not be listed — \\$(alert) down");
  });

  test("a codicon in Gateway text is escaped", () => {
    const items = oncallPickItems(
      { ok: true, records: [summary({ title: "$(alert) down", severity: "$(zap)" })] },
      NOW,
    );
    expect(items[2]?.label).toBe("\\$(alert) down");
    expect(items[2]?.description).toContain("\\$(zap)");
    expect(items[2]?.description).not.toMatch(/(^|[^\\])\$\(/);
    expect(items[2]?.choice).toEqual({
      kind: "incident",
      incidentId: "pagerduty:Q1",
      title: "$(alert) down",
    });
  });

  test("an empty list says so", () => {
    const items = oncallPickItems({ ok: true, records: [] }, NOW);
    expect(items[1]?.label).toBe("No open PagerDuty incidents in the index");
  });

  test("a hostile title is one clamped line", () => {
    const items = oncallPickItems(
      { ok: true, records: [summary({ title: `a\nb${"x".repeat(200)}` })] },
      NOW,
    );
    const label = items[2]?.label ?? "";
    expect(label).not.toContain("\n");
    expect(label.length).toBeLessThanOrEqual(81);
  });
});

describe("separators", () => {
  test("carry no choice", () => {
    let separators = 0;
    for (const list of [
      { ok: true as const, records: [summary({})] },
      { ok: true as const, records: [] },
      { ok: false as const, reason: "x" },
    ]) {
      for (const i of oncallPickItems(list, NOW)) {
        if (i.kind !== -1) continue;
        separators += 1;
        expect(i.choice).toBeUndefined();
      }
    }
    expect(separators).toBeGreaterThan(0);
  });
});

describe("validateOncallService", () => {
  test("bounds", () => {
    expect(validateOncallService("   ")).toBe("Enter a service id.");
    expect(validateOncallService("a".repeat(64))).toBeUndefined();
    expect(validateOncallService("a".repeat(65))).toBe("At most 64 characters.");
    expect(validateOncallService("  pay  ")).toBeUndefined();
    expect(validateOncallService("a\nb")).toBe("One line only.");
    for (const c of ["\f", "\v", "\u0085", "\u2028"]) {
      expect(validateOncallService(`a${c}b`)).toBe("One line only.");
    }
  });
});

describe("oncallParams", () => {
  test("exactly one shape each", () => {
    expect(oncallParams({ kind: "me" })).toEqual({});
    expect(oncallParams({ kind: "incident", incidentId: "pagerduty:Q1", title: "t" })).toEqual({
      incidentId: "pagerduty:Q1",
    });
    expect(oncallParams({ kind: "service", service: "  pay " })).toEqual({ service: "pay" });
    for (const t of [
      { kind: "me" as const },
      { kind: "incident" as const, incidentId: "i", title: "t" },
      { kind: "service" as const, service: "s" },
    ]) {
      const p = oncallParams(t);
      expect("incidentId" in p && "service" in p).toBe(false);
    }
  });
});

describe("service normalisation", () => {
  test("params and meta refuse what validation refuses", () => {
    for (const bad of ["", "   ", "a".repeat(65), "a\nb", "a\fb"]) {
      const t = { kind: "service" as const, service: bad };
      expect(() => oncallParams(t)).toThrow(Error);
      expect(() => oncallMeta(t)).toThrow(Error);
    }
    const ok = { kind: "service" as const, service: ` ${"a".repeat(64)} ` };
    expect(oncallParams(ok)).toEqual({ service: "a".repeat(64) });
    expect(oncallMeta(ok).inputs).toEqual([`service: ${"a".repeat(64)}`]);
  });
});

describe("oncallMeta", () => {
  test("inputs and the me-only omission", () => {
    const me = oncallMeta({ kind: "me" });
    expect(me.action).toBe("On-call brief");
    expect(me.files).toEqual([]);
    expect(me.inputs).toEqual(["the incidents assigned to you"]);
    expect(me.omissions).toEqual([
      "The Gateway looks up who you are itself; it may run git config user.email on its own machine to do so.",
    ]);
    const inc = oncallMeta({ kind: "incident", incidentId: "pagerduty:Q1", title: "a\nb" });
    expect(inc.inputs).toEqual(["incident: a b (pagerduty:Q1)"]);
    expect(inc.omissions).toEqual([]);
    const oddId = oncallMeta({
      kind: "incident",
      incidentId: `pagerduty:\nQ${"9".repeat(300)}`,
      title: "t",
    });
    expect(oddId.inputs).toEqual([`incident: t (pagerduty: Q${"9".repeat(188)}…)`]);
    const svc = oncallMeta({ kind: "service", service: "pay" });
    expect(svc.inputs).toEqual(["service: pay"]);
    expect(svc.omissions).toEqual([]);
  });
});

describe("targetForSummary", () => {
  test("only PagerDuty", () => {
    expect(targetForSummary(summary({}))).toEqual({
      kind: "incident",
      incidentId: "pagerduty:Q1",
      title: "Checkout is down",
    });
    expect(targetForSummary(summary({ triggerService: "jira" }))).toBeUndefined();
    expect(targetForSummary(summary({ triggerItemId: "" }))).toBeUndefined();
    expect(targetForSummary(undefined as unknown as IncidentSummary)).toBeUndefined();
  });
});

describe("oncallMeta without a title", () => {
  test("names the incident by its id alone", () => {
    expect(oncallMeta({ kind: "incident", incidentId: "pagerduty:Q1" }).inputs).toEqual([
      "incident: pagerduty:Q1",
    ]);
    expect(
      oncallMeta({ kind: "incident", incidentId: "pagerduty:Q1", title: "  " }).inputs,
    ).toEqual(["incident: pagerduty:Q1"]);
  });
});
