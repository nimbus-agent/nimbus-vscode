import type {
  ChangelogBrief,
  ConflictBrief,
  DecisionsBrief,
  GapNote,
  GhostBrief,
  GlossaryBrief,
  HuddleBrief,
  JanitorBrief,
  OwnershipBrief,
  PreflightBrief,
  WhyBrief,
} from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  FLAG_NOTE,
  gapNotes,
  gapsFooter,
  renderChangelog,
  renderConflicts,
  renderDecisions,
  renderGhost,
  renderGlossary,
  renderHuddle,
  renderJanitor,
  renderOwnership,
  renderPreflight,
  renderWhy,
  withoutFlagAdvice,
} from "../../src/briefs/render.js";

// Typed rather than `as const`: AgentBriefBase.gaps is a mutable GapNote[], and
// a readonly [] from `as const` is not assignable to it.
const BASE: {
  agentVersion: 1;
  generatedAt: number;
  latencyMs: number;
  gaps: WhyBrief["gaps"];
} = { agentVersion: 1, generatedAt: 0, latencyMs: 12, gaps: [] };
const NOW = 1_000_000_000_000;

function why(over: Partial<WhyBrief> = {}): WhyBrief {
  return {
    ...BASE,
    kind: "why",
    query: { ref: "src/auth/session.ts", line: 42 },
    subject: null,
    findings: [],
    ...over,
  } as WhyBrief;
}

describe("gapsFooter", () => {
  test("is empty when there are no gaps", () => {
    expect(gapsFooter({ gaps: [] })).toBe("");
  });

  test("joins every gap detail", () => {
    expect(gapsFooter({ gaps: [{ detail: "no chat connector" }, { detail: "empty index" }] })).toBe(
      "\n\n_Data gaps: no chat connector; empty index_",
    );
  });
});

describe("gapsFooter escaping", () => {
  test("escapes detail and remediation", () => {
    const out = gapsFooter({
      gaps: [{ detail: "[x](command:nimbus.evil)", remediation: "run `sync`" }],
    });
    expect(out).toContain("\\[x\\]");
    expect(out).toContain("(run \\`sync\\`)");
    expect(out).not.toMatch(/(?<!\\)\]\(/);
  });

  test("a blank remediation adds nothing", () => {
    expect(gapsFooter({ gaps: [{ detail: "d", remediation: "  " }] })).toBe("\n\n_Data gaps: d_");
  });
});

describe("renderWhy", () => {
  test("says so plainly when nothing was found", () => {
    const out = renderWhy(why());
    expect(out).toContain("No history found for `src/auth/session.ts:42`");
  });

  test("groups findings by lane and links those with a url", () => {
    const out = renderWhy(
      why({
        findings: [
          {
            lane: "pull_request",
            title: "Fix retry loop",
            detail: "PR #412",
            url: "https://example.test/pr/412",
            occurredAt: null,
            entityId: null,
          },
          {
            lane: "ticket",
            title: "NIM-88",
            detail: "Session drops under load",
            url: null,
            occurredAt: null,
            entityId: null,
          },
        ],
      }),
    );
    expect(out).toContain("### Pull request");
    expect(out).toContain("[Fix retry loop](https://example.test/pr/412) — PR #412");
    expect(out).toContain("### Ticket");
    expect(out).toContain("**NIM-88** — Session drops under load");
  });

  test("never echoes the subject's absolute repoRoot", () => {
    const out = renderWhy(
      why({
        subject: {
          repoRoot: "/home/dev/secret-project",
          filePath: "src/auth/session.ts",
          lineNo: 42,
          symbol: "refreshToken",
        },
      }),
    );
    expect(out).toContain("refreshToken");
    expect(out).not.toContain("/home/dev/secret-project");
  });

  test("appends the gaps footer", () => {
    expect(
      renderWhy(why({ gaps: [{ category: "empty_index", detail: "index is empty" }] })),
    ).toContain("_Data gaps: index is empty_");
  });

  test("a file-level query (no line) names the file without a trailing colon", () => {
    const out = renderWhy(why({ query: { ref: "src/auth/session.ts", line: null } }));
    expect(out).toBe("No history found for `src/auth/session.ts`.");
  });

  test("a finding with no detail renders its label alone, with no dangling dash", () => {
    const out = renderWhy(
      why({
        query: { ref: "src/auth/session.ts", line: null },
        findings: [
          {
            lane: "authorship",
            title: "Robin Hale",
            detail: "",
            url: null,
            occurredAt: null,
            entityId: null,
          },
        ],
      }),
    );
    expect(out).toBe("Why `src/auth/session.ts`:\n\n### Authorship\n- **Robin Hale**");
  });
});

