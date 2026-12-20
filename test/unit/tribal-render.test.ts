import type { TribalCluster } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderTribal, tribalTitle } from "../../src/tribal/render.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const safe = (u: string): string | undefined => (u.startsWith("https://") ? u : undefined);

function cl(i: number, over: Partial<TribalCluster> = {}): TribalCluster {
  return {
    clusterId: `c${i}`,
    representativeQuestion: `question ${i}?`,
    occurrenceCount: 5,
    firstSeen: NOW - 86_400_000,
    lastSeen: NOW - i * 60_000,
    status: "pending",
    channelId: "C123",
    platform: "slack",
    suggestedAt: null,
    cooldownUntil: null,
    capturedPageRef: null,
    ...over,
  };
}

describe("tribalTitle", () => {
  it("names the filter", () => {
    expect(tribalTitle()).toBe("Repeated questions.md");
    expect(tribalTitle("captured")).toBe("Repeated questions — captured.md");
  });
});

describe("renderTribal", () => {
  it("keeps the Gateway's order", () => {
    const out = renderTribal([cl(2), cl(1)], false, NOW, safe);
    expect(out.indexOf("question 2")).toBeLessThan(out.indexOf("question 1"));
  });

  it("escapes the question, redacts an address and cuts it", () => {
    const out = renderTribal(
      [
        cl(1, {
          representativeQuestion: "how do I `run` *this* [x](https://e.x) ask dana@example.com",
        }),
      ],
      false,
      NOW,
      safe,
    );
    expect(out).toContain("\\`run\\`");
    expect(out).toContain("\\*this\\*");
    expect(out).toContain("\\[x\\]");
    expect(out).not.toContain("dana@example.com");
    expect(out).toContain("(an address)");
    const long = renderTribal(
      [cl(1, { representativeQuestion: `${"a".repeat(400)}TAIL` })],
      false,
      NOW,
      safe,
    );
    expect(long).not.toContain("TAIL");
  });

  it("details: count, seen, status, where, suggested, captured page", () => {
    const out = renderTribal(
      [
        cl(1, {
          occurrenceCount: 12,
          platform: "sla\nck",
          channelId: "C\u0007X",
          status: "captured",
          suggestedAt: NOW - 3_600_000,
          capturedPageRef: "https://wiki.example/page",
        }),
        cl(2, { capturedPageRef: "page\nref" }),
      ],
      false,
      NOW,
      safe,
    );
    expect(out).toContain("asked 12 times");
    expect(out).toContain("`sla ck`");
    expect(out).not.toContain("\u0007");
    expect(out).toContain("suggested");
    expect(out).toContain("](https://wiki.example/page)");
    expect(out).toContain("`page ref`");
  });

  it("counts by status, unknown ones too, only unfiltered", () => {
    const list = [cl(1), cl(2, { status: "captured" }), cl(3, { status: "arch*ived" })];
    const out = renderTribal(list, false, NOW, safe);
    expect(out).toContain("pending: 1");
    expect(out).toContain("captured: 1");
    expect(out).toContain("arch\\*ived: 1");
    expect(renderTribal(list, true, NOW, safe)).not.toContain("pending: 1");
  });

  it("caps at 500 and counts all", () => {
    const list = Array.from({ length: 520 }, (_, i) => cl(i));
    const out = renderTribal(list, false, NOW, safe);
    expect(out).toContain("20 more not shown");
    expect(out).toContain("pending: 520");
    expect(out).not.toContain("question 519?");
  });

  it("none, unfiltered and filtered", () => {
    expect(renderTribal([], false, NOW, safe)).toContain("No repeated questions.");
    expect(renderTribal([], true, NOW, safe)).toContain("No repeated questions with this status.");
  });
  it("an address in a platform, channel or page ref is not shown", () => {
    const out = renderTribal(
      [
        cl(1, {
          platform: "a@b.example",
          channelId: "dana@example.com",
          capturedPageRef: "page dana@example.com",
        }),
      ],
      false,
      NOW,
      safe,
    );
    expect(out).not.toContain("@b.example");
    expect(out).not.toContain("dana@example.com");
  });
});
