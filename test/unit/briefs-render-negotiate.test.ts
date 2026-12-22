import type { NegotiateBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { safeExternalUrl } from "../../src/branch/safety.js";
import { FLAG_NOTE } from "../../src/briefs/render.js";
import {
  OTHER_SUBJECT,
  renderNegotiate,
  UNRESOLVED_SELF,
} from "../../src/briefs/render-negotiate.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const NONE = { refs: [], total: 0 };

function brief(over: Record<string, unknown> = {}): NegotiateBrief {
  return {
    agentVersion: 1,
    generatedAt: NOW,
    latencyMs: 1,
    gaps: [],
    kind: "negotiate",
    query: { sinceMs: 90 * DAY },
    subject: { personId: "p_SECRET_ID", source: "git", displayName: "Dana", isOther: false },
    sources: {
      personalDocsConfigured: true,
      personalDocsRecognised: [],
      personalDocsUnrecognised: [],
      personalDocsConfigKey: "personal_docs",
    },
    unavailableEvidence: [],
    authoredPrs: {
      count: 5,
      merged: 4,
      mergedCoverage: { covered: 5, total: 5 },
      evidence: NONE,
      stats: { additions: 120, deletions: 30, changedFiles: 9 },
      statsCoverage: { covered: 5, total: 5 },
    },
    reviewedPrs: { count: 6, approved: 3, changesRequested: 2, otherOrUnknown: 1, evidence: NONE },
    incidents: {
      resolved: 7,
      assigned: 8,
      unattributable: 0,
      errorIssuesAssigned: 0,
      evidence: NONE,
    },
    tickets: {
      opened: 11,
      closedByAuthoredPr: 12,
      agentActions: { excluded: 0, unmatched: 0 },
      evidence: NONE,
    },
    ownership: {
      services: ["pay"],
      directories: ["src/pay"],
      lastPassAt: NOW - DAY,
      truncated: false,
      unmappedIdentitiesInIndex: 987,
    },
    decisions: { authored: 13, unattributable: 0, evidence: NONE },
    writing: {
      docs: 14,
      notes: 15,
      messages: 16,
      evidence: NONE,
      agentActions: { excluded: 0, unmatched: 0 },
    },
    ...over,
  } as NegotiateBrief;
}

const md = (b: NegotiateBrief) => renderNegotiate(b, NOW, safeExternalUrl)?.markdown ?? "";
const sub = (over: Record<string, unknown>) => ({
  personId: "p_SECRET_ID",
  source: "git",
  displayName: "Dana",
  isOther: false,
  ...over,
});

describe("renderNegotiate", () => {
  test("a 1,000-character service, directory or config name is clamped in its code span", () => {
    const long = "x".repeat(1_000);
    const out = md(
      brief({
        ownership: {
          services: [long],
          directories: [long, `/${long}`],
          lastPassAt: NOW - DAY,
          truncated: false,
        },
        sources: {
          personalDocsConfigured: false,
          personalDocsRecognised: [long],
          personalDocsUnrecognised: [long],
          personalDocsConfigKey: long,
        },
      }),
    );
    expect(out).toContain(`\`${"x".repeat(200)}…\``);
    expect(out).not.toContain("x".repeat(201));
    // The absolute-path test runs on the whole text, before the clamp.
    expect(out).toContain("(a repository root)");
  });

  test("a record about someone else yields nothing", () => {
    expect(OTHER_SUBJECT).toContain("someone other than you");
    expect(
      renderNegotiate(brief({ subject: sub({ isOther: true }) }), NOW, safeExternalUrl),
    ).toBeUndefined();
  });

  test("header, duration, evidence sentence, unavailable evidence", () => {
    const out = md(brief());
    expect(out.startsWith("Your contribution record, the last 90 days.")).toBe(true);
    expect(out).toContain("evidence for a conversation, not a measure of your work.");
    expect(out).not.toContain("Not in the index at all");
    expect(md(brief({ query: { sinceMs: 180 * DAY } }))).toContain("the last 180 days.");
    expect(md(brief({ unavailableEvidence: ["a", "b"] }))).toContain(
      "Not in the index at all: a, b.",
    );
  });

  test("an unresolved subject says so, drops the identity gap, logs it", () => {
    const gap = {
      category: "missing_user_identity",
      detail: "No user identity",
      remediation: "set [user] me_person_id",
    };
    const other = { category: "x", detail: "other gap" };
    const r = renderNegotiate(
      brief({
        subject: sub({ personId: null, source: "unresolved" }),
        gaps: [gap, other],
        authoredPrs: null,
        reviewedPrs: null,
        incidents: null,
        tickets: null,
        ownership: null,
        decisions: null,
        writing: null,
      }),
      NOW,
      safeExternalUrl,
    );
    const out = r?.markdown ?? "";
    expect(out).toContain(UNRESOLVED_SELF);
    expect(UNRESOLVED_SELF).toContain("git config user.email");
    expect(UNRESOLVED_SELF).toContain("GitHub login");
    // Only Gateway 12.14.0 and later read the key for this brief.
    expect(UNRESOLVED_SELF).toMatch(/me_person_id.*Gateway 12\.14\.0 or later/);
    expect(out).not.toContain("About:");
    expect(out).not.toContain("Identified by:");
    expect(out).not.toContain("Pull requests authored");
    expect(out).not.toContain("No user identity");
    expect(out).toContain("other gap");
    expect(r?.redacted).toEqual(["No user identity (set [user] me_person_id)"]);
  });

  test("the identity gap is kept when a person is known", () => {
    const gap = { category: "missing_user_identity", detail: "No user identity" };
    const r = renderNegotiate(brief({ gaps: [gap] }), NOW, safeExternalUrl);
    expect(r?.markdown).toContain("No user identity");
    expect(r?.redacted).toEqual([]);
  });

  test.each([
    ["authoredPrs", "Pull requests authored: "],
    ["reviewedPrs", "Pull requests reviewed: "],
    ["tickets", "Tickets: "],
    ["incidents", "Incidents: "],
    ["ownership", "Services: "],
    ["decisions", "Decisions: "],
    ["writing", "Writing: "],
  ])("a null %s lane is not a zero", (lane, marker) => {
    const out = md(brief({ [lane]: null }));
    expect(out).toContain("Could not be measured — the data gaps below say why.");
    expect(out).not.toContain(marker);
  });

  test("zeros render", () => {
    const zero = md(
      brief({
        decisions: { authored: 0, unattributable: 0, evidence: NONE },
      }),
    );
    expect(zero).toContain("authored 0");
  });

  test("authored pull requests, coverage and size", () => {
    const partial = md(
      brief({
        authoredPrs: {
          count: 5,
          merged: 3,
          mergedCoverage: { covered: 3, total: 5 },
          evidence: NONE,
          stats: { additions: 120, deletions: 30, changedFiles: 9 },
          statsCoverage: { covered: 2, total: 4 },
        },
      }),
    );
    expect(partial).toContain("(merge state known for 3 of 5)");
    expect(partial).toContain("+120 −30 across 9 files — a diffstat, not the diff");
    expect(partial).toContain("(size known for 2 of 4)");
    const full = md(brief());
    expect(full).not.toContain("merge state known");
    expect(full).not.toContain("(size known for");
    expect(
      md(
        brief({
          authoredPrs: {
            count: 1,
            merged: 1,
            mergedCoverage: { covered: 1, total: 1 },
            evidence: NONE,
            stats: null,
            statsCoverage: { covered: 0, total: 1 },
          },
        }),
      ),
    ).toContain("Size unknown.");
  });

  test("a missing count is unknown, not zero", () => {
    const out = md(brief({ reviewedPrs: { evidence: NONE } }));
    expect(out).toContain("approved unknown");
    expect(out).not.toContain("approved 0");
  });

  test("the other lanes' wording", () => {
    const out = md(
      brief({
        incidents: {
          resolved: 21,
          assigned: 22,
          unattributable: 23,
          errorIssuesAssigned: 24,
          evidence: NONE,
        },
        tickets: {
          opened: 31,
          closedByAuthoredPr: 32,
          agentActions: { excluded: 0, unmatched: 0 },
          evidence: NONE,
        },
        decisions: { authored: 41, unattributable: 42, evidence: NONE },
      }),
    );
    expect(out).toContain("approved 3");
    expect(out).toContain("changes requested 2");
    expect(out).toContain("other or unknown 1");
    expect(out).toContain("opened 31");
    expect(out).toContain("closed by a pull request you authored 32");
    expect(out).toContain("resolved 21");
    expect(out).toContain("assigned 22");
    expect(out).toContain(
      "23 incidents in the window carry no person, so they cannot be attributed to anyone",
    );
    expect(out).toContain("24 Sentry issues assigned (not counted as incident work)");
    expect(out).toContain("authored 41");
    expect(out).toContain("42 decisions in the window have no author");
    expect(out).toContain("docs 14");
    expect(out).toContain("notes 15");
    expect(out).toContain("messages 16");
  });

  test("agent actions", () => {
    const w = (excluded: number, unmatched: number) =>
      md(
        brief({
          writing: {
            docs: 1,
            notes: 1,
            messages: 1,
            evidence: NONE,
            agentActions: { excluded, unmatched },
          },
        }),
      );
    expect(w(0, 0)).not.toContain("agent");
    expect(w(2, 0)).toContain("2 excluded as made by an agent");
    expect(w(2, 0)).not.toContain("more may be");
    expect(w(0, 1)).toContain("1 more may be");
    expect(w(0, 1)).not.toContain("excluded");
    expect(w(2, 1)).toContain("2 excluded as made by an agent; 1 more may be");
  });

  test("ownership never pastes a local path", () => {
    const out = md(
      brief({
        ownership: {
          services: ["pay"],
          directories: ["/home/x/repo", "\\\\srv\\share", "C:\\repo", "src/pay"],
          lastPassAt: null,
          truncated: true,
          unmappedIdentitiesInIndex: 987,
        },
      }),
    );
    expect(out.match(/\(a repository root\)/g)?.length).toBe(3);
    expect(out).not.toContain("/home/x");
    expect(out).not.toContain("srv");
    expect(out).not.toContain("C:");
    expect(out).toContain("`src/pay`");
    expect(out).toContain("(the first 50)");
    expect(out).toContain("The ownership pass has never run.");
    expect(out).not.toContain("987");
    expect(md(brief())).toContain(
      `Ownership is as of the ownership pass ${formatTabTime(NOW, NOW - DAY)}.`,
    );
  });

  test("a path hidden behind a zero-width character or space is still a root", () => {
    const out = md(
      brief({
        ownership: {
          services: [],
          directories: ["\u200b/home/secret/repo", " /home/other/repo"],
          lastPassAt: null,
          truncated: false,
          unmappedIdentitiesInIndex: 0,
        },
      }),
    );
    expect(out.match(/\(a repository root\)/g)?.length).toBe(2);
    expect(out).not.toContain("secret");
    expect(out).not.toContain("/home/other");
  });

  test("unavailable evidence is clamped at 500", () => {
    const out = md(brief({ unavailableEvidence: ["x".repeat(600)] }));
    expect(out).toContain(`${"x".repeat(500)}…`);
    expect(out).not.toContain("x".repeat(501));
  });

  test("evidence refs, links and the remainder", () => {
    const out = md(
      brief({
        decisions: {
          authored: 7,
          unattributable: 0,
          evidence: {
            refs: [
              { title: "Safe one", url: "https://example.com/a" },
              { title: "Unsafe one", url: "javascript:alert(1)" },
              { title: "No link", url: null },
              { title: "four", url: null },
              { title: "five", url: null },
            ],
            total: 7,
          },
        },
      }),
    );
    expect(out).toContain("- [Safe one](https://example.com/a)");
    expect(out).toContain("- Unsafe one");
    expect(out).not.toContain("javascript:");
    expect(out).toContain("and 2 more");
  });

  test("sources", () => {
    const off = md(
      brief({
        sources: {
          personalDocsConfigured: false,
          personalDocsRecognised: [],
          personalDocsUnrecognised: [],
          personalDocsConfigKey: "docs_key",
        },
      }),
    );
    expect(off).toContain("No personal documents are configured (`docs_key` in nimbus.toml).");
    const on = md(
      brief({
        sources: {
          personalDocsConfigured: true,
          personalDocsRecognised: ["gdocs"],
          personalDocsUnrecognised: ["nope"],
          personalDocsConfigKey: "docs_key",
        },
      }),
    );
    expect(on).toContain("`gdocs`");
    expect(on).toContain("Configured but matched nothing: `nope`");
  });

  test("a blank or e-mail-shaped name reads you; the address and id never render", () => {
    for (const displayName of [" ", "dana@acme.com"]) {
      const out = md(brief({ subject: sub({ displayName }) }));
      expect(out).toContain("About: you");
      expect(out).not.toContain("dana@acme.com");
      expect(out).not.toContain("p_SECRET_ID");
    }
    expect(md(brief())).toContain("About: Dana");
  });

  test("a long gap is clamped at 500 and format characters are stripped", () => {
    const out = md(
      brief({
        gaps: [
          { category: "x", detail: "z".repeat(600) },
          { category: "x", detail: "a\u202Eb", remediation: "c\u202Ed" },
        ],
      }),
    );
    expect(out).not.toContain("z".repeat(501));
    expect(out).toContain(`${"z".repeat(500)}…`);
    expect(out).not.toContain("\u202E");
    expect(out).toContain("a b (c d)");
  });

  test("a flag-advising gap becomes the note and is returned", () => {
    const r = renderNegotiate(
      brief({ gaps: [{ category: "x", detail: "Pass --person to see more" }] }),
      NOW,
      safeExternalUrl,
    );
    expect(r?.markdown).toContain(FLAG_NOTE);
    expect(r?.markdown).not.toContain("--person");
    expect(r?.redacted).toEqual(["Pass --person to see more"]);
  });

  test("odd shapes degrade rather than throw", () => {
    const odd = brief({
      query: "x",
      sources: 3,
      unavailableEvidence: "nope",
      authoredPrs: { count: "5", evidence: { refs: "x", total: "y" }, stats: 4 },
      reviewedPrs: [],
      ownership: { services: "a", directories: [1, null], lastPassAt: "x" },
      gaps: [null, { detail: 1 }, { detail: "ok", remediation: 4 }],
    });
    expect(() => renderNegotiate(odd, NOW, safeExternalUrl)).not.toThrow();
    expect(() =>
      renderNegotiate(null as unknown as NegotiateBrief, NOW, safeExternalUrl),
    ).not.toThrow();
  });
});
