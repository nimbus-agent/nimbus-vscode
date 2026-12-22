import { describe, expect, test } from "vitest";

import { formatAge } from "../../src/sidebar/relative-time.js";

const DAY = 86_400_000;

describe("formatAge", () => {
  test.each([
    [-1, "in the future"],
    [0, "today"],
    [DAY - 1, "today"],
    [DAY, "1 day ago"],
    [29 * DAY, "29 days ago"],
    [30 * DAY, "1 month ago"],
    [364 * DAY, "12 months ago"],
    [365 * DAY, "1 year ago"],
    [800 * DAY, "2 years ago"],
  ])("%s ms reads %s", (delta, text) => {
    expect(formatAge(delta)).toBe(text);
  });
});
