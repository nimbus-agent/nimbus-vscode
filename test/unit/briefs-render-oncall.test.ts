import type { OncallBrief } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { ONCALL_BRIEF_TITLE, renderOncall } from "../../src/briefs/render-oncall.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const MIN = 60_000;
const safe = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);

function brief(over: Partial<OncallBrief> = {}): OncallBrief {
  return {
    agentVersion: 1,
    generatedAt: NOW,
    latencyMs: 5,
    gaps: [],
    kind: "oncall",
    query: { sinceMs: NOW - 24 * 3600_000, nowMs: NOW },
    selection: "explicit",
    incident: {
      id: "item-1",
      title: "API 500s",
      url: "https://pd.example/i/1",
      status: "triggered",
      severity: "P1",
      urgency: "high",
      openedAtMs: NOW - 30 * MIN,
      pagerdutyServiceId: "PSVC1",
      assigneeEmails: ["leak@example.test", "other@example.test"],
    },
    otherActiveIncidents: [],
    syncFreshness: { lastSyncMs: NOW - 12 * MIN, ageMs: 12 * MIN, reason: null },
    onCallNow: null,
    binding: { nimbusServiceId: "payments", pagerdutyServiceId: "PSVC1" },
    deployment: null,
    change: null,
    ciRun: null,
    messages: [],
    priorIncidents: [],
    counts: { messages: 0, priorIncidents: 0 },
    truncatedCount: 0,
    ...over,
  };
}

const render = (b: OncallBrief): string => renderOncall(b, NOW, safe);

