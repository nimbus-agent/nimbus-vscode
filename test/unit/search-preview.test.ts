import { describe, expect, test } from "vitest";

import { renderSearchPreview } from "../../src/search-preview.js";

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

describe("renderSearchPreview", () => {
  test("shows an http(s) source", () => {
    const t = renderSearchPreview({ name: "n", service: "s", score: 1, url: "https://x/y" }, NOW);
    expect(t).toContain("Source: https://x/y");
  });
  test.each(["command:foo", "javascript:alert(1)", "file:///etc/passwd"])(
    "refuses %s as a source",
    (url) => {
      const t = renderSearchPreview({ name: "n", service: "s", score: 1, url }, NOW);
      expect(t).not.toContain("Source:");
    },
  );
  test("collapses newlines in the name and strips control characters", () => {
    const t = renderSearchPreview({ name: "a\nb\u0007c", service: "s", score: 1 }, NOW);
    expect(t.split("\n")[0]).toBe("a b c");
  });
  test("no snippet means no blank snippet block", () => {
    const t = renderSearchPreview({ name: "n", service: "s", score: 1 }, NOW);
    expect(t).toBe("n\ns");
  });
  test("includes the raw snippet un-collapsed", () => {
    const t = renderSearchPreview(
      { name: "n", service: "s", score: 1, rawSnippet: "l1\nl2\u0000" },
      NOW,
    );
    expect(t).toBe("n\ns\n\nl1\nl2");
  });
  test("de-duplicates Also in", () => {
    const t = renderSearchPreview(
      { name: "n", service: "s", score: 1, duplicates: ["github", "gitlab", "github"] },
      NOW,
    );
    expect(t).toContain("Also in: github, gitlab");
  });
  test("modified date with relative age", () => {
    const t = renderSearchPreview(
      {
        name: "n",
        service: "s",
        itemType: "file",
        score: 1,
        modifiedAt: NOW - 3 * 86_400_000,
      },
      NOW,
    );
    expect(t.split("\n")[1]).toBe("s · file · modified 2026-12-10 (3 days ago)");
  });
});
