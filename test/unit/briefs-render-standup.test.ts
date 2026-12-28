import type { StandupBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { safeExternalUrl } from "../../src/branch/safety.js";
import { FLAG_NOTE } from "../../src/briefs/render.js";
import { renderStandup } from "../../src/briefs/render-standup.js";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;

type Row = StandupBrief["prsActive"][number];
const r = (title: string, over: Partial<Row> = {}): Row => ({
  id: `id-${title}`,
  service: "github",
  title,
  url: null,
  atMs: NOW - 3_600_000,
  timeBasis: "event_field",
  ...over,
});

function brief(over: Partial<StandupBrief> = {}): StandupBrief {
  return {
    agentVersion: 1,
    generatedAt: NOW,
    latencyMs: 1,
    gaps: [],
    kind: "standup",
    query: { sinceMs: NOW - DAY, nowMs: NOW },
    identity: {
      personId: "p_SECRET_ID",
      source: "git",
      displayName: "Dana",
      personRowExists: true,
    },
    prsActive: [],
    prsMerged: [],
    reviews: [],
    ticketsOpened: [],
    incidents: [],
    messages: [],
    counts: { prsActive: 0, prsMerged: 0, reviews: 0, ticketsOpened: 0, incidents: 0, messages: 0 },
    threadCount: 0,
    approximateCount: 0,
    nonGithubMergedPrs: 0,
    truncatedCount: 0,
    ...over,
  } as StandupBrief;
}

const md = (b: StandupBrief) => renderStandup(b, NOW, safeExternalUrl).markdown;

describe("renderStandup", () => {
  test("window header uses absolute instants", () => {
    const out = md(brief());
    expect(out).toContain("Since ");
    expect(out).toContain(new Date(NOW - DAY).toISOString());
    expect(out).toContain(new Date(NOW).toISOString());
    expect(out).not.toContain("1970");
  });

  test("source sentences", () => {
    expect(md(brief({ identity: { ...brief().identity, source: "override" } }))).toContain(
      "comes from `me_person_id` under `[user]`",
    );
    expect(md(brief())).toContain("Matched from `git config user.email` on the Gateway's machine.");
    expect(md(brief({ identity: { ...brief().identity, source: "os" } }))).toContain("a guess");
    expect(md(brief({ identity: { ...brief().identity, source: "weird" as "git" } }))).toContain(
      "Identified by: `weird`.",
    );
  });

  test("an e-mail-shaped name never renders; personId never renders", () => {
    const out = md(brief({ identity: { ...brief().identity, displayName: "dana@acme.com" } }));
    expect(out).toContain("About: you");
    expect(out).not.toContain("dana@acme.com");
    expect(out).not.toContain("p_SECRET_ID");
    expect(md(brief())).toContain("About: Dana");
  });

  test("personRowExists false adds the sentence", () => {
    expect(md(brief({ identity: { ...brief().identity, personRowExists: false } }))).toContain(
      "No person record carries this id",
    );
    expect(md(brief())).not.toContain("No person record");
  });

  test("sections in order", () => {
    const out = md(brief());
    const heads = [
      "Pull requests in progress",
      "Merged",
      "Reviews",
      "Tickets opened",
      "Incidents",
      "Messages",
    ].map((h) => out.indexOf(`## ${h}`));
    expect(heads.every((i) => i >= 0)).toBe(true);
    expect([...heads].sort((a, b) => a - b)).toEqual(heads);
  });

  test("row shape, safe link only, last_touch note", () => {
    const out = md(
      brief({
        prsActive: [
          r("Fix *it*", { url: "https://example.com/pr/1" }),
          r("Bad", { url: "javascript:alert(1)", timeBasis: "last_touch" }),
        ],
        counts: { ...brief().counts, prsActive: 2 },
      }),
    );
    expect(out).toContain("· `github` · [Fix \\*it\\*](https://example.com/pr/1)");
    expect(out).toContain("· `github` · Bad (when the index last touched it)");
    expect(out).not.toContain("javascript:");
  });

  test("counts against listed", () => {
    const out = md(
      brief({
        prsActive: [r("a"), r("b")],
        prsMerged: [],
        reviews: [],
        messages: [r("m")],
        counts: {
          prsActive: 5,
          prsMerged: 3,
          reviews: 0,
          ticketsOpened: 0,
          incidents: 0,
          messages: 4,
        },
        threadCount: 2,
      }),
    );
    expect(out).toContain("Showing 2 of 5.");
    expect(out).toContain("3 in the window, none listed.");
    expect(out).toContain("None in this window.");
    expect(out).toContain("Showing 1 of 4, across 2 threads.");
  });

  test("groups reviewed pull requests and counts pull requests with a newer gateway", () => {
    const out = md({
      ...brief({ reviews: [r("Obsolete duplicate"), r("Obsolete duplicate")] }),
      reviewedPrs: [
        { title: "Add a retry", url: "https://example.com/pr/12", atMs: NOW, reviews: 4 },
        { title: "Update docs", url: null, atMs: NOW, reviews: 1 },
      ],
      counts: { ...brief().counts, reviews: 9, reviewedPrs: 3 },
    } as StandupBrief);
    expect(out.match(/Add a retry/g)).toHaveLength(1);
    expect(out).toContain("[Add a retry](https://example.com/pr/12) · 4 reviews");
    expect(out).toContain("Update docs · 1 review");
    expect(out).toContain("Showing 2 of 3.");
    expect(out).not.toContain("Obsolete duplicate");
  });

  test("keeps individual reviews for an older gateway", () => {
    const out = md(
      brief({
        reviews: [r("First review"), r("Second review")],
        counts: { ...brief().counts, reviews: 4 },
      }),
    );
    expect(out).toContain("First review");
    expect(out).toContain("Second review");
    expect(out).toContain("Showing 2 of 4.");
  });

  test("describes github identity and names a counted second account only when safe", () => {
    const forAccount = (displayName: unknown) =>
      md({
        ...brief(),
        identity: {
          ...brief().identity,
          source: "github",
          githubAccount: { counted: true, displayName, personId: "p_OTHER_SECRET" },
        },
      } as unknown as StandupBrief);
    expect(forAccount("Dana")).toContain(
      "Matched from the account signed in to the GitHub connector.",
    );
    expect(forAccount("Dana")).toContain("Also counted: Dana, your GitHub account.");
    for (const name of ["test@example.com", null, 42]) {
      const out = forAccount(name);
      expect(out).toContain("Also counted: your GitHub account.");
      expect(out).not.toContain("test@example.com");
      expect(out).not.toContain("p_OTHER_SECRET");
    }
  });

  test("notes only when non-zero", () => {
    const quiet = md(brief());
    expect(quiet).not.toContain("last touched them");
    expect(quiet).not.toContain("records no merge time");
    expect(quiet).not.toContain("cut for length");
    const out = md(brief({ approximateCount: 2, nonGithubMergedPrs: 3, truncatedCount: 4 }));
    expect(out).toContain(
      "2 entries are dated by when the index last touched them, so some may belong outside this window.",
    );
    expect(out).toContain(
      "3 pull requests merged on a forge that records no merge time are not counted here.",
    );
    expect(out).toContain("4 more entries were cut for length.");
  });

  test("gaps go through the flag rule", () => {
    const res = renderStandup(
      brief({
        gaps: [
          { category: "missing_user_identity", detail: "Unknown", remediation: "pass --person x" },
        ],
      }),
      NOW,
      safeExternalUrl,
    );
    expect(res.markdown).toContain(FLAG_NOTE);
    expect(res.markdown).not.toContain("--person");
    expect(res.redacted).toEqual(["Unknown (pass --person x)"]);
  });
  test("no title heading, tab starts with the window sentence", () => {
    expect(md(brief()).startsWith("Since ")).toBe(true);
    expect(md(brief())).not.toMatch(/^# /m);
  });

  test("a null displayName reads About: you", () => {
    expect(md(brief({ identity: { ...brief().identity, displayName: null } }))).toContain(
      "About: you",
    );
  });

  test("a missing count with no rows is unknown, not zero", () => {
    const out = md({ ...brief(), counts: {} } as unknown as StandupBrief);
    expect(out).not.toContain("None in this window.");
    expect(out).toContain("Count unknown.");
  });

  test("a missing count with rows listed says the total is unknown", () => {
    const out = md({
      ...brief(),
      prsActive: [r("a"), r("b")],
      messages: [r("m")],
      counts: {},
      threadCount: 2,
    } as unknown as StandupBrief);
    expect(out).toContain("Total unknown; showing 2.");
    expect(out).toContain("Total unknown; showing 1, across 2 threads.");
    expect(out).not.toContain("2 in the window");
    expect(out).not.toContain("1 in the window");
  });

  test("a 1,000-character service is clamped in its code span", () => {
    const long = "x".repeat(1_000);
    const out = md(brief({ prsActive: [r("a", { service: long })] }));
    expect(out).toContain(`\`${"x".repeat(200)}…\``);
    expect(out).not.toContain("x".repeat(201));
  });

  test("a 1,000-character identity source is clamped in its code span", () => {
    const long = "x".repeat(1_000);
    const out = md(brief({ identity: { ...brief().identity, source: long as "git" } }));
    expect(out).toContain(`Identified by: \`${"x".repeat(200)}…\`.`);
    expect(out).not.toContain("x".repeat(201));
  });

  test("a long gap is clamped at 500 and format characters are stripped", () => {
    const out = md(
      brief({
        gaps: [
          { category: "empty_index", detail: "z".repeat(600) },
          { category: "empty_index", detail: "a\u202Eb", remediation: "c\u202Ed" },
        ],
      }),
    );
    expect(out).not.toContain("z".repeat(501));
    expect(out).toContain(`${"z".repeat(500)}…`);
    expect(out).not.toContain("\u202E");
    expect(out).toContain("a b (c d)");
  });

  test("a fully listed non-messages section has no status line", () => {
    const out = md(
      brief({ prsActive: [r("a"), r("b")], counts: { ...brief().counts, prsActive: 2 } }),
    );
    expect(out).not.toContain("Showing");
    expect(out).not.toContain("2 in the window");
  });

  test("three flag gaps show FLAG_NOTE once; redacted entries are clamped", () => {
    const long = `${"x".repeat(600)} --team`;
    const res = renderStandup(
      brief({
        gaps: [
          { category: "empty_index", detail: "a --person" },
          { category: "empty_index", detail: "b", remediation: "--team t" },
          { category: "empty_index", detail: long },
        ],
      }),
      NOW,
      safeExternalUrl,
    );
    expect(res.markdown.split(FLAG_NOTE).length - 1).toBe(1);
    expect(res.redacted).toHaveLength(3);
    expect(res.redacted[2]?.length).toBeLessThanOrEqual(501);
  });

  test("a non-string remediation is dropped, not thrown on", () => {
    const g = [
      { category: "empty_index", detail: "kept", remediation: 5 },
      { category: "empty_index", detail: "fine" },
    ];
    const res = renderStandup(
      brief({ gaps: g } as unknown as Partial<StandupBrief>),
      NOW,
      safeExternalUrl,
    );
    expect(res.markdown).toContain("fine");
    expect(res.markdown).not.toContain("kept");
  });

  test("odd shapes degrade rather than throw", () => {
    const odd = {
      ...brief(),
      prsActive: "x",
      counts: null,
      identity: null,
      gaps: 5,
    } as unknown as StandupBrief;
    expect(() => renderStandup(odd, NOW, safeExternalUrl)).not.toThrow();
  });
});
