import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderOncallNow } from "../../src/oncall/render-now.js";
import { sourceAgeLine } from "../../src/oncall/text.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");

function shift(over: Partial<OncallShiftView> = {}): OncallShiftView {
  return {
    source: "pagerduty",
    userName: "Dana",
    userEmail: "SENTINEL@example.com",
    policyName: null,
    scheduleName: "Primary",
    level: 1,
    startMs: null,
    endMs: NOW + 3600_000,
    isMe: false,
    serviceNames: ["api"],
    serviceIds: ["api"],
    ...over,
  };
}

function result(over: Partial<OncallNowResult> = {}): OncallNowResult {
  return {
    status: "ok",
    asOfMs: NOW,
    query: null,
    resolvedVia: null,
    youAreOnCall: false,
    sources: [{ source: "pagerduty", oldestFetchedMs: NOW - 12 * 60_000, stale: false }],
    shifts: [shift()],
    next: [],
    known: [],
    gaps: [],
    ...over,
  };
}

describe("renderOncallNow", () => {
  it("writes the header, source ages and the index disclaimer", () => {
    const out = renderOncallNow(result(), NOW);
    expect(out).toContain(`As of ${formatTabTime(NOW, NOW)}.`);
    expect(out).toContain("PagerDuty schedules fetched 12m ago");
    expect(out).toContain(
      "From the local index, as of the last sync — not PagerDuty or Jira Service Management live.",
    );
  });

  it("flags stale and never-fetched sources", () => {
    const out = renderOncallNow(
      result({
        sources: [
          { source: "pagerduty", oldestFetchedMs: NOW - 2 * 3600_000, stale: true },
          { source: "jsm", oldestFetchedMs: null, stale: true },
        ],
      }),
      NOW,
    );
    expect(out).toContain("older than an hour, may be out of date");
    expect(out).toContain("Jira Service Management schedules never fetched");
  });

  it("reads youAreOnCall only, never the list", () => {
    expect(renderOncallNow(result({ youAreOnCall: true }), NOW)).toContain("You are on call.");
    const out = renderOncallNow(result({ shifts: [shift({ isMe: true })] }), NOW);
    expect(out).toContain("You are not on call.");
    expect(out).toContain("- you ·");
  });

  it("handles the other statuses", () => {
    expect(renderOncallNow(result({ status: "none_on_call", shifts: [] }), NOW)).toContain(
      "Nobody is on call now, by the indexed schedules.",
    );
    expect(renderOncallNow(result({ status: "weird", shifts: [] }), NOW)).toContain(
      "Status: weird.",
    );
    const nm = renderOncallNow(
      result({ status: "no_match", shifts: [], known: ["a`b", "c"] }),
      NOW,
    );
    expect(nm).toContain("``a`b``");
    expect(nm).toContain("`c`");
  });

  it("prints a no_data gap once, with no Gaps section", () => {
    const out = renderOncallNow(
      result({ status: "no_data", shifts: [], gaps: ["nothing *synced*"] }),
      NOW,
    );
    expect(out).toContain("No on-call schedule is indexed.");
    expect(out.split("nothing \\*synced\\*").length - 1).toBe(1);
    expect(out).not.toContain("## Gaps");
  });

  it("groups shifts by schedule or policy in first-appearance order", () => {
    const out = renderOncallNow(
      result({
        shifts: [
          shift({ userName: "A", scheduleName: "S2" }),
          shift({
            userName: "B",
            scheduleName: null,
            policyName: null,
            level: null,
            endMs: null,
            serviceNames: [],
          }),
          shift({ userName: "C", scheduleName: "S2" }),
        ],
      }),
      NOW,
    );
    expect(out).toContain("## On call now");
    expect(out.indexOf("### S2")).toBeLessThan(out.indexOf("### no schedule name"));
    expect(out.match(/### S2/g)?.length).toBe(1);
    expect(out).toContain(`- A · level 1 · until ${formatTabTime(NOW, NOW + 3600_000)} · api`);
    expect(out).toContain("- B · no service mapped");
  });

  it("renders Next with from, and escaped Gaps", () => {
    const out = renderOncallNow(
      result({
        next: [shift({ userName: "N", startMs: NOW + 7200_000, endMs: null })],
        gaps: ["a_b"],
      }),
      NOW,
    );
    expect(out).toContain("## Next");
    expect(out).toContain(`- N · level 1 · from ${formatTabTime(NOW, NOW + 7200_000)} · api`);
    expect(out).toContain("## Gaps");
    expect(out).toContain("a\\_b");
  });

  it("never emits an email", () => {
    expect(renderOncallNow(result({ next: [shift()] }), NOW)).not.toContain("SENTINEL");
  });

  it("escapes an unknown source label in the tab", () => {
    const out = renderOncallNow(
      result({ sources: [{ source: "[a](b)", oldestFetchedMs: NOW, stale: false }] }),
      NOW,
    );
    expect(out).toContain("\\[a\\](b) schedules fetched");
    expect(out).not.toContain("[a](b)");
  });

  it("leaves the tooltip form unescaped", () => {
    const line = sourceAgeLine(
      { source: "*x*", oldestFetchedMs: null, stale: true },
      NOW,
      "tooltip",
    );
    expect(line).toBe("*x* schedules never fetched — may be out of date.");
  });
});

describe("renderOncallNow clamps inline code", () => {
  it("clamps a known name to 128", () => {
    const long = "n".repeat(300);
    const out = renderOncallNow(result({ status: "no_match", shifts: [], known: [long] }), NOW);
    expect(out).toContain(`\`${"n".repeat(128)}…\``);
    expect(out).not.toContain("n".repeat(129));
  });
});