describe("renderGhost", () => {
  const ghost = (findings: GhostBrief["findings"]): GhostBrief =>
    ({
      ...BASE,
      kind: "ghost",
      query: { file: "src/auth/session.ts" },
      startEntityId: null,
      findings,
    }) as GhostBrief;

  test("says so plainly when nothing was found", () => {
    expect(renderGhost(ghost([]))).toContain(
      "No knowledge-holder signals found for `src/auth/session.ts`",
    );
  });

  test("names the expert, the rank and who to contact", () => {
    const out = renderGhost(
      ghost([
        {
          peerId: "peer-1",
          expert: "Robin Hale",
          rank: "high",
          context: [],
          suggestedContact: "#team-auth",
        },
      ]),
    );
    expect(out).toContain("**Robin Hale** — high confidence, contact #team-auth");
  });

  test("falls back to 'unattributed' when the expert is null", () => {
    const out = renderGhost(
      ghost([
        { peerId: "peer-2", expert: null, rank: "low", context: [], suggestedContact: "#general" },
      ]),
    );
    expect(out).toContain("**unattributed** — low confidence, contact #general");
  });

  test("counts the related items an expert's signal rests on, singular and plural", () => {
    const item = { title: "Session refresh", snippet: "", service: "github", modifiedAt: 0 };
    const out = renderGhost(
      ghost([
        {
          peerId: "peer-1",
          expert: "Robin Hale",
          rank: "high",
          context: [item, item],
          suggestedContact: "#team-auth",
        },
        {
          peerId: "peer-2",
          expert: "Sam Okafor",
          rank: "medium",
          context: [item],
          suggestedContact: "#team-auth",
        },
      ]),
    );
    expect(out).toContain(
      "- **Robin Hale** — high confidence, contact #team-auth — 2 related items\n",
    );
    expect(out).toContain(
      "- **Sam Okafor** — medium confidence, contact #team-auth — 1 related item",
    );
    expect(out).not.toContain("1 related items");
  });
});

describe("renderConflicts", () => {
  const conflicts = (collisions: ConflictBrief["collisions"]): ConflictBrief =>
    ({
      ...BASE,
      kind: "conflict",
      query: { file: "src/auth/session.ts" },
      startEntityId: null,
      collisions,
    }) as ConflictBrief;

  test("says so plainly when nobody else is touching it", () => {
    expect(renderConflicts(conflicts([]), NOW)).toContain(
      "Nobody else is touching `src/auth/session.ts`",
    );
  });

  test("names who, what kind of collision, and how long ago", () => {
    const out = renderConflicts(
      conflicts([
        {
          peerId: "peer-1",
          who: "Sam Okafor",
          service: "auth",
          collisionType: "open_pr",
          title: "Rework session refresh",
          snippet: "…",
          modifiedAt: NOW - 3 * 60 * 60 * 1000,
        },
      ]),
      NOW,
    );
    expect(out).toContain("**Sam Okafor** — open pr in auth, 3h ago: Rework session refresh");
  });

  test("a collision with no known author reads as unattributed, not blank", () => {
    const out = renderConflicts(
      conflicts([
        {
          peerId: "peer-2",
          who: null,
          service: "jira",
          collisionType: "assigned_ticket",
          title: "Session drops",
          snippet: "",
          modifiedAt: NOW - 3 * 60 * 60 * 1000,
        },
      ]),
      NOW,
    );
    expect(out).toContain("- **unattributed** — assigned ticket in jira, 3h ago: Session drops");
  });
});

