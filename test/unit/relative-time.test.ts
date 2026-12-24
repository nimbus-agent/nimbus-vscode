import { afterEach, describe, expect, it, vi } from "vitest";

import {
  formatLocalDateTime,
  formatTabTime,
  formatTimeUntil,
  formatWallTime,
  localDateStamp,
} from "../../src/sidebar/relative-time.js";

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

describe("formatTimeUntil", () => {
  const NOW = 1_800_000_000_000;
  it("counts down in the largest whole unit", () => {
    expect(formatTimeUntil(NOW, NOW + 1)).toBe("in 1s");
    expect(formatTimeUntil(NOW, NOW + 40_000)).toBe("in 40s");
    expect(formatTimeUntil(NOW, NOW + 59_001)).toBe("in 1m");
    expect(formatTimeUntil(NOW, NOW + 9 * 60_000)).toBe("in 9m");
    expect(formatTimeUntil(NOW, NOW + 2 * 3_600_000)).toBe("in 2h");
    expect(formatTimeUntil(NOW, NOW + 3 * 86_400_000)).toBe("in 3d");
  });
  it("calls a time already reached due, never just now or ago", () => {
    expect(formatTimeUntil(NOW, NOW)).toBe("due now");
    expect(formatTimeUntil(NOW, NOW - 5 * 60_000)).toBe("due now");
    expect(formatTimeUntil(NOW, Number.NaN)).toBe("due now");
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

describe("formatLocalDateTime / localDateStamp", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("labels a past instant by its date, never relative", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at(16, 7, 30));
    expect(formatLocalDateTime(at(14, 7, 30))).toBe("Mon 14 Dec 07:30");
    expect(localDateStamp(at(14, 7, 30))).toBe("2026-12-14");
  });
  it("reads an invalid instant as unknown / undefined", () => {
    expect(formatLocalDateTime(Number.NaN)).toBe("unknown");
    expect(formatLocalDateTime(9e15)).toBe("unknown");
    expect(localDateStamp(Number.NaN)).toBeUndefined();
    expect(localDateStamp(Number.POSITIVE_INFINITY)).toBeUndefined();
  });
});
