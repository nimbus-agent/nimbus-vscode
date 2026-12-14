import type { PremortemBrief } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderPremortem } from "../../src/briefs/render-premortem.js";

const NOW = Date.UTC(2026, 11, 14);

function brief(over: Partial<PremortemBrief> = {}): PremortemBrief {
  return {
    agentVersion: 1,
    generatedAt: NOW,
    latencyMs: 5,
    gaps: [],
    kind: "premortem",
    query: { epicRef: "PROJ-120", serviceOverrides: null },
    epic: { itemId: "i1", key: "PROJ-120", title: "Payments rewrite" },
    services: ["pay"],
    cohort: { members: [], scannedCount: 0, oldestResolvedAtMs: null },
    risks: [],
    themes: [],
    watchers: [],
    ...over,
  };
}

describe("renderPremortem", () => {
  it("groups watchers by state, written first", () => {
    const out = renderPremortem(
      brief({
        watchers: [
          { watcherId: "w1", service: "pay", riskKind: "incident_coupling", state: "created" },
          { watcherId: "w2", service: "pay", riskKind: "deploy_failure", state: "already_present" },
          { watcherId: "w3", service: "web", riskKind: "deploy_failure", state: "suppressed" },
        ],
      }),
      NOW,
    );
    expect(out).toContain("Created now (paused)");
    expect(out).toContain("Already there");
    expect(out).toContain("Not re-created — you deleted these before");
    expect(out).toContain("pay · incident\\_coupling `w1`");
    expect(out).toContain("(`nimbus watch list`)");
    expect(out.indexOf("Created now")).toBeLessThan(out.indexOf("Payments rewrite"));
  });

  it("shows an unknown watcher state under its own escaped heading", () => {
    const w = {
      watcherId: "w1",
      service: "pay",
      riskKind: "deploy_failure",
      state: "weird_[x]",
    } as unknown as PremortemBrief["watchers"][number];
    const out = renderPremortem(brief({ watchers: [w] }), NOW);
    expect(out).toContain("weird\\_\\[x\\]");
  });

  it("says why no watchers were proposed", () => {
    expect(renderPremortem(brief(), NOW)).toContain("No watchers were proposed");
    expect(renderPremortem(brief(), NOW)).not.toContain("because no affected service");
    expect(renderPremortem(brief({ services: [] }), NOW)).toContain(
      "because no affected service was found",
    );
  });

  it("handles a tracker it does not cover", () => {
    expect(renderPremortem(brief({ epic: null }), NOW)).toContain(
      "Pre-mortem does not cover this tracker — only Jira epics and Linear projects. Nothing was analysed.",
    );
  });

  it("marks a Linear project", () => {
    const out = renderPremortem(
      brief({ epic: { itemId: "i", key: "slug", title: "T", tracker: "linear" } }),
      NOW,
    );
    expect(out).toContain("(Linear project)");
  });

  it("labels risks and their gaps in evidence", () => {
    const out = renderPremortem(
      brief({
        risks: [
          { kind: "cycle_time", summary: "Slow", value: 3, expectationOnly: false },
          { kind: "size_overrun", summary: "Big", value: null, expectationOnly: false },
          { kind: "review_drag", summary: "Drag", value: 1, expectationOnly: true },
          { kind: "incident_coupling", summary: "Inc", value: 1, expectationOnly: false },
          { kind: "abandonment", summary: "Ab", value: 1, expectationOnly: false },
          {
            kind: "mystery" as PremortemBrief["risks"][number]["kind"],
            summary: "Odd",
            value: 1,
            expectationOnly: false,
          },
        ],
      }),
      NOW,
    );
    for (const l of [
      "Cycle time",
      "Size overrun",
      "Review drag",
      "Incident coupling",
      "Abandonment",
      "mystery",
    ]) {
      expect(out).toContain(l);
    }
    expect(out).toContain("not enough comparable history to say");
    expect(out).toContain("(an expectation for a young epic, not a comparison)");
  });

  it("falls back to the raw kind for a prototype key like constructor", () => {
    const out = renderPremortem(
      brief({
        risks: [
          {
            kind: "constructor" as PremortemBrief["risks"][number]["kind"],
            summary: "Odd",
            value: 1,
            expectationOnly: false,
          },
        ],
      }),
      NOW,
    );
    expect(out).toContain("- **constructor** — Odd");
    expect(out).not.toContain("native code");
  });

  it("says when there are no risks", () => {
    expect(renderPremortem(brief(), NOW)).toContain(
      "No risks — the cohort is empty or no service was found.",
    );
  });

  it("renders the cohort footer with and without a date", () => {
    const withDate = renderPremortem(
      brief({ cohort: { members: [], scannedCount: 7, oldestResolvedAtMs: Date.UTC(2025, 0, 2) } }),
      NOW,
    );
    expect(withDate).toContain("scanned 7; oldest resolved 2025-01-02");
    const without = renderPremortem(
      brief({ cohort: { members: [], scannedCount: 7, oldestResolvedAtMs: null } }),
      NOW,
    );
    expect(without).toContain("scanned 7");
    expect(without).not.toContain("oldest resolved");
  });

  it("guards an out-of-range date", () => {
    const out = renderPremortem(
      brief({ cohort: { members: [], scannedCount: 1, oldestResolvedAtMs: 1e20 } }),
      NOW,
    );
    expect(out).not.toContain("Invalid");
  });

  it("renders cohort members and themes", () => {
    const out = renderPremortem(
      brief({
        cohort: {
          members: [
            {
              itemId: "a",
              key: "PROJ-1",
              title: "Old",
              services: ["pay"],
              createdAtMs: null,
              resolvedAtMs: Date.UTC(2025, 5, 1),
              statusCategory: "canceled",
              childCount: 4,
              score: 0.5,
            },
          ],
          scannedCount: 1,
          oldestResolvedAtMs: Date.UTC(2025, 5, 1),
        },
        themes: [
          {
            id: "t",
            service: "pay",
            label: "Flaky tests",
            status: "demoted",
            confidence: 0.734,
            evidenceCount: 3,
            lastSeenAt: NOW - 2 * 86_400_000,
          },
        ],
      }),
      NOW,
    );
    expect(out).toContain("PROJ-1");
    expect(out).toContain("canceled");
    expect(out).toContain("4 children");
    expect(out).toContain("2025-06-01");
    expect(out).toContain("73%");
    expect(out).toContain("demoted");
    expect(out).toContain("2d ago");
  });

  it("neutralises a command link in a title", () => {
    const out = renderPremortem(
      brief({ epic: { itemId: "i", key: "K", title: "[x](command:nimbus.evil)" } }),
      NOW,
    );
    expect(out).toContain("\\[x\\]");
    expect(out).not.toContain("[x](");
  });

  it("appends gaps", () => {
    const out = renderPremortem(
      brief({ gaps: [{ category: "empty_index", detail: "thin_[x]" }] }),
      NOW,
    );
    expect(out).toContain("_Data gaps: thin\\_\\[x\\]_");
  });
});
