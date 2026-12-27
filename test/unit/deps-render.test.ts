import { readFileSync } from "node:fs";
import type { DepsAuditHistoryResult, DepsAuditRepo, DepsAuditVersion } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { safeExternalUrl } from "../../src/branch/safety.js";
import {
  emptyHistoryMessage,
  isEmptyHistory,
  packageHistoryTitle,
  renderPackageHistory,
} from "../../src/deps/render.js";

// The reply Gateway 12.14.0's own code produced, copied from @nimbus-dev/client's fixtures.
const CAPTURED = JSON.parse(
  readFileSync(new URL("./fixtures/deps-audit-history.json", import.meta.url), "utf8"),
) as DepsAuditHistoryResult;

const T0 = Date.UTC(2026, 11, 1);
const DAY = 86_400_000;

const version = (over: Partial<DepsAuditVersion> = {}): DepsAuditVersion => ({
  source: "merged_pr",
  version: "2.0.0",
  from: null,
  arrivedAtMs: T0,
  departedAtMs: null,
  ongoing: false,
  noLongerDeclared: false,
  lastSeenAtMs: null,
  spanMs: null,
  manifestPath: null,
  pr: null,
  incidents: [],
  incidentsKnown: true,
  ...over,
});

const repo = (v: DepsAuditVersion[], over: Partial<DepsAuditRepo> = {}): DepsAuditRepo => ({
  repoUrn: "github:acme/pay",
  root: null,
  owningServices: ["pay"],
  versions: v,
  versionsTotal: v.length,
  ...over,
});

const history = (over: Partial<DepsAuditHistoryResult> = {}): DepsAuditHistoryResult => ({
  kind: "deps_audit_history",
  pkg: "lodash",
  service: null,
  readAtMs: T0,
  repos: [],
  reposTotal: 0,
  mergedScanTruncated: false,
  localTruncated: false,
  gaps: [],
  markdown: "",
  ...over,
});

const render = (h: DepsAuditHistoryResult): string => renderPackageHistory(h, safeExternalUrl);
const one = (v: Partial<DepsAuditVersion>, r: Partial<DepsAuditRepo> = {}): string =>
  render(history({ repos: [repo([version(v)], r)], reposTotal: 1 }));

