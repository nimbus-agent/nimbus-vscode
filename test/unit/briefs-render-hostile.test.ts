// The six older brief tabs quote text from other services: it must add no link,
// image or HTML, and must not break out of a code span.

import type {
  ConflictBrief,
  GhostBrief,
  HuddleBrief,
  JanitorBrief,
  PreflightBrief,
  WhyBrief,
} from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import {
  renderConflicts,
  renderGhost,
  renderHuddle,
  renderJanitor,
  renderPreflight,
  renderWhy,
} from "../../src/briefs/render.js";
import { BASE } from "./helpers/briefs-render-base.js";

/** A hostile value, marked with the field it stands in. */
const h = (field: string): string => `${field}\`[x](y)\n\n![i](z)`;
/** `h(field)` as prose. */
const esc = (field: string): string => `${field}\\\`\\[x\\](y) \\!\\[i\\](z)`;
/** `h(field)` as a code span, fenced past the backtick inside. */
const code = (field: string): string => `\`\`${field}\`[x](y) ![i](z)\`\``;

describe("hostile values in the older brief tabs", () => {
  test("why", () => {
    const finding = { lane: "ticket", occurredAt: null, entityId: null };
    const out = renderWhy({
      ...BASE,
      kind: "why",
      query: { ref: h("ref"), line: 3 },
      subject: { repoRoot: "/r", filePath: "a.ts", lineNo: 3, symbol: h("sym") },
      findings: [
        { ...finding, title: h("title"), detail: h("detail"), url: null },
        { ...finding, title: h("cmd"), detail: "", url: "command:nimbus.evil" },
        {
          ...finding,
          title: h("web"),
          detail: "",
          url: "https://example.test/a)[x](https://evil.test)",
        },
      ],
    } as unknown as WhyBrief);
    expect(out).toBe(
      `Why \`\`ref\`[x](y) ![i](z):3\`\` (${code("sym")}):\n\n### Ticket\n` +
        `- **${esc("title")}** — ${esc("detail")}\n` +
        `- **${esc("cmd")}**\n` +
        `- [${esc("web")}](https://example.test/a%29[x]%28https://evil.test%29)`,
    );
  });

  test("ghost", () => {
    const brief = (findings: unknown[]) =>
      renderGhost({
        ...BASE,
        kind: "ghost",
        query: { file: h("file") },
        startEntityId: null,
        findings,
      } as unknown as GhostBrief);
    expect(brief([])).toBe(
      `No knowledge-holder signals found for ${code("file")} in the local index.`,
    );
    const finding = {
      peerId: "p",
      expert: h("expert"),
      rank: h("rank"),
      context: [],
      suggestedContact: h("contact"),
    };
    expect(brief([finding])).toBe(
      `Who knew ${code("file")}:\n` +
        `- **${esc("expert")}** — ${esc("rank")} confidence, contact ${esc("contact")}`,
    );
  });

  test("conflicts", () => {
    const out = renderConflicts(
      {
        ...BASE,
        kind: "conflict",
        query: { file: h("file") },
        startEntityId: null,
        collisions: [
          {
            peerId: "p",
            who: h("who"),
            service: h("service"),
            collisionType: h("open_pr_"),
            title: h("title"),
            snippet: "",
            modifiedAt: 0,
          },
        ],
      } as unknown as ConflictBrief,
      0,
    );
    expect(out).toContain(`Also touching ${code("file")}:\n`);
    expect(out).toContain(`- **${esc("who")}** — ${esc("open pr ")} in ${esc("service")}, `);
    expect(out.endsWith(`: ${esc("title")}`)).toBe(true);
  });

  test("huddle", () => {
    const out = renderHuddle(
      {
        ...BASE,
        kind: "huddle",
        query: { sinceMs: 1 },
        contributions: [
          {
            peerId: "p",
            who: h("who"),
            prs: [{ title: h("title"), snippet: "", service: h("service"), modifiedAt: 0 }],
            tickets: [],
            incidents: [],
          },
        ],
      } as unknown as HuddleBrief,
      0,
    );
    expect(out).toContain(`- **${esc("who")}** — 1 PR\n`);
    expect(out).toContain(`\n  - ${esc("title")} (${esc("service")}, `);
    expect(out).not.toMatch(/(?<!\\)\]\(/);
  });

  test("janitor", () => {
    const brief = (idle: boolean) =>
      renderJanitor({
        ...BASE,
        kind: "janitor",
        query: { resourceRef: h("res"), idleDays: 2 },
        idle,
        peersTouched: [{ peerId: "p", who: h("who"), lastSeenDaysAgo: 1 }],
        peersClear: 0,
        cleanupAction: "rm a\n\n![i](https://evil.test/p)",
        proposalSuppressed: false,
      } as unknown as JanitorBrief);
    expect(brief(true)).toContain(`${code("res")} looks idle after 2 days`);
    const out = brief(false);
    expect(out).toContain(`${code("res")} is still active`);
    expect(out).toContain(`- **${esc("who")}** — last seen 1 day ago`);
    expect(out).toContain("Suggested cleanup: `rm a ![i](https://evil.test/p)`\n");
  });

  test("preflight", () => {
    const out = renderPreflight({
      ...BASE,
      kind: "preflight",
      query: { ref: h("ref"), namespace: h("ns") },
      anyFailed: false,
      anyIncomplete: false,
      downstreams: [
        { peerId: "p", who: h("who"), status: "pass", summary: h("summary") },
        { peerId: h("peer"), who: null, status: "fail", summary: "ok" },
      ],
    } as unknown as PreflightBrief);
    expect(out).toBe(
      `No failures reported for ${code("ref")} in ${code("ns")}.\n` +
        `- **${esc("who")}** — pass: ${esc("summary")}\n` +
        `- **${esc("peer")}** — FAIL: ok`,
    );
  });
});
