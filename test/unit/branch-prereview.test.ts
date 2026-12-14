import type { PrereviewBrief, RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  prereviewTarget,
  prereviewTitle,
  renderPrereview,
  reviewBodyLines,
} from "../../src/branch/prereview.js";

const NOW = 1_800_000_000_000;
const safe = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);

function pr(over: Partial<RefCandidate> = {}): RefCandidate {
  return {
    id: "i1",
    service: "github",
    type: "pr",
    title: "t",
    url: "https://x/pr/1",
    modified_at: 0,
    ...over,
  };
}

function brief(over: Partial<PrereviewBrief> = {}): PrereviewBrief {
  return {
    kind: "pr_prereview",
    agentVersion: 1,
    generatedAt: NOW - 3 * 3600_000,
    latencyMs: 5,
    gaps: [],
    target: {
      itemId: "i1",
      service: "github",
      repo: "acme/pay",
      number: 142,
      title: "Fix pay",
      url: "https://github.com/acme/pay/pull/142",
      state: "open",
      files: ["a.ts"],
      filesCovered: true,
      filesTruncated: false,
      apiFileCount: null,
    },
    coChanges: [],
    reviewNotes: [],
    reviewTerms: [],
    size: null,
    counts: {
      historyUsed: 7,
      historyNoCoverage: 2,
      historyTruncated: 0,
      areasTotal: 4,
      areasCut: 1,
      areasThinHistory: 0,
      findingsCut: 3,
      reviewsMatched: 5,
    },
    ...over,
  };
}

describe("prereviewTarget", () => {
  it("classifies", () => {
    expect(prereviewTarget(undefined)).toEqual({ kind: "no-pr" });
    expect(prereviewTarget(pr({ url: null }))).toEqual({ kind: "no-url" });
    expect(prereviewTarget(pr({ url: `https://x/${"a".repeat(2049)}` }))).toEqual({
      kind: "no-url",
    });
    expect(prereviewTarget(pr({ url: "   " }))).toEqual({ kind: "no-url" });
    expect(prereviewTarget(pr({ url: "  https://x/pr/1 " }))).toEqual({
      kind: "ok",
      url: "https://x/pr/1",
    });
  });
});

describe("prereviewTitle", () => {
  it("names the number or not", () => {
    expect(prereviewTitle(brief())).toBe("Pre-review — PR 142.md");
    expect(prereviewTitle(brief({ target: { ...brief().target, number: null } }))).toBe(
      "Pre-review.md",
    );
  });
});

