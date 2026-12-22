import { describe, expect, it } from "vitest";
import { hasLooseAddress, redactAddresses } from "../../src/email-shaped.js";

// The expected value is spelled out by brute force: within one run of
// non-space characters, an `@` after the first character, then at least one
// character, a `.`, and at least one more.
function reference(s: string): boolean {
  return s.split(/\s/).some((word) => {
    for (let at = 1; at < word.length; at++) {
      for (let dot = at + 2; word[at] === "@" && dot < word.length - 1; dot++) {
        if (word[dot] === ".") return true;
      }
    }
    return false;
  });
}

describe("hasLooseAddress", () => {
  it.each(["a@b.c", "a@@b.c", "a@b.@", "x@y@.z", "see dana@acme.com now"])("true: %s", (s) => {
    expect(hasLooseAddress(s)).toBe(true);
  });
  it.each(["", "@", "@b.c", "a@.c", "a@b.", "a@ b.c", "a@b .c", "a.b@c"])("false: %j", (s) => {
    expect(hasLooseAddress(s)).toBe(false);
  });
  it("agrees with the brute force on every string of up to 7 of `a . @ space é`", () => {
    let strings = [""];
    for (let len = 1; len <= 7; len++) {
      strings = strings.flatMap((p) => ["a", ".", "@", " ", "é"].map((c) => p + c));
      for (const s of strings) expect(hasLooseAddress(s), JSON.stringify(s)).toBe(reference(s));
    }
  });
});

describe("a spaced address at its bounds", () => {
  const local = "a".repeat(64);
  const label = "b".repeat(63);

  it("takes up to three spaces or tabs around the @ and the dots", () => {
    expect(redactAddresses("dana\t @ \t example \t. \tcom")).toBe("(an address)");
    expect(redactAddresses("dana    @ example . com")).toBe("dana    @ example . com");
  });

  it("takes a long local part and label, and four labels after the first", () => {
    expect(redactAddresses(`${local} @ ${label} . co . uk . aa . bb`)).toBe("(an address)");
  });

  it("needs a lowercase last label of two letters or more", () => {
    expect(redactAddresses("dana @ example . c")).toBe("dana @ example . c");
    expect(redactAddresses("ping @ops . Check")).toBe("ping @ops . Check");
  });
});