describe("renderHuddle", () => {
  const huddle = (contributions: HuddleBrief["contributions"]): HuddleBrief =>
    ({ ...BASE, kind: "huddle", query: { sinceMs: 86_400_000 }, contributions }) as HuddleBrief;

  test("says so plainly when the window is empty", () => {
    expect(renderHuddle(huddle([]), NOW)).toContain("Nothing to huddle about");
  });

  test("counts each contributor's PRs, tickets and incidents", () => {
    const out = renderHuddle(
      huddle([
        {
          peerId: "peer-1",
          who: "Robin Hale",
          prs: [{ title: "Fix retry", snippet: "", service: "auth", modifiedAt: NOW }],
          tickets: [],
          incidents: [
            { title: "Auth outage", snippet: "", service: "auth", modifiedAt: NOW - 7_200_000 },
          ],
        },
      ]),
      NOW,
    );
    expect(out).toContain("**Robin Hale** — 1 PR, 1 incident");
    expect(out).toContain("Fix retry");
    expect(out).toContain("Auth outage");
  });

  test("an unattributed contributor with only tickets counts just the tickets", () => {
    const out = renderHuddle(
      huddle([
        {
          peerId: "peer-2",
          who: null,
          prs: [],
          tickets: [
            { title: "NIM-88", snippet: "", service: "jira", modifiedAt: NOW - 7_200_000 },
            { title: "NIM-89", snippet: "", service: "jira", modifiedAt: NOW - 7_200_000 },
          ],
          incidents: [],
        },
      ]),
      NOW,
    );
    expect(out).toBe(
      "Team huddle:\n- **unattributed** — 2 tickets\n  - NIM-88 (jira, 2h ago)\n  - NIM-89 (jira, 2h ago)",
    );
  });

  test("a contributor with nothing in any lane reads as no activity, with no item list", () => {
    const out = renderHuddle(
      huddle([{ peerId: "peer-3", who: "Dana", prs: [], tickets: [], incidents: [] }]),
      NOW,
    );
    expect(out).toBe("Team huddle:\n- **Dana** — no activity");
  });
});

function janitor(over: Partial<JanitorBrief> = {}): JanitorBrief {
  return {
    ...BASE,
    kind: "janitor",
    query: { resourceRef: "svc/legacy-billing", idleDays: 90 },
    idle: true,
    proposalSuppressed: false,
    cleanupAction: null,
    peersClear: 0,
    peersTouched: [],
    ...over,
  } as JanitorBrief;
}

function preflight(over: Partial<PreflightBrief> = {}): PreflightBrief {
  return {
    ...BASE,
    kind: "preflight",
    query: { ref: "release-1.4", namespace: "billing" },
    downstreams: [],
    anyFailed: false,
    anyIncomplete: false,
    ...over,
  } as PreflightBrief;
}

