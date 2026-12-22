import { describe, expect, it } from "vitest";
import { codeUnitCompare, repoUrn, servicesForRepo } from "../../src/services/repo-urn.js";
import { serviceView } from "./helpers/service-view.js";

describe("repoUrn", () => {
  it("joins service and repo", () => {
    expect(repoUrn({ service: "github", repo: "acme/pay", host: "github.com" })).toBe(
      "github:acme/pay",
    );
  });
});

describe("servicesForRepo", () => {
  it("matches case-insensitively", () => {
    const s = serviceView({ id: "pay", repos: ["github:acme/pay"] });
    expect(servicesForRepo([s], "github:Acme/Pay")).toEqual([s]);
  });
  it("does not match a different repo path", () => {
    const s = serviceView({ id: "x", repos: ["gitlab:g/sub"] });
    expect(servicesForRepo([s], "gitlab:g/sub/r")).toEqual([]);
  });
  it("orders declared first, then id", () => {
    const urn = "github:a/b";
    const list = [
      serviceView({ id: "b", declared: true, repos: [urn] }),
      serviceView({ id: "a", declared: false, repos: [urn] }),
      serviceView({ id: "c", declared: true, repos: [urn] }),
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
