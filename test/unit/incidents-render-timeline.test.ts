import type { IncidentTimelineEvent, IncidentTimelineResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { remediationMarkdown } from "../../src/incidents/remediate.js";
import { renderTimeline, timelineTitle } from "../../src/incidents/render-timeline.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const ID = "inc_0123456789abcdef";

function ev(over: Partial<IncidentTimelineEvent> = {}): IncidentTimelineEvent {
  return {
    atMs: NOW - 60_000,
    atBasis: "source",
    kind: "alert",
    source: "pagerduty",
    itemId: null,
    text: "Paging *oncall*",
    rule: null,
    ...over,
  };
}

function tl(over: Partial<IncidentTimelineResult> = {}): IncidentTimelineResult {
  return { recordId: ID, version: 3, currentVersion: 3, events: [ev()], notes: [], ...over };
}

describe("timelineTitle", () => {
  it("names a record id and falls back otherwise", () => {
    expect(timelineTitle(ID)).toBe(`Incident ${ID} — timeline.md`);
    expect(timelineTitle("pagerduty:Q1")).toBe("Incident timeline.md");
  });
});

describe("renderTimeline", () => {
  it("states the version, and of M when the current one differs", () => {
    expect(renderTimeline(tl(), NOW)).toContain("Version 3\n");
    expect(renderTimeline(tl(), NOW)).not.toContain("of 3");
    expect(renderTimeline(tl({ version: 2 }), NOW)).toContain("Version 2 of 3");
  });

  it("puts escaped notes before the events", () => {
    const out = renderTimeline(tl({ notes: ["Only *7* days"] }), NOW);
    const head = "What this timeline may be missing:";
    expect(out).toContain(head);
    expect(out).toContain("- Only \\*7\\* days");
    expect(out.indexOf(head)).toBeLessThan(out.indexOf("pagerduty · alert"));
  });

  it("writes an event line with escaped text", () => {
    const out = renderTimeline(tl(), NOW);
    expect(out).toContain(
      `${formatTabTime(NOW, NOW - 60_000)} · pagerduty · alert: Paging \\*oncall\\*`,
    );
    expect(out).not.toContain("when the index saw it");
    expect(out).not.toContain("rule ");
  });

  it("marks observed time, the item id and the rule", () => {
    const out = renderTimeline(
      tl({ events: [ev({ atBasis: "observed", itemId: "github:pr:1", rule: "same-service" })] }),
      NOW,
    );
    expect(out).toContain("(when the index saw it)");
    expect(out).toContain("`github:pr:1`");
    expect(out).toContain("rule `same-service`");
  });

  it("drops a note that is blank once one-lined", () => {
    const out = renderTimeline(tl({ notes: ["\n\u200b\t", " "] }), NOW);
    expect(out).not.toContain("What this timeline may be missing:");
    const mixed = renderTimeline(tl({ notes: ["\n", "real"] }), NOW);
    expect(mixed).toContain("What this timeline may be missing:\n- real\n");
    expect(mixed).not.toContain("- \n");
  });

  it("treats a blank item id or rule as absent", () => {
    const out = renderTimeline(tl({ events: [ev({ itemId: " \n ", rule: "\u200b" })] }), NOW);
    const line = out.split("\n").find((l) => l.includes("pagerduty · alert")) ?? "";
    expect(line).toMatch(/Paging \\\*oncall\\\*$/);
    expect(line).not.toContain("`");
    expect(line).not.toContain("rule ");
  });

  it("clamps long event text to 500", () => {
    const out = renderTimeline(tl({ events: [ev({ text: "x".repeat(900) })] }), NOW);
    expect(out).toContain(`${"x".repeat(500)}…`);
    expect(out).not.toContain("x".repeat(501));
  });

  it("says so when there are no events, and ends with the remediation block", () => {
    const out = renderTimeline(tl({ events: [] }), NOW);
    expect(out).toContain("The record has no timeline events.");
    expect(out).toContain(remediationMarkdown(ID));
  });

  it("degrades on odd shapes instead of throwing", () => {
    const odd = { ...tl(), events: "nope", notes: 5 } as unknown as IncidentTimelineResult;
    const out = renderTimeline(odd, NOW);
    expect(out).toContain("The record has no timeline events.");
    const badEv = tl({
      events: [{ ...ev(), text: 7, source: null } as unknown as IncidentTimelineEvent],
    });
    expect(() => renderTimeline(badEv, NOW)).not.toThrow();
  });
});

describe("timelineTitle with a version", () => {
  it("names the version, keeping the record-id guard", () => {
    expect(timelineTitle("inc_0123456789abcdef", 2)).toBe(
      "Incident inc_0123456789abcdef — timeline v2.md",
    );
    expect(timelineTitle("bad id", 2)).toBe("Incident timeline v2.md");
    expect(timelineTitle("inc_0123456789abcdef")).toBe(
      "Incident inc_0123456789abcdef — timeline.md",
    );
  });
});
