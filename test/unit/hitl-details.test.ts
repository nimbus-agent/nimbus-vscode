import { describe, expect, test } from "vitest";
import { hitlDetailsText } from "../../src/hitl/hitl-details.js";

describe("hitlDetailsText", () => {
  test("shows the question as written, then the details", () => {
    const text = hitlDetailsText({
      requestId: "r",
      prompt: "Write it?\n  Before: empty",
      details: { path: "a.md" },
    });
    expect(text).toContain("Write it?\n  Before: empty\n\nDetails\n");
    expect(text).toContain('"path": "a.md"');
  });

  test("has no details section when the Gateway sent none", () => {
    expect(hitlDetailsText({ requestId: "r", prompt: "p" })).not.toContain("Details");
  });
});
