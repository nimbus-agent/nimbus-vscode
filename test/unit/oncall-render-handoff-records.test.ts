import type {
  HandoffRecordRef,
  HandoffRecords,
  HandoffSmoulderingRef,
  OncallHandoffResult,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  cappedNote,
  handoffGapLines,
  renderHandoffRecords,
} from "../../src/oncall/render-handoff.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");

function rec(over: Partial<HandoffRecordRef> = {}): HandoffRecordRef {
  return {
    recordId: "rec-1",
    triggerItemId: "t-1",
    triggerService: "trig",
    service: "api",
    title: "Checkout down",
    severity: "sev1",
    status: "open",
    openedAtMs: NOW - 3600_000,
    closedAtMs: null,
    ...over,
  };
}
const counted = <T>(items: T[], total = items.length) => ({ items, total });
function records(over: Partial<HandoffRecords> = {}): HandoffRecords {
  return {
    status: "ok",
    opened: counted([]),
    resolved: counted([]),
    stillOpen: counted([]),
    smouldering: counted([]),
    freshness: [],
    gaps: [],
    ...over,
  };
}
function result(over: Partial<OncallHandoffResult> = {}): OncallHandoffResult {
  return { status: "ok", ...over } as OncallHandoffResult;
}

describe("renderHandoffRecords", () => {
  it("renders the four subsections with record ids as code and no links", () => {
    const smould: HandoffSmoulderingRef = { ...rec({ recordId: "rec-4" }), reason: "open_over_4h" };
    const out = renderHandoffRecords(
      result({
        records: records({
          opened: counted([rec()]),
          resolved: counted([rec({ recordId: "rec-2", closedAtMs: NOW - 60_000, service: null })]),
          stillOpen: counted([rec({ recordId: "rec-3" })]),
          smouldering: counted([
            smould,
            { ...smould, reason: "retriggered" },
            { ...smould, reason: "cooling*" },
          ]),
          freshness: [
            { service: "pagerduty", connected: true, lastSyncMs: NOW - 180_000 },
            { service: "jsm", connected: false, lastSyncMs: null },
            { service: "other", connected: true, lastSyncMs: null },
          ],
        }),
      }),
      NOW,
    );
    expect(out).toContain("## Incident records");
    for (const h of ["Opened", "Resolved", "Still open", "Smouldering"]) {
      expect(out).toContain(`### ${h}`);
    }
    expect(out).toContain("Checkout down");
    expect(out).toContain("sev1");
    expect(out).toContain("`rec-1`");
    expect(out).toContain("trig");
    expect(out).toContain(formatTabTime(NOW, NOW - 3600_000));
    expect(out).toContain(formatTabTime(NOW, NOW - 60_000));
    expect(out).toContain("open more than 4 hours");
    expect(out).toContain("triggered again");
    expect(out).toContain("cooling\\*");
    expect(out).toContain("pagerduty · connected · synced 3m ago");
    expect(out).toContain("jsm · not connected");
    expect(out).toContain("other · connected · never synced");
    expect(out).not.toMatch(/\]\(/);
  });

  it("says no_records plainly, with freshness and gaps", () => {
    const out = renderHandoffRecords(
      result({
        records: records({
          status: "no_records",
          freshness: [{ service: "pagerduty", connected: true, lastSyncMs: NOW - 180_000 }],
          gaps: [{ code: "x", detail: "d" }],
        }),
      }),
      NOW,
    );
    expect(out).toContain("No incident record was opened, resolved or still open in this window.");
    expect(out).toContain("pagerduty · connected · synced 3m ago");
    expect(out).toContain("- d (`x`)");
  });

  it("names another status and lists only non-empty lists", () => {
    const out = renderHandoffRecords(
      result({ records: records({ status: "partial", opened: counted([rec()]) }) }),
      NOW,
    );
    expect(out).toContain("Incident records: partial.");
    expect(out).toContain("### Opened");
    expect(out).not.toContain("### Resolved");
  });

  it("tells an absent section from an empty one", () => {
    expect(renderHandoffRecords(result({ status: "ok" }), NOW)).toContain(
      "Incident records are not part of this handoff. A Gateway older than 12.1 does not send them to the editor; update the Nimbus Gateway to see them.",
    );
    expect(renderHandoffRecords(result({ status: "no_match" }), NOW)).toBe("");
  });

  it("ends a capped list with the cap note", () => {
    const out = renderHandoffRecords(
      result({ records: records({ opened: counted([rec()], 73) }) }),
      NOW,
    );
    expect(out).toContain("Showing 1 of 73.");
  });

  it("escapes a hostile title", () => {
    const out = renderHandoffRecords(
      result({
        records: records({ opened: counted([rec({ title: "[x](command:nimbus.evil)" })]) }),
      }),
      NOW,
    );
    expect(out).not.toContain("[x](command:nimbus.evil)");
  });
});

describe("handoffGapLines", () => {
  it("escapes the detail and codes the code", () => {
    const [line] = handoffGapLines([{ code: "a`b", detail: "[x](command:nimbus.evil)" }]);
    expect(line).not.toContain("[x](command:nimbus.evil)");
    expect(line?.startsWith("- ")).toBe(true);
    expect(line).toContain("a`b");
  });
});

describe("cappedNote", () => {
  it("only speaks when the total exceeds the items", () => {
    expect(cappedNote({ items: new Array(50).fill(0), total: 73 })).toBe("Showing 50 of 73.");
    expect(cappedNote({ items: [1], total: 1 })).toBe("");
  });
});

describe("renderHandoffRecords clamps inline code", () => {
  it("clamps a recordId to 128", () => {
    const long = "r".repeat(300);
    const t = renderHandoffRecords(
      { records: records({ opened: counted([rec({ recordId: long })]) }) } as OncallHandoffResult,
      NOW,
    );
    expect(t).toContain(`\`${"r".repeat(128)}…\``);
    expect(t).not.toContain("r".repeat(129));
  });
});
