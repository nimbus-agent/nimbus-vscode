import { describe, expect, it } from "vitest";
import { isRuleId, standingErrorToken } from "../../src/standing/client.js";

describe("standingErrorToken", () => {
  it("reads data.code first", () => {
    expect(
      standingErrorToken({
        code: -32001,
        message: "no such rule",
        data: { code: "ERR_STANDING_NOT_FOUND" },
      }),
    ).toBe("ERR_STANDING_NOT_FOUND");
  });
  it("falls back to the message's token", () => {
    expect(standingErrorToken(new Error("ERR_STANDING_BAD_ID: bad"))).toBe("ERR_STANDING_BAD_ID");
    expect(standingErrorToken(new Error("boom"))).toBeUndefined();
  });
});

describe("isRuleId", () => {
  it("sr_ and 16 lowercase hex digits only", () => {
    expect(isRuleId("sr_0123456789abcdef")).toBe(true);
    expect(isRuleId("sr_0123456789ABCDEF")).toBe(false);
    expect(isRuleId("sr_0123")).toBe(false);
    expect(isRuleId("sr_0123456789abcdef ")).toBe(false);
  });
});
