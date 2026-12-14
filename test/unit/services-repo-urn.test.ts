import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { codeUnitCompare, repoUrn, servicesForRepo } from "../../src/services/repo-urn.js";

function svc(over: Partial<ServiceView> & { id: string }): ServiceView {
  return {
    declared: false,
    sources: [],
    repos: [],
    owners: [],
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "none",
    notes: [],
    ...over,
  } as ServiceView;
}

describe("repoUrn", () => {
  it("joins service and repo", () => {
    expect(repoUrn({ service: "github", repo: "acme/pay", host: "github.com" })).toBe(
      "github:acme/pay",
    );
  });
});

describe("servicesForRepo", () => {
  it("matches case-insensitively", () => {
    const s = svc({ id: "pay", repos: ["github:acme/pay"] });
    expect(servicesForRepo([s], "github:Acme/Pay")).toEqual([s]);
  });
  it("does not match a different repo path", () => {
    const s = svc({ id: "x", repos: ["gitlab:g/sub"] });
    expect(servicesForRepo([s], "gitlab:g/sub/r")).toEqual([]);
  });
  it("orders declared first, then id", () => {
    const urn = "github:a/b";
    const list = [
      svc({ id: "b", declared: true, repos: [urn] }),
      svc({ id: "a", declared: false, repos: [urn] }),
      svc({ id: "c", declared: true, repos: [urn] }),
    ];
    expect(servicesForRepo(list, urn).map((s) => s.id)).toEqual(["b", "c", "a"]);
  });
});

describe("codeUnitCompare", () => {
  it("compares by code unit", () => {
    expect(codeUnitCompare("a", "b")).toBe(-1);
    expect(codeUnitCompare("b", "a")).toBe(1);
    expect(codeUnitCompare("a", "a")).toBe(0);
  });
});
