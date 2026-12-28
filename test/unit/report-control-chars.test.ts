import type { ReviewEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";

import { detailTitle, renderDetail } from "../../src/approvals/render.js";
import { renderToolCalls } from "../../src/audit/tool-calls.js";
import { renderCard } from "../../src/branch/card.js";
import { buildReplyPrompt, formatThread } from "../../src/branch/review-context.js";
import type { ReviewThread } from "../../src/branch/threads.js";
import { renderBriefing } from "../../src/briefing/render.js";
import { show } from "../../src/briefs/commands/send.js";
import { renderPeek } from "../../src/briefs/peek.js";
import { renderOwnership } from "../../src/briefs/render.js";
import { runOpsCommand } from "../../src/chat-participant/ops-commands.js";
import { renderCompare } from "../../src/compare/render.js";
import { renderExtension } from "../../src/extensions/render.js";
import { hitlDetailsText } from "../../src/hitl/hitl-details.js";
import { renderIacDrift } from "../../src/iac/render.js";
import { renderFindings } from "../../src/incidents/render-findings.js";
import { renderProposals } from "../../src/incidents/render-proposals.js";
import { renderRecord } from "../../src/incidents/render-record.js";
import {
  escapeInline,
  fenced,
  inlineCode,
  jsonText,
  oneLine,
  previewSafe,
  showControls,
  stripControls,
} from "../../src/markdown-text.js";
import { renderMemory } from "../../src/memory/render.js";
import { buildPrDescriptionPrompt } from "../../src/scm/pr-description.js";
import { buildReviewDocument } from "../../src/scm/review.js";
import { renderSearchPreview } from "../../src/search-preview.js";
import { renderTranscriptMarkdown } from "../../src/sessions/text.js";
import { fullPreviewMarkdown } from "../../src/share/create-text.js";
import { renderShare } from "../../src/share/render.js";
import { formatAuditDetail } from "../../src/sidebar/audit.js";
import { formatEgressDetail } from "../../src/sidebar/egress.js";
import { renderRows } from "../../src/sql/render.js";
import { info } from "./extensions-fixtures.js";
import { BODY, record } from "./share-fixtures.js";

// Text from another service must not be able to reorder or hide what a tab shows:
// a right-to-left override and a C1 control are fed in, and neither may come out.

const RLO = String.fromCodePoint(0x202e);
const C1 = String.fromCodePoint(0x85);
const dirty = (s: string): string => `${s}${RLO}${C1}`;
const BAD = new RegExp(`[${RLO}${C1}]`);

function expectClean(out: string | undefined, kept: string): void {
  expect(out).toContain(kept);
  expect(out).not.toMatch(BAD);
}

const NOW = Date.parse("2026-12-20T12:00:00Z");

const entry = (over: Partial<ReviewEntry> = {}): ReviewEntry => ({
  id: "c1",
  authorId: null,
  authorName: dirty("bob"),
  state: null,
  kind: "inline",
  body: dirty("please rename"),
  modifiedAt: 1,
  url: null,
  path: "src/a.ts",
  line: 3,
  inReplyTo: null,
  ...over,
});
const thread: ReviewThread = {
  key: "c1",
  root: entry(),
  replies: [entry({ id: "r1", body: dirty("done") })],
  path: "src/a.ts",
  line: 3,
  lastActivityAt: 1,
};

describe("the shared helpers", () => {
  it("strips control and format characters and keeps lines and indentation", () => {
    expect(stripControls(`a${RLO}b${C1}c\r\n\td\n    e\u2028f`)).toBe("a b c\n\td\n    e\nf");
  });

  it("fences the stripped text, longer than any run of backticks in it", () => {
    expect(fenced(dirty("a ``` b"), "json")).toBe("````json\na ``` b \n````");
  });

  it.each([
    ["a joined emoji", "\u{1F469}\u200D\u{1F4BB}"],
    ["a flag joined after a variation selector", "\u{1F3F3}\uFE0F\u200D\u{1F308}"],
    ["a Persian word", "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"],
    ["a Hindi word", "\u0915\u094D\u200D\u0937"],
    ["an Arabic number sign", "\u0600\u0661\u0662"],
  ])("%s stays as it is written", (_what, text) => {
    expect(stripControls(text)).toBe(text);
    expect(escapeInline(text)).toBe(text);
    expect(oneLine(text)).toBe(text);
    expect(previewSafe(text)).toBe(text);
    expect(inlineCode(text)).toBe(`\`${text}\``);
    expect(jsonText(text)).toBe(`"${text}"`);
  });

  it.each([
    ["a joiner in an ASCII word", "pay\u200Dpal", "pay pal"],
    ["a joiner beside an ASCII character", "\u0645\u200C/etc", "\u0645 /etc"],
    ["joiners in a row", "\u0645\u200C\u200C\u200C\u0645", "\u0645 \u0645"],
    ["a joiner alone", "\u200D", " "],
    ["a joiner at the end of a word", "\u0645\u200C", "\u0645 "],
    ["a joiner between spaces", "\u0645 \u200C \u0645", "\u0645   \u0645"],
    ["a joiner beside a character that goes", "\u0645\u200C\u202E\u0645", "\u0645 \u0645"],
    ["tag characters", "\u{1F3F4}\u{E0067}\u{E0062}x", "\u{1F3F4} x"],
    ["direction marks, which can swap two numbers", "\u200F2 \u2192 10\u200F", " 2 \u2192 10 "],
    ["a soft hyphen", "co\u00ADoperate", "co operate"],
  ])("%s: shown as a space", (_what, text, shown) => {
    expect(stripControls(text)).toBe(shown);
  });

  it("JSON keeps the exact value, with every such character as an escape", () => {
    const value = { a: dirty("x"), b: "tag\u{E0067}", c: "line\u2028end", d: "tab\tnew\n" };
    const out = jsonText(value);
    expect(out).toContain(String.raw`"x\u202e\u0085"`);
    expect(out).toContain(String.raw`"tag\udb40\udc67"`);
    expect(out).toContain(String.raw`"line\u2028end"`);
    expect(JSON.parse(out)).toEqual(value);
  });

  it("a question shows each such character as an escape, and keeps its lines", () => {
    expect(showControls(`${dirty("Send it?")}\r\n\tto: ops\u2028now\r`)).toBe(
      String.raw`Send it?\u202e\u0085${"\n\t"}to: ops\u2028now\u000d`,
    );
    expect(showControls("\u{1F469}\u200D\u{1F4BB} ok")).toBe("\u{1F469}\u200D\u{1F4BB} ok");
  });

  it("the inline escaper and the code span drop them", () => {
    expectClean(escapeInline(dirty("name")), "name");
    expectClean(inlineCode(dirty("name")), "name");
  });

  it("every rendered preview is stripped, and still cannot load an image", () => {
    const out = previewSafe(`${dirty("title")}\n\n![x](http://e/x.png)`);
    expectClean(out, "title");
    expect(out).toContain("!\u2060[x]");
  });
});

describe("the report tabs", () => {
  it("tool calls: parameters and the result", () => {
    const out = renderToolCalls({
      calls: [
        {
          id: 1,
          sessionId: "s",
          toolId: dirty("fs.read"),
          service: "filesystem",
          calledAt: NOW,
          durationMs: 1,
          status: "ok",
          params: { path: dirty("src/a.ts") },
          resultEnvelope: `${dirty("first")}\n  indented`,
        },
      ],
      scope: { kind: "recent" },
      readAt: NOW,
      capHit: false,
      partial: false,
      unmatchable: 0,
    });
    expectClean(out, "src/a.ts");
    expect(out).toContain("\n  indented\n");
  });

  it("an audit entry and an egress entry: escaped, and still the exact record", () => {
    const action = { title: dirty("Deploy pay") };
    const audit = formatAuditDetail({
      id: 1,
      actionType: dirty("github.comment"),
      hitlStatus: "approved",
      actionJson: JSON.stringify(action),
      timestamp: NOW,
    })?.content;
    expectClean(audit, "Deploy pay");
    expect(JSON.parse(audit ?? "")).toMatchObject({ action });

    const payloadSummary = dirty("title=Deploy");
    const egress = formatEgressDetail({
      id: 1,
      timestamp: NOW,
      destination: "github",
      method: "comment",
      payloadSummary,
    })?.content;
    expectClean(egress, "title=Deploy");
    expect(JSON.parse(egress ?? "")).toMatchObject({ payloadSummary });
  });

  it("IaC drift: the plan lines", () => {
    const out = renderIacDrift(
      {
        kind: "ok",
        findings: [
          {
            workdir: "/srv/infra",
            checkedAt: NOW,
            startedBy: "schedule",
            status: "drift",
            driftCount: 1,
            plannedChanges: 1,
            lines: [dirty("aws_s3_bucket.a"), "  ~ acl"],
          },
        ],
      },
      NOW,
    );
    expectClean(out, "aws_s3_bucket.a");
    expect(out).toContain("\n  ~ acl\n");
  });

  it("session transcript: the turns", () => {
    const out = renderTranscriptMarkdown(
      {
        title: dirty("t"),
        sessionId: "s1",
        turns: [{ role: "assistant", text: `${dirty("reply")}\n\tindented`, timestamp: NOW }],
        hasMore: false,
      },
      NOW,
    );
    expectClean(out, "reply");
    expect(out).toContain("\n\tindented\n");
  });

  it("approval detail", () => {
    const d = {
      id: `cap_${"0123456789abcdef".repeat(2)}`,
      state: "proposed" as const,
      actionType: "github.comment",
      wave: 2 as const,
      typedConfirm: false,
      label: dirty("Post a comment"),
      labelSource: "declared" as const,
      summary: dirty("Comment on PR #12"),
      createdAt: NOW,
      expiresAt: null,
      inputLines: [dirty("body")],
      note: dirty("note"),
    };
    expectClean(renderDetail(d, NOW), "body");
    expect(detailTitle(d)).not.toMatch(BAD);
  });

  it("the approval page of a consent request", () => {
    const out = hitlDetailsText({
      requestId: "r",
      prompt: dirty("Send it?"),
      details: { to: dirty("ops") },
    });
    expectClean(out, String.raw`Send it?\u202e\u0085`);
    expect(out).toContain(String.raw`"to": "ops\u202e\u0085"`);
  });

  it("agent comparison", () => {
    const out = renderCompare(
      dirty("why"),
      [{ agent: undefined, name: "Default agent" } as never],
      [{ agent: undefined, ok: true, value: { reply: dirty("because") }, ms: 1 }],
    );
    expectClean(out, "because");
  });

  it("morning briefing", () => {
    const out = renderBriefing(
      {
        id: "b",
        firedAt: NOW,
        firedBy: "schedule",
        status: "ok",
        headline: dirty("busy"),
        counts: null,
        toastOutcome: null,
        slotAt: null,
        errorMsg: null,
        markdown: dirty("# Today"),
      } as never,
      undefined,
      { now: NOW, laterRunLine: false },
    );
    expectClean(out, "# Today");
  });

  it("incident record", () => {
    const out = renderRecord(
      {
        summary: {
          id: "inc_0123456789abcdef",
          triggerItemId: dirty("pagerduty:Q1"),
          triggerService: "pagerduty",
          service: "pay",
          title: dirty("down"),
          severity: "sev1",
          status: "open",
          openedAtMs: NOW,
          version: 1,
          assembledAtMs: NOW,
          checkedAtMs: NOW,
        },
        record: null,
        markdown: dirty("# Rec"),
        versions: [],
        triggerStillIndexed: true,
        cascade: null,
      },
      NOW,
    );
    expectClean(out, "# Rec");
  });

  it("a brief tab, whatever its renderer left in", async () => {
    let shown = "";
    await show(
      {
        openReadonly: async (_title: string, content: string) => {
          shown = content;
        },
      } as never,
      "why",
      dirty("**a commit title**"),
    );
    expectClean(shown, "a commit title");
  });

  it("ownership: paths and handles", () => {
    const out = renderOwnership({
      gaps: [],
      query: { path: dirty("src/a.ts"), service: null, itemUrl: null },
      target: null,
      parentDirectory: null,
      service: null,
      coverage: { rootsCovered: 0, rootsTotal: 0, filesCovered: 0, servicesBound: 0 },
    } as never);
    expectClean(out, "src/a.ts");
  });

  it("the Why hover: author and commit subject", () => {
    const out = renderPeek(
      {
        author: dirty("Dana"),
        committedAt: null,
        commitSha: "abcdef0123",
        commitSubject: dirty("fix: it"),
        pr: null,
        ticket: null,
      } as never,
      NOW,
    );
    expectClean(out ?? "", "fix: it");
  });

  it("the review card and the conversation it opens", () => {
    const card = renderCard({
      thread,
      position: 1,
      count: 1,
      state: "open" as never,
      now: NOW,
      service: "github",
      drift: false,
      hasUrl: false,
      canFix: false,
    });
    expectClean(card.text.join("\n"), "please rename");
  });

  it("the review thread and PR title quoted into a prompt", () => {
    const out = buildReplyPrompt({
      prTitle: dirty("Add pay"),
      service: "github",
      thread: formatThread(thread),
      path: "src/a.ts",
      excerpt: undefined,
      codeWithheld: undefined,
      drift: false,
    });
    expectClean(out, "please rename");
  });

  it("the commit messages quoted into a PR description prompt", () => {
    const out = buildPrDescriptionPrompt({
      branch: "b",
      base: "main",
      diffBlock: "diff",
      commits: { messages: [dirty("feat: a")], unavailable: false },
      template: dirty("## What"),
    });
    expectClean(out, "feat: a");
  });

  it("the review of local changes", () => {
    const out = buildReviewDocument(
      {
        repoLabel: "r",
        reviewed: ["a.ts"],
        omittedTooLarge: [],
        skippedSecret: [],
        nonTextual: [],
        untracked: [],
      },
      `${dirty("Summary")}\n  - nested`,
    );
    expectClean(out, "Summary");
    expect(out).toContain("\n  - nested\n");
  });

  it("the whole share preview", () => {
    expectClean(fullPreviewMarkdown({ turns: [{ text: dirty("hello") }] }), "hello");
  });

  it("the search result preview", () => {
    const out = renderSearchPreview(
      { name: dirty("doc"), service: "drive", rawSnippet: dirty("text") } as never,
      NOW,
    );
    expectClean(out, "text");
  });

  it("an ops brief in chat", async () => {
    const md: string[] = [];
    await runOpsCommand(
      {
        briefs: {
          catchup: async () => ({
            gaps: [],
            sections: [
              {
                serviceId: "github",
                totalItemsInWindow: 1,
                items: [{ title: dirty("a PR"), relevanceReasons: ["yours"] }],
              },
            ],
          }),
        },
      } as never,
      { command: "incident", prompt: "" } as never,
      {
        markdown: (t) => md.push(t),
        progress: () => undefined,
        citation: () => undefined,
        button: () => undefined,
      },
      { warn: () => undefined },
    );
    expectClean(md.join("\n"), "a PR");
  });

  it("an extension's page", () => {
    const out = renderExtension(
      info(),
      dirty("Notion"),
      false,
      new Set(["main"]),
      NOW,
      () => undefined,
    );
    expectClean(out, "Notion");
  });

  it("a share: the turns and the tool calls", () => {
    const body = {
      ...BODY,
      turns: [{ role: "user", text: dirty("how do I deploy?"), timestamp: NOW }],
      toolCalls: [{ toolId: "t", service: "github", params: { q: dirty("deploy") }, status: "ok" }],
    };
    expectClean(renderShare(record({ bodyJson: JSON.stringify(body) }), NOW), "how do I deploy?");
  });

  it("what Nimbus remembers", () => {
    const out = renderMemory(
      {
        enabled: true,
        retentionDays: 90,
        pendingTurns: 0,
        total: 1,
        memories: [
          {
            id: "mem_0000000000000001",
            sessionId: dirty("s"),
            summary: dirty("talked about pay"),
            turnCount: 1,
            startedAt: NOW,
            endedAt: NOW,
            createdAt: NOW,
            embedded: true,
          },
        ],
      },
      NOW,
    );
    expectClean(out, "talked about pay");
  });

  it("an SQL result", () => {
    const out = renderRows(dirty("SELECT 1"), [{ [dirty("col")]: dirty("cell") }]);
    expectClean(out, "cell");
  });

  it("incident findings", () => {
    const out = renderFindings(
      {
        findings: [
          {
            id: "f1",
            kind: "radar",
            key: dirty("k1"),
            service: dirty("pay"),
            detail: { note: dirty("spike") },
            openedAtMs: NOW,
            lastSeenAtMs: NOW,
            clearedAtMs: null,
          },
        ],
      } as never,
      { kind: "all" },
      NOW,
    );
    expectClean(out, "spike");
  });

  it("incident proposals", () => {
    const out = renderProposals(
      "inc_0123456789abcdef",
      {
        kind: "read",
        result: {
          proposals: [
            {
              id: "prp_0123456789abcdef",
              kind: "rollback",
              toolId: "k8s.rollback",
              input: { deployment: dirty("pay-api") },
              evidence: {
                rule: "r",
                items: [],
                blast: { service: null, environment: null, dependents: [] },
                confidence: null,
                dryRun: "",
                target: dirty("deploy/pay"),
              },
              confidence: 0.8,
              reversibility: "reversible",
              irreversibleReason: null,
              status: "proposed",
              createdAtMs: NOW,
              expiresAtMs: NOW,
              actionId: null,
              undoStatus: null,
              undoable: true,
              dryRun: "predicted",
            },
          ],
          derived: [],
          unavailable: [],
        },
      } as never,
      NOW,
    );
    expectClean(out, "pay-api");
  });
});