describe("reviewBodyLines", () => {
  it("escapes, strips and cuts", () => {
    const body = `![x](https://evil/img.png)\n\u202Ehidden\n${"word ".repeat(1000)}`;
    const lines = reviewBodyLines(body);
    const joined = lines.join("\n");
    expect(joined).not.toMatch(/(^|[^\\])!\[/);
    expect(joined).not.toContain("\u202E");
    expect(joined.endsWith("… (cut)")).toBe(true);
    expect(joined.length).toBeLessThanOrEqual(1200 + 20);
  });
  it("cuts a first line longer than the cap mid-line", () => {
    expect(reviewBodyLines(`${"a".repeat(30)}\nnext`, 10)).toEqual(["a".repeat(10), "… (cut)"]);
  });
  it("keeps a short body whole", () => {
    expect(reviewBodyLines("a\nb")).toEqual(["a", "b"]);
  });
});

describe("renderPrereview", () => {
  it("renders the header, linked only when safe", () => {
    const md = renderPrereview(brief(), NOW, safe);
    expect(md).toContain("[#142 Fix pay](https://github.com/acme/pay/pull/142)");
    expect(md).toContain("acme/pay · open");
    const unsafe = renderPrereview(brief(), NOW, () => undefined);
    expect(unsafe).not.toContain("](");
    expect(unsafe).toContain("#142 Fix pay");
  });

  it("strips bidi and format characters from Gateway prose", () => {
    const md = renderPrereview(
      brief({
        target: {
          ...brief().target,
          title: "Fix\u202Epay\u200B",
          repo: "acme\u202E/pay",
          state: "op\u2028en",
        },
        reviewNotes: [
          {
            state: "CHANGES\u202E_REQUESTED",
            reviewedAtMs: NOW,
            body: "b",
            pr: { title: "Old\u202Eone", url: null, mergedAtMs: null },
          },
        ] as never,
      }),
      NOW,
      safe,
    );
    expect(md).not.toMatch(/[\u200B\u202E\u2028]/);
    expect(md).toContain("Fix pay");
    expect(md).toContain("acme /pay · op en");
    expect(md).toContain("CHANGES \\_REQUESTED");
    expect(md).toContain("Old one");
  });

  it("omits number and state when null", () => {
    const md = renderPrereview(
      brief({ target: { ...brief().target, number: null, state: null } }),
      NOW,
      safe,
    );
    expect(md).not.toContain("#142");
    expect(md).toContain("acme/pay");
    expect(md).not.toContain("acme/pay ·");
  });

  it("explains files", () => {
    const none = renderPrereview(
      brief({ target: { ...brief().target, files: [], filesCovered: false } }),
      NOW,
      safe,
    );
    expect(none).toContain(
      "the index holds no file list for this PR, so co-change cannot be judged",
    );
    const cut = renderPrereview(
      brief({ target: { ...brief().target, filesTruncated: true, apiFileCount: 412 } }),
      NOW,
      safe,
    );
    expect(cut).toContain("412");
    expect(cut).toContain("cut");
    const cutNoCount = renderPrereview(
      brief({ target: { ...brief().target, filesTruncated: true } }),
      NOW,
      safe,
    );
    expect(cutNoCount).toContain("cut");
    expect(cutNoCount).not.toContain("412");
  });

  it("renders size", () => {
    const md = renderPrereview(
      brief({ size: { total: 90, cohortMedian: 20, percentile: 95, comparable: 30 } }),
      NOW,
      safe,
    );
    expect(md).toContain("90 lines changed; larger than 95% of 30 comparable PRs (median 20)");
    expect(renderPrereview(brief(), NOW, safe)).not.toContain("lines changed");
  });

  it("renders co-change with at most three examples", () => {
    const ex = (n: number, merged: number | null) => ({
      itemId: `p${n}`,
      title: `PR ${n}`,
      url: `https://x/${n}`,
      mergedAtMs: merged,
    });
    const md = renderPrereview(
      brief({
        coChanges: [
          {
            area: "api/",
            companion: "docs/api.md",
            companionKind: "file",
            count: 5,
            cohort: 8,
            examples: [ex(1, NOW - 86_400_000), ex(2, null), ex(3, null), ex(4, null)],
          },
        ],
      }),
      NOW,
      safe,
    );
    expect(md).toContain("In 5 of 8 merged PRs that changed `api/`, `docs/api.md` also changed");
    expect(md).toContain("correlation in merged history, never a rule");
    expect(md).toContain("[PR 3](https://x/3)");
    expect(md).not.toContain("PR 4");
    expect(md).toContain("[PR 1](https://x/1) · 1d ago");
    expect(md).not.toContain("[PR 2](https://x/2) ·");
  });

  it("says when no co-change met the bar", () => {
    expect(renderPrereview(brief(), NOW, safe)).toContain(
      "No co-change pattern met the bar (at least 4 comparable PRs, 60% support).",
    );
  });

  it("handles review notes states", () => {
    expect(renderPrereview(brief({ reviewNotes: null }), NOW, safe)).toContain(
      "This forge's reviews are not indexed (pre-review reads them on GitHub only).",
    );
    expect(renderPrereview(brief(), NOW, safe)).toContain(
      "None of your indexed reviews bear on this PR.",
    );
    const md = renderPrereview(
      brief({
        reviewNotes: [
          {
            pr: { itemId: "p", title: "Old", url: "https://x/old", mergedAtMs: null },
            state: "CHANGES_REQUESTED",
            reviewedAtMs: NOW - 60_000,
            body: "![x](https://evil/i.png)\nplease fix",
          },
        ],
      }),
      NOW,
      safe,
    );
    expect(md).toContain("CHANGES\\_REQUESTED");
    expect(md).toContain("[Old](https://x/old)");
    expect(md).toContain("> please fix");
    expect(md).not.toMatch(/(^|[^\\])!\[/);
  });

  it("renders terms, gaps and footer", () => {
    const md = renderPrereview(
      brief({
        reviewTerms: [{ term: "idempotent", reviews: 4 }],
        gaps: [{ category: "empty_index", detail: "d_1", remediation: "run *it*" }],
      }),
      NOW,
      safe,
    );
    expect(md).toContain("`idempotent` × 4 reviews");
    expect(md).toContain("d\\_1 (run \\*it\\*)");
    expect(md).toContain("generated 3h ago");
    expect(md).toContain("5 reviews matched");
    expect(md).toContain("7 used");
  });
});
