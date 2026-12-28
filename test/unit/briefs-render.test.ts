import type { ConflictBrief, GhostBrief, HuddleBrief, WhyBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  gapNotes,
  gapsFooter,
  renderConflicts,
  renderGhost,
  renderHuddle,
  renderWhy,
} from "../../src/briefs/render.js";
import { BASE } from "./helpers/briefs-render-base.js";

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
    expect(out).toContain("[Fix retry loop](https://example.test/pr/412) — PR \\#412");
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
      "No teammate context found for `src/auth/session.ts`.",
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
    expect(out).toContain("**Robin Hale** — high confidence, contact \\#team-auth");
  });

  test("falls back to 'unattributed' when the expert is null", () => {
    const out = renderGhost(
      ghost([
        { peerId: "peer-2", expert: null, rank: "low", context: [], suggestedContact: "#general" },
      ]),
    );
    expect(out).toContain("**unattributed** — low confidence, contact \\#general");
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
      "- **Robin Hale** — high confidence, contact \\#team-auth — 2 related items\n",
    );
    expect(out).toContain(
      "- **Sam Okafor** — medium confidence, contact \\#team-auth — 1 related item",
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

  test("an empty answer claims only what was asked: no teammate's work mentions the file", () => {
    expect(renderConflicts(conflicts([]), NOW)).toContain(
      "No teammate shared a pull request, ticket or commit that mentions `src/auth/session.ts`.",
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
    expect(out).toContain("Teammates' work that mentions `src/auth/session.ts`:\n");
    expect(out).toContain("**Sam Okafor** — pull request in auth, 3h ago: Rework session refresh");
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
    expect(out).toContain("- **unattributed** — ticket in jira, 3h ago: Session drops");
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
