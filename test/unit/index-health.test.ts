import type { IndexMetrics } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import { buildIndexHealth, formatBytes } from "../../src/connection/index-health.js";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

function metrics(over: Partial<IndexMetrics> = {}): IndexMetrics {
  return {
    itemCountByService: { github: 1_000, slack: 204 },
    totalItems: 1_204,
    indexSizeBytes: 41 * 1024 * 1024,
    embeddingCoveragePercent: 98,
    lastSuccessfulSyncByConnector: { github: NOW - HOUR, slack: NOW - 2 * HOUR },
    queryLatencyP50Ms: 40,
    queryLatencyP95Ms: 120,
    queryLatencyP99Ms: 300,
    ...over,
  };
}

const EMPTY_LINE =
  'The index is empty, so Search and Ask have nothing to draw on — connect a source in the Connectors view, or run "nimbus init" in a repository.';

describe("formatBytes", () => {
  test("bytes below 1,024 read as B; above, one decimal in base 1024", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(41 * 1024 * 1024)).toBe("41.0 MB");
    expect(formatBytes(2.3 * 1024 ** 3)).toBe("2.3 GB");
  });

  test("a value that rounds up to 1024.0 moves to the next unit", () => {
    // 1,048,550 / 1024 = 1023.97 KB, which one decimal rounds to 1024.0.
    expect(formatBytes(1_048_550)).toBe("1.0 MB");
    expect(formatBytes(1024 ** 3 - 1)).toBe("1.0 GB");
    expect(formatBytes(1_048_000)).toBe("1023.4 KB");
  });

  test("GB is the largest unit", () => {
    expect(formatBytes(2048 * 1024 ** 3)).toBe("2048.0 GB");
  });
});

describe("buildIndexHealth", () => {
  test("healthy input is info with only the Index line", () => {
    const h = buildIndexHealth({ index: metrics(), now: NOW });
    expect(h).toEqual({
      level: "info",
      lines: ["Index: 1,204 items from 2 sources · 98% with embeddings · 41.0 MB"],
      suggestConnectors: false,
    });
  });

  test("the source count counts only services with a positive count", () => {
    const h = buildIndexHealth({
      index: metrics({ itemCountByService: { github: 5, slack: 0, jira: 1 } }),
      now: NOW,
    });
    expect(h.lines[0]).toContain("from 2 sources");
  });

  test("an empty index warns, suggests Connectors, and skips 'No source has synced yet'", () => {
    const h = buildIndexHealth({
      index: metrics({
        itemCountByService: {},
        totalItems: 0,
        indexSizeBytes: 512,
        embeddingCoveragePercent: 0,
        lastSuccessfulSyncByConnector: { github: null },
      }),
      now: NOW,
    });
    expect(h.level).toBe("warn");
    expect(h.suggestConnectors).toBe(true);
    expect(h.lines).toEqual([
      "Index: 0 items from 0 sources · 0% with embeddings · 512 B",
      EMPTY_LINE,
    ]);
  });

  test("coverage below 50 warns about embeddings", () => {
    const h = buildIndexHealth({ index: metrics({ embeddingCoveragePercent: 30 }), now: NOW });
    expect(h.level).toBe("warn");
    expect(h.lines).toContain(
      "Only 30% of items have embeddings yet, so search leans on keyword matching until the backfill finishes.",
    );
    expect(h.suggestConnectors).toBe(false);
  });

  test("the coverage warning rounds down, so it never reads 50%", () => {
    const h = buildIndexHealth({ index: metrics({ embeddingCoveragePercent: 49.6 }), now: NOW });
    expect(h.lines).toContain(
      "Only 49% of items have embeddings yet, so search leans on keyword matching until the backfill finishes.",
    );
  });

  test("all syncs older than 24 h name the newest", () => {
    const h = buildIndexHealth({
      index: metrics({
        lastSuccessfulSyncByConnector: {
          github: NOW - 50 * HOUR,
          slack: NOW - 80 * HOUR,
          jira: null,
        },
      }),
      now: NOW,
    });
    expect(h.level).toBe("warn");
    expect(h.suggestConnectors).toBe(true);
    expect(h.lines).toContain(
      "No source has synced in the last 24 hours (newest: github, 2d ago).",
    );
  });

  test("all-null syncs read 'No source has synced yet.'", () => {
    const h = buildIndexHealth({
      index: metrics({ lastSuccessfulSyncByConnector: { github: null, slack: null } }),
      now: NOW,
    });
    expect(h.level).toBe("warn");
    expect(h.suggestConnectors).toBe(true);
    expect(h.lines).toContain("No source has synced yet.");
  });

  test("an empty sync map gives no sync line", () => {
    const h = buildIndexHealth({
      index: metrics({ lastSuccessfulSyncByConnector: {} }),
      now: NOW,
    });
    expect(h.lines).toHaveLength(1);
    expect(h.level).toBe("info");
  });

  test("pending consent requests warn and name the CLI", () => {
    const h = buildIndexHealth({ index: metrics(), pendingConsent: 2, now: NOW });
    expect(h.level).toBe("warn");
    expect(h.lines).toContain(
      "2 consent requests are waiting on the Gateway — answer them where Nimbus asks: in the editor, or in the Nimbus CLI.",
    );
    expect(h.suggestConnectors).toBe(false);
  });

  test("a single pending consent request agrees in number", () => {
    const h = buildIndexHealth({ index: metrics(), pendingConsent: 1, now: NOW });
    expect(h.lines).toContain(
      "1 consent request is waiting on the Gateway — answer them where Nimbus asks: in the editor, or in the Nimbus CLI.",
    );
  });

  test("a slow p95 is an info line that does not raise the level", () => {
    const h = buildIndexHealth({ index: metrics({ queryLatencyP95Ms: 2_400 }), now: NOW });
    expect(h.level).toBe("info");
    expect(h.lines).toEqual([
      "Index: 1,204 items from 2 sources · 98% with embeddings · 41.0 MB",
      "Search is slow: p95 2.4 s.",
    ]);
  });
});