describe("renderJanitor", () => {
  test("an idle resource names the window it was idle for", () => {
    expect(renderJanitor(janitor())).toContain("`svc/legacy-billing` looks idle after 90 days");
  });

  test("an active resource does not read as idle", () => {
    const out = renderJanitor(janitor({ idle: false }));
    expect(out).toContain("still active");
    expect(out).not.toContain("looks idle");
  });

  test("a cleanup action is a suggestion, never an action taken", () => {
    const out = renderJanitor(janitor({ cleanupAction: "archive svc/legacy-billing" }));
    expect(out).toContain("`archive svc/legacy-billing`");
    expect(out).toContain("Nimbus never performs this");
  });

  test("a suppressed proposal says so instead of staying silent", () => {
    expect(renderJanitor(janitor({ proposalSuppressed: true }))).toContain("No cleanup proposed");
  });

  test("peers who touched it are named with how long ago", () => {
    const out = renderJanitor(
      janitor({
        idle: false,
        peersClear: 2,
        peersTouched: [{ peerId: "p1", who: "Dana", lastSeenDaysAgo: 3 }],
      }),
    );
    expect(out).toContain("**Dana** — last seen 3 days ago");
    expect(out).toContain("2 peers reported no recent activity");
  });

  test("an unknown last-seen is not rendered as zero days", () => {
    const out = renderJanitor(
      janitor({ peersTouched: [{ peerId: "p1", who: null, lastSeenDaysAgo: null }] }),
    );
    expect(out).toContain("**unattributed** — last seen at an unknown time");
    expect(out).not.toContain("0 days ago");
  });

  test("gap notes reach the footer", () => {
    expect(
      renderJanitor(janitor({ gaps: [{ category: "empty_index", detail: "no peer answered" }] })),
    ).toContain("_Data gaps: no peer answered_");
  });
});

describe("renderPreflight", () => {
  test("a failure is stated as not safe to deploy", () => {
    const out = renderPreflight(
      preflight({
        anyFailed: true,
        downstreams: [{ peerId: "p1", who: "checkout", status: "fail", summary: "smoke failed" }],
      }),
    );
    expect(out).toContain("Not safe to deploy");
    expect(out).toContain("**checkout** — FAIL: smoke failed");
  });

  test("an incomplete answer reads as inconclusive, not as a pass", () => {
    const out = renderPreflight(
      preflight({
        anyIncomplete: true,
        downstreams: [
          { peerId: "p1", who: null, status: "not_configured", summary: "no checks defined" },
        ],
      }),
    );
    expect(out).toContain("Inconclusive");
    expect(out).not.toContain("No failures reported");
    expect(out).toContain("not configured (unknown)");
  });

  test("no downstreams says nothing was checked, not that everything passed", () => {
    const out = renderPreflight(preflight());
    expect(out).toContain("nothing was actually checked");
  });

  test("a clean run names the ref and namespace it checked", () => {
    const out = renderPreflight(
      preflight({
        downstreams: [{ peerId: "p1", who: "checkout", status: "pass", summary: "all green" }],
      }),
    );
    expect(out).toContain("No failures reported for `release-1.4` in `billing`");
  });

  test("a declined downstream is named rather than dropped", () => {
    const out = renderPreflight(
      preflight({
        anyIncomplete: true,
        downstreams: [{ peerId: "p9", who: null, status: "declined", summary: "peer opted out" }],
      }),
    );
    expect(out).toContain("**p9** — declined (no answer): peer opted out");
  });
});

