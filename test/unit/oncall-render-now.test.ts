import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  oncallForTitle,
  renderOncallNow,
  renderOncallNowFor,
} from "../../src/oncall/render-now.js";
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

describe("e-mail-shaped names in the on-call tab", () => {
  it("hides an address or a blank name, in shifts and next, and keeps escaping", () => {
    const out = renderOncallNow(
      result({
        shifts: [shift({ userName: "dana@x.io" }), shift({ userName: "  " })],
        next: [shift({ userName: "lee\u200b@x.io" }), shift({ userName: "a*b" })],
      }),
      NOW,
    );
    expect(out).not.toContain("dana@x.io");
    expect(out).not.toContain("x.io");
    expect(out.match(/someone \(name not shown\)/g)).toHaveLength(3);
    expect(out).toContain("a\\*b");
    expect(out).not.toContain("SENTINEL@example.com");
  });
});

describe("renderOncallNowFor", () => {
  const lead = (r: OncallNowResult, svc = "pay") => renderOncallNowFor(r, svc, NOW).split("\n")[0];

  it("names the service and how it was matched", () => {
    expect(lead(result({ resolvedVia: "binding" }))).toBe(
      "Who is on call for `pay`, matched by its service binding in nimbus.toml.",
    );
    expect(lead(result({ resolvedVia: "service_id" }))).toBe(
      "Who is on call for `pay`, matched by PagerDuty service id.",
    );
    expect(
      lead(result({ resolvedVia: "service_name", shifts: [shift({ serviceNames: ["pay"] })] })),
    ).toBe("Who is on call for `pay`, matched by PagerDuty service name.");
    expect(
      lead(result({ resolvedVia: "schedule_or_policy", shifts: [shift({ scheduleName: "pay" })] })),
    ).toBe("Who is on call for `pay`, matched by schedule or policy name.");
  });

  it("says when the match was loose, with the name when there is one", () => {
    expect(
      lead(
        result({
          resolvedVia: "schedule_or_policy",
          shifts: [shift({ scheduleName: "Payroll primary" })],
        }),
      ),
    ).toBe(
      'Who is on call for `pay`, matched by schedule or policy name — a loose match: it contains "pay" ("Payroll primary").',
    );
    expect(lead(result({ resolvedVia: "service_name", shifts: [], next: [] }))).toBe(
      'Who is on call for `pay`, matched by PagerDuty service name — a loose match: it contains "pay".',
    );
  });

  it("an unknown resolvedVia, and none", () => {
    expect(lead(result({ resolvedVia: null }))).toBe("Who is on call for `pay`.");
  });

  it("an unknown resolvedVia is said to be a loose match, as the panel says", () => {
    expect(
      lead(result({ resolvedVia: "telepathy", shifts: [shift({ scheduleName: "Payroll" })] })),
    ).toBe(
      'Who is on call for `pay`, matched by the Gateway\'s `telepathy` rule — a loose match: it contains "pay".',
    );
  });

  it("an inherited property name is an unknown rule, not a lookup", () => {
    expect(lead(result({ resolvedVia: "constructor", shifts: [] }))).toBe(
      'Who is on call for `pay`, matched by the Gateway\'s `constructor` rule — a loose match: it contains "pay".',
    );
  });

  it("is followed by the full body", () => {
    const out = renderOncallNowFor(result(), "pay", NOW);
    expect(out).toContain(renderOncallNow(result(), NOW));
  });

  it("no_match says how to add a binding", () => {
    const out = renderOncallNowFor(
      result({ status: "no_match", shifts: [], known: ["Primary"] }),
      "pay",
      NOW,
    );
    expect(out).toContain(
      "To tie a service to its rotation, add a `[ci.service.<id>]` binding with its PagerDuty services to nimbus.toml.",
    );
    expect(out).toContain("`Primary`");
  });

  it("a hostile service renders inert", () => {
    const first = lead(result({ resolvedVia: null }), "a`b*c\nd");
    expect(first).toBe("Who is on call for ``a`b*c d``.");
  });
});

describe("oncallForTitle", () => {
  it("is safe as a tab title", () => {
    expect(oncallForTitle("pay")).toBe("On call — pay.md");
    expect(oncallForTitle("a/b#c")).toBe("On call — abc.md");
    expect(oncallForTitle("/#")).toBe("On call — service.md");
  });
});
