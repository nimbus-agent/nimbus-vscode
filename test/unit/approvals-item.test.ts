import type { ApprovalProposal } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  APPROVALS_STALE_MS,
  formatApprovalsItem,
  proposalName,
  rawProposalName,
  waiting,
} from "../../src/approvals/item.js";

const NOW = 1_800_000_000_000;
const p = (id: string, extra: Partial<ApprovalProposal> = {}): ApprovalProposal => ({
  id,
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label: `label ${id}`,
  labelSource: "declared",
  summary: "s",
  createdAt: NOW - 60_000,
  expiresAt: NOW + 3_600_000,
  ...extra,
});
const ok = (proposals: ApprovalProposal[]) => ({ kind: "ok" as const, proposals, at: NOW });

describe("approvals item", () => {
  it("hidden with nothing waiting, disconnected or unsupported", () => {
    expect(formatApprovalsItem(ok([]), undefined, NOW)).toBeUndefined();
    expect(formatApprovalsItem(undefined, undefined, NOW)).toBeUndefined();
    const good = { proposals: [p("a")], at: NOW };
    expect(formatApprovalsItem({ kind: "disconnected" }, good, NOW)).toBeUndefined();
    expect(formatApprovalsItem({ kind: "unsupported", message: "x" }, good, NOW)).toBeUndefined();
  });

  it("counts what is waiting and opens the list", () => {
    const one = formatApprovalsItem(ok([p("a")]), undefined, NOW);
    expect(one?.text).toBe("$(inbox) 1 waiting");
    expect(one?.command).toBe("nimbus.showApprovals");
    expect(formatApprovalsItem(ok([p("a"), p("b")]), undefined, NOW)?.text).toBe(
      "$(inbox) 2 waiting",
    );
  });

  it("drops proposals expired by the clock", () => {
    const view = formatApprovalsItem(
      ok([p("a", { expiresAt: NOW - 1 }), p("b", { expiresAt: NOW + 60_000 })]),
      undefined,
      NOW,
    );
    expect(view?.text).toBe("$(inbox) 1 waiting");
    expect(waiting([p("a", { expiresAt: NOW })], NOW)).toEqual([]);
  });

  it("counts what is still waiting when some of a capped list expired", () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      p(`p${i}`, i === 0 ? {} : { expiresAt: NOW - 1 }),
    );
    expect(formatApprovalsItem(ok(many), undefined, NOW)?.text).toBe("$(inbox) 1 waiting");
  });

  it("shows 200+ at the Gateway's cap", () => {
    const many = Array.from({ length: 200 }, (_, i) => p(`p${i}`));
    expect(formatApprovalsItem(ok(many), undefined, NOW)?.text).toBe("$(inbox) 200+ waiting");
  });

  it("tooltip lists ten, then how many more, then the hint", () => {
    const many = Array.from({ length: 12 }, (_, i) => p(`p${i}`));
    const tip = formatApprovalsItem(ok(many), undefined, NOW)?.tooltip ?? "";
    const lines = tip.split("\n");
    expect(lines.filter((l) => l.startsWith("label p"))).toHaveLength(10);
    expect(tip).toContain("and 2 more");
    expect(lines.at(-1)).toBe("Click to see them.");
    expect(lines[0]).toMatch(/^label p0 — expires /);
    expect(tip).not.toContain("ago");
  });

  it("keeps a stale count with a warning for ten minutes then hides", () => {
    const failed = { kind: "failed" as const, message: "down" };
    const fresh = { proposals: [p("a")], at: NOW - 599_999 };
    const view = formatApprovalsItem(failed, fresh, NOW);
    expect(view?.text).toBe("$(inbox) 1 waiting $(warning)");
    expect(view?.tooltip.split("\n")[0]).toMatch(
      /^The last check failed — showing the count from .+\.$/,
    );
    const old = { proposals: [p("a")], at: NOW - APPROVALS_STALE_MS };
    expect(formatApprovalsItem(failed, old, NOW)).toBeUndefined();
    expect(formatApprovalsItem(failed, undefined, NOW)).toBeUndefined();
  });

  it("escapes codicons and newlines in names", () => {
    const name = proposalName({ label: "$(zap) a\nb", actionType: "x" });
    expect(name).toContain("\\$(zap) a b");
    expect(name).not.toContain("\n");
    const tip =
      formatApprovalsItem(ok([p("a", { label: "$(zap) a\nb" })]), undefined, NOW)?.tooltip ?? "";
    expect(tip).toContain("\\$(zap) a b");
  });

  it("falls back to the action type for a missing or blank label, unescaped raw", () => {
    expect(rawProposalName({ label: null, actionType: "jira.update" })).toBe("jira.update");
    expect(rawProposalName({ label: "   ", actionType: "jira.update" })).toBe("jira.update");
    expect(rawProposalName({ label: "$(zap) x", actionType: "t" })).toBe("$(zap) x");
  });
});
