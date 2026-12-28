import type { SecurityScanOutcome } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  type FindingLocation,
  type LocatedFinding,
  renderScan,
  scanTitle,
  sortFindings,
} from "../../src/security/findings.js";
import type { ScanFinding } from "../../src/security/scope.js";

function finding(over: Partial<ScanFinding> = {}): ScanFinding {
  return {
    item_id: "i",
    service: "filesystem",
    type: "code_symbol",
    title: "t",
    pattern_name: "AWS key",
    pattern_category: "api_key",
    match_redacted: "AKIA…WXYZ",
    match_offset: 0,
    modified_at_ms: 0,
    url: null,
    fingerprint: "fp123",
    external_id: "e",
    blame: null,
    ...over,
  };
}
function lf(
  over: Partial<ScanFinding> = {},
  location: FindingLocation = { kind: "none" },
  openable = false,
): LocatedFinding {
  return { finding: finding(over), location, openable };
}
const outcome: Omit<SecurityScanOutcome, "findings"> = {
  jobId: "j",
  durationMs: 1500,
  scanned_at_ms: Date.UTC(2026, 11, 14, 10, 0, 0),
  items_scanned: 42,
  items_skipped_depth: 0,
  findings_count: 1,
  muted_count: 0,
  skipped_connectors: [],
};
const now = Date.UTC(2026, 11, 14, 10, 5, 0);
const safeUrl = (u: string) => (u.startsWith("https://") ? u : undefined);
const scope = { kind: "code" } as const;
function render(rows: LocatedFinding[], o = outcome) {
  return renderScan({ scope, outcome: o, rows, now, safeUrl });
}

describe("sortFindings", () => {
  it("orders category, openable, service, title", () => {
    const rows = [
      lf({ pattern_category: "weird", title: "w" }),
      lf({ pattern_category: "token", title: "t" }),
      lf({ pattern_category: "api_key", title: "b", service: "b" }, { kind: "none" }, false),
      lf({ pattern_category: "api_key", title: "z", service: "z" }, { kind: "none" }, true),
      lf({ pattern_category: "api_key", title: "a", service: "a" }, { kind: "none" }, false),
      lf({ pattern_category: "private_key", title: "p" }),
    ];
    expect(sortFindings(rows).map((r) => r.finding.title)).toEqual(["p", "z", "a", "b", "t", "w"]);
  });
});

describe("sortFindings ties", () => {
  it("breaks ties on title", () => {
    const rows = [lf({ title: "b" }), lf({ title: "a" })];
    expect(sortFindings(rows).map((r) => r.finding.title)).toEqual(["a", "b"]);
  });
});

