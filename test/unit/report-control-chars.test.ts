import { describe, expect, it } from "vitest";

import { detailTitle, renderDetail } from "../../src/approvals/render.js";
import { renderToolCalls } from "../../src/audit/tool-calls.js";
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
import { renderMemory } from "../../src/memory/render.js";
import { renderSearchPreview } from "../../src/search-preview.js";
import { renderTranscriptMarkdown } from "../../src/sessions/text.js";
import { fullPreviewMarkdown } from "../../src/share/create-text.js";
import { renderShare } from "../../src/share/render.js";
import { formatAuditDetail } from "../../src/sidebar/audit.js";
import { formatEgressDetail } from "../../src/sidebar/egress.js";
import { renderRows } from "../../src/sql/render.js";
import { BAD, dirty, expectClean, NOW } from "./control-chars-fixtures.js";
import { info } from "./extensions-fixtures.js";
import { BODY, record } from "./share-fixtures.js";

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
