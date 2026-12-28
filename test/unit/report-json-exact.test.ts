import { describe, expect, it } from "vitest";

import { renderToolCalls } from "../../src/audit/tool-calls.js";
import { renderExtension } from "../../src/extensions/render.js";
import { renderFindings } from "../../src/incidents/render-findings.js";
import { renderProposals } from "../../src/incidents/render-proposals.js";
import { fullPreviewMarkdown } from "../../src/share/create-text.js";
import { renderShare } from "../../src/share/render.js";
import { info, NOW, version } from "./extensions-fixtures.js";
import { BODY, record } from "./share-fixtures.js";

// JSON in a report is a record of what was sent or stored. A character that hides or reorders text
// is written out as an escape, and the block still reads back as the exact value.

const VALUE = { note: "pay\u202Elap\u2028now\u200B", tab: "a\tb\nc" };
const HIDDEN = /[\u202E\u2028\u200B]/;

/** The JSON code blocks of a report, read back. */
function jsonBlocks(markdown: string): unknown[] {
  const blocks = markdown.matchAll(/^(`{3,})json\n([\s\S]*?)\n\1$/gm);
  return [...blocks].map((m) => JSON.parse(m[2] ?? ""));
}

const toolCall = { id: 1, sessionId: "s", toolId: "t", service: "github", calledAt: NOW };

const REPORTS: [string, () => string][] = [
  [
    "the parameters of a recorded tool call",
    () =>
      renderToolCalls({
        calls: [{ ...toolCall, durationMs: 1, status: "ok", params: VALUE, resultEnvelope: "" }],
        scope: { kind: "recent" },
        readAt: NOW,
        capHit: false,
        partial: false,
        unmatchable: 0,
      }),
  ],
  [
    "what an extension may do",
    () =>
      renderExtension(
        info({ versions: [version({ permissions: VALUE })] }),
        "Notion",
        false,
        new Set(["main"]),
        NOW,
        () => undefined,
      ),
  ],
  [
    "the detail of an incident finding",
    () =>
      renderFindings(
        {
          findings: [
            {
              id: "f1",
              kind: "radar",
              key: "k1",
              service: "pay",
              detail: VALUE,
              openedAtMs: NOW,
              lastSeenAtMs: NOW,
              clearedAtMs: null,
            },
          ],
        } as never,
        { kind: "all" },
        NOW,
      ),
  ],
  [
    "the input of a proposed fix",
    () =>
      renderProposals(
        "inc_0123456789abcdef",
        {
          kind: "read",
          result: {
            proposals: [],
            derived: [
              { kind: "rollback", toolId: "t", input: VALUE, evidence: null, confidence: null },
            ],
            unavailable: [],
          },
        } as never,
        NOW,
      ),
  ],
  [
    "a tool call in a share",
    () => {
      const toolCalls = [{ toolId: "t", service: "github", params: VALUE, status: "ok" }];
      return renderShare(record({ bodyJson: JSON.stringify({ ...BODY, toolCalls }) }), NOW);
    },
  ],
  ["the whole preview of a new share", () => fullPreviewMarkdown(VALUE)],
];

describe("JSON in a report", () => {
  it.each(REPORTS)("%s: nothing hides, and the value is exact", (_what, render) => {
    const out = render();
    expect(out).toContain(String.raw`"pay\u202elap\u2028now\u200b"`);
    expect(out).not.toMatch(HIDDEN);
    expect(jsonBlocks(out)).toContainEqual(VALUE);
  });
});
