import { describe, expect, it } from "vitest";
import { trimEndWhile, trimStartWhile } from "../../src/trim-chars.js";

const JUNK = /[?.!\s]/;

describe("trimStartWhile and trimEndWhile", () => {
  it.each(["", "a", "a?.!", "?.!a", " . a . ", "????", "é.\u00a0", "😀..", "..😀"])(
    "agree with an anchored class on %j",
    (s) => {
      expect(trimEndWhile(s, JUNK)).toBe(s.replace(/[?.!\s]+$/, ""));
      expect(trimStartWhile(s, JUNK)).toBe(s.replace(/^[?.!\s]+/, ""));
    },
  );

  it("stays linear on a long run that does not reach the end", () => {
    const s = `${".".repeat(200_000)}a`;
    const start = Date.now();
    expect(trimEndWhile(s, JUNK)).toBe(s);
    expect(Date.now() - start).toBeLessThan(200);
  });
});