describe("renderScan", () => {
  it("header", () => {
    const t = render([lf()]);
    expect(t).toContain("code (filesystem)");
    expect(t).toContain("2026-12-14T10:00:00.000Z");
    expect(t).toContain("Items scanned: 42");
    expect(t).toContain("Findings: 1");
    expect(t).toContain("1.5 s");
    expect(t).not.toContain("partial");
    expect(t).toContain("not your working tree");
    expect(t).toContain("Nimbus recorded this scan in its audit log.");
    expect(render([], { ...outcome, cancelled: true })).toContain("partial");
  });
  it("keeps a multi-line match on one line", () => {
    const t = render([lf({ match_redacted: "ab\n`cd" })]);
    expect(t).toContain("Match: ``ab `cd``");
  });
  it("renders code locations with the note once", () => {
    const loc: FindingLocation = { kind: "code", repoRoot: "/r", file: "src/a.ts", startLine: 12 };
    const t = render([lf({}, loc, true), lf({ title: "u" }, loc, false)]);
    expect(t).toContain("`src/a.ts` near line 12");
    expect(t).toContain("(not in this window)");
    expect(t.split("the secret is within its next few lines")).toHaveLength(2);
  });
  it("renders unknown locations", () => {
    const u = (reason: "not-looked-up" | "changed" | "no-metadata" | "unsupported") =>
      render([lf({}, { kind: "unknown", reason })]);
    expect(u("unsupported")).toContain("location unknown — this Gateway does not return it");
    expect(u("not-looked-up")).toContain(
      "location not looked up (more than the editor resolves per scan)",
    );
    expect(u("changed")).toContain("location unknown — the item has changed since it was scanned");
    expect(u("no-metadata")).toContain("location unknown");
  });
  it("links urls only through safeUrl", () => {
    expect(render([lf({ url: "https://x.test/a" })])).toContain("(https://x.test/a)");
    const bad = render([lf({ url: "javascript:alert(1)" })]);
    expect(bad).toContain("no link");
    expect(bad).not.toContain("javascript:");
  });
  it("percent-encodes parentheses in a link", () => {
    const t = render([lf({ url: "https://x.test/a(b)c" })]);
    expect(t).toContain("[open link](https://x.test/a%28b%29c)");
  });
  it("percent-encodes whitespace in a link as UTF-8", () => {
    const t = render([lf({ url: "https://x.test/a b\u00A0c\u2028d" })]);
    expect(t).toContain("[open link](https://x.test/a%20b%C2%A0c%E2%80%A8d)");
  });
  it("escapes a source label in the empty state", () => {
    const t = renderScan({
      scope: { kind: "source", service: "mcp_my_server", items: 3 },
      outcome,
      rows: [],
      now,
      safeUrl,
    });
    expect(t).toContain("No likely secrets in mcp_my_server.");
  });
  it("qualifies the empty state of a stopped scan", () => {
    const t = render([], { ...outcome, findings_count: 0, cancelled: true });
    expect(t).toContain(
      "The scan was stopped before it finished. No likely secrets in the items it checked.",
    );
    expect(t).not.toContain("No likely secrets in code (filesystem).");
  });
  it("strips format characters from titles", () => {
    const t = render([lf({ title: "ab\u202Ecd" })]);
    expect(t).not.toContain("\u202E");
    expect(t).toContain("### ab cd");
  });
  it("shows blame without an e-mail, and the fingerprint hint", () => {
    const t = render([
      lf({
        blame: {
          commit_sha: "abcdef1234567",
          author_name: "Ann",
          author_email: "ann@example.com",
          author_time_ms: Date.UTC(2026, 0, 2),
        },
      }),
    ]);
    expect(t).toContain("Ann");
    expect(t).toContain("`abcdef1`");
    expect(t).toContain("2026-01-02");
    expect(t).not.toContain("ann@example.com");
    expect(t).toContain("`fp123`");
    expect(t).toContain("allowlist_fingerprints");
  });
  it("survives a bad blame date and a bad scan date", () => {
    const t = renderScan({
      scope,
      outcome: { ...outcome, scanned_at_ms: Number.NaN },
      rows: [
        lf({
          blame: { commit_sha: "abc", author_name: null, author_email: null, author_time_ms: 1e20 },
        }),
      ],
      now,
      safeUrl,
    });
    expect(t).toContain("unknown time");
  });
  it("caps at 500", () => {
    const rows = Array.from({ length: 501 }, (_, i) => lf({ title: `t${i}` }));
    const t = render(rows);
    expect(t).toContain("1 more not shown — scan a narrower source");
    expect(t.match(/^### /gm)?.length).toBe(500);
  });
  it("footer and empty state", () => {
    const o = {
      ...outcome,
      muted_count: 2,
      items_skipped_depth: 3,
      skipped_connectors: [{ service: "slack", depth: "metadata_only" }],
    };
    const t = render([], o);
    expect(t).toContain("No likely secrets in code (filesystem).");
    expect(t).toContain("2 findings allowlisted in nimbus.toml");
    expect(t).toContain("slack indexes metadata only, so its content was not scanned");
  });
  it("escapes Gateway prose and tolerates a key like constructor", () => {
    const t = render([lf({ title: "*x*", pattern_category: "constructor" })]);
    expect(t).toContain("\\*x\\*");
    expect(t).toContain("(constructor)");
  });
});

describe("scanTitle", () => {
  it("names the scope", () => {
    expect(scanTitle(scope)).toBe("Secret scan — code (filesystem).md");
  });
});
describe("renderScan: how long ago, and how many", () => {
  const MIN = 60_000;
  it.each([
    [0, "just now"],
    [29 * MIN, "29 min ago"],
    [3 * 60 * MIN, "3 h ago"],
    [47 * 60 * MIN, "47 h ago"],
    [49 * 60 * MIN, "2 days ago"],
  ])("a scan %d ms old was %s", (age, words) => {
    expect(render([], { ...outcome, scanned_at_ms: now - age })).toContain(
      `- Scanned at: ${words} (`,
    );
  });

  it("counts one and several in words that fit", () => {
    expect(render([], { ...outcome, muted_count: 1, items_skipped_depth: 2 })).toContain(
      "- 1 finding allowlisted in nimbus.toml\n- 2 items skipped (metadata-only depth)",
    );
    expect(render([], { ...outcome, muted_count: 2, items_skipped_depth: 1 })).toContain(
      "- 2 findings allowlisted in nimbus.toml\n- 1 item skipped (metadata-only depth)",
    );
  });

  it("names a finding whose title is empty", () => {
    expect(render([lf({ title: " \n " })])).toContain("### (untitled) · filesystem · code");
  });
});
