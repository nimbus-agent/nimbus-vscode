// Rendering the decisions, changelog and glossary briefs.

import type { ChangelogBrief, DecisionsBrief, GapNote, GlossaryBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import {
  FLAG_NOTE,
  renderChangelog,
  renderDecisions,
  renderGlossary,
  withoutFlagAdvice,
} from "../../src/briefs/render.js";
import { BASE } from "./helpers/briefs-render-base.js";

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
