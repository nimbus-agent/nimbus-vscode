import { describe, expect, it } from "vitest";
import { formatWallTime } from "../../src/sidebar/relative-time.js";
import {
  orderRules,
  ruleDescription,
  ruleIcon,
  ruleLabel,
  ruleTooltip,
  suggestionDescription,
  suggestionLabel,
  suggestionTooltip,
} from "../../src/standing/rows.js";
import { DAY, NOW, rule, suggestion } from "./standing-fixtures.js";

describe("orderRules", () => {
  it("live, then paused, then the rest; newest first within a state", () => {
    const rs = [
      rule({ id: "a", state: "revoked", createdAt: 5 }),
      rule({ id: "b", state: "paused", createdAt: 1 }),
      rule({ id: "c", state: "live", createdAt: 1 }),
      rule({ id: "d", state: "live", createdAt: 9 }),
      rule({ id: "e", state: "weird", createdAt: 9 }),
      rule({ id: "f", state: "expired", createdAt: 7 }),
    ];
    expect(orderRules(rs).map((r) => r.id)).toEqual(["d", "c", "b", "e", "f", "a"]);
  });
});

describe("rule rows", () => {
  it("labels by workflow and one-based step, deleted workflows included", () => {
    expect(ruleLabel(rule())).toBe("nightly-report · step 2");
    expect(ruleLabel(rule({ workflowName: null, stepIndex: 0 }))).toBe("deleted workflow · step 1");
    expect(ruleLabel(rule({ workflowName: "a\nb" }))).toBe("a b · step 2");
  });

  it("describes a live rule by use and expiry, others by state", () => {
    expect(ruleDescription(rule(), NOW)).toBe(
      `live · 2 of 5 actions · expires ${formatWallTime(NOW, NOW + 3 * DAY)}`,
    );
    expect(ruleDescription(rule({ state: "paused" }), NOW)).toBe("paused");
    expect(ruleDescription(rule({ state: "exhausted" }), NOW)).toBe("exhausted");
  });

  it("an icon per state", () => {
    expect(ruleIcon("live")).toBe("pass");
    expect(ruleIcon("paused")).toBe("debug-pause");
    expect(ruleIcon("revoked")).toBe("circle-slash");
    expect(ruleIcon("expired")).toBe("history");
    expect(ruleIcon("exhausted")).toBe("history");
    expect(ruleIcon("other")).toBe("question");
  });

  it("the tooltip names the action, the tool, the window and the last fire", () => {
    const t = ruleTooltip(rule(), NOW);
    expect(t).toContain("slack.post");
    expect(t).toContain("slack_post_message");
    expect(t).toContain("any time");
    expect(t).toContain("last fired");
    const w = ruleTooltip(
      rule({
        window: { days: [1], from: "06:00", to: "10:00", tz: "UTC", label: "Mon 06:00–10:00" },
        lastFiredAt: null,
      }),
      NOW,
    );
    expect(w).toContain("Mon 06:00–10:00");
    expect(w).toContain("never fired");
  });
});

describe("suggestion rows", () => {
  it("label, streak and the terminal hint", () => {
    expect(suggestionLabel(suggestion())).toBe("nightly-report · post summary");
    expect(suggestionDescription(suggestion())).toBe("approved 4 times in a row");
    expect(suggestionDescription(suggestion({ streak: 1 }))).toBe("approved 1 time in a row");
    expect(suggestionTooltip(suggestion())).toContain("at the terminal");
  });
});
