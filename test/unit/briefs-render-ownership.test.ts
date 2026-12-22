// Rendering the ownership brief.

import type { OwnershipBrief } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { renderOwnership } from "../../src/briefs/render.js";
import { BASE } from "./helpers/briefs-render-base.js";

describe("renderOwnership", () => {
  const coverage = {
    lastPassAt: null,
    lastDurationMs: 0,
    rootsTotal: 3,
    rootsCovered: 2,
    rootsWithRemote: 2,
    filesCovered: 40,
    filesExcluded: 1,
    servicesBound: 2,
    ownersEmitted: 5,
    entitiesReaped: 0,
  };
  const view = (over: Partial<NonNullable<OwnershipBrief["target"]>> = {}) => ({
    kind: "source_file" as const,
    displayPath: "src/pay.ts",
    owners: [
      { externalId: "p1", label: "Ada", share: 0.62, resolved: true },
      { externalId: "git:b@x.io", label: "b@x.io", share: 0.2, resolved: false },
    ],
    ownerCount: 2,
    ownersAboveFloor: 2,
    truncated: false,
    ...over,
  });
  const ownership = (over: Partial<OwnershipBrief> = {}): OwnershipBrief =>
    ({
      ...BASE,
      kind: "ownership",
      query: { path: "src/pay.ts", service: null, itemUrl: null },
      target: view(),
      parentDirectory: null,
      service: null,
      coverage,
      ...over,
    }) as OwnershipBrief;

  test("escapes a hostile owner label and keeps a hostile path in its code span", () => {
    const base = ownership();
    const target = base.target;
    if (target === null) throw new Error("fixture has a target");
    const out = renderOwnership(
      ownership({
        target: {
          ...target,
          displayPath: "a`b\n\n# x",
          owners: [
            { externalId: "e", label: "[x](command:nimbus.evil)", share: 1, resolved: true },
          ],
        },
        service: { ambiguous: ["s`1"] },
      }),
    );
    expect(out).toContain("\\[x\\]");
    expect(out).not.toContain("[x](");
    expect(out).toContain("``a`b # x``");
    expect(out).not.toContain("\n# x");
    expect(out).toContain("``s`1``");
  });

  test("shows the target, its owners with their share, and coverage", () => {
    const out = renderOwnership(ownership());
    expect(out).toContain("`src/pay.ts`");
    expect(out).toContain("Ada");
    expect(out).toContain("62%");
    expect(out).toContain("b@x.io");
    expect(out).toContain("2 of 3 roots");
  });

  test("a null target says the path resolved to nothing in the index", () => {
    expect(renderOwnership(ownership({ target: null }))).toContain(
      "resolved to nothing in the index",
    );
  });

  test("names a single service's owners", () => {
    const out = renderOwnership(
      ownership({
        service: {
          id: "payments",
          owners: [{ value: "team-pay", source: "declared" } as never],
        },
      }),
    );
    expect(out).toContain("payments");
    expect(out).toContain("team-pay");
  });

  test("lists every service of an ambiguous binding rather than picking one", () => {
    const out = renderOwnership(ownership({ service: { ambiguous: ["a-svc", "b-svc"] } }));
    expect(out).toContain("a-svc");
    expect(out).toContain("b-svc");
    expect(out).toMatch(/more than one/i);
  });

  test("renders a CODEOWNERS match with its rule line", () => {
    const out = renderOwnership(
      ownership({
        codeowners: {
          status: "found",
          owners: ["@acme/pay"],
          file: ".github/CODEOWNERS",
          line: 7,
          lines: [7],
        },
      }),
    );
    expect(out).toContain("@acme/pay");
    expect(out).toContain(".github/CODEOWNERS");
    expect(out).toContain("7");
  });

  test("only no_match is worded as unowned", () => {
    const noMatch = renderOwnership(
      ownership({ codeowners: { status: "no_match", file: "CODEOWNERS" } }),
    );
    expect(noMatch).toMatch(/no CODEOWNERS rule matches/i);
    for (const status of [
      "no_file",
      "not_fetched",
      "not_bound",
      "unsupported_provider",
      "no_repo",
    ] as const) {
      const out = renderOwnership(ownership({ codeowners: { status } }));
      expect(out).not.toMatch(/unowned|no owner/i);
      expect(out).toMatch(/not (checked|determined)|could not/i);
    }
    const failed = renderOwnership(
      ownership({ codeowners: { status: "fetch_failed", detail: "HTTP 502" } }),
    );
    expect(failed).toContain("HTTP 502");
    expect(failed).not.toMatch(/unowned/i);
  });

  test("omits the CODEOWNERS section when the Gateway did not send it", () => {
    expect(renderOwnership(ownership())).not.toContain("CODEOWNERS");
    expect(renderOwnership(ownership({ codeowners: null }))).not.toContain("CODEOWNERS");
  });

  test("ends with the gaps footer", () => {
    const out = renderOwnership(
      ownership({ gaps: [{ category: "empty_index", detail: "no remote" } as never] }),
    );
    expect(out).toContain("_Data gaps: no remote_");
  });
});
