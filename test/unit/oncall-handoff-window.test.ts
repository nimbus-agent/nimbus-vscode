import { describe, expect, it } from "vitest";
import {
  FROM_PROMPT,
  handoffWindowItems,
  reopenTarget,
  SERVICE_PROMPT,
  UNTIL_PROMPT,
  validateHandoffService,
  validateHandoffTime,
} from "../../src/oncall/handoff-window.js";

describe("handoffWindowItems", () => {
  it("offers the fixed windows and custom, without the service item", () => {
    const items = handoffWindowItems({ includeService: false });
    expect(items.map((i) => [i.label, i.choice])).toEqual([
      ["Your shift, else the last 12 hours", { kind: "params", params: {} }],
      ["Last 24 hours", { kind: "params", params: { since: "-24h" } }],
      ["Last 3 days", { kind: "params", params: { since: "-3d" } }],
      ["Last 7 days", { kind: "params", params: { since: "-7d" } }],
      ["Custom…", { kind: "custom" }],
    ]);
  });

  it("adds the service item last when asked", () => {
    const items = handoffWindowItems({ includeService: true });
    expect(items).toHaveLength(6);
    expect(items[5]).toMatchObject({ label: "For one service…", choice: { kind: "service" } });
  });
});

describe("prompts", () => {
  it("are verbatim", () => {
    expect(FROM_PROMPT).toBe(
      "From — e.g. -36h, yesterday-09:00, 2026-12-14T08:00 (Gateway time zone)",
    );
    expect(UNTIL_PROMPT).toBe("Until — leave empty for now");
    expect(SERVICE_PROMPT).toBe("Service id, as configured in the Nimbus Gateway");
  });
});

describe("validateHandoffTime", () => {
  const strict = { allowEmpty: false };
  it("rejects empty unless allowed", () => {
    expect(validateHandoffTime("  ", strict)).toBe(
      "Enter a time, such as -36h or yesterday-09:00.",
    );
    expect(validateHandoffTime("", { allowEmpty: true })).toBeUndefined();
  });
  it("limits to 64 trimmed characters", () => {
    expect(validateHandoffTime("a".repeat(64), strict)).toBeUndefined();
    expect(validateHandoffTime("a".repeat(65), strict)).toBe("At most 64 characters.");
    expect(validateHandoffTime(` ${"a".repeat(64)} `, strict)).toBeUndefined();
  });
  it("refuses line breaks of every kind", () => {
    for (const br of ["\n", "\r", "\u0085", "\u2028", "\u2029"]) {
      expect(validateHandoffTime(`a${br}b`, strict)).toBe("One line only.");
      expect(validateHandoffTime(`a${br}b`, { allowEmpty: true })).toBe("One line only.");
    }
  });
  it("accepts a plain time", () => {
    expect(validateHandoffTime("-36h", strict)).toBeUndefined();
  });
});

describe("validateHandoffService", () => {
  it("checks empty, length and line breaks", () => {
    expect(validateHandoffService(" ")).toBe("Enter a service id.");
    expect(validateHandoffService("a".repeat(128))).toBeUndefined();
    expect(validateHandoffService("a".repeat(129))).toBe("At most 128 characters.");
    expect(validateHandoffService("a\nb")).toBe("One line only.");
    expect(validateHandoffService("a\u2028b")).toBe("One line only.");
  });
});

describe("reopenTarget", () => {
  it("picks until only for an until message", () => {
    expect(reopenTarget("oncall.handoff: until: bad")).toBe("until");
    expect(reopenTarget("oncall.handoff: since: bad")).toBe("since");
    expect(reopenTarget("oncall.handoff: window over 31 days")).toBe("since");
  });
});
