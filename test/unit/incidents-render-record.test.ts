import type { IncidentGetResult, IncidentRecordDetail } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { ADVISORY_TAB_LINE } from "../../src/incidents/advisory.js";
import {
  recordMissingMessage,
  recordTitle,
  renderRecord,
} from "../../src/incidents/render-record.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const ID = "inc_0123456789abcdef";

function detail(over: Partial<IncidentRecordDetail> = {}): IncidentRecordDetail {
  return {
    summary: {
      id: ID,
      triggerItemId: "pagerduty:Q1",
      triggerService: "pagerduty",
      service: "pay",
      title: "Payments *down*",
      severity: "sev1",
      status: "open",
      openedAtMs: NOW - 3_600_000,
      version: 1,
      assembledAtMs: NOW - 1_800_000,
      checkedAtMs: NOW - 60_000,
    },
    record: null,
    markdown: "# Rec\n\nbody",
    versions: [{ version: 1, assembledAtMs: NOW - 1_800_000, sha256: "abcdef0123456789ffff" }],
    triggerStillIndexed: true,
    cascade: null,
    ...over,
  };
}

describe("recordTitle", () => {
  it("uses a record id, else a fallback", () => {
    expect(recordTitle(ID)).toBe(`Incident ${ID}.md`);
    expect(recordTitle("x#y")).toBe("Incident record.md");
  });
});

