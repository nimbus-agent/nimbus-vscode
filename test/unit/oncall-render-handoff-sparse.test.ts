import type { HandoffRecordRef, OncallHandoffResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderHandoff, renderHandoffRecords } from "../../src/oncall/render-handoff.js";

// Replies in which a value is missing, unknown, or only counted.

const NOW = Date.parse("2026-12-15T12:00:00Z");
const counted = <T>(items: T[], total = items.length) => ({ items, total });

function res(over: Partial<OncallHandoffResult> = {}): OncallHandoffResult {
  return {
    status: "ok",
    asOfMs: NOW,
    window: { fromMs: NOW - 3600_000, toMs: NOW, basis: "default", reason: "Last hour." },
    service: null,
    known: [],
    shift: { status: "ok", mine: [], onCallNow: [], next: [], sources: [] },
    events: counted([]),
    deployments: counted([]),
    stillOpen: counted([]),
    watch: { flagged: counted([]), deploysWithIncidents: counted([]), due: counted([]) },
    freshness: [],
    historyStartsMs: null,
    gaps: [],
    ...over,
  } as OncallHandoffResult;
}
const out = (r: OncallHandoffResult) => renderHandoff(r, {}, NOW, () => undefined);
const shiftOf = (status: string) =>
  res({ shift: { status, mine: [], onCallNow: [], next: [], sources: [] } as never });

describe("renderHandoff shift status", () => {
  it("says no schedule is indexed for no_data", () => {
    expect(out(shiftOf("no_data"))).toContain("No on-call schedule is indexed.");
  });
  it("prints a shift status it does not know, escaped", () => {
    expect(out(shiftOf("paused*"))).toContain("Status: paused\\*.");
  });
});

describe("renderHandoff missing values", () => {
  it("says unknown for the side of a state change the history lacks", () => {
    const t = out(
      res({
        events: counted([
          {
            kind: "state_changed",
            source: "pagerduty",
            itemId: "i",
            title: "DB down",
            url: null,
            atMs: NOW,
            atBasis: "provider",
            key: "k",
            from: null,
            to: "resolved",
          },
        ] as never),
      }),
    );
    expect(t).toContain("unknown → resolved: DB down");
  });

  it("says a record or an open item has no severity rather than leaving a hole", () => {
    const record: HandoffRecordRef = {
      recordId: "rec-9",
      triggerItemId: "t",
      triggerService: "pagerduty",
      service: null,
      title: "Queue stuck",
      severity: null,
      status: "open",
      openedAtMs: NOW,
      closedAtMs: null,
    };
    const t = out(
      res({
        records: {
          status: "ok",
          opened: counted([record]),
          resolved: counted([]),
          stillOpen: counted([]),
          smouldering: counted([]),
          freshness: [],
          gaps: [],
        },
        stillOpen: counted([
          {
            source: "jsm",
            itemId: "o",
            title: "Disk full",
            url: null,
            status: "open",
            severity: "p2",
            openedAtMs: NOW,
            acknowledged: null,
          },
        ]),
      }),
    );
    expect(t).toContain("Queue stuck · no severity · pagerduty");
    expect(t).toContain("Disk full · Jira Service Management · p2 · opened");
  });

  it("does not name a service the reply leaves out of a no-match", () => {
    const t = out(res({ status: "no_match", service: null, known: [] }));
    expect(t).toContain("No configured service matches ``");
    expect(t).not.toContain("Configured services:");
    expect(t).not.toContain("null");
  });
});

describe("renderHandoff watch with counts but no rows", () => {
  it("keeps each heading and says how many there are, not Nothing to watch", () => {
    const t = out(
      res({
        watch: {
          flagged: counted([], 4),
          deploysWithIncidents: counted([], 2),
          due: counted([], 1),
        },
      }),
    );
    expect(t).not.toContain("Nothing to watch.");
    expect(t).toContain("### Flagged\n\n\nShowing 0 of 4.");
    expect(t).toContain("### Deploys followed by incidents");
    expect(t).toContain("Showing 0 of 2.");
    expect(t).toContain("### Due in the next 24 hours\n\n\nShowing 0 of 1.");
  });
});

describe("renderHandoff watch with one kind of entry", () => {
  const due = {
    service: "api",
    itemId: "t",
    title: "Ship",
    url: null,
    dueMs: NOW + 3600_000,
    overdue: false,
  };
  const flagged = {
    reason: "reopened",
    source: "pagerduty",
    itemId: "x",
    title: "Flap",
    url: null,
    detail: "twice",
  };
  const none = { flagged: counted([]), deploysWithIncidents: counted([]), due: counted([]) };
  it("heads only the due items when nothing is flagged or followed by an incident", () => {
    const t = out(res({ watch: { ...none, due: counted([due]) } as never }));
    expect(t).toContain("### Due in the next 24 hours");
    expect(t).not.toContain("### Flagged");
    expect(t).not.toContain("### Deploys followed by incidents");
  });
  it("heads only the flagged items when nothing is due", () => {
    const t = out(res({ watch: { ...none, flagged: counted([flagged]) } as never }));
    expect(t).toContain("### Flagged");
    expect(t).not.toContain("### Due in the next 24 hours");
  });
});

describe("renderHandoffRecords status it does not know", () => {
  it("names the status and lists only the sections that have rows", () => {
    const t = renderHandoffRecords(
      res({
        records: {
          status: "partial*" as never,
          opened: counted([]),
          resolved: counted([]),
          stillOpen: counted([]),
          smouldering: counted([]),
          freshness: [],
          gaps: [],
        },
      }),
      NOW,
    );
    expect(t).toContain("Incident records: partial\\*.");
    expect(t).not.toContain("### Opened");
    expect(t).not.toContain("None.");
  });
});
