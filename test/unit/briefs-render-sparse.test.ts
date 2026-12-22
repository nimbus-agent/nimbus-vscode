// Brief replies in which the Gateway left a value out, sent an empty list, or sent a
// shape the types do not promise.

import type {
  ChangelogBrief,
  DecisionsBrief,
  ExcellenceBrief,
  GlossaryBrief,
  NegotiateBrief,
  OncallBrief,
  OwnershipBrief,
  PremortemBrief,
  StandupBrief,
} from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { excellenceScopeItems } from "../../src/briefs/excellence-input.js";
import {
  renderChangelog,
  renderDecisions,
  renderGlossary,
  renderOwnership,
} from "../../src/briefs/render.js";
import { renderExcellence } from "../../src/briefs/render-excellence.js";
import { renderNegotiate } from "../../src/briefs/render-negotiate.js";
import { renderOncall } from "../../src/briefs/render-oncall.js";
import { renderPremortem } from "../../src/briefs/render-premortem.js";
import { whoLines } from "../../src/briefs/render-self.js";
import { renderStandup } from "../../src/briefs/render-standup.js";
import { BASE } from "./helpers/briefs-render-base.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const asIs = (u: string) => u;

describe("ownership with little recorded", () => {
  const coverage = { rootsTotal: 1, rootsCovered: 1, filesCovered: 1, servicesBound: 0 };
  const target = (over: Record<string, unknown> = {}) => ({
    kind: "source_file",
    displayPath: "src/pay.ts",
    owners: [],
    ownerCount: 0,
    truncated: false,
    ...over,
  });
  const render = (over: Record<string, unknown>) =>
    renderOwnership({
      ...BASE,
      kind: "ownership",
      query: { path: null, service: null, itemUrl: null },
      target: target(),
      parentDirectory: null,
      service: null,
      coverage,
      ...over,
    } as unknown as OwnershipBrief);

  test("says no owners are recorded, for the file and for its directory", () => {
    const out = render({ parentDirectory: target({ displayPath: "src" }) });
    expect(out).toContain("`src/pay.ts`\n- no owners recorded");
    expect(out).toContain("Parent directory:\n`src`\n- no owners recorded");
  });

  test("does not invent a total for a cut owner list that carries none", () => {
    const owners = [{ label: "Ada", share: 1, resolved: true }];
    const out = render({ target: target({ owners, ownerCount: null, truncated: true }) });
    expect(out).toContain("_Showing the top 1._");
    const known = render({ target: target({ owners, ownerCount: 9, truncated: true }) });
    expect(known).toContain("_Showing the top 1 of 9._");
  });

  test("says a bound service has no owners when the catalog lists none", () => {
    for (const owners of [undefined, []]) {
      expect(render({ service: { id: "pay", owners } })).toContain(
        "Service `pay`: no owners recorded",
      );
    }
  });

  test.each([
    [{ path: null, service: "pay-svc", itemUrl: null }, "`pay-svc` resolved to nothing"],
    [{ path: null, service: null, itemUrl: "https://x/1" }, "`https://x/1` resolved to nothing"],
    [{ path: null, service: null, itemUrl: null }, "The request resolved to nothing"],
  ])("names what was asked when nothing resolved: %o", (query, text) => {
    expect(render({ target: null, query })).toContain(text);
  });
});

describe("glossary entries with little in them", () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    term: "ledger",
    docFreq: 1,
    serviceSpread: 1,
    definition: "A book of accounts",
    definitionSource: null,
    synonyms: [],
    nearMisses: ["leger"],
    topSources: [],
    ...over,
  });
  const render = (over: Record<string, unknown>) =>
    renderGlossary({
      ...BASE,
      kind: "glossary",
      mode: "term",
      matchedVia: "term",
      query: { term: "ledger" },
      entries: [entry()],
      suggestions: [],
      stats: { total: 1, manual: 0, pending: 0, vetoed: 0 },
      ...over,
    } as unknown as GlossaryBrief);

  test("shows only the parts the entry has", () => {
    const out = render({});
    expect(out).toContain("  - A book of accounts\n  - Not to be confused with: leger");
    expect(out).not.toContain("Also called");
    expect(out).not.toContain("Sources:");
  });

  test.each([
    ["term", { term: "ledger" }, "**ledger** is not in the glossary."],
    ["term", { term: null }, "**That term** is not in the glossary."],
    ["miss", { term: null }, "**That term** is not in the glossary."],
  ])("a %s reply with no entry says the term is missing (%o)", (mode, query, text) => {
    expect(render({ mode, query, entries: [] })).toContain(text);
  });
});

