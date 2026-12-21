import { describe, expect, it } from "vitest";
import { renderStandingRule, standingTitle } from "../../src/standing/render.js";
import { fire, ID, NOW, rule } from "./standing-fixtures.js";

describe("standingTitle", () => {
  it("names the workflow safely, or a deleted one", () => {
    expect(standingTitle(rule())).toBe("Standing approval — nightly-report.md");
    expect(standingTitle(rule({ workflowName: null }))).toBe(
      "Standing approval — deleted workflow.md",
    );
    expect(standingTitle(rule({ workflowName: "a/b\nc" }))).toBe("Standing approval — ab c.md");
    expect(standingTitle(rule({ workflowName: "///" }))).toBe(
      "Standing approval — deleted workflow.md",
    );
  });
});

describe("renderStandingRule", () => {
  it("the header: one-based step, the id, the approval's audit row, the window", () => {
    const out = renderStandingRule(rule(), [], NOW);
    expect(out).toContain("step 2");
    expect(out).toContain(ID);
    expect(out).toContain("42");
    expect(out).toContain("any time");
    expect(out).toContain("2 of 5");
  });

  it("only a live rule says its write runs without a prompt", () => {
    expect(renderStandingRule(rule({ state: "live" }), [], NOW)).toContain("without a prompt");
    for (const state of ["paused", "revoked", "expired", "exhausted"] as const) {
      expect(renderStandingRule(rule({ state }), [], NOW)).not.toContain("without a prompt");
    }
  });

  it("a deleted workflow shows its pinned hash's start", () => {
    const out = renderStandingRule(rule({ workflowName: null }), [], NOW);
    expect(out).toContain("deleted workflow");
    expect(out).toContain("abcdef012345");
  });

  it("the scope names fields and their kind, never a value", () => {
    const out = renderStandingRule(
      rule({
        scope: {
          to: { const: "dana@example.com" },
          token: { const: "sk-secret-123" },
          nested: { const: { deep: "hidden-value" } },
          body: { query: 1, column: "subject" },
          text: { report: 2, part: "body" },
          odd: { surprise: "shown-nowhere" } as never,
        },
      }),
      [],
      NOW,
    );
    expect(out).toContain("a fixed value");
    expect(out).toContain("column `subject` of step 2's result");
    expect(out).toContain("the body of step 3's report");
    expect(out).toContain("an unrecognised scope entry");
    for (const secret of ["dana@example.com", "sk-secret-123", "hidden-value", "shown-nowhere"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain(`nimbus approve show ${ID}`);
  });

  it("fires newest first, capped at 200", () => {
    const fires = Array.from({ length: 250 }, (_, i) => fire(i));
    const out = renderStandingRule(rule(), fires, NOW);
    const first = out.indexOf("audit row 1249");
    const second = out.indexOf("audit row 1248");
    expect(first).toBeGreaterThan(-1);
    expect(first).toBeLessThan(second);
    expect(out).not.toContain("audit row 1049");
    expect(out).toContain("50 more");
  });

  it("no fires, an unread history and a fire without an audit row", () => {
    expect(renderStandingRule(rule(), [], NOW)).toContain("This rule has not fired.");
    expect(renderStandingRule(rule(), undefined, NOW)).toContain(
      "The fire history could not be read.",
    );
    expect(renderStandingRule(rule(), [fire(1, { audit: null })], NOW)).toContain("no audit row");
  });

  it("terminal lines by state, and none for a malformed id", () => {
    const live = renderStandingRule(rule(), [], NOW);
    for (const c of ["show", "pause", "revoke"])
      expect(live).toContain(`nimbus approve ${c} ${ID}`);
    expect(live).toContain(`nimbus audit standing ${ID}`);
    expect(live).not.toContain("approve resume");
    const paused = renderStandingRule(rule({ state: "paused" }), [], NOW);
    expect(paused).toContain(`nimbus approve resume ${ID}`);
    expect(paused).toContain(`nimbus approve revoke ${ID}`);
    expect(paused).not.toContain("approve pause");
    const revoked = renderStandingRule(rule({ state: "revoked" }), [], NOW);
    expect(revoked).toContain(`nimbus approve show ${ID}`);
    expect(revoked).not.toContain("approve revoke");
    const bad = renderStandingRule(rule({ id: "sr_; rm -rf /" }), [], NOW);
    expect(bad).not.toContain("nimbus approve");
    expect(bad).not.toContain("nimbus audit");
  });
});