describe("renderOwnership", () => {
  const coverage = {
    lastPassAt: null,
    lastDurationMs: 0,
    rootsTotal: 3,
    rootsCovered: 2,
    rootsWithRemote: 2,
    filesCovered: 40,
    filesExcluded: 1,
    servicesBound: 2,
    ownersEmitted: 5,
    entitiesReaped: 0,
  };
  const view = (over: Partial<NonNullable<OwnershipBrief["target"]>> = {}) => ({
    kind: "source_file" as const,
    displayPath: "src/pay.ts",
    owners: [
      { externalId: "p1", label: "Ada", share: 0.62, resolved: true },
      { externalId: "git:b@x.io", label: "b@x.io", share: 0.2, resolved: false },
    ],
    ownerCount: 2,
    ownersAboveFloor: 2,
    truncated: false,
    ...over,
  });
  const ownership = (over: Partial<OwnershipBrief> = {}): OwnershipBrief =>
    ({
      ...BASE,
      kind: "ownership",
      query: { path: "src/pay.ts", service: null, itemUrl: null },
      target: view(),
      parentDirectory: null,
      service: null,
      coverage,
      ...over,
    }) as OwnershipBrief;

  test("escapes a hostile owner label and keeps a hostile path in its code span", () => {
    const base = ownership();
    const target = base.target;
    if (target === null) throw new Error("fixture has a target");
    const out = renderOwnership(
      ownership({
        target: {
          ...target,
          displayPath: "a`b\n\n# x",
          owners: [
            { externalId: "e", label: "[x](command:nimbus.evil)", share: 1, resolved: true },
          ],
        },
        service: { ambiguous: ["s`1"] },
      }),
    );
    expect(out).toContain("\\[x\\]");
    expect(out).not.toContain("[x](");
    expect(out).toContain("``a`b # x``");
    expect(out).not.toContain("\n# x");
    expect(out).toContain("``s`1``");
  });

  test("shows the target, its owners with their share, and coverage", () => {
    const out = renderOwnership(ownership());
    expect(out).toContain("`src/pay.ts`");
    expect(out).toContain("Ada");
    expect(out).toContain("62%");
    expect(out).toContain("b@x.io");
    expect(out).toContain("2 of 3 roots");
  });

  test("a null target says the path resolved to nothing in the index", () => {
    expect(renderOwnership(ownership({ target: null }))).toContain(
      "resolved to nothing in the index",
    );
  });

  test("names a single service's owners", () => {
    const out = renderOwnership(
      ownership({
        service: {
          id: "payments",
          owners: [{ value: "team-pay", source: "declared" } as never],
        },
      }),
    );
    expect(out).toContain("payments");
    expect(out).toContain("team-pay");
  });

  test("lists every service of an ambiguous binding rather than picking one", () => {
    const out = renderOwnership(ownership({ service: { ambiguous: ["a-svc", "b-svc"] } }));
    expect(out).toContain("a-svc");
    expect(out).toContain("b-svc");
    expect(out).toMatch(/more than one/i);
  });

  test("renders a CODEOWNERS match with its rule line", () => {
    const out = renderOwnership(
      ownership({
        codeowners: {
          status: "found",
          owners: ["@acme/pay"],
          file: ".github/CODEOWNERS",
          line: 7,
          lines: [7],
        },
      }),
    );
    expect(out).toContain("@acme/pay");
    expect(out).toContain(".github/CODEOWNERS");
    expect(out).toContain("7");
  });

  test("only no_match is worded as unowned", () => {
    const noMatch = renderOwnership(
      ownership({ codeowners: { status: "no_match", file: "CODEOWNERS" } }),
    );
    expect(noMatch).toMatch(/no CODEOWNERS rule matches/i);
    for (const status of [
      "no_file",
      "not_fetched",
      "not_bound",
      "unsupported_provider",
      "no_repo",
    ] as const) {
      const out = renderOwnership(ownership({ codeowners: { status } }));
      expect(out).not.toMatch(/unowned|no owner/i);
      expect(out).toMatch(/not (checked|determined)|could not/i);
    }
    const failed = renderOwnership(
      ownership({ codeowners: { status: "fetch_failed", detail: "HTTP 502" } }),
    );
    expect(failed).toContain("HTTP 502");
    expect(failed).not.toMatch(/unowned/i);
  });

  test("omits the CODEOWNERS section when the Gateway did not send it", () => {
    expect(renderOwnership(ownership())).not.toContain("CODEOWNERS");
    expect(renderOwnership(ownership({ codeowners: null }))).not.toContain("CODEOWNERS");
  });

  test("ends with the gaps footer", () => {
    const out = renderOwnership(
      ownership({ gaps: [{ category: "empty_index", detail: "no remote" } as never] }),
    );
    expect(out).toContain("_Data gaps: no remote_");
  });
});

