import type { OncallHandoffResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { HANDOFF_TITLE, renderHandoff } from "../../src/oncall/render-handoff.js";
import { formatTabTime, formatWallTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const counted = <T>(items: T[], total = items.length) => ({ items, total });
const safe = (u: string) => (u.startsWith("https://") ? u : undefined);

function res(over: Partial<OncallHandoffResult> = {}): OncallHandoffResult {
  return {
    status: "ok",
    asOfMs: NOW,
    window: { fromMs: NOW - 12 * 3600_000, toMs: NOW, basis: "default", reason: "Last 12 hours." },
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
const out = (r: OncallHandoffResult, sent = {}) => renderHandoff(r, sent, NOW, safe);
const shift = (o = {}) => ({
  source: "pagerduty",
  userName: "Dana",
  scheduleName: "Primary",
  policyName: null,
  level: 1,
  startMs: NOW - 3600_000,
  endMs: NOW + 3600_000,
  isMe: false,
  ...o,
});

describe("renderHandoff header", () => {
  it("has a title constant and the window", () => {
    expect(HANDOFF_TITLE).toBe("On-call handoff.md");
    const r = res();
    const t = out(r);
    expect(t).toContain(
      `From ${formatTabTime(NOW, r.window.fromMs)} to ${formatTabTime(NOW, r.window.toMs)}`,
    );
    expect(t).toContain("Last 12 hours.");
  });
  it("uses editor wording for an explicit window, never the CLI reason", () => {
    const r = res({
      window: { fromMs: 1, toMs: 2, basis: "explicit", reason: "You gave the window with --since" },
    });
    const a = out(r);
    expect(a).toContain("You chose this window; it ends now.");
    expect(a).not.toContain("--since");
    const b = out(r, { since: "-1d", until: "-1h" });
    expect(b).toContain("You chose this window.");
    expect(b).not.toContain("ends now");
  });
  it("escapes the reason for an unknown basis", () => {
    const r = res({ window: { fromMs: 1, toMs: 2, basis: "weird", reason: "a *b*" } });
    expect(out(r)).toContain("a \\*b\\*");
  });
  it("names the service, freshness and history start", () => {
    const t = out(
      res({
        service: "api_svc",
        freshness: [
          { source: "pagerduty", lastSyncMs: NOW - 12 * 60_000 },
          { source: "jsm", lastSyncMs: null },
        ],
        historyStartsMs: Date.parse("2026-12-01T00:00:00Z"),
      }),
    );
    expect(t).toContain("Service: `api_svc`");
    expect(t).toContain("pagerduty synced 12m ago");
    expect(t).toContain("jsm never synced");
    expect(t).toContain("From the local index, as of each source's last sync.");
    expect(t).toContain("State changes are known from");
    expect(t).toContain("earlier ones are not.");
  });
});

describe("renderHandoff robustness", () => {
  it("does not throw on an unusable history date", () => {
    for (const v of [Number.NaN, 8.64e15 + 1, Number.POSITIVE_INFINITY]) {
      expect(out(res({ historyStartsMs: v }))).toContain("State changes are known from unknown;");
    }
  });
  it("escapes markup in a freshness source", () => {
    const t = out(res({ freshness: [{ source: "[x](command:evil)", lastSyncMs: null }] }));
    expect(t).toContain("\\[x\\]");
    expect(t).not.toContain("[x](command:evil)");
  });
  it("codes and clamps a service with backticks", () => {
    const t = out(res({ service: `a\`b${"z".repeat(200)}` }));
    expect(t).toContain("Service: ``a`b");
    expect(t).not.toContain("z".repeat(129));
  });
  it("says a deployment-free window is empty", () => {
    expect(out(res())).toContain("No deployment started in this window.");
  });
});

describe("renderHandoff top-level status", () => {
  it("prints an unknown top-level status, escaped and clamped", () => {
    const t = out(res({ status: "weird*" as never }));
    expect(t).toContain("Status: weird\\*.");
    const long = out(res({ status: "s".repeat(200) as never }));
    expect(long).toContain(`Status: ${"s".repeat(80)}….`);
  });
  it("prints no status line for ok", () => {
    expect(out(res())).not.toContain("Status:");
  });
});

describe("renderHandoff clamps inline code", () => {
  const long = "k".repeat(300);
  it("clamps a known service name to 128", () => {
    const t = out(res({ status: "no_match", service: "nope", known: [long] }));
    expect(t).toContain(`\`${"k".repeat(128)}…\``);
    expect(t).not.toContain("k".repeat(129));
  });
  it("clamps a deployment's serviceId to 128", () => {
    const dep = {
      id: "d1",
      title: "Release",
      url: null,
      serviceId: long,
      environment: "prod",
      provider: "github",
      conclusion: "success",
      startedAtMs: NOW,
      sha: "abcdef1",
    };
    const t = out(res({ deployments: counted([dep]) }));
    expect(t).toContain(`\`${"k".repeat(128)}…\``);
    expect(t).not.toContain("k".repeat(129));
  });
});

describe("renderHandoff no_match", () => {
  it("lists known services and renders the shift only", () => {
    const t = out(
      res({
        status: "no_match",
        service: "nope",
        known: ["a", "b"],
        shift: { status: "none_on_call", mine: [], onCallNow: [], next: [], sources: [] },
      }),
    );
    expect(t).toContain("No configured service matches `nope`.");
    expect(t).toContain("Configured services:");
    expect(t).toContain("`a`");
    expect(t).toContain("Nobody is on call now, by the indexed schedules.");
    expect(t).not.toContain("No incident or alert changed state");
    expect(t).not.toContain("Incident records");
    expect(t).not.toContain("Deployments");
  });
});

describe("renderHandoff shift", () => {
  it("says you were and are on call, never 'not on call'", () => {
    const t = out(
      res({
        shift: {
          status: "ok",
          mine: [shift({ isMe: true })],
          onCallNow: [shift({ isMe: true }), shift()],
          next: [],
          sources: [],
        },
      }),
    );
    expect(t).toContain("You were on call in this window.");
    expect(t).toContain("You are on call now.");
    expect(t).toContain("- you · Primary · level 1 · from");
    expect(t).toContain("- Dana · Primary · level 1 · from");
    expect(t).toContain(" · until ");
  });
  it("is silent about you for ok with neither", () => {
    const t = out(
      res({ shift: { status: "ok", mine: [], onCallNow: [shift()], next: [], sources: [] } }),
    );
    expect(t).not.toMatch(/on call in this window|on call now\.|not on call/);
  });
  it("adds a stale source line", () => {
    const t = out(
      res({
        shift: {
          status: "ok",
          mine: [],
          onCallNow: [],
          next: [],
          sources: [{ source: "pagerduty", oldestFetchedMs: NOW - 7200_000, stale: true }],
        },
      }),
    );
    expect(t).toContain("schedules fetched 2h ago");
  });
});

describe("renderHandoff events", () => {
  const ev = (o = {}) => ({
    kind: "opened",
    source: "pagerduty",
    itemId: "i1",
    title: "DB down",
    url: "https://x/1",
    atMs: NOW - 60_000,
    atBasis: "provider",
    key: "SECRETKEY",
    from: null,
    to: null,
    ...o,
  });
  it("renders kinds, links only when safe, never the key", () => {
    const t = out(
      res({
        events: counted([
          ev(),
          ev({ kind: "state_changed", from: "acked", to: null, url: "javascript:x", title: "T2" }),
          ev({ kind: "removed", title: "T3" }),
          ev({ kind: "wat*", title: "T4", atBasis: "observed" }),
          ev({ kind: "state_changed", from: "acked", to: "resolved", title: "T5" }),
        ]),
      }),
    );
    expect(t).toContain("PagerDuty · opened: [DB down](https://x/1)");
    expect(t).toContain("acked → unknown: T2");
    expect(t).not.toContain("javascript:");
    expect(t).toContain("removed from the source: [T3]");
    expect(t).toContain("wat\\*: [T4](https://x/1) (when the index saw it)");
    expect(t).toContain("acked → resolved: [T5]");
    expect(t).not.toContain("SECRETKEY");
  });
  it("says nothing changed when total is 0, and caps", () => {
    expect(out(res())).toContain("No incident or alert changed state in this window.");
    expect(out(res({ events: counted([ev()], 73) }))).toContain("Showing 1 of 73.");
  });
});

describe("renderHandoff deployments and open", () => {
  const dep = {
    id: "d1",
    title: "Release",
    url: "https://x/d",
    serviceId: "api",
    environment: "prod",
    provider: "github",
    conclusion: "success",
    startedAtMs: NOW - 1000,
    sha: "abcdef1234567",
  };
  it("renders a deployment", () => {
    const t = out(res({ deployments: counted([dep], 60) }));
    expect(t).toContain("`api` · prod · success: [Release](https://x/d) · `abcdef1`");
    expect(t).not.toContain("abcdef12");
    expect(t).toContain("Showing 1 of 60.");
  });
  it("renders still-open items", () => {
    const o = (a: boolean | null) => ({
      source: "jsm",
      itemId: "o",
      title: "Open one",
      url: null,
      status: "open",
      severity: null,
      openedAtMs: null,
      acknowledged: a,
    });
    const t = out(res({ stillOpen: counted([o(true), o(false), o(null)]) }));
    expect(t).toContain("acknowledged");
    expect(t).toContain("not acknowledged");
    expect(t).toContain("opened unknown");
  });
});

describe("renderHandoff watch", () => {
  it("renders flagged, correlations and due items", () => {
    const dep = {
      id: "d1",
      title: "Release",
      url: null,
      serviceId: "api",
      environment: "prod",
      provider: "g",
      conclusion: "success",
      startedAtMs: NOW,
      sha: "abcdef1",
    };
    const w = (reason: string) => ({
      reason,
      source: "pagerduty",
      itemId: "x",
      title: `W-${reason}`,
      url: null,
      detail: "d*d",
    });
    const t = out(
      res({
        watch: {
          flagged: counted([w("reopened"), w("changed_state_repeatedly"), w("new_thing")]),
          deploysWithIncidents: counted([
            {
              deployment: dep,
              items: [
                { source: "pagerduty", itemId: "a", title: "I1", openedAtMs: NOW, stillOpen: true },
                { source: "jsm", itemId: "b", title: "I2", openedAtMs: NOW, stillOpen: false },
              ],
            },
          ]),
          due: counted(
            [
              {
                service: "api",
                itemId: "t",
                title: "Ship",
                url: null,
                dueMs: NOW + 6 * 3600_000,
                overdue: false,
              },
              {
                service: "api",
                itemId: "u",
                title: "Late",
                url: null,
                dueMs: NOW - 3600_000,
                overdue: true,
              },
            ],
            3,
          ),
        },
      }),
    );
    expect(t).toContain("reopened");
    expect(t).toContain("changed state repeatedly");
    expect(t).toContain("new\\_thing");
    expect(t).toContain("d\\*d");
    expect(t).toContain(
      "Timing only — a deploy before an incident is not shown to have caused it.",
    );
    expect(t).toContain("still open");
    expect(t).toContain("closed");
    expect(t).toContain(`due ${formatWallTime(NOW, NOW + 6 * 3600_000)}`);
    expect(t).toContain("due 1h ago · **overdue**");
    expect(t).toContain("Showing 2 of 3.");
  });
});

describe("renderHandoff tail", () => {
  it("ends with records then gaps", () => {
    const t = out(res({ gaps: [{ code: "no_x", detail: "Missing *x*" }] }));
    expect(t.indexOf("## Incident records")).toBeGreaterThan(-1);
    expect(t.indexOf("## Gaps")).toBeGreaterThan(t.indexOf("## Incident records"));
    expect(t).toContain("- Missing \\*x\\* (`no_x`)");
    expect(t.endsWith("\n")).toBe(true);
  });
});
