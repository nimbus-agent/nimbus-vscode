import { describe, expect, it } from "vitest";
import { isEmailShaped, nameOr } from "../../src/email-shaped.js";

describe("isEmailShaped", () => {
  it.each(["alice@acme.com", " alice@acme.com ", "Alice <alice@acme.com>"])("true: %s", (s) => {
    expect(isEmailShaped(s)).toBe(true);
  });
  it.each(["@payments", "group:default/payments", "a@b", ""])("false: %j", (s) => {
    expect(isEmailShaped(s)).toBe(false);
  });
});

describe("nameOr", () => {
  it.each([null, "  ", "x@y.io"])("falls back for %j", (n) => {
    expect(nameOr(n, "someone")).toBe("someone");
  });
  it("keeps a real name", () => {
    expect(nameOr("Dana", "someone")).toBe("Dana");
  });
});