describe("renderDecisions", () => {
  const stats = {
    total: 12,
    pending: 2,
    extracted: 9,
    vetoed: 1,
    lastPassAt: null,
    truncatedSources: 0,
  };
  const entry = (over: Record<string, unknown> = {}) => ({
    id: "d1",
    statement: "Use Postgres for ledgers",
    rationale: "Strong transactions",
    alternatives: ["DynamoDB"],
    confidence: 0.82,
    decidedAt: 1_000_000 - 3 * 86_400_000,
    hasAdr: true,
    extractionSource: "llm",
    evidence: [
      {
        kind: "pr",
        entityId: null,
        itemId: null,
        label: "PR 12",
        url: "https://x.io/pr/12",
        occurredAt: null,
      },
      {
        kind: "adr",
        entityId: null,
        itemId: null,
        label: "ADR 3",
        url: "javascript:alert(1)",
        occurredAt: null,
      },
    ],
    explain: [],
    matchedVia: null,
    ...over,
  });
  const brief = (over: Partial<DecisionsBrief> = {}): DecisionsBrief =>
    ({
      ...BASE,
      kind: "decisions",
      query: { sinceMs: 0, service: "pay", minConfidence: 0.5, explain: false },
      entries: [entry()],
      stats,
      ...over,
    }) as DecisionsBrief;

  test("lists each decision with its rationale, alternatives, confidence and age", () => {
    const out = renderDecisions(brief(), 1_000_000);
    expect(out).toContain("Use Postgres for ledgers");
    expect(out).toContain("Strong transactions");
    expect(out).toContain("DynamoDB");
    expect(out).toContain("82%");
    expect(out).toContain("3d ago");
    expect(out).toContain("service `pay`");
  });

  test("links evidence only when its URL is http(s)", () => {
    const out = renderDecisions(brief(), 1_000_000);
    expect(out).toContain("[PR 12](https://x.io/pr/12)");
    expect(out).toContain("ADR 3");
    expect(out).not.toContain("javascript:");
  });

  test("escapes a statement so it cannot inject Markdown", () => {
    const out = renderDecisions(
      brief({ entries: [entry({ statement: "[x](http://evil) <b>" }) as never] }),
      1_000_000,
    );
    expect(out).not.toContain("[x](http://evil)");
  });

  test("prints the stats line, and says so when there are no entries", () => {
    const out = renderDecisions(brief({ entries: [] }), 1_000_000);
    expect(out).toContain("No decisions");
    expect(out).toContain("12 decisions");
    expect(out).toContain("2 pending");
    expect(out).toContain("1 vetoed");
  });
});

describe("renderChangelog", () => {
  const row = (title: string, over: Record<string, unknown> = {}) => ({
    id: title,
    service: "pay",
    title,
    url: "https://x.io/1",
    atMs: 1_000_000 - 2 * 3_600_000,
    timeSource: "event",
    ...over,
  });
  const brief = (over: Partial<ChangelogBrief> = {}): ChangelogBrief =>
    ({
      ...BASE,
      kind: "changelog",
      query: { sinceMs: 0, nowMs: 1_000_000, service: null },
      mergedPrs: [row("Fix rounding"), row("Add refunds")],
      deployments: [row("v1.4 to prod")],
      incidentsOpened: [],
      incidentsResolved: [],
      counts: { mergedPrs: 3, deployments: 1, incidentsOpened: 0, incidentsResolved: 0 },
      indexTimedCount: 0,
      nonGithubMergedPrs: 0,
      truncatedCount: 1,
      ...over,
    }) as ChangelogBrief;

  test("shows the four lanes with pre-cap counts", () => {
    const out = renderChangelog(brief(), 1_000_000);
    expect(out).toContain("3 merged PRs (showing 2)");
    expect(out).toContain("1 deployment");
    expect(out).toContain("Incidents opened");
    expect(out).toContain("Incidents resolved");
    expect(out).toContain("Fix rounding");
    expect(out).toContain("2h ago");
  });

  test.each([
    ["mergedPrs", "merged PR", ""],
    ["deployments", "deployment", ""],
    ["incidentsOpened", "incident", " opened"],
    ["incidentsResolved", "incident", " resolved"],
  ] as const)(
    "the %s count line reads correctly for 1, 3 and a capped list",
    (lane, noun, suffix) => {
      const rows = (n: number) => Array.from({ length: n }, (_, i) => row(`${lane}-${i}`));
      const zero = { mergedPrs: 0, deployments: 0, incidentsOpened: 0, incidentsResolved: 0 };
      const render = (listed: number, total: number) =>
        renderChangelog(
          brief({
            mergedPrs: [],
            deployments: [],
            incidentsOpened: [],
            incidentsResolved: [],
            [lane]: rows(listed),
            counts: { ...zero, [lane]: total },
          } as Partial<ChangelogBrief>),
          1_000_000,
        );
      expect(render(1, 1)).toContain(`\n1 ${noun}${suffix}\n`);
      expect(render(3, 3)).toContain(`\n3 ${noun}s${suffix}\n`);
      expect(render(1, 3)).toContain(`\n3 ${noun}s${suffix} (showing 1)\n`);
    },
  );

  test("says so when a lane is empty", () => {
    const out = renderChangelog(brief(), 1_000_000);
    expect(out).toMatch(/Incidents opened[^\n]*\n_None in this window\._/);
  });

  test("names what the brief cannot see", () => {
    const out = renderChangelog(brief({ nonGithubMergedPrs: 2, indexTimedCount: 4 }), 1_000_000);
    expect(out).toContain("2 merged PRs on a forge");
    expect(out).toContain("4 entries");
  });

  test("a service-scoped brief says which service", () => {
    const out = renderChangelog(
      brief({ query: { sinceMs: 0, nowMs: 1_000_000, service: "pay" } }),
      1_000_000,
    );
    expect(out).toContain("service `pay`");
  });
});

