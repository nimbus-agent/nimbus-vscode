import type { IncidentListResult, IncidentSummary } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  incidentDescription,
  incidentRows,
  mergeIncidentReads,
  NO_DATA_ROW,
  NONE_ROW,
  OPEN_CAPPED_ROW,
  type ReadOutcome,
  rowId,
} from "../../src/incidents/list.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");

function sum(over: Partial<IncidentSummary> & { id: string }): IncidentSummary {
  return {
    triggerItemId: `t-${over.id}`,
    triggerService: "pagerduty",
    service: "pay",
    title: `Title ${over.id}`,
    severity: "high",
    status: "open",
    openedAtMs: NOW - 3_600_000,
    version: 1,
    assembledAtMs: NOW - 120_000,
    checkedAtMs: NOW - 60_000,
    ...over,
  };
}
const ok = (status: string, records: IncidentSummary[]): ReadOutcome => ({
  ok: true,
  result: { status, records, sources: [] } as IncidentListResult,
});
const fail = (kind: "unsupported" | "failed", message: string): ReadOutcome => ({
  ok: false,
  failure: { kind, message },
});

describe("mergeIncidentReads", () => {
  it("builds a recent group from the second read when the open read is none", () => {
    const load = mergeIncidentReads(
      ok("none", []),
      ok("ok", [sum({ id: "a", status: "closed" }), sum({ id: "b", status: "closed" })]),
    );
    expect(load.kind).toBe("rows");
    const rows = incidentRows(load, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.label).toBe("Recently closed (2)");
    expect(rows[0]?.id).toBe("incident-group:recent");
    expect(rows[0]?.expanded).toBeUndefined();
    expect(rows[0]?.children).toHaveLength(2);
  });

  it("is no_data only when both say so", () => {
    expect(mergeIncidentReads(ok("no_data", []), ok("no_data", []))).toEqual({ kind: "no_data" });
    expect(mergeIncidentReads(ok("no_data", []), ok("none", []))).toEqual({ kind: "none" });
  });

  it("fails as a whole, unsupported before failed", () => {
    expect(mergeIncidentReads(fail("failed", "x"), ok("ok", [sum({ id: "a" })]))).toEqual({
      kind: "failed",
      message: "x",
    });
    expect(mergeIncidentReads(fail("failed", "x"), fail("unsupported", "old"))).toEqual({
      kind: "unsupported",
      message: "old",
    });
    expect(mergeIncidentReads(ok("ok", []), fail("failed", "y"))).toEqual({
      kind: "failed",
      message: "y",
    });
  });

  it("maps notFound and invalid failures to failed", () => {
    const o: ReadOutcome = { ok: false, failure: { kind: "invalid", message: "bad" } };
    expect(mergeIncidentReads(o, ok("ok", []))).toEqual({ kind: "failed", message: "bad" });
  });

  it("shows an open record in both reads once, open read winning", () => {
    const load = mergeIncidentReads(
      ok("ok", [sum({ id: "a", title: "from open" })]),
      ok("ok", [sum({ id: "a", title: "from recent" })]),
    );
    expect(load.kind === "rows" && load.open.map((s) => s.title)).toEqual(["from open"]);
    expect(load.kind === "rows" && load.recent).toEqual([]);
  });

  it("keeps an old open record top-level beside many closed ones", () => {
    const closed = Array.from({ length: 50 }, (_, i) =>
      sum({ id: `c${i}`, status: "closed", openedAtMs: NOW - i * 1000 }),
    );
    const load = mergeIncidentReads(
      ok("ok", [sum({ id: "old", openedAtMs: NOW - 99 * 86_400_000 })]),
      ok("ok", closed),
    );
    const rows = incidentRows(load, NOW);
    expect(rows[0]?.id).toBe("incident:old");
    expect(rows[1]?.label).toBe("Recently closed (50)");
  });

  it("flags openCapped at 200 and adds the last row", () => {
    const many = Array.from({ length: 200 }, (_, i) => sum({ id: `o${i}` }));
    const load = mergeIncidentReads(ok("ok", many), ok("ok", []));
    expect(load.kind === "rows" && load.openCapped).toBe(true);
    const rows = incidentRows(load, NOW);
    expect(rows.at(-1)?.label).toBe(OPEN_CAPPED_ROW);
    expect(OPEN_CAPPED_ROW).toBe(
      "Showing the newest 200 open incidents — nimbus incident list shows the rest.",
    );
  });

  it("puts unknown status in the recent group", () => {
    const load = mergeIncidentReads(ok("none", []), ok("ok", [sum({ id: "u", status: "weird" })]));
    const rows = incidentRows(load, NOW);
    const child = rows[0]?.children?.[0];
    expect(child?.iconId).toBe("question");
    expect(child?.description).toContain("status unknown");
    expect(child?.description).not.toContain("closed");
  });

  it("sorts newest first, nulls last, ties by id", () => {
    const load = mergeIncidentReads(
      ok("ok", [
        sum({ id: "n", openedAtMs: null }),
        sum({ id: "b", openedAtMs: 5 }),
        sum({ id: "a", openedAtMs: 5 }),
        sum({ id: "z", openedAtMs: 9 }),
      ]),
      ok("none", []),
    );
    expect(load.kind === "rows" && load.open.map((s) => s.id)).toEqual(["z", "a", "b", "n"]);
  });
});

