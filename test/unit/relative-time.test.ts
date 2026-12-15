import { describe, expect, it } from "vitest";

import { formatTabTime, formatWallTime } from "../../src/sidebar/relative-time.js";

const at = (day: number, h: number, m = 0): number => new Date(2026, 11, day, h, m).getTime();

describe("formatWallTime", () => {
  it("shows HH:MM later today", () => {
    expect(formatWallTime(at(15, 10), at(15, 18))).toBe("18:00");
  });
  it("says tomorrow on the next local date", () => {
    expect(formatWallTime(at(15, 10), at(16, 9))).toBe("tomorrow 09:00");
    expect(formatWallTime(at(15, 23, 50), at(16, 0, 30))).toBe("tomorrow 00:30");
  });
  it("shows the weekday and date further out", () => {
    expect(formatWallTime(at(15, 10), at(21, 9))).toBe("Mon 21 Dec 09:00");
  });
  it("falls back to relative for a past time", () => {
    expect(formatWallTime(at(15, 10), at(15, 9))).toBe("1h ago");
  });
});

describe("formatTabTime", () => {
  it("reads null as unknown", () => {
    expect(formatTabTime(at(15, 10), null)).toBe("unknown");
  });
  it("appends the ISO instant", () => {
    const ms = at(15, 18);
    expect(formatTabTime(at(15, 10), ms)).toBe(`18:00 (${new Date(ms).toISOString()})`);
  });
});

describe("an invalid instant", () => {
  const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 9e15];
  it.each(bad)("formatWallTime(%s) reads unknown", (ms) => {
    expect(formatWallTime(at(15, 10), ms)).toBe("unknown");
  });
  it.each(bad)("formatTabTime(%s) reads unknown, no RangeError", (ms) => {
    expect(formatTabTime(at(15, 10), ms)).toBe("unknown");
  });
});
