import { describe, expect, test } from "vitest";
import {
  describeFilters,
  parseSearchQuery,
  toSearchParams,
  withToken,
} from "../../src/search-query.js";

const now = new Date(2026, 11, 13, 12, 0, 0).getTime();
const DAY = 864e5;
const localStart = (y: number, m: number, d: number): number => new Date(y, m - 1, d).getTime();
const localEnd = (y: number, m: number, d: number): number =>
  new Date(y, m - 1, d, 23, 59, 59, 999).getTime();

describe("parseSearchQuery", () => {
  test.each([
    ["foo service:github bar", "foo bar", { service: "github" }],
    ["S:GitHub", "", { service: "GitHub" }],
    ["t:pr", "", { itemType: "pr" }],
    ["TODO: fix", "TODO: fix", {}],
    ["http://x", "http://x", {}],
    ["constructor: x", "constructor: x", {}],
    ["__proto__:y z", "__proto__:y z", {}],
    ['service:"my svc" q', "q", { service: "my svc" }],
    ['service:"my svc', "", { service: "my svc" }],
    ["service:", "", {}],
    ["s:a service:b", "", { service: "b" }],
  ])("%s", (text, name, expected) => {
    const p = parseSearchQuery(text, now);
    expect(p.name).toBe(name);
    expect(p.service).toBe((expected as { service?: string }).service);
    expect(p.itemType).toBe((expected as { itemType?: string }).itemType);
    expect(p.since).toBeUndefined();
    expect(p.errors).toEqual([]);
  });

  test("since durations", () => {
    expect(parseSearchQuery("since:7d", now).since).toEqual({
      kind: "duration",
      amount: 7,
      unit: "d",
      ms: now - 7 * DAY,
    });
    expect(parseSearchQuery("since:24H", now).since).toMatchObject({
      unit: "h",
      amount: 24,
      ms: now - 24 * 36e5,
    });
    expect(parseSearchQuery("since:2m", now).since?.ms).toBe(now - 60 * DAY);
  });

  test("dates are local", () => {
    expect(parseSearchQuery("since:2026-12-01", now).since).toEqual({
      kind: "date",
      text: "2026-12-01",
      ms: localStart(2026, 12, 1),
    });
    expect(parseSearchQuery("until:2026-12-10", now).until).toEqual({
      text: "2026-12-10",
      ms: localEnd(2026, 12, 10),
    });
  });

  test.each(["since:2026-02-31", "since:7x", "since:999999999999d", "since:0d"])(
    "%s is an error",
    (text) => {
      const p = parseSearchQuery(text, now);
      expect(p.since).toBeUndefined();
      expect(p.errors).toHaveLength(1);
    },
  );

  test("until parse error", () => {
    const p = parseSearchQuery("until:2026-02-31", now);
    expect(p.until).toBeUndefined();
    expect(p.errors).toHaveLength(1);
  });

  test("until before since drops both with one error", () => {
    const p = parseSearchQuery("since:2026-12-10 until:2026-12-01", now);
    expect(p.since).toBeUndefined();
    expect(p.until).toBeUndefined();
    expect(p.errors).toHaveLength(1);
  });
});

describe("toSearchParams", () => {
  test("omits absent keys, including empty name", () => {
    expect(toSearchParams(parseSearchQuery("service:x", now))).toEqual({ service: "x" });
    expect("name" in toSearchParams(parseSearchQuery("service:x", now))).toBe(false);
  });
  test("includes everything present", () => {
    expect(
      toSearchParams(parseSearchQuery("q t:pr since:2026-12-01 until:2026-12-10", now)),
    ).toEqual({
      name: "q",
      itemType: "pr",
      sinceMs: localStart(2026, 12, 1),
      untilMs: localEnd(2026, 12, 10),
    });
  });
});

describe("describeFilters", () => {
  test.each([
    ["foo", ""],
    ["service:github t:pr since:7d", "service github · type pr · last 7 days"],
    ["since:2026-12-01 until:2026-12-10", "since 2026-12-01 · until 2026-12-10"],
    ["since:24h", "last 24 hours"],
    ["since:1d", "last 1 day"],
    ["since:2w", "last 2 weeks"],
    ["since:3m", "last 3 months"],
  ])("%s", (text, expected) => {
    expect(describeFilters(parseSearchQuery(text, now))).toBe(expected);
  });
});

describe("withToken", () => {
  test.each([
    ["a s:x b", "service", "y z", 'a b service:"y z"'],
    ["a t:pr", "type", undefined, "a"],
    ["a t:pr", "type", "  ", "a"],
    ["q until:2026-12-10", "since", "7d", "q until:2026-12-10 since:7d"],
    ["a service:x t:pr", "service", "y", "a t:pr service:y"],
  ] as const)("%s", (text, key, value, expected) => {
    expect(withToken(text, key, value)).toBe(expected);
  });
});