describe("incidentDescription", () => {
  it("renders severity, service and age", () => {
    expect(incidentDescription(sum({ id: "a" }), NOW)).toBe("high · pay · 1h ago");
  });
  it("falls back for missing fields and marks closed", () => {
    expect(
      incidentDescription(
        sum({ id: "a", severity: null, service: null, openedAtMs: null, status: "closed" }),
        NOW,
      ),
    ).toBe("no severity · pagerduty · opened time unknown · closed");
  });
});

describe("incidentDescription hostile text", () => {
  it("one-lines and clamps service and severity to 40", () => {
    const d = incidentDescription(
      sum({ id: "a", service: `pay\n${"y".repeat(60)}`, severity: `hi\r\n${"z".repeat(60)}` }),
      NOW,
    );
    expect(d).not.toMatch(/[\r\n]/);
    const [sev, svc] = d.split(" · ");
    expect(sev).toHaveLength(41);
    expect(svc).toHaveLength(41);
  });
});

describe("one read with open and unknown records", () => {
  it("splits them into open rows and the recent group", () => {
    const load = mergeIncidentReads(
      ok("ok", [sum({ id: "o" }), sum({ id: "u", status: "weird", openedAtMs: NOW - 10 })]),
      ok("none", []),
    );
    expect(load.kind === "rows" && load.open.map((s) => s.id)).toEqual(["o"]);
    expect(load.kind === "rows" && load.recent.map((s) => s.id)).toEqual(["u"]);
  });
});

describe("incident rows", () => {
  it("builds a row with id, icon, command, contextValue and tooltip", () => {
    const load = mergeIncidentReads(ok("ok", [sum({ id: "a" })]), ok("none", []));
    const row = incidentRows(load, NOW)[0];
    expect(rowId("a")).toBe("incident:a");
    expect(row?.id).toBe("incident:a");
    expect(row?.label).toBe("Title a");
    expect(row?.iconId).toBe("flame");
    expect(row?.contextValue).toBe("nimbus.incident.pagerduty.service");
    expect(row?.command).toEqual({
      command: "nimbus.showIncidentRecord",
      title: "Show Incident Record",
      arguments: [{ id: "incident:a" }],
    });
    expect(row?.tooltip).toBe(
      [
        "Title a",
        "Status: open",
        "Source: pagerduty",
        "Record: a",
        `Opened: ${new Date(NOW - 3_600_000).toISOString()}`,
        "assembled 2m ago",
        "checked 1m ago",
      ].join("\n"),
    );
  });

  it("uses plain contextValue for other sources, pass for closed, clamps the label", () => {
    const load = mergeIncidentReads(
      ok("ok", []),
      ok("ok", [
        sum({ id: "j", triggerService: "jira", status: "closed", title: "x".repeat(200) }),
      ]),
    );
    const child = incidentRows(load, NOW)[0]?.children?.[0];
    expect(child?.contextValue).toBe("nimbus.incident.service");
    expect(child?.iconId).toBe("pass");
    expect(child?.label).toHaveLength(81);
  });

  it("adds .service only for a service the on-call read accepts", () => {
    const value = (over: Partial<IncidentSummary>) =>
      incidentRows(
        mergeIncidentReads(ok("ok", [sum({ id: "a", ...over })]), ok("none", [])),
        NOW,
      )[0]?.contextValue;
    for (const service of [null, "", "  ", "a\nb", "x".repeat(129)]) {
      expect(value({ service })).toBe("nimbus.incident.pagerduty");
      expect(value({ service, triggerService: "jira" })).toBe("nimbus.incident");
    }
    expect(value({ service: "pay" })).toBe("nimbus.incident.pagerduty.service");
  });

  it("renders each status row", () => {
    expect(incidentRows({ kind: "no_data" }, NOW)).toEqual([
      { label: NO_DATA_ROW, iconId: "info" },
    ]);
    expect(incidentRows({ kind: "none" }, NOW)).toEqual([{ label: NONE_ROW, iconId: "info" }]);
    expect(incidentRows({ kind: "unsupported", message: "old" }, NOW)).toEqual([
      { label: "old", iconId: "info" },
    ]);
    expect(incidentRows({ kind: "failed", message: "boom\nnow" }, NOW)).toEqual([
      { label: "Could not list incidents: boom now", iconId: "error" },
    ]);
    expect(incidentRows({ kind: "failed", message: "e".repeat(300) }, NOW)).toEqual([
      { label: `Could not list incidents: ${"e".repeat(80)}…`, iconId: "error" },
    ]);
  });
});