describe("renderPackageHistory", () => {
  test("the captured reply: each repository, version, pull request, incident and one line per gap reason", () => {
    const md = render(CAPTURED);
    expect(md).toContain("## github:acme/pay");
    expect(md).toContain("Services: pay");
    expect(md).toContain("## `/w/unlinked`");
    expect(md).toContain(
      "- `4.17.21` (from `4.17.20`) · merged pull request [#9 Bump lodash from 4.17.20 to 4.17.21](https://github.com/acme/pay/pull/9) in `package.json` · arrived 2026-11-21 · no later merged bump indexed",
    );
    expect(md).toContain("  - Incident 2026-11-22: Refunds failing (pay)");
    expect(md).toContain("· until 2026-11-21, 20 days");
    expect(md).toContain("  - No incident found within 7 days.");
    expect(md).toContain("Incidents not checked: no service owns this repository.");
    expect(md.match(/a past bump merged less than 7 days ago/g)).toHaveLength(1);
    expect(md).toContain("github:acme/pay package.json; /w/unlinked package.json");
  });

  test("says what a span and an incident are, and never that a version was deployed", () => {
    const md = render(CAPTURED);
    expect(md).toContain("not how long it was deployed");
    expect(md).toContain("timing, not cause");
    expect(md).toContain("without a model");
  });

  test("each state a version can be in", () => {
    const local = { source: "local_manifest" } as const;
    expect(one({ ...local, ongoing: true, spanMs: 3 * DAY })).toContain(
      "first seen by a sync 2026-12-01 · in the manifest at the last sync, 3 days",
    );
    expect(one({ ...local, noLongerDeclared: true, lastSeenAtMs: T0 + DAY })).toContain(
      "not seen at the latest sync, last seen 2026-12-02",
    );
    expect(one({ ...local, noLongerDeclared: true })).toMatch(/not seen at the latest sync\n/);
    expect(one(local)).toContain("end not known");
    expect(
      one({ ...local, departedAtMs: T0 + DAY, noLongerDeclared: true, spanMs: DAY }),
    ).toContain("until 2026-12-02, 24 hours, then the entry was removed");
    expect(one({ arrivedAtMs: null, departedAtMs: T0 + DAY })).toMatch(
      /arrival not known · until 2026-12-02\n/,
    );
    expect(one({ departedAtMs: T0, spanMs: 5 })).toContain("until 2026-12-01, under an hour");
    expect(one({ departedAtMs: T0, spanMs: 3_600_000 })).toContain("until 2026-12-01, 1 hour");
    expect(one({ source: "lock_file" })).toContain(
      "lock_file · arrived 2026-12-01 · end not known",
    );
  });

  test("incidents that may be incomplete are shown and said to be, and unknown is never none", () => {
    const incidents = [{ service: "pay", title: "Down", openedAtMs: T0 }];
    const partial = one({ incidents, incidentsKnown: false });
    expect(partial).toContain("Incident 2026-12-01: Down (pay)");
    expect(partial).toContain("There may be more incidents: not all could be checked.");
    const unknown = one({ incidentsKnown: false });
    expect(unknown).toContain("Incidents not known.");
    expect(unknown).not.toContain("No incident found");
  });

  test("counts what is cut, and says each truncation once", () => {
    const md = render(
      history({
        repos: [repo([version()], { versionsTotal: 60 })],
        reposTotal: 25,
        mergedScanTruncated: true,
        localTruncated: true,
        gaps: [
          { code: "history_scan_cap", reason: "scan cap reached", subject: null, count: null },
          { code: "x", reason: "some reason", subject: null, count: null },
          ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({
            code: "y",
            reason: "many",
            subject: `s${n}`,
            count: n === 1 ? 4 : null,
          })),
        ],
      }),
    );
    expect(md).toContain("1 of 60 versions shown, the newest.");
    expect(md).toContain("1 of 25 repositories shown.");
    expect(md).toContain("- The oldest merged dependency-bot pull requests were not read.");
    expect(md).toContain("- Some local manifest entries or history were not read.");
    expect(md).not.toContain("scan cap reached");
    expect(md).toMatch(/- some reason\n/);
    expect(md).toContain("- many: s1 (4); s2; s3; s4; s5 and 2 more");
  });

  test("third-party text stays one escaped line, with addresses replaced and unsafe links dropped", () => {
    const md = one(
      {
        version: "npm:react@18.2.0",
        from: "dana@example.com",
        pr: { number: 1, title: "x\n# [a](b) dana@example.com", url: "javascript:alert(1)" },
        incidents: [{ service: "pay", title: "ask\uE000 dana\uE000example.com", openedAtMs: T0 }],
      },
      { owningServices: ["<b>pay</b>"] },
    );
    expect(md).toContain("- `npm:react@18.2.0` (from `(an address)`)");
    expect(md).not.toContain("dana@example.com");
    expect(md).toContain("(an address)");
    expect(md).not.toMatch(/^# /m);
    expect(md).not.toContain("javascript:");
    expect(md).toContain("\\<\u2060b\\>pay\\<\u2060/b\\>");
  });

  test("only an @ before a whole version is spared", () => {
    for (const kept of ["a@1.2.3", "@acme/ui@^1.2.3-beta.1", "a@v1.2.3, then", "to a@1.2.3."]) {
      expect(one({ pr: { number: 1, title: kept, url: null } })).toContain(kept);
    }
    for (const gone of ["ops@v1.2.3.example.com", "ops@1.2.3-x.example.com", "ops@1.2.3com.org"]) {
      expect(one({ pr: { number: 1, title: gone, url: null } })).toContain("(an address)");
    }
  });

  test("a version may end in punctuation, never in more of a name", () => {
    const titled = (title: string): string => one({ pr: { number: 1, title, url: null } });
    for (const kept of [
      "a@~1.2.3",
      "a@1.2.3+build.7",
      "a@1.2.3-rc.1.2...",
      "a@1.2.3-x-",
      "a@10.20.30",
    ]) {
      expect(titled(kept)).not.toContain("(an address)");
    }
    for (const gone of [
      "ops@1.2.3-rc.1.example",
      "ops@1.2.3-rc.1a",
      "ops@1.2.3-rc+x.io",
      "ops@1.2.3-.io",
      "ops@1.2.3+",
      "ops@1.2.3..4a",
    ]) {
      expect(titled(gone)).toContain("(an address)");
    }
  });

  test("a long near miss of a version is read without stalling", () => {
    const long = 100_000;
    for (const title of [
      `ops@1.2.3-${"a".repeat(long)}+x`,
      `ops@1.2.3-a${".1".repeat(long)}+x`,
      `ops@1.2.${"3".repeat(long)}a`,
    ]) {
      expect(one({ pr: { number: 1, title, url: null } })).toContain("(an address)");
    }
  });

  test("an unowned repository, a rootless one and unreadable times", () => {
    expect(one({}, { owningServices: [] })).toContain("No service owns this repository.");
    expect(one({}, { repoUrn: null })).toContain("## `unknown folder`");
    const md = render(
      history({ readAtMs: 1e20, repos: [repo([version({ arrivedAtMs: 1e20 })])], reposTotal: 1 }),
    );
    expect(md).toMatch(/^Versions of `lodash`\.\n/);
    expect(md).toContain("arrived an unknown date");
  });

  test("no repositories but something unread says so", () => {
    const md = render(history({ localTruncated: true }));
    expect(md).toContain("No version of this package was found.");
    expect(md).toContain("## What is missing");
  });
});

test("isEmptyHistory is true only when nothing was found and nothing was left unread", () => {
  expect(isEmptyHistory(history())).toBe(true);
  const gap = { code: "x", reason: "r", subject: null, count: null };
  for (const over of [
    { gaps: [gap] },
    { mergedScanTruncated: true },
    { localTruncated: true },
    { reposTotal: 1 },
    { repos: [repo([])] },
  ]) {
    expect(isEmptyHistory(history(over))).toBe(false);
  }
});

test("the title and the empty message", () => {
  expect(packageHistoryTitle("@acme/ui")).toBe("Package history — @acmeui.md");
  expect(packageHistoryTitle("///")).toBe("Package history.md");
  expect(emptyHistoryMessage("lodash")).toContain("no version history for lodash");
});