describe("a decision with only its statement", () => {
  test("adds no empty rationale, alternative or evidence line", () => {
    for (const rationale of [null, ""]) {
      const out = renderDecisions(
        {
          ...BASE,
          kind: "decisions",
          query: { service: null },
          entries: [
            {
              statement: "Keep one database",
              rationale,
              alternatives: [],
              confidence: 1,
              decidedAt: NOW,
              hasAdr: false,
              evidence: [],
            },
          ],
          stats: { total: 1, extracted: 1, pending: 0, vetoed: 0 },
        } as unknown as DecisionsBrief,
        NOW,
      );
      expect(out).toContain("**Keep one database** — 100% confidence");
      expect(out).not.toMatch(/has an ADR|Why:|Alternatives:|Evidence:/);
    }
  });
});

describe("an on-call brief whose values are not the promised type", () => {
  const tab = (brief: unknown) => renderOncall(brief as OncallBrief, NOW, asIs);

  test("counts one assignee as a person", () => {
    expect(tab({ incident: { assigneeEmails: ["a@b.c"] } })).toContain("assigned to 1 person");
  });

  test("still lists a shift and a source it cannot name", () => {
    const out = tab({
      onCallNow: {
        status: "ok",
        sources: [{ source: 4 }],
        shifts: [{ userName: 5, scheduleName: 6, policyName: 7, level: "x" }],
        next: [{ userName: "\u200b", scheduleName: "Primary" }],
      },
    });
    expect(out).toContain("unknown schedules never fetched");
    expect(out).toContain("- someone (name not shown) · no schedule name");
    expect(out).toContain("Primary");
  });

  test("names a shift's policy when it carries no schedule name", () => {
    const out = tab({
      onCallNow: { status: "ok", shifts: [{ userName: "Ada", policyName: "Payments" }] },
    });
    expect(out).toContain("- Ada · Payments");
  });

  test("shows when a deploy finished, a deletion-only change and no empty facts line", () => {
    const out = tab({
      deployment: { finishedAtMs: NOW },
      change: { deletions: 3 },
      gaps: [{ detail: 9 }, { detail: "lane off" }],
    });
    expect(out).toContain("finished ");
    expect(out).toContain("−3");
    expect(out).toContain("_Data gaps: lane off_");
    expect(tab({ change: {} })).toContain("**(untitled change)**\n\nThat is a diffstat");
  });
});

describe("a contribution record with counts missing", () => {
  const md = (over: Record<string, unknown>) =>
    renderNegotiate(
      {
        gaps: [],
        query: {},
        subject: { personId: "p", source: "git", isOther: false },
        ...over,
      } as unknown as NegotiateBrief,
      NOW,
      asIs,
    );

  test("adds no caveat for a count the Gateway did not send", () => {
    const out = md({
      tickets: { agentActions: {} },
      incidents: {},
      decisions: {},
    })?.markdown;
    expect(out).toContain("Tickets: opened unknown");
    expect(out).not.toMatch(/excluded|may be|carry no person|Sentry|have no author/);
  });

  test("lists evidence that has no title or link", () => {
    const out = md({ writing: { evidence: { refs: [{}] } } })?.markdown;
    expect(out).toContain("- (untitled)");
  });

  test("says personal documents are not configured even without the key's name", () => {
    const out = md({ sources: { personalDocsConfigured: false } })?.markdown;
    expect(out).toContain("No personal documents are configured.");
  });

  test("logs an identity gap that carries no remediation as its detail alone", () => {
    const out = md({
      subject: { personId: null, isOther: false },
      gaps: [{ category: "missing_user_identity", detail: "no identity" }],
    });
    expect(out?.redacted).toEqual(["no identity"]);
    expect(out?.markdown).not.toContain("no identity");
  });
});

