import type {
  IncidentDerivedProposal,
  IncidentProposal,
  IncidentProposalsResult,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  PROPOSALS_FAILED,
  PROPOSALS_NONE,
  PROPOSALS_STORED,
  renderProposals,
} from "../../src/incidents/render-proposals.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const REC = "inc_0123456789abcdef";

const EVIDENCE = {
  rule: "r",
  items: [],
  blast: { service: null, environment: null, dependents: [], dependentsTruncated: false },
  confidence: null,
  dryRun: "",
  target: "deploy/pay",
};

function stored(over: Partial<IncidentProposal> = {}): IncidentProposal {
  return {
    id: "prp_0123456789abcdef",
    kind: "rollback",
    toolId: "k8s.rollback",
    input: { deployment: "pay" },
    evidence: EVIDENCE,
    confidence: 0.8,
    reversibility: "reversible",
    irreversibleReason: null,
    status: "proposed",
    createdAtMs: NOW - 60_000,
    expiresAtMs: NOW + 3_600_000,
    actionId: null,
    undoStatus: null,
    undoable: true,
    dryRun: "predicted",
    ...over,
  };
}

function derived(over: Partial<IncidentDerivedProposal> = {}): IncidentDerivedProposal {
  return {
    id: "prp_fedcba9876543210",
    kind: "scale",
    toolId: "k8s.scale",
    input: { replicas: 3 },
    confidence: null,
    evidence: EVIDENCE,
    ...over,
  };
}

function result(over: Partial<IncidentProposalsResult> = {}): IncidentProposalsResult {
  return {
    recordId: REC,
    version: 1,
    advisory: false,
    proposals: [],
    unavailable: [],
    derived: [],
    ...over,
  };
}

const read = (r: IncidentProposalsResult) => renderProposals(REC, { kind: "read", result: r }, NOW);

describe("renderProposals", () => {
  it("has the section heading and the three groups in order", () => {
    const md = read(
      result({
        proposals: [stored()],
        derived: [derived()],
        unavailable: [{ kind: "restart", code: "no_app", reason: "no app" }],
      }),
    );
    const order = [
      "## Remediation proposals",
      "### Stored",
      "### Not stored yet",
      "### Could not be proposed",
    ].map((h) => md.indexOf(h));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("lists stored proposals newest first", () => {
    const md = read(
      result({
        proposals: [
          stored({ id: "prp_0000000000000001", kind: "older", createdAtMs: NOW - 9_000_000 }),
          stored({ id: "prp_0000000000000002", kind: "newer", createdAtMs: NOW - 1_000 }),
        ],
      }),
    );
    expect(md.indexOf("newer")).toBeLessThan(md.indexOf("older"));
  });

  it("reads target unknown when there is no evidence", () => {
    expect(read(result({ proposals: [stored({ evidence: null })] }))).toContain("target unknown");
  });

  it("offers a --pick dry run only for a prp_ id", () => {
    const md = read(result({ proposals: [stored()] }));
    expect(md).toContain(`nimbus incident remediate ${REC} --pick prp_0123456789abcdef --dry-run`);
    for (const id of ["prp_XYZ", "../x"]) {
      const bad = read(result({ proposals: [stored({ id })] }));
      expect(bad).not.toContain("--pick");
    }
  });

  it("fences the input as JSON with addresses replaced, cut at 2,000", () => {
    const md = read(
      result({ proposals: [stored({ input: { to: "a@b.co", body: "z".repeat(5000) } })] }),
    );
    expect(md).not.toContain("a@b.co");
    expect(md).toMatch(/```+json\n/);
    const zs = md.match(/z+/g) ?? [];
    expect(Math.max(...zs.map((z) => z.length))).toBeLessThan(2000);
  });

  it("shows the reversibility conditions escaped, addresses replaced", () => {
    const md = read(
      result({
        proposals: [
          stored({ reversibility: "conditional", reversibleIf: "ask *ops* at a@b.co" }),
          stored({
            id: "prp_1111111111111111",
            reversibility: "irreversible",
            irreversibleReason: "deletes <data>",
          }),
        ],
      }),
    );
    expect(md).toContain("reversible if ask \\*ops\\* at (an address)");
    expect(md).toContain("deletes \\<\u2060data\\>");
  });

  it("says a derived proposal is stored only at the terminal", () => {
    const md = read(result({ derived: [derived()] }));
    expect(md).toContain(
      `Stored when you run \`nimbus incident remediate ${REC}\` at the terminal.`,
    );
    const bad = renderProposals(
      "../x",
      { kind: "read", result: result({ derived: [derived()] }) },
      NOW,
    );
    expect(bad).toContain("Stored when you run nimbus incident remediate at the terminal.");
    expect(bad).not.toContain("--pick");
  });

  it("caps a group at 50 rows and counts the rest", () => {
    const many = Array.from({ length: 51 }, (_, i) =>
      stored({ id: `prp_${i.toString(16).padStart(16, "0")}`, createdAtMs: NOW - i }),
    );
    const md = read(result({ proposals: many }));
    expect(md.match(/--pick prp_/g)?.length).toBe(50);
    expect(md).toContain("1 more");
  });

  it("escapes the unavailable group, replaces addresses, and caps it", () => {
    const rows = Array.from({ length: 52 }, () => ({
      kind: "page",
      code: "no_app",
      reason: "mail *me* at a@b.co",
      app: "<slack>",
    }));
    const md = read(result({ unavailable: rows }));
    expect(md).toContain("mail \\*me\\* at (an address)");
    expect(md).toContain("\\<\u2060slack\\>");
    expect(md).not.toContain("a@b.co");
    expect(md).toContain("2 more");
  });

  it("says when there is nothing to propose", () => {
    const md = read(result());
    expect(md).toContain(PROPOSALS_NONE);
    expect(md).not.toContain("### Stored");
  });

  it("gives one sentence for a failed read and for a storing Gateway", () => {
    expect(renderProposals(REC, { kind: "failed" }, NOW)).toContain(PROPOSALS_FAILED);
    expect(renderProposals(REC, { kind: "stored" }, NOW)).toContain(PROPOSALS_STORED);
    expect(PROPOSALS_FAILED).toBe("The proposals could not be read.");
    expect(PROPOSALS_STORED).toBe(
      "This Gateway stored the proposals when the editor listed them; update the Nimbus Gateway.",
    );
    expect(PROPOSALS_NONE).toBe("Nothing to propose for this incident.");
  });
});
