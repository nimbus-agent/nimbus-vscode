import type { OncallNowResult, OncallShiftView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { type ChipInput, chipName, formatOncallChip } from "../../src/oncall/chip.js";
import { ONCALL_STALE_MS } from "../../src/oncall/now-cache.js";
import { shiftParts, sourceAgeLine, sourceLabel } from "../../src/oncall/text.js";

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();
const at = (h: number, m = 0): number => new Date(2026, 11, 15, h, m, 0).getTime();

function shift(over: Partial<OncallShiftView> = {}): OncallShiftView {
  return {
    source: "pagerduty",
    userName: "Dana Ruiz",
    userEmail: null,
    policyName: null,
    scheduleName: "Payments primary",
    level: 1,
    startMs: null,
    endMs: at(18),
    isMe: false,
    serviceNames: [],
    serviceIds: [],
    ...over,
  };
}

function result(over: Partial<OncallNowResult> = {}): OncallNowResult {
  return {
    status: "ok",
    asOfMs: NOW - 180_000,
    query: null,
    resolvedVia: null,
    youAreOnCall: false,
    sources: [{ source: "pagerduty", oldestFetchedMs: NOW - 60_000, stale: false }],
    shifts: [shift()],
    next: [],
    known: [],
    gaps: [],
    ...over,
  };
}

function input(r: OncallNowResult, over: Partial<ChipInput> = {}): ChipInput {
  return {
    enabled: true,
    connected: true,
    read: { kind: "ok", result: r, at: NOW },
    lastGood: undefined,
    ...over,
  };
}

const chip = (r: OncallNowResult, over: Partial<ChipInput> = {}) =>
  formatOncallChip(input(r, over), NOW);

describe("text helpers", () => {
  it("sourceLabel", () => {
    expect(sourceLabel("pagerduty")).toBe("PagerDuty");
    expect(sourceLabel("jsm")).toBe("Jira Service Management");
    expect(sourceLabel("x\ny")).toBe("x y");
  });
  it("shiftParts", () => {
    const o = { me: "You", text: (s: string) => s, time: (ms: number) => `t${ms}`, schedule: true };
    expect(shiftParts(shift(), { ...o, untilMs: 5 })).toEqual([
      "Dana Ruiz",
      "Payments primary",
      "level 1",
      "until t5",
    ]);
    expect(
      shiftParts(shift({ isMe: true, scheduleName: null, policyName: "Pol", level: null }), {
        ...o,
        fromMs: null,
        services: [],
      }),
    ).toEqual(["You", "Pol", "no service mapped"]);
    expect(
      shiftParts(shift({ scheduleName: null }), { ...o, schedule: false, services: ["a", "b"] }),
    ).toEqual(["Dana Ruiz", "level 1", "a, b"]);
    expect(shiftParts(shift({ scheduleName: null }), o)[1]).toBe("no schedule name");
  });
  it("sourceAgeLine", () => {
    const s = { source: "pagerduty", oldestFetchedMs: NOW - 7_200_000, stale: true };
    expect(sourceAgeLine(s, NOW, "tooltip")).toBe(
      "PagerDuty schedules last fetched 2h ago — may be out of date.",
    );
    expect(sourceAgeLine({ ...s, oldestFetchedMs: null }, NOW, "tooltip")).toBe(
      "PagerDuty schedules never fetched — may be out of date.",
    );
    expect(sourceAgeLine({ ...s, stale: false }, NOW, "tooltip")).toBeUndefined();
    expect(sourceAgeLine(s, NOW, "tab")).toBe(
      "PagerDuty schedules fetched 2h ago — older than an hour, may be out of date",
    );
    expect(sourceAgeLine({ ...s, stale: false }, NOW, "tab")).toBe(
      "PagerDuty schedules fetched 2h ago",
    );
    expect(sourceAgeLine({ ...s, oldestFetchedMs: null }, NOW, "tab")).toBe(
      "PagerDuty schedules never fetched",
    );
  });
});

describe("hidden", () => {
  it("hides for every no-show row", () => {
    expect(chip(result(), { enabled: false })).toBeUndefined();
    expect(chip(result(), { connected: false })).toBeUndefined();
    expect(chip(result(), { read: undefined })).toBeUndefined();
    expect(chip(result(), { read: { kind: "unsupported", message: "x" } })).toBeUndefined();
    expect(chip(result(), { read: { kind: "disconnected" } })).toBeUndefined();
    expect(chip(result({ status: "no_data" }))).toBeUndefined();
    expect(chip(result({ status: "no_match" }))).toBeUndefined();
    expect(
      chip(result(), { read: { kind: "failed", message: "boom", code: undefined } }),
    ).toBeUndefined();
  });
});

describe("text and colour", () => {
  it("you are on call, even when shifts[0] is someone else", () => {
    const v = chip(result({ youAreOnCall: true }));
    expect(v?.text).toBe("$(bell) On call");
    expect(v?.backgroundColor).toBeUndefined();
    expect(v).toHaveProperty("backgroundColor");
    expect(v?.command).toBe("nimbus.showOncallHandoff");
  });
  it("names", () => {
    expect(chip(result({ shifts: [shift(), shift({ userName: "Dana Ruiz" })] }))?.text).toBe(
      "$(bell) Dana Ruiz",
    );
    expect(chip(result({ shifts: [shift(), shift({ userName: "Lee" })] }))?.text).toBe(
      "$(bell) 2 on call",
    );
  });
  it("ok with no shifts is never Nobody", () => {
    const v = chip(result({ shifts: [] }));
    expect(v?.text).toBe("$(bell) On call: no shift listed $(warning)");
    expect(v?.text).not.toContain("Nobody");
    expect(v?.tooltip).toContain("The Gateway reported someone on call but listed no shift.");
  });
  it("none_on_call", () => {
    const v = chip(result({ status: "none_on_call", shifts: [] }));
    expect(v?.text).toBe("$(bell-slash) Nobody on call");
    expect(v?.backgroundColor).toEqual({ id: "statusBarItem.warningBackground" });
  });
  it("other statuses", () => {
    expect(chip(result({ status: "paused" }))?.text).toBe("$(bell) On call: paused");
    expect(chip(result({ status: "$(x)" }))?.text).toBe("$(bell) On call: \\$(x)");
  });
  it("names are escaped, one line, clamped", () => {
    expect(chip(result({ shifts: [shift({ userName: "$(alert) Admin" })] }))?.text).toBe(
      "$(bell) \\$(alert) Admin",
    );
    const v = chip(result({ shifts: [shift({ userName: `a\n\u202e${"b".repeat(300)}` })] }));
    expect(v?.text).not.toMatch(/[\n\u202e]/);
    expect(v?.text).toBe(`$(bell) a ${"b".repeat(38)}…`);
    expect(chipName("$(a)")).toBe("\\$(a)");
  });
});

describe("warnings", () => {
  const stale = [{ source: "pagerduty", oldestFetchedMs: NOW - 7_200_000, stale: true }];
  it("stale source", () => {
    const v = chip(result({ sources: stale }));
    expect(v?.text).toBe("$(bell) Dana Ruiz $(warning)");
    expect(v?.tooltip).toContain("PagerDuty schedules last fetched 2h ago — may be out of date.");
    const n = chip(result({ sources: [{ ...stale[0]!, oldestFetchedMs: null }] }));
    expect(n?.tooltip).toContain("PagerDuty schedules never fetched — may be out of date.");
  });
  it("failed read over last good", () => {
    const good = { result: result(), at: NOW - 600_000 };
    const v = formatOncallChip(
      input(result(), {
        read: { kind: "failed", message: "boom", code: undefined },
        lastGood: good,
      }),
      NOW,
    );
    expect(v?.text).toBe("$(bell) Dana Ruiz $(warning)");
    expect(v?.tooltip).toContain("Could not refresh: boom — showing what was read 10m ago.");
    const old = formatOncallChip(
      input(result(), {
        read: { kind: "failed", message: "boom", code: undefined },
        lastGood: { result: result(), at: NOW - ONCALL_STALE_MS - 1 },
      }),
      NOW,
    );
    expect(old).toBeUndefined();
  });
  it("at most one trailing warning", () => {
    const v = formatOncallChip(
      input(result(), {
        read: { kind: "failed", message: "boom", code: undefined },
        lastGood: { result: result({ sources: stale, shifts: [] }), at: NOW - 1000 },
      }),
      NOW,
    );
    expect(v?.text).toBe("$(bell) On call: no shift listed $(warning)");
    expect(v?.text.match(/\$\(warning\)/g)).toHaveLength(1);
  });
});

describe("tooltip", () => {
  it("lists shifts, next, gaps and the click line", () => {
    const v = chip(
      result({
        shifts: [
          shift(),
          shift({
            isMe: true,
            userName: "Me",
            scheduleName: null,
            policyName: "Pol",
            source: "jsm",
            endMs: null,
            level: 2,
          }),
        ],
        next: [
          shift({ userName: "Lee Park", startMs: at(18), endMs: null }),
          shift({ userName: "Other" }),
        ],
        gaps: ["a\nb"],
      }),
    );
    expect(v?.tooltip.split("\n")).toEqual([
      "On call now (as of 3m ago):",
      "  Dana Ruiz — Payments primary, level 1, until 18:00",
      "  You — Pol, level 2",
      "Next: Lee Park — Payments primary, level 1, from 18:00",
      "a b",
      "Click for the shift handoff.",
    ]);
  });
  it("none_on_call lists at most 3 next", () => {
    const next = [1, 2, 3, 4].map((i) => shift({ userName: `U${i}`, startMs: at(18) }));
    const lines = chip(result({ status: "none_on_call", shifts: [], next }))?.tooltip.split("\n");
    expect(lines).toContain("Next on call:");
    expect(lines?.filter((l) => l.startsWith("  U"))).toHaveLength(3);
  });
  it("caps at 10 shifts", () => {
    const shifts = Array.from({ length: 12 }, (_, i) => shift({ userName: `P${i}` }));
    const lines = chip(result({ shifts }))?.tooltip.split("\n") ?? [];
    expect(lines.filter((l) => l.startsWith("  P"))).toHaveLength(10);
    expect(lines).toContain("and 2 more — Show Who Is On Call lists them all.");
  });
});