describe("a service health brief with blank or missing values", () => {
  const md = (over: Record<string, unknown>) =>
    renderExcellence({ query: {}, gaps: [], ...over } as unknown as ExcellenceBrief).markdown;

  test("skips a blank owner and names one with no source alone", () => {
    const out = md({
      services: [{ id: "pay", owners: [{ value: " " }, { value: 3 }, { value: "Core" }] }],
    });
    expect(out).toContain("`pay` — from the catalog only; Core\n");
  });

  test("drops a row that has no service id", () => {
    const out = md({
      change: { ok: true, value: { rows: [{ kind: "quiet" }] } },
      incidents: { ok: true, value: [{ kind: "count", open: 2 }] },
    });
    expect(out).toContain("## Recent change\n\nNo declared service in scope was measured.");
    expect(out).toContain("## Open incidents\n\nNo declared service in scope was measured.");
  });

  test("says a lane or a section was not measured rather than guessing", () => {
    const notMeasured = "Could not be measured — the Gateway sent no result for this part.";
    const out = md({ flags: { ok: true, value: 3 }, change: { ok: false }, dora: {} });
    expect(out).toContain(`## Feature flags\n\n${notMeasured}`);
    expect(out).toContain("Could not be measured: no reason given.");
    expect(out).toContain(`## DORA\n\n${notMeasured}`);
  });
});

describe("a standup with little in it", () => {
  test("a reply that is not an object still opens, with every count unknown", () => {
    const out = renderStandup(null as unknown as StandupBrief, NOW, asIs).markdown;
    expect(out).toContain("About: you");
    expect(out.match(/Count unknown\./g)).toHaveLength(6);
  });

  test("lists a row with no service or title, and counts the threads of a full list", () => {
    const out = renderStandup(
      {
        messages: [{ atMs: NOW }],
        counts: { messages: 1 },
        threadCount: 2,
      } as unknown as StandupBrief,
      NOW,
      asIs,
    ).markdown;
    expect(out).toContain("· (untitled)");
    expect(out).toContain("1 in the window, across 2 threads.");
  });
});

describe("who a brief is about", () => {
  test("a name with nothing visible in it reads as you, and no source adds no sentence", () => {
    expect(whoLines("\u200b\u200b", "", {})).toEqual(["About: you", ""]);
  });
});

describe("a changelog with one entry dated by the index", () => {
  test("says entry, not entries", () => {
    const out = renderChangelog(
      {
        ...BASE,
        kind: "changelog",
        query: { sinceMs: 0, nowMs: NOW, service: null },
        mergedPrs: [],
        deployments: [],
        incidentsOpened: [],
        incidentsResolved: [],
        counts: { mergedPrs: 0, deployments: 0, incidentsOpened: 0, incidentsResolved: 0 },
        indexTimedCount: 1,
        nonGithubMergedPrs: 0,
        truncatedCount: 0,
      } as unknown as ChangelogBrief,
      NOW,
    );
    expect(out).toContain("1 entry dated by when the index last wrote it");
  });
});

describe("a pre-mortem whose values are not the usual ones", () => {
  test("names overridden services, an open member's one child and an undatable theme", () => {
    const out = renderPremortem(
      {
        ...BASE,
        kind: "premortem",
        query: { epicRef: "P-1", serviceOverrides: ["pay"] },
        epic: { itemId: "i", key: "P-1", title: "T" },
        services: ["pay"],
        cohort: {
          members: [
            {
              key: "P-0",
              title: "Earlier",
              resolvedAtMs: NOW,
              statusCategory: "indeterminate",
              childCount: 1,
              score: 0.5,
            },
          ],
          scannedCount: 1,
          oldestResolvedAtMs: null,
        },
        risks: [],
        themes: [
          {
            label: "Flaky deploys",
            service: "pay",
            status: "open",
            confidence: 0.5,
            evidenceCount: 2,
            lastSeenAt: Number.NaN,
          },
        ],
        watchers: [],
      } as unknown as PremortemBrief,
      NOW,
    );
    expect(out).toContain("pay (overridden)");
    expect(out).toContain("indeterminate · 1 child · score 0.50");
    expect(out).toContain("an unknown date");
  });
});

describe("teams offered for service health", () => {
  test("ignores a service with no owner list and an owner that is not text", () => {
    const list = {
      ok: true,
      repo: [],
      all: [
        { id: "a", declared: false },
        { id: "b", declared: false, owners: [{ value: 7 }, { value: "core" }] },
      ],
    };
    const labels = excellenceScopeItems(list as never).map((i) => i.label);
    expect(labels).toContain("core");
    expect(labels).not.toContain("7");
  });
});
