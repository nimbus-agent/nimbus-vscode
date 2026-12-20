import { describe, expect, it } from "vitest";
import { isEmailShaped, nameOr } from "../../src/email-shaped.js";

// The old `/[^\s@]+@[^\s@]+\.[^\s@]+/`, spelled out by brute force so the
// backtracking pattern itself appears nowhere in the repository.
function pattern(s: string): boolean {
  const word = (c: string | undefined): boolean => c !== undefined && c !== "@" && !/\s/.test(c);
  for (let at = 1; at < s.length; at++) {
    if (s[at] !== "@" || !word(s[at - 1])) continue;
    for (let dot = at + 2; dot < s.length - 1; dot++) {
      if (!word(s[dot - 1])) break;
      if (s[dot] === "." && word(s[dot + 1])) return true;
    }
  }
  return false;
}

// The owner rule: an address is never shown, so one split by whitespace or an invisible
// character counts too. The expected value is the old pattern on the string as written,
// or on the string with whitespace, controls and format characters deleted.
function reference(s: string): boolean {
  return pattern(s) || pattern(s.replace(/[\s\p{Cc}\p{Cf}]/gu, ""));
}

describe("isEmailShaped", () => {
  it.each(["alice@acme.com", " alice@acme.com ", "Alice <alice@acme.com>"])("true: %s", (s) => {
    expect(isEmailShaped(s)).toBe(true);
  });
  it.each(["@payments", "group:default/payments", "a@b", ""])("false: %j", (s) => {
    expect(isEmailShaped(s)).toBe(false);
  });
  it.each([
    "a@.b",
    "a@b.",
    "a@b. c",
    "a @b.c",
    "a@@b.c",
    "a@b@c",
    "x a@b.c y",
    "a@b@c.d",
    "a@b\t.c",
    "a@b.c\u00a0",
    "\u00a0a@b.c",
    "a\u2003@b.c",
  ])("agrees with the old pattern: %j", (s) => {
    expect(isEmailShaped(s)).toBe(reference(s));
  });
  it("agrees with the old pattern on every string of up to 6 of `a . @ space`", () => {
    const alphabet = ["a", ".", "@", " "];
    let strings = [""];
    for (let len = 1; len <= 6; len++) {
      strings = strings.flatMap((p) => alphabet.map((c) => p + c));
      for (const s of strings) expect(isEmailShaped(s), JSON.stringify(s)).toBe(reference(s));
    }
  });
  it("many short runs before a dot elsewhere stay linear", () => {
    const s = "a@b ".repeat(20_000);
    const start = Date.now();
    expect(isEmailShaped(s)).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });
  it("a long a@a@a@… string returns quickly", () => {
    const s = "a@".repeat(20_000);
    const start = Date.now();
    expect(isEmailShaped(s)).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });
  it("a 10,000-character string with no dot returns quickly", () => {
    const s = `a@${"b".repeat(9_998)}`;
    expect(s).toHaveLength(10_000);
    const start = Date.now();
    expect(isEmailShaped(s)).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });
  it("finds an address after a long run of @-separated words", () => {
    expect(isEmailShaped(`${"a@".repeat(5_000)}b.c`)).toBe(true);
  });
});

describe("isEmailShaped false boundaries", () => {
  // Names, handles and refs that sit near the shape but are not an address:
  // a pronoun parenthesis, initials, a spaced @ (no dot once spaces go), a
  // bare team, a scoped handle and a Backstage ref.
  it.each([
    "Dana Ruiz (she/her)",
    "J. R. R. Tolkien",
    "Dana @ Acme Inc",
    "platform",
    "@acme/payments-team",
    "user:default/dana.ruiz",
  ])("false: %j", (s) => {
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

describe("isEmailShaped with invisible characters", () => {
  it.each([
    ["ZWSP", "\u200b"],
    ["LRM", "\u200e"],
    ["RLO", "\u202e"],
    ["soft hyphen", "\u00ad"],
    ["BOM", "\ufeff"],
    ["C0", "\u0001"],
    ["NBSP", "\u00a0"],
    ["LS", "\u2028"],
    ["PS", "\u2029"],
  ])("true with %s inside the address", (_n, ch) => {
    expect(isEmailShaped(`dana@${ch}acme.com`)).toBe(true);
    expect(isEmailShaped(`dana${ch}@acme.com`)).toBe(true);
    expect(isEmailShaped(`dana@acme${ch}.com`)).toBe(true);
  });
  it.each([
    ["U+200A", "\u200a"],
    ["U+2009", "\u2009"],
    ["U+202F", "\u202f"],
    ["U+205F", "\u205f"],
    ["U+1680", "\u1680"],
    ["tab", "\t"],
    ["space", " "],
  ])("true with %s splitting the address", (_n, ch) => {
    expect(isEmailShaped(`dana@acme${ch}.com`)).toBe(true);
    expect(isEmailShaped(`dana@${ch}acme.com`)).toBe(true);
    expect(isEmailShaped(`dana${ch}@acme.com`)).toBe(true);
  });
});

import { redactAddresses } from "../../src/email-shaped.js";

describe("redactAddresses", () => {
  it("replaces an address word, keeping the rest and its lines", () => {
    expect(redactAddresses("ask dana@example.com now")).toBe("ask (an address) now");
    expect(redactAddresses("a\ndana@example.com,\nb")).toBe("a\n(an address)\nb");
  });

  it("replaces an address spread with spaces around @ and dots", () => {
    expect(redactAddresses("mail dana @ example . com today")).toBe("mail (an address) today");
    expect(redactAddresses("mail dana@example .com")).toBe("mail (an address)");
  });

  it("an address hidden by an invisible character is caught", () => {
    expect(redactAddresses("dana@exa\u200bmple.com")).toBe("(an address)");
  });

  it("leaves prose with @mentions and sentences alone", () => {
    for (const s of [
      "asked @dana about auth.ts",
      "ping @ops. Check logs.",
      "plain text",
      "a.b @ c",
    ]) {
      expect(redactAddresses(s)).toBe(s);
    }
  });
});
