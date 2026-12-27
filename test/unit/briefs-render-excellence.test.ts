import type { ExcellenceBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { FLAG_NOTE } from "../../src/briefs/render.js";
import { renderExcellence } from "../../src/briefs/render-excellence.js";

const NOW = 1_800_000_000_000;

function brief(over: Record<string, unknown> = {}): ExcellenceBrief {
  return {
    agentVersion: 1,
    generatedAt: NOW,
    latencyMs: 1,
    gaps: [],
    kind: "excellence",
    query: { service: null, team: null, windowDays: 30 },
    services: [{ id: "pay", declared: true, owners: [{ value: "Platform", source: "catalog" }] }],
    change: { ok: true, value: { rows: [], top: [] } },
    dora: { ok: true, value: [] },
    flags: { ok: true, value: { kind: "unbound" } },
    incidents: { ok: true, value: [] },
    ...over,
  } as unknown as ExcellenceBrief;
}
const md = (over: Record<string, unknown> = {}) => renderExcellence(brief(over)).markdown;
const q = (o: Record<string, unknown>) => ({ service: null, team: null, windowDays: 30, ...o });

describe("renderExcellence", () => {
  test("has no hard-coded title", () => {
    expect(md().startsWith("#")).toBe(false);
  });

  test("scope lines", () => {
    expect(md({ query: q({ service: "pay" }) })).toContain("Service `pay`");
    expect(md({ query: q({ team: "core" }) })).toContain("Team `core`");
    expect(md()).toContain("All declared services");
    expect(md()).toContain("the last 30 days");
    expect(md()).toContain(
      "Each part is measured, or says why it could not be — never a zero for unknown.",
    );
  });

  test("services and owners", () => {
    const out = md({
      services: [
        { id: "pay", declared: true, owners: [{ value: "Platform", source: "codeowners" }] },
        { id: "bill", declared: false, owners: [] },
        {
          id: "x",
          declared: true,
          owners: [
            { value: "SENTINEL_A@example.com", source: "catalog" },
            { value: "SENTINEL_B@example.com", source: "catalog" },
          ],
        },
      ],
    });
    expect(out).toContain("`pay`");
    expect(out).toContain("declared");
    expect(out).toContain("from the catalog only");
    expect(out).toContain("Platform (codeowners)");
    expect(out).toContain("no owner recorded");
    expect(out).toContain("declared; 2 owners listed by e-mail address");
    expect(out).not.toContain("SENTINEL_");
  });

  test("an owner whose address hides an invisible character is not shown by name", () => {
    const out = md({
      services: [
        {
          id: "x",
          declared: true,
          owners: [{ value: "dana@\u200bacme.com", source: "catalog" }],
        },
      ],
    });
    expect(out).not.toContain("acme");
    expect(out).toContain("1 owner listed by e-mail address");
  });

  test("empty services", () => {
    expect(md({ services: [], query: q({ team: "core" }) })).toContain(
      "No service in the catalog is owned by `core`.",
    );
    expect(md({ services: [] })).toContain("No service is in scope.");
  });

  test("failed lanes say why and nothing else", () => {
    const out = md({
      change: { ok: false, reason: "no git" },
      dora: { ok: false, reason: "no deploys" },
      flags: { ok: false, reason: "no flags" },
      incidents: { ok: false, reason: "no inc" },
    });
    for (const r of ["no git", "no deploys", "no flags", "no inc"]) {
      expect(out).toContain(`Could not be measured: ${r}.`);
    }
    expect(out).not.toContain("No service in scope binds");
    expect(out).not.toContain("0 open");
  });

  test("a null lane is not measured, never zero", () => {
    const out = md({ change: null, dora: 3, flags: "x", incidents: undefined });
    expect(out).toContain("Could not be measured");
    expect(out).not.toMatch(/\b0\b/);
  });

  test("change rows", () => {
    const rows = [
      { id: "a", kind: "active", prs: 3, prGap: null, deploys: 2, deployGap: null, total: 5 },
      {
        id: "b",
        kind: "active",
        prs: null,
        prGap: "no PR data",
        deploys: 1,
        deployGap: null,
        total: 1,
      },
      {
        id: "c",
        kind: "active",
        prs: 1,
        prGap: null,
        deploys: null,
        deployGap: "no deploys",
        total: 1,
      },
      { id: "d", kind: "quiet" },
      { id: "e", kind: "not_measurable", gaps: ["g1", "g2"] },
      { id: "f", kind: "weird" },
    ];
    const out = md({ change: { ok: true, value: { rows, top: ["a", "b"] } } });
    expect(out).toContain("`a` — 3 merged pull requests, 2 deploys");
    expect(out).toContain("pull requests unknown (no PR data)");
    expect(out).toContain("deploys unknown (no deploys)");
    expect(out).toContain("`d` — no merged pull request or deploy recorded");
    expect(out).toContain("`e` — cannot be measured: g1; g2");
    expect(out).toContain("weird");
    expect(out).toContain("Most active: `a`, `b`");
  });

  test("dora", () => {
    const value = [
      {
        id: "pay",
        metrics: [
          { name: "Lead time", value: 4.5, unit: "hours", gap: null },
          { name: "Deploy frequency", value: null, unit: "per day", gap: "no deploys" },
        ],
      },
    ];
    const out = md({ dora: { ok: true, value } });
    expect(out).toContain("Lead time: 4.5 hours");
    expect(out).toContain("Deploy frequency: unknown (no deploys)");
    expect(out).toContain("at most three");
    expect(md({ dora: { ok: true, value }, query: q({ service: "pay" }) })).not.toContain(
      "at most three",
    );
    expect(md()).toContain(
      "No service in scope was active in this window, so DORA was not measured for any.",
    );
  });

  test("flags", () => {
    expect(md()).toContain("No service in scope binds feature flags.");
    const value = {
      kind: "counts",
      stale: 2,
      fresh: 5,
      notJudged: 1,
      archived: 3,
      notApplicable: 4,
      staleKeys: ["k1", "k2"],
      unsynced: ["launchdarkly"],
      zeroRows: ["unleash"],
      emptyBindings: ["binding line"],
      unboundServices: ["svc"],
    };
    const out = md({ flags: { ok: true, value } });
    expect(out).toContain("2 stale · 5 fresh · 1 not judged · 3 archived · 4 not applicable");
    expect(out).toContain("`k1`, `k2`");
    expect(out).toContain("Not synced yet: `launchdarkly`");
    expect(out).toContain("Synced but matching no flags: `unleash`");
    expect(out).toContain("binding line");
    expect(out).toContain("Binding no flags: `svc`");
    const bare = {
      ...value,
      staleKeys: [],
      unsynced: [],
      zeroRows: [],
      emptyBindings: [],
      unboundServices: [],
    };
    const o2 = md({ flags: { ok: true, value: bare } });
    for (const s of ["Not synced yet", "Synced but matching", "Binding no flags"]) {
      expect(o2).not.toContain(s);
    }
  });

  test("incidents", () => {
    const value = [
      { id: "a", kind: "count", open: 3, capped: true, unknown: 2, unsynced: ["pd"] },
      { id: "b", kind: "count", open: 0, capped: false, unknown: 0, unsynced: [] },
      { id: "c", kind: "no_bindings" },
      { id: "d", kind: "no_data", unsynced: [] },
      { id: "e", kind: "no_data", unsynced: ["pd"] },
      { id: "f", kind: "unsynced", sources: ["pd", "sentry"] },
      { id: "g", kind: "odd" },
    ];
    const out = md({ incidents: { ok: true, value } });
    expect(out).toContain("`a` — at least 3 open, 2 with unknown status (not synced: `pd`)");
    expect(out).toContain("`b` — 0 open");
    expect(out).toContain("`c` — no incident source bound");
    expect(out).toContain("`d` — no incident record yet — unknown, not zero");
    expect(out).toContain("`e` — no incident record yet — unknown, not zero (not synced: `pd`)");
    expect(out).toContain("every bound source is unsynced (`pd`, `sentry`), so no count is honest");
    expect(out).toContain("odd");
  });

  test.each([
    ["missing", undefined],
    ["non-numeric", "x"],
    ["null", null],
  ])("a %s unknown-status count is not available, never zero", (_, unknown) => {
    const row: Record<string, unknown> = { id: "a", kind: "count", open: 0, capped: false };
    if (unknown !== undefined) row.unknown = unknown;
    row.unsynced = [];
    const out = md({ incidents: { ok: true, value: [row] } });
    expect(out).toContain("- `a` — 0 open (unknown-status count not available)");
  });

  test("an explicit zero unknown-status count adds nothing", () => {
    const value = [{ id: "a", kind: "count", open: 4, capped: false, unknown: 0, unsynced: [] }];
    const out = md({ incidents: { ok: true, value } });
    expect(out).toContain("- `a` — 4 open\n");
    expect(out).not.toContain("not available");
  });

  test("a 1,000-character id, key or source is clamped in its code span", () => {
    const long = "x".repeat(1_000);
    const clamped = `\`${"x".repeat(200)}…\``;
    const out = md({
      query: q({ service: long }),
      services: [{ id: long, declared: true, owners: [] }],
      change: { ok: true, value: { rows: [{ id: long, kind: "odd" }], top: [long] } },
      flags: {
        ok: true,
        value: { kind: "counts", staleKeys: [long], unsynced: [long], zeroRows: [long] },
      },
      incidents: {
        ok: true,
        value: [
          { id: long, kind: "count", open: 1, capped: false, unknown: 0, unsynced: [long] },
          { id: "b", kind: "unsynced", sources: [long] },
        ],
      },
    });
    expect(out).toContain(clamped);
    expect(out).not.toContain("x".repeat(201));
  });

  test("a non-numeric open count is unknown, not zero", () => {
    const value = [{ id: "a", kind: "count", open: "x", capped: false, unknown: 0, unsynced: [] }];
    expect(md({ incidents: { ok: true, value } })).toContain("unknown open");
  });

  test("a not_measurable row with no gaps says no reason was given", () => {
    const rows = [{ id: "e", kind: "not_measurable", gaps: [] }];
    const out = md({ change: { ok: true, value: { rows, top: [] } } });
    expect(out).toContain("`e` — cannot be measured: no reason given");
    expect(out).not.toContain("cannot be measured: \n");
  });

  test("a long gap is clamped at 500 and format characters are stripped", () => {
    const out = md({
      gaps: [
        { category: "x", detail: "z".repeat(600) },
        { category: "x", detail: "a\u202Eb", remediation: "c\u202Ed" },
      ],
    });
    expect(out).not.toContain("z".repeat(501));
    expect(out).toContain(`${"z".repeat(500)}…`);
    expect(out).not.toContain("\u202E");
    expect(out).toContain("a b (c d)");
  });

  test("a --team gap becomes the flag note, original redacted", () => {
    const r = renderExcellence(
      brief({ gaps: [{ category: "x", detail: "pass --team core to narrow" }] }),
    );
    expect(r.markdown).toContain(FLAG_NOTE);
    expect(r.markdown).not.toContain("--team");
    expect(r.redacted[0]).toContain("--team");
  });

  test("escapes and clamps Gateway text, blank ids absent", () => {
    const out = md({
      services: [
        { id: "  ", declared: true, owners: [] },
        { id: "ok", declared: true, owners: [] },
      ],
      change: { ok: false, reason: `*bold*${"y".repeat(900)}` },
    });
    expect(out).not.toContain("``");
    expect(out).toContain("\\*bold\\*");
    expect(out).not.toContain("y".repeat(501));
  });

  describe("security", () => {
    const reason = "security counts are shown only to the owner's local CLI";

    test("an older gateway sends no field, so there is no section", () => {
      expect(md()).not.toContain("Security");
    });

    test("a withheld lane says so, with the reason", () => {
      expect(md({ security: { ok: false, reason } })).toContain(
        `## Security\n\nSecurity: withheld on this surface — ${reason}.`,
      );
    });

    test("a blank or missing reason reads no reason given", () => {
      for (const security of [{ ok: false, reason: "  " }, { ok: false }]) {
        expect(md({ security })).toContain("Security: withheld on this surface — no reason given.");
      }
    });

    test("markdown in the reason is escaped", () => {
      const out = md({ security: { ok: false, reason: "*bold* [link](https://example.com)" } });
      expect(out).toContain("\\*bold\\*");
      expect(out).not.toContain("[link](https://example.com)");
    });

    test("a measured lane says so and shows no counts", () => {
      const row = { id: "pay", kind: "counts", critical: 7, high: 9 };
      const out = md({ security: { ok: true, value: [row] } });
      expect(out).toContain("## Security\n\nSecurity was measured; this view shows no counts.");
      expect(out).not.toContain("7");
      expect(out).not.toContain("9");
    });

    test("an odd shape is not measured", () => {
      expect(md({ security: 5 })).toContain(
        "## Security\n\nCould not be measured — the Gateway sent no result for this part.",
      );
    });
  });

  test("odd shapes do not throw", () => {
    for (const b of [null, 5, "s", [], {}]) {
      expect(() => renderExcellence(b as unknown as ExcellenceBrief)).not.toThrow();
    }
    expect(() =>
      renderExcellence(
        brief({ services: "x", query: 4, gaps: "z", change: { ok: true, value: 7 } }),
      ),
    ).not.toThrow();
  });

  describe("fix round 1", () => {
    const parts = (s: string) => s.split("Could not be measured — ").length - 1;

    test("a non-array value in DORA or incidents is not measured", () => {
      const out = md({ dora: { ok: true, value: 5 }, incidents: { ok: true, value: "x" } });
      expect(out).not.toContain("No service in scope was active");
      expect(parts(out)).toBeGreaterThanOrEqual(2);
    });

    test("empty gap text drops the parentheses", () => {
      const rows = [
        { id: "a", kind: "active", prs: null, prGap: null, deploys: null, deployGap: "", total: 0 },
      ];
      const dora = [{ id: "a", metrics: [{ name: "Lead", value: null, unit: "h", gap: null }] }];
      const inc = [{ id: "b", kind: "unsynced", sources: [] }];
      const out = md({
        change: { ok: true, value: { rows, top: [] } },
        dora: { ok: true, value: dora },
        incidents: { ok: true, value: inc },
      });
      expect(out).toContain("pull requests unknown, deploys unknown");
      expect(out).toContain("Lead: unknown");
      expect(out).not.toContain("unknown (");
      expect(out).toContain("every bound source is unsynced, so no count is honest");
      expect(out).not.toContain("()");
    });

    test("a missing or non-string kind reads unknown", () => {
      const out = md({
        change: { ok: true, value: { rows: [{ id: "a" }], top: [] } },
        incidents: { ok: true, value: [{ id: "b", kind: 3 }] },
        flags: { ok: true, value: { kind: 3 } },
      });
      expect(out).toContain("- `a` — unknown");
      expect(out).toContain("- `b` — unknown");
      expect(parts(out)).toBe(1);
    });

    test("owner wording", () => {
      const own = (owners: unknown[]) => md({ services: [{ id: "a", declared: true, owners }] });
      const e1 = { value: "x@y.com", source: "c" };
      const e2 = { value: "z@y.com", source: "c" };
      expect(own([e1])).toContain("declared; 1 owner listed by e-mail address");
      expect(own([e1, e2])).toContain("declared; 2 owners listed by e-mail address");
      expect(own([{ value: "Ops", source: "c" }, e1])).toContain(
        "Ops (c), and 1 owner listed by e-mail address",
      );
    });

    test("DORA service without metrics, and all-blank ids", () => {
      const out = md({ dora: { ok: true, value: [{ id: "a", metrics: [] }] } });
      expect(out).toContain("- `a` — no metrics");
      const blank = md({ dora: { ok: true, value: [{ id: " ", metrics: [] }] } });
      expect(blank).toContain("No service in scope was active in this window");
    });

    test("empty change rows copy", () => {
      expect(md()).toContain("No declared service in scope was measured.");
    });
  });
});