describe("renderGlossary", () => {
  const stats = {
    total: 40,
    pending: 2,
    vetoed: 1,
    manual: 5,
    lastPassAt: null,
    truncatedSources: 0,
  };
  const entry = (over: Record<string, unknown> = {}) => ({
    term: "ledger",
    definition: "The append-only record of *payments*.",
    definitionSource: "llm" as const,
    docFreq: 14,
    score: 3.2,
    serviceSpread: 3,
    firstSeenAt: 0,
    lastSeenAt: 0,
    topSources: [
      {
        itemId: "i1",
        title: "Ledger design",
        url: "https://x.io/ledger",
        service: "notion",
        modifiedAt: 0,
      },
      { itemId: "i2", title: "Bad", url: "javascript:alert(1)", service: "slack", modifiedAt: 0 },
    ],
    synonyms: ["books"],
    nearMisses: [],
    ...over,
  });
  const brief = (over: Partial<GlossaryBrief> = {}): GlossaryBrief =>
    ({
      ...BASE,
      kind: "glossary",
      query: { term: "ledger", limit: 20 },
      mode: "term",
      entries: [entry()],
      matchedVia: "exact",
      suggestions: [],
      stats,
      ...over,
    }) as GlossaryBrief;

  test("term mode shows the definition, sources, links only http(s), and synonyms", () => {
    const out = renderGlossary(brief());
    expect(out).toContain("ledger");
    expect(out).toContain("append-only record of");
    expect(out).toContain("[Ledger design](https://x.io/ledger)");
    expect(out).not.toContain("javascript:");
    expect(out).toContain("books");
    expect(out).toContain("14");
  });

  test("a synonym match says so, and a missing definition says so", () => {
    const out = renderGlossary(
      brief({
        matchedVia: "synonym",
        entries: [entry({ definition: null, definitionSource: null })],
      }),
    );
    expect(out).toContain("synonym");
    expect(out).toContain("No definition yet");
  });

  test("escapes the definition source", () => {
    const out = renderGlossary(
      brief({ entries: [entry({ definitionSource: "[x](http://evil)" })] }),
    );
    expect(out).not.toContain("[x](http://evil)");
    expect(out).toContain("\\[x\\]");
  });

  test("escapes a term so it cannot inject Markdown", () => {
    expect(renderGlossary(brief({ entries: [entry({ term: "[x](http://evil)" })] }))).not.toContain(
      "[x](http://evil)",
    );
  });

  test("miss mode lists the suggestions", () => {
    const out = renderGlossary(
      brief({
        mode: "miss",
        entries: [],
        matchedVia: null,
        suggestions: ["ledger entry", "ledgers"],
      }),
    );
    expect(out).toContain("not in the glossary");
    expect(out).toContain("ledger entry");
    expect(out).toContain("ledgers");
  });

  test("a miss with no suggestions still reads as a miss", () => {
    const out = renderGlossary(brief({ mode: "miss", entries: [], suggestions: [] }));
    expect(out).toContain("not in the glossary");
  });

  test("list mode lists the terms with counts, and renders optional stats only when present", () => {
    const list = brief({
      mode: "list",
      query: { term: null, limit: 20 },
      entries: [entry(), entry({ term: "idempotency key", definition: null })],
      matchedVia: null,
    });
    const out = renderGlossary(list);
    expect(out).toContain("ledger");
    expect(out).toContain("idempotency key");
    expect(out).toContain("40");
    expect(out).not.toContain("hidden");
    expect(out).not.toContain("agent-captured");
    const out2 = renderGlossary({ ...list, stats: { ...stats, hidden: 3, agent: 4 } });
    expect(out2).toContain("3 hidden");
    expect(out2).toContain("4 agent-captured");
  });

  test("an empty list says the glossary is empty, and gaps follow", () => {
    const out = renderGlossary(
      brief({
        mode: "list",
        entries: [],
        matchedVia: null,
        gaps: [{ detail: "glossary pass has not run" }] as never,
      }),
    );
    expect(out).toContain("glossary is empty");
    expect(out).toContain("glossary pass has not run");
  });
});