describe("renderOncall", () => {
  it("has the tab title", () => {
    expect(ONCALL_BRIEF_TITLE).toBe("On-call brief.md");
  });

  it("puts freshness first, every arm", () => {
    const out = render(brief());
    expect(out.startsWith("PagerDuty last synced 12m ago")).toBe(true);
    expect(out).toContain("The incident's status is as PagerDuty last reported it to the index.");
    const none = { lastSyncMs: null, ageMs: null };
    expect(render(brief({ syncFreshness: { ...none, reason: "no_sync_record" } }))).toContain(
      "PagerDuty has never been scheduled to sync",
    );
    expect(render(brief({ syncFreshness: { ...none, reason: "never_synced" } }))).toContain(
      "PagerDuty has not finished a sync yet",
    );
  });

  it("renders the incident and why it was chosen", () => {
    const out = render(brief());
    expect(out).toContain("[API 500s](https://pd.example/i/1)");
    expect(out).toContain("triggered · P1 · high");
    expect(out).toContain("assigned to 2 people");
    expect(out).toContain("`PSVC1`");
    expect(out).toContain("You chose this incident.");
    const sel = (s: string) => render(brief({ selection: s as OncallBrief["selection"] }));
    expect(sel("auto_assigned")).toContain("The newest active incident assigned to you.");
    expect(sel("auto_service")).toContain(
      "The newest active incident on this service, whoever it is assigned to.",
    );
    expect(sel("x*y")).toContain("x\\*y");
  });

  it("omits null status parts and says unassigned", () => {
    const b = brief();
    const out = render(
      brief({
        incident: {
          ...b.incident,
          status: null,
          severity: null,
          urgency: "low",
          assigneeEmails: [],
        },
      }),
    );
    expect(out).toContain("unassigned");
    expect(out).not.toContain("null");
  });

  it("lists other active incidents", () => {
    const out = render(
      brief({ otherActiveIncidents: [{ id: "item-2", title: "Slow", openedAtMs: NOW - 5 * MIN }] }),
    );
    expect(out).toContain("Also active:");
    expect(out).toContain("`item-2`");
    expect(out).toContain("pick it from On-call Brief to brief it instead.");
  });

  it("explains a missing on-call answer", () => {
    const base = brief();
    const noService = brief({
      incident: { ...base.incident, pagerdutyServiceId: null },
    });
    expect(render(noService)).toContain(
      "The incident carries no PagerDuty service id, so who is on call for it is unknown.",
    );
  });

  it("renders who is on call, never 'not on call'", () => {
    const shift = {
      userName: "Dana",
      scheduleName: "Primary",
      policyName: null,
      level: 1,
      endMs: NOW + 3600_000,
      isMe: false,
      source: "pagerduty" as const,
    };
    const base = {
      status: "ok" as const,
      asOfMs: NOW,
      shifts: [shift],
      next: [],
      sources: [{ source: "pagerduty" as const, oldestFetchedMs: NOW - 2 * 3600_000, stale: true }],
      gaps: ["schedule gap"],
    };
    const out = render(brief({ onCallNow: base }));
    expect(out).toContain("Someone is on call for this service.");
    expect(out).toContain("Dana · Primary · level 1 · until");
    expect(out).toContain("may be out of date");
    expect(out.split("schedule gap").length - 1).toBe(1);
    const mine = render(brief({ onCallNow: { ...base, shifts: [{ ...shift, isMe: true }] } }));
    expect(mine).toContain("You are on call for this service.");
    expect(mine).toContain("you ·");
    expect(mine).not.toMatch(/not on call/i);
    const noEnd = render(brief({ onCallNow: { ...base, shifts: [{ ...shift, endMs: null }] } }));
    expect(noEnd).not.toContain("until");
  });

  it("does not repeat a no_data gap", () => {
    const out = render(
      brief({
        onCallNow: {
          status: "no_data",
          asOfMs: NOW,
          shifts: [],
          next: [],
          sources: [],
          gaps: ["nothing indexed"],
        },
      }),
    );
    expect(out).toContain("No on-call schedule is indexed.");
    expect(out.split("nothing indexed").length - 1).toBe(1);
  });

  it("says when the lanes are empty by construction", () => {
    const b = brief();
    const noPd = render(
      brief({
        incident: { ...b.incident, pagerdutyServiceId: null },
        binding: { nimbusServiceId: null, pagerdutyServiceId: null },
      }),
    );
    expect(noPd).toContain("empty by construction");
    expect(noPd).toContain("carries no PagerDuty service id, so the deploy");
    expect(noPd).not.toContain("No deployment of this service");
    expect(
      render(brief({ binding: { nimbusServiceId: null, pagerdutyServiceId: "P1" } })),
    ).toContain(
      "No configured Nimbus service claims PagerDuty service `P1`, so the deploy, change and CI lanes below are empty by construction.",
    );
    expect(render(brief())).not.toContain("empty by construction");
  });

  it("renders deployment, change and CI", () => {
    const out = render(
      brief({
        deployment: {
          id: "d",
          title: "Deploy 42",
          url: "https://ci.example/d",
          provider: "github",
          environment: "prod",
          sha: "abcdef0123456789",
          ref: "main",
          startedAtMs: NOW - 40 * MIN,
          finishedAtMs: null,
          conclusion: "success",
          workflowUrl: null,
          ciRunExternalId: null,
        },
        change: {
          id: "c",
          title: "Fix it",
          url: null,
          service: "payments",
          mergedAtMs: NOW - 50 * MIN,
          additions: 12,
          deletions: 3,
          changedFiles: 4,
        },
        ciRun: {
          id: "r",
          title: "CI #9",
          url: null,
          service: "payments",
          conclusion: "failure",
          atMs: NOW - 45 * MIN,
        },
      }),
    );
    expect(out).toContain("[Deploy 42](https://ci.example/d)");
    expect(out).toContain("prod via github · success");
    expect(out).toContain("`abcdef0`");
    expect(out).toContain("`main`");
    expect(out).toContain("Timing only — not shown to have caused the incident.");
    expect(out).toContain("+12 −3, 4 files");
    expect(out).toContain("a diffstat, not the diff.");
    expect(out).toContain("CI \\#9");
    expect(out).toContain(`failure · ran ${formatTabTime(NOW, NOW - 45 * MIN)}`);
  });

  it("says no deployment when bound and none", () => {
    expect(render(brief())).toContain(
      "No deployment of this service started before the incident opened.",
    );
  });

  it("omits null diffstat parts", () => {
    const out = render(
      brief({
        change: {
          id: "c",
          title: "T",
          url: null,
          service: "s",
          mergedAtMs: null,
          additions: 5,
          deletions: null,
          changedFiles: null,
        },
      }),
    );
    expect(out).toContain("+5");
    expect(out).not.toContain("−");
  });

  it("renders chat and prior incidents with counts", () => {
    const out = render(
      brief({
        messages: [
          {
            id: "m1",
            service: "payments",
            title: "anyone seeing 500s",
            url: "https://chat.example/m",
            atMs: NOW - MIN,
          },
          { id: "m2", service: "payments", title: "yes", url: null, atMs: NOW - MIN },
        ],
        priorIncidents: [
          {
            id: "p1",
            title: "Old A",
            url: null,
            openedAtMs: NOW - 86_400_000,
            resolvedAtMs: NOW - 80_000_000,
            closed: true,
            resolvedByEmail: "leak@example.test",
          },
          {
            id: "p2",
            title: "Old B",
            url: null,
            openedAtMs: null,
            resolvedAtMs: null,
            closed: true,
            resolvedByEmail: null,
          },
          {
            id: "p3",
            title: "Old C",
            url: null,
            openedAtMs: null,
            resolvedAtMs: null,
            closed: false,
            resolvedByEmail: null,
          },
        ],
        counts: { messages: 7, priorIncidents: 9 },
      }),
    );
    expect(out).toContain("2 of 7 shown");
    expect(out).toContain("[anyone seeing 500s](https://chat.example/m)");
    expect(out).toContain("3 of 9");
    expect(out).toContain("resolved ");
    expect(out).toContain("Old B · opened unknown · closed");
    expect(out).toContain("still open");
    expect(render(brief())).toContain("No chat about this service in the last 24 hours.");
  });

  it("notes truncation and appends gaps", () => {
    const out = render(
      brief({ truncatedCount: 3, gaps: [{ category: "data", detail: "lane failed" } as never] }),
    );
    expect(out).toContain("3 more entries were cut for length.");
    expect(out).toContain("_Data gaps: lane failed_");
  });

  it("clamps gap text to 500 before escaping it", () => {
    const out = render(
      brief({
        gaps: [
          {
            category: "data",
            detail: `${"*".repeat(600)}\nx`,
            remediation: `${"r".repeat(600)}`,
          } as never,
        ],
      }),
    );
    expect(out).toContain(`_Data gaps: ${"\\*".repeat(500)}… (${"r".repeat(500)}…)_`);
    expect(out).not.toContain("r".repeat(501));
    expect(out).not.toContain("\\*".repeat(501));
  });

  it("renders none_on_call and no_match", () => {
    const base = { asOfMs: NOW, shifts: [], next: [], sources: [], gaps: [] };
    expect(render(brief({ onCallNow: { ...base, status: "none_on_call" } }))).toContain(
      "Nobody is on call for this service now, by the indexed schedules.",
    );
    expect(render(brief({ onCallNow: { ...base, status: "no_match" } }))).toContain(
      "No indexed schedule covers this service.",
    );
  });

  it("an unknown freshness reason says the sync time is unknown", () => {
    const out = render(
      brief({
        syncFreshness: { lastSyncMs: null, ageMs: null, reason: "later" as never },
      }),
    );
    expect(out.startsWith("PagerDuty's last sync time is unknown.")).toBe(true);
  });

  it("never shows an e-mail address", () => {
    const b = brief({
      priorIncidents: [
        {
          id: "p1",
          title: "Old",
          url: null,
          openedAtMs: null,
          resolvedAtMs: null,
          closed: true,
          resolvedByEmail: "leak@example.test",
        },
      ],
    });
    expect(render(b)).not.toContain("leak@example.test");
    expect(render(b)).not.toContain("example.test");
  });

  it("degrades on odd shapes instead of throwing", () => {
    const odd = brief({
      messages: "x" as never,
      priorIncidents: null as never,
      otherActiveIncidents: [{ id: "  ", title: "", openedAtMs: null }] as never,
      gaps: "no" as never,
      counts: null as never,
      onCallNow: {
        status: "ok",
        asOfMs: NOW,
        shifts: null,
        next: 3,
        sources: "x",
        gaps: null,
      } as never,
    });
    expect(() => render(odd)).not.toThrow();
    expect(render(odd)).not.toContain("``");
  });
});

describe("renderOncall: an address as a name", () => {
  it("shows an on-call name that is an address as someone, now and next", () => {
    const shift = {
      userName: "dana@example.com",
      scheduleName: "Primary",
      policyName: null,
      level: 1,
      endMs: NOW + 3600_000,
      isMe: false,
      source: "pagerduty" as const,
    };
    const out = render(
      brief({
        onCallNow: {
          status: "ok" as const,
          asOfMs: NOW,
          shifts: [shift],
          next: [{ ...shift, userName: "lee@example.com" }],
          sources: [],
          gaps: [],
        },
      }),
    );
    expect(out).not.toContain("example.com");
    expect(out.split("someone (name not shown) · Primary").length - 1).toBe(2);
  });
});
