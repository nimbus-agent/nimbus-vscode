import { describe, expect, it } from "vitest";
import {
  AGENT_CHOICE_CAVEAT,
  agentChoices,
  compareMeta,
  countProblem,
  validateCompareQuestion,
} from "../../src/compare/picks.js";

describe("validateCompareQuestion", () => {
  it("blank and too long are refused", () => {
    expect(validateCompareQuestion("  ")).toBeDefined();
    expect(validateCompareQuestion("a".repeat(4001))).toBeDefined();
    expect(validateCompareQuestion("a".repeat(4000))).toBeUndefined();
  });
});

describe("agentChoices", () => {
  it("Default agent first; malformed and duplicate ids skipped and counted; labels escaped", () => {
    const { items, skipped } = agentChoices([
      { id: "support", label: "$(bell) Support" },
      { id: "support", label: "again" },
      { id: "-bad" },
      { id: "has space" },
      "not an object",
      { label: "no id" },
      { id: "code.v2:x" },
    ]);
    expect(items.map((i) => i.agent)).toEqual([undefined, "support", "code.v2:x"]);
    expect(items[0]?.display).toBe("Default agent (the Gateway's default)");
    expect(items[1]?.label).toBe(String.raw`\$(bell) Support`);
    expect(items[1]?.display).toBe("$(bell) Support (support)");
    expect(items[2]?.label).toBe("code.v2:x");
    expect(skipped).toBe(5);
    expect(agentChoices(undefined)).toEqual({
      items: [expect.objectContaining({ agent: undefined })],
      skipped: 0,
    });
  });
});

describe("countProblem and compareMeta", () => {
  it("two to four", () => {
    expect(countProblem(1)).toBeDefined();
    expect(countProblem(2)).toBeUndefined();
    expect(countProblem(4)).toBeUndefined();
    expect(countProblem(5)).toBeDefined();
  });

  it("names every agent and the number of requests", () => {
    const { items } = agentChoices([{ id: "a" }, { id: "b" }]);
    const meta = compareMeta(items);
    expect(meta.action).toBe("Compare Agents");
    expect(meta.title).toBe("Send this to 3 Nimbus agents?");
    expect(meta.inputs).toEqual(["Default agent (the Gateway's default)", "a (a)", "b (b)"]);
    expect(meta.omissions.join(" ")).toContain("3 separate requests");
    expect(meta.files).toEqual([]);
  });

  it("says an unknown agent is answered by the default, and that the tab names who answered", () => {
    const { items } = agentChoices([{ id: "a" }]);
    expect(compareMeta(items).omissions).toContain(AGENT_CHOICE_CAVEAT);
  });
});