describe("renderRecord", () => {
  it("writes the header with no link", () => {
    const out = renderRecord(detail(), NOW);
    expect(out).toContain("# Payments \\*down\\*");
    expect(out).not.toMatch(/# .*\]\(/);
    expect(out).toContain("open · sev1 · pay · pagerduty");
    expect(out).toMatch(/Opened .* · assembled .* · checked .*/);
    expect(out).toContain(`\`${ID}\``);
    expect(out).toContain("`pagerduty:Q1`");
    expect(out).not.toContain("no longer in the index");
  });

  it("falls back on severity and service", () => {
    const d = detail();
    d.summary.severity = null;
    d.summary.service = null;
    const out = renderRecord(d, NOW);
    expect(out).toContain("open · no severity · pagerduty · pagerduty");
  });

  it("says when the trigger left the index", () => {
    const out = renderRecord(detail({ triggerStillIndexed: false }), NOW);
    expect(out).toContain(
      "The item that triggered this incident is no longer in the index; the record is what was assembled before it went.",
    );
  });

  it("lists versions newest first without mutating", () => {
    const v = (n: number) => ({
      version: n,
      assembledAtMs: NOW - n * 1000,
      sha256: `${n}`.repeat(20),
    });
    const versions = [v(1), v(3), v(2)];
    const out = renderRecord(detail({ versions }), NOW);
    expect(out.indexOf("Version 3")).toBeLessThan(out.indexOf("Version 2"));
    expect(out.indexOf("Version 2")).toBeLessThan(out.indexOf("Version 1"));
    expect(versions.map((x) => x.version)).toEqual([1, 3, 2]);
    expect(out).toContain(`\`${"3".repeat(12)}\``);
    expect(out).not.toContain("3".repeat(13));
  });

  it("says Version 1 of 1 for a single version", () => {
    expect(renderRecord(detail(), NOW)).toContain("Version 1 of 1");
  });

  it("shows remediation for a record id, a sentence otherwise", () => {
    expect(renderRecord(detail(), NOW)).toContain(`nimbus incident remediate ${ID}`);
    const d = detail();
    d.summary.id = "weird";
    const out = renderRecord(d, NOW);
    expect(out).toContain("not in the expected form");
    expect(out).not.toContain("nimbus incident remediate weird");
  });

  it("fences the Gateway Markdown, stripped, never live", () => {
    const md = "a\u202eb\u0000c\n````\n![x](https://evil.test/i.png)";
    const out = renderRecord(detail({ markdown: md }), NOW);
    expect(out).toContain("As the Gateway assembled it:");
    expect(out).toContain("`````markdown\n");
    expect(out).toContain("![x](https://evil.test/i.png)");
    expect(out).not.toContain("\u202e");
    expect(out).not.toContain("\u0000");
  });

  it("cuts a huge record", () => {
    const md = Array.from({ length: 7000 }, () => "0123456789").join("\n");
    const out = renderRecord(detail({ markdown: md }), NOW);
    expect(out).toContain("… (cut)");
    expect(out.length).toBeLessThan(70_000);
  });

  it("shows a cascade markdown and ignores other shapes", () => {
    const withC = renderRecord(detail({ cascade: { status: "ok", markdown: "grp" } }), NOW);
    expect(withC).toContain("Where it sits among open incidents (live):");
    expect(withC).toContain("grp");
    for (const c of [null, { status: "unavailable" }, { markdown: 3 }]) {
      expect(renderRecord(detail({ cascade: c as never }), NOW)).not.toContain("Where it sits");
    }
  });

  it("never reads record.record", () => {
    const d = detail();
    Object.defineProperty(d, "record", {
      get() {
        throw new Error("read");
      },
    });
    expect(() => renderRecord(d, NOW)).not.toThrow();
  });
});

describe("recordMissingMessage", () => {
  const miss = (r: unknown) => r as Extract<IncidentGetResult, { record: null }>;
  it("words each reason", () => {
    expect(recordMissingMessage(miss({ record: null, reason: "no_item" }))).toBe(
      "No incident record is stored for this id any more. Refresh the Incidents view.",
    );
    expect(
      recordMissingMessage(
        miss({ record: null, reason: "not_assembled", triggerItemId: "pagerduty:Q1" }),
      ),
    ).toBe(
      "The Gateway has not assembled a record for this incident yet. Trigger item: pagerduty:Q1.",
    );
    expect(recordMissingMessage(miss({ record: null, reason: "gone" }))).toBe("gone");
  });

  it("keeps a realistic trigger item id whole", () => {
    expect(
      recordMissingMessage(
        miss({
          record: null,
          reason: "not_assembled",
          triggerItemId: "pagerduty:incident:PABC123",
        }),
      ),
    ).toBe(
      "The Gateway has not assembled a record for this incident yet. Trigger item: pagerduty:incident:PABC123.",
    );
  });

  it("clamps the trigger item id and an unknown reason, not the sentence", () => {
    expect(
      recordMissingMessage(
        miss({ record: null, reason: "not_assembled", triggerItemId: "x".repeat(200) }),
      ),
    ).toBe(
      `The Gateway has not assembled a record for this incident yet. Trigger item: ${"x".repeat(80)}….`,
    );
    expect(recordMissingMessage(miss({ record: null, reason: `a\n${"r".repeat(200)}` }))).toBe(
      `a ${"r".repeat(78)}…`,
    );
  });
});

describe("renderRecord with proposals", () => {
  const result = {
    recordId: ID,
    version: 1,
    advisory: true,
    proposals: [],
    unavailable: [],
    derived: [],
  };

  it("puts the proposals before the terminal section and switches its wording", () => {
    const md = renderRecord(detail(), NOW, false, { kind: "read", result });
    const p = md.indexOf("## Remediation proposals");
    const t = md.indexOf("## To act on it, at the terminal");
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(t);
    expect(md).toContain("the proposal's prp_ id shown above");
  });

  it("states advisory mode once, from the tab's own read", () => {
    const md = renderRecord(detail(), NOW, true, { kind: "read", result });
    expect(md.split(ADVISORY_TAB_LINE).length - 1).toBe(1);
  });

  it("without proposals is today's tab", () => {
    expect(renderRecord(detail(), NOW)).not.toContain("## Remediation proposals");
    expect(renderRecord(detail(), NOW)).toContain("works them out");
  });
});
