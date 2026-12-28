import type { ApprovalProposal, ApprovalsGetResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  approveCommand,
  declineCommand,
  detailTitle,
  pickItems,
  renderDetail,
} from "../../src/approvals/render.js";

const NOW = 1_800_000_000_000;
const ID = `cap_${"0123456789abcdef".repeat(2)}`;
const detail = (extra: Partial<ApprovalsGetResult> = {}): ApprovalsGetResult => ({
  id: ID,
  state: "proposed",
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label: "Post a comment",
  labelSource: "declared",
  summary: "Comment on PR #12",
  createdAt: NOW - 60_000,
  expiresAt: NOW + 3_600_000,
  inputLines: ['{"body":"hi"}'],
  note: "the typed preview and the target's current state appear when you approve",
  ...extra,
});
const proposal = (extra: Partial<ApprovalProposal> = {}): ApprovalProposal => ({
  id: ID,
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label: "Post a comment",
  labelSource: "declared",
  summary: "Comment on PR #12",
  createdAt: NOW - 60_000,
  expiresAt: NOW + 3_600_000,
  ...extra,
});
const section = (md: string, heading: string): string => {
  const start = md.indexOf(`## ${heading}`);
  const rest = md.slice(start + 1);
  const end = rest.indexOf("\n## ");
  return end < 0 ? rest : rest.slice(0, end);
};

describe("approvals render", () => {
  it("command text only for a well-formed id", () => {
    expect(approveCommand(ID)).toBe(`nimbus approvals ${ID}`);
    expect(declineCommand(ID)).toBe(`nimbus approvals ${ID} --decline`);
    for (const bad of ["cap_ABC", `${ID}; rm -rf ~`, `cap_${"A".repeat(32)}`, "x", ""]) {
      expect(approveCommand(bad)).toBeUndefined();
      expect(declineCommand(bad)).toBeUndefined();
    }
  });

  it("the detail shows both commands in a fence", () => {
    const md = renderDetail(detail(), NOW);
    const s = section(md, "To approve or decline, at a terminal");
    expect(s).toContain(`nimbus approvals ${ID}\n`);
    expect(s).toContain(`nimbus approvals ${ID} --decline`);
    expect(s).toContain("```");
  });

  it("a malformed id shows no command", () => {
    const md = renderDetail(detail({ id: "cap_x; rm" }), NOW);
    expect(md).not.toContain("nimbus approvals cap_x");
    expect(md).toContain(
      "The command is not shown: this proposal's id is not in the form the Gateway uses.",
    );
  });

  it("fences input lines that contain backticks", () => {
    const md = renderDetail(detail({ inputLines: ["before", "```", "after"] }), NOW);
    const s = section(md, "What the agent sent");
    expect(s).toContain("````\nbefore\n```\nafter\n````");
  });

  it("escapes the summary and the note", () => {
    const md = renderDetail(detail({ summary: "[x](command:foo)", note: "<img src=x> *n*" }), NOW);
    expect(md).toContain("\\[x\\](command:foo)");
    expect(md).not.toMatch(/(^|[^\\])\[x\]\(command:foo\)/);
    expect(md).toContain("\\<\u2060img src=x\\> \\*n\\*");
  });

  it("the detail names the label's source", () => {
    expect(renderDetail(detail(), NOW)).toContain("from the agent");
    expect(renderDetail(detail({ labelSource: "kit" }), NOW)).toContain("from the agent kit");
    expect(renderDetail(detail({ label: null }), NOW)).toContain("no label");
  });

  it("a blank label falls back to the action type", () => {
    const md = renderDetail(detail({ label: "  " }), NOW);
    expect(md.split("\n")[0]).toBe("# github.comment");
  });

  it("action type and state stay on one line", () => {
    const md = renderDetail(detail({ actionType: "x\n- y", state: "proposed\n# z" }), NOW);
    const lines = md.split("\n");
    expect(lines.some((l) => l.startsWith("- y"))).toBe(false);
    expect(lines.some((l) => l.startsWith("# z"))).toBe(false);
  });

  it("no backslash before a codicon in the heading", () => {
    expect(renderDetail(detail({ label: "$(zap)" }), NOW).split("\n")[0]).toBe("# $(zap)");
  });

  it("says when approving asks for a typed confirmation, and no expiry", () => {
    const md = renderDetail(detail({ typedConfirm: true, expiresAt: null }), NOW);
    expect(md).toContain("Approving asks you to type a confirmation.");
    expect(md).toContain("no expiry");
  });

  it("says it is a snapshot", () => {
    expect(renderDetail(detail(), NOW)).toContain("a snapshot; the queue may have moved since.");
  });

  it("detail title is safe", () => {
    const t = detailTitle(detail({ label: "a/b?c" }));
    expect(t).not.toMatch(/[/?]/);
    expect(t.startsWith("Approval — ")).toBe(true);
    expect(t.endsWith(".md")).toBe(true);
    expect(detailTitle(detail({ label: "///" }))).toBe("Approval — proposal.md");
    // Nothing to see in the label: the action names the page.
    expect(detailTitle(detail({ label: "\u200D" }))).toBe("Approval — github.comment.md");
  });

  it("pick rows say where the label came from", () => {
    const [declared] = pickItems([proposal()], NOW);
    expect(declared?.label).toBe("Post a comment");
    expect(declared?.id).toBe(ID);
    expect(declared?.description).toMatch(/^github\.comment · expires .+ · label from the agent$/);
    const [kit] = pickItems([proposal({ labelSource: "kit" })], NOW);
    expect(kit?.description).toMatch(/ · label from the agent kit$/);
    const [other] = pickItems([proposal({ labelSource: "other" })], NOW);
    expect(other?.description).not.toContain("label from");
  });

  it("pick rows keep agent text on one line with codicons escaped", () => {
    const [row] = pickItems(
      [proposal({ actionType: "$(zap)\nx", summary: "$(bug) s\nt", label: "$(a)" })],
      NOW,
    );
    expect(row?.label).toBe("\\$(a)");
    expect(row?.description).toMatch(/^\\\$\(zap\) x · /);
    expect(row?.detail).toBe("\\$(bug) s t");
  });
});
