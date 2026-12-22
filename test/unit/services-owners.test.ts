import { describe, expect, it } from "vitest";
import { ownerSummary, ownersLine } from "../../src/services/owners.js";
import { serviceView } from "./helpers/service-view.js";

describe("ownersLine", () => {
  it("lists owners with their source", () => {
    const s = serviceView({
      id: "pay",
      owners: [{ value: "team-payments", source: "CODEOWNERS" }],
    });
    expect(ownersLine(s)).toBe("pay — owners: team-payments (CODEOWNERS)");
  });
  it("says no owner recorded when codeowners was read", () => {
    for (const codeowners of ["found", "none"]) {
      expect(ownersLine(serviceView({ id: "pay", codeowners })).endsWith("no owner recorded")).toBe(
        true,
      );
    }
  });
  it("never says unowned when the state is unknown", () => {
    const outs: string[] = [];
    for (const codeowners of [
      "found",
      "none",
      "fetch failed",
      "not fetched",
      "unsupported provider",
    ]) {
      outs.push(ownersLine(serviceView({ id: "pay", codeowners })));
    }
    for (const codeowners of ["fetch failed", "not fetched", "unsupported provider"]) {
      expect(
        ownersLine(serviceView({ id: "pay", codeowners })).endsWith(
          `owner unknown — CODEOWNERS ${codeowners}`,
        ),
      ).toBe(true);
    }
    for (const o of outs) expect(o).not.toContain("unowned");
  });
});

describe("ownerSummary", () => {
  it("is undefined for none", () => {
    expect(ownerSummary([])).toBeUndefined();
  });
  it("counts the rest", () => {
    const list = [serviceView({ id: "a" }), serviceView({ id: "b" }), serviceView({ id: "c" })];
    expect(ownerSummary(list)?.endsWith(" · +2 more")).toBe(true);
  });
  it("is just the line for one", () => {
    expect(ownerSummary([serviceView({ id: "a" })])).toBe(ownersLine(serviceView({ id: "a" })));
  });
});