describe("withoutFlagAdvice", () => {
  const gap = (detail: string, remediation?: string): GapNote => ({
    category: "empty_index",
    detail,
    ...(remediation === undefined ? {} : { remediation }),
  });

  test("replaces the first flag gap, drops the rest, logs every original in order", () => {
    const r = withoutFlagAdvice([
      gap("No match for the person", "Pass --person <id>"),
      gap("ok", "Use --team\nplatform"),
      gap("Scope is wide --service x"),
    ]);
    expect(r.gaps).toEqual([{ category: "empty_index", detail: FLAG_NOTE }]);
    expect(r.redacted).toEqual([
      "No match for the person (Pass --person <id>)",
      "ok (Use --team platform)",
      "Scope is wide --service x",
    ]);
  });

  test("matches the flag as plain text, so --person_id counts", () => {
    expect(withoutFlagAdvice([gap("pass --person_id")]).redacted).toEqual(["pass --person_id"]);
  });

  test.each(["pass --person=x", "use --team", "--service, then"])("matches %j", (d) => {
    expect(withoutFlagAdvice([gap(d)]).redacted).toEqual([d]);
  });

  test.each(["set --persona to taste", "--teamwork matters", "the --services list"])(
    "a longer option name is not a flag: %j",
    (d) => {
      const r = withoutFlagAdvice([gap(d)]);
      expect(r.redacted).toEqual([]);
      expect(r.gaps).toEqual([gap(d)]);
    },
  );

  test("keeps a gap that names a nimbus command, in place", () => {
    const keep = gap("Index is thin", "Run nimbus people list");
    const r = withoutFlagAdvice([gap("x --person"), keep]);
    expect(r.gaps).toEqual([{ category: "empty_index", detail: FLAG_NOTE }, keep]);
    expect(r.redacted).toEqual(["x --person"]);
  });
});

describe("gapNotes", () => {
  test("keeps only gaps with a string detail and a string or absent remediation", () => {
    const ok = { category: "x", detail: "a" };
    const withRem = { category: "x", detail: "b", remediation: "r" };
    expect(
      gapNotes([null, 3, { detail: 1 }, { detail: "c", remediation: 4 }, ok, withRem]),
    ).toEqual([ok, withRem]);
    expect(gapNotes("nope")).toEqual([]);
    expect(gapNotes(undefined)).toEqual([]);
  });
});
