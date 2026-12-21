import { describe, expect, it } from "vitest";
import { hitItems, publisherText, shownName, validateQuery } from "../../src/extensions/picks.js";
import { hit } from "./extensions-fixtures.js";

const UNESCAPED_CODICON = /(?<!\\)\$\(/;

describe("validateQuery", () => {
  it("accepts one trimmed line of at most 200", () => {
    expect(validateQuery(" notion ")).toBeUndefined();
    expect(validateQuery("   ")).toBeDefined();
    expect(validateQuery("a\nb")).toBeDefined();
    expect(validateQuery("a\u0007")).toBeDefined();
    expect(validateQuery("a".repeat(201))).toBeDefined();
  });
});

describe("shownName", () => {
  it("the name, else the id, else a fallback", () => {
    expect(shownName(hit())).toBe("Notion");
    expect(shownName(hit({ name: "$(alert) dana@example.com" }))).toBe("com.example.notion");
    expect(shownName(hit({ name: " ", id: "dana@example.com" }))).toBe(
      "an extension (name not shown)",
    );
  });
});

describe("publisherText", () => {
  it("the verified account, the id, or not shown", () => {
    expect(publisherText({ github: "acme", verifiedAt: "x" }, "example")).toBe("github acme");
    expect(publisherText(null, "example")).toBe("example");
    expect(publisherText(null, "dana@example.com")).toBe("a publisher (name not shown)");
    expect(publisherText({ github: "dana@example.com", verifiedAt: "x" }, "example")).toBe(
      "example",
    );
  });
});

describe("hitItems", () => {
  it("label, description, detail, all plain", () => {
    const [item] = hitItems([hit({ latestBeta: "1.3.0-b1" })]);
    expect(item?.label).toBe("Notion");
    expect(item?.description).toBe("com.example.notion · main");
    expect(item?.detail).toContain("stable 1.2.0 · beta 1.3.0-b1");
    expect(item?.detail).toContain("example");
    expect(item?.detail).toContain("quality 87/100 (13/15)");
  });

  it("quality is the Gateway's 0-100 score, as seen on 12.7.4", () => {
    const [item] = hitItems([hit({ quality: { score: 100, cases: 7, passed: 7 } })]);
    expect(item?.detail).toContain("quality 100/100 (7/7)");
  });
  it("no stable, not scored, blocked", () => {
    const [item] = hitItems([
      hit({ latestStable: null, latestBeta: "2.0.0-b", quality: null, blocked: true }),
    ]);
    expect(item?.detail).toContain("no stable version");
    expect(item?.detail).toContain("not scored");
    expect(item?.detail).toContain("blocked");
  });

  it("codicons escaped, addresses not shown", () => {
    const [item] = hitItems([
      hit({
        name: "$(alert) x",
        id: "$(zap).id",
        registry: "dana@example.com",
        publisherId: "dana@example.com",
      }),
    ]);
    for (const s of [item?.label, item?.description, item?.detail]) {
      expect(s).not.toMatch(UNESCAPED_CODICON);
      expect(s).not.toContain("dana@example.com");
    }
  });
});
