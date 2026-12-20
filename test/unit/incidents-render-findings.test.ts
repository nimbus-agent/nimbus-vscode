import type { IncidentRadarFinding } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  FINDINGS_LIMIT,
  findingsTitle,
  renderFindings,
} from "../../src/incidents/render-findings.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const ALL = { kind: "all" } as const;

function f(over: Partial<IncidentRadarFinding> = {}): IncidentRadarFinding {
  return {
    id: "f1",
    kind: "radar",
    key: "k1",
    service: "pay",
    detail: { a: 1 },
    openedAtMs: NOW - 120_000,
    lastSeenAtMs: NOW - 60_000,
    clearedAtMs: null,
    ...over,
  };
}

describe("findingsTitle", () => {
  it("is plain for all and unmapped", () => {
    expect(findingsTitle(ALL)).toBe("Incident findings.md");
    expect(findingsTitle({ kind: "unmapped" })).toBe("Incident findings.md");
  });
  it("strips URI-cutting characters and newlines from a service", () => {
    const t = findingsTitle({ kind: "service", service: "pay#1?/x\\y\nz" });
    expect(t).toMatch(/^Incident findings — .+\.md$/);
    const mid = t.slice("Incident findings — ".length, -3);
    expect(mid).not.toMatch(/[#?/\\\n]/);
  });
  it("falls back when the service strips to empty", () => {
    expect(findingsTitle({ kind: "service", service: "#?/" })).toBe("Incident findings.md");
  });
});

describe("renderFindings", () => {
  const HEAD =
    "Open findings of the incident radar — what the Gateway noticed and recorded; it acts on none of them.";

  it("has the header and the no-findings line", () => {
    const out = renderFindings({ findings: [] }, ALL, NOW);
    expect(out).toContain(HEAD);
    expect(out).toContain("No open findings.");
  });

  it("states the scope", () => {
    const svc = renderFindings({ findings: [f()] }, { kind: "service", service: "pay" }, NOW);
    expect(svc).toContain(
      "For `pay` only. The radar is not tied to one incident; Show Incident Findings from the view's title bar lists every service.",
    );
    const un = renderFindings(
      { findings: [f(), f({ id: "f2", service: "other", key: "k2" })] },
      { kind: "unmapped" },
      NOW,
    );
    expect(un).toContain("This incident has no mapped service, so every finding is listed.");
    expect(un).toContain("`k1`");
    expect(un).toContain("`k2`");
  });

  it("filters case-insensitively", () => {
    const out = renderFindings(
      {
        findings: [f({ key: "keep", service: "pay" }), f({ id: "x", key: "drop", service: "db" })],
      },
      { kind: "service", service: "PAY" },
      NOW,
    );
    expect(out).toContain("`keep`");
    expect(out).not.toContain("`drop`");
  });

  it("groups by kind, newest first", () => {
    const out = renderFindings(
      {
        findings: [
          f({ key: "old", lastSeenAtMs: NOW - 5000 }),
          f({ id: "b", key: "new", lastSeenAtMs: NOW - 1000 }),
          f({ id: "c", key: "an", kind: "anomaly" }),
          f({ id: "d", key: "odd", kind: "we*ird" }),
        ],
      },
      ALL,
      NOW,
    );
    expect(out).toContain("Expectation radar");
    expect(out).toContain("Anomalies");
    expect(out).toContain("we\\*ird");
    expect(out.indexOf("`new`")).toBeLessThan(out.indexOf("`old`"));
    expect(out.indexOf("Expectation radar")).toBeLessThan(out.indexOf("Anomalies"));
  });

  it("renders key, service, times and detail", () => {
    const out = renderFindings(
      { findings: [f({ service: null, clearedAtMs: NOW - 10 })] },
      ALL,
      NOW,
    );
    expect(out).toContain("no service");
    expect(out).toContain(
      `opened ${formatTabTime(NOW, NOW - 120_000)} · last seen ${formatTabTime(NOW, NOW - 60_000)}`,
    );
    expect(out).toContain('```json\n{\n  "a": 1\n}\n```');
    expect(out).not.toMatch(/cleared/i);
  });

  it("renders string, null, nested and undefined detail", () => {
    const out = renderFindings(
      {
        findings: [
          f({ key: "s", detail: "plain" }),
          f({ id: "2", key: "n", detail: null }),
          f({ id: "3", key: "o", detail: { x: { y: [1] } } }),
          f({ id: "4", key: "u", detail: undefined }),
        ],
      },
      ALL,
      NOW,
    );
    expect(out).toContain('"plain"');
    expect(out).toContain("null");
    expect(out).toContain('"y"');
  });

  it("cuts a huge detail", () => {
    const out = renderFindings({ findings: [f({ detail: "x".repeat(10_000) })] }, ALL, NOW);
    expect(out).toContain("… (cut)");
    expect(out.length).toBeLessThan(6000);
  });

  it("fences detail that contains backticks safely", () => {
    const out = renderFindings({ findings: [f({ detail: "```\n# hi" })] }, ALL, NOW);
    expect(out).toContain("````json");
  });

  it("treats a blank key as absent and survives odd shapes", () => {
    const out = renderFindings(
      {
        findings: [
          f({ key: "  " }),
          null as unknown as IncidentRadarFinding,
          f({ id: "z", key: "ok", service: 5 as unknown as string }),
        ],
      },
      ALL,
      NOW,
    );
    expect(out).toContain("(no key)");
    expect(out).not.toMatch(/`` /);
    expect(out).toContain("`ok`");
    expect(renderFindings({ findings: "x" } as never, ALL, NOW)).toContain("No open findings.");
  });

  it("keys the 500 note on the raw count, not the filtered one", () => {
    const many = Array.from({ length: FINDINGS_LIMIT }, (_, i) =>
      f({ id: `i${i}`, key: `k${i}`, service: i < 2 ? "pay" : "other" }),
    );
    const out = renderFindings({ findings: many }, { kind: "service", service: "pay" }, NOW);
    expect(out).toContain("`k0`");
    expect(out).toContain("`k1`");
    expect(out).not.toContain("`k2`");
    expect(out).toContain("Showing the 500 newest — `nimbus incident findings` lists the rest.");
    expect(
      renderFindings({ findings: many.slice(1) }, { kind: "service", service: "pay" }, NOW),
    ).not.toContain("Showing the 500");
  });

  it("orders unknown kinds by code unit, not locale", () => {
    const out = renderFindings(
      { findings: [f({ kind: "alpha", key: "a" }), f({ id: "z", kind: "Zeta", key: "z" })] },
      ALL,
      NOW,
    );
    expect(out.indexOf("Zeta")).toBeLessThan(out.indexOf("alpha"));
  });

  it("renders the service as inline code and clamps a long key", () => {
    const out = renderFindings(
      { findings: [f({ service: "a*b", key: "k".repeat(500) })] },
      ALL,
      NOW,
    );
    expect(out).toContain("`a*b`");
    expect(out).toContain("…");
    expect(out).not.toContain("k".repeat(300));
  });

  it("lists everything with no scope line for a blank service scope", () => {
    const out = renderFindings(
      { findings: [f({ key: "one" }), f({ id: "2", key: "two", service: "db" })] },
      { kind: "service", service: "  " },
      NOW,
    );
    expect(out).toContain("`one`");
    expect(out).toContain("`two`");
    expect(out).not.toContain("only.");
  });
});

describe("findings with cleared ones", () => {
  const cleared = (over: Partial<IncidentRadarFinding> = {}) =>
    f({ id: "c", key: "gone", clearedAtMs: NOW - 30_000, ...over });

  it("titles", () => {
    expect(findingsTitle(ALL, true)).toBe("Incident findings (with cleared).md");
    expect(findingsTitle({ kind: "service", service: "pay" }, true)).toBe(
      "Incident findings — pay (with cleared).md",
    );
  });

  it("open first, then Cleared grouped by kind, each cleared head saying when", () => {
    const md = renderFindings(
      {
        findings: [
          f({ key: "live" }),
          cleared({ kind: "anomaly", key: "anom" }),
          cleared({ key: "radar-gone" }),
        ],
      },
      ALL,
      NOW,
      true,
    );
    expect(md.split("\n")[0]).toContain("cleared");
    const open = md.indexOf("`live`");
    const heading = md.indexOf("## Cleared");
    expect(open).toBeGreaterThan(-1);
    expect(heading).toBeGreaterThan(open);
    expect(md.indexOf("### Expectation radar", heading)).toBeLessThan(
      md.indexOf("### Anomalies", heading),
    );
    expect(md).toContain(`cleared ${formatTabTime(NOW, NOW - 30_000)}`);
  });

  it("a finding with no clearedAtMs key counts as open", () => {
    const { clearedAtMs: _drop, ...rest } = f({ key: "old-gateway" });
    const md = renderFindings(
      { findings: [rest as unknown as IncidentRadarFinding] },
      ALL,
      NOW,
      true,
    );
    expect(md).not.toContain("## Cleared");
    expect(md).toContain("`old-gateway`");
  });

  it("cleared ones sorted newest cleared first", () => {
    const md = renderFindings(
      {
        findings: [
          cleared({ key: "older", clearedAtMs: NOW - 90_000 }),
          cleared({ key: "newer", clearedAtMs: NOW - 10_000 }),
        ],
      },
      ALL,
      NOW,
      true,
    );
    expect(md.indexOf("`newer`")).toBeLessThan(md.indexOf("`older`"));
  });

  it("only cleared: no 'No open findings.' line", () => {
    const md = renderFindings({ findings: [cleared()] }, ALL, NOW, true);
    expect(md).not.toContain("No open findings.");
    expect(md).toContain("## Cleared");
  });

  it("nothing at all: No findings.", () => {
    expect(renderFindings({ findings: [] }, ALL, NOW, true)).toContain("No findings.");
    expect(renderFindings({ findings: [] }, ALL, NOW)).toContain("No open findings.");
  });

  it("at the cap: names --all, not 'newest'", () => {
    const many = Array.from({ length: FINDINGS_LIMIT }, (_, i) => f({ id: `f${i}` }));
    const md = renderFindings({ findings: many }, ALL, NOW, true);
    expect(md).toContain("nimbus incident findings --all");
    expect(md).not.toContain("newest");
  });

  it("the service scope line names the cleared command", () => {
    const md = renderFindings({ findings: [] }, { kind: "service", service: "pay" }, NOW, true);
    expect(md).toContain("Show Incident Findings, Cleared Too");
  });
});
