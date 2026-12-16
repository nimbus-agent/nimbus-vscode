import type { IndexMetrics } from "@nimbus-dev/client";

import { formatRelativeTime } from "../sidebar/relative-time.js";

export interface IndexHealth {
  level: "info" | "warn";
  lines: string[];
  // True when the index is empty or no source has synced lately: the
  // troubleshooter then offers Show Connectors.
  suggestConnectors: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const LOW_COVERAGE_PERCENT = 50;
const SLOW_P95_MS = 2_000;

const UNITS = ["KB", "MB", "GB"] as const;

// Base 1024, one decimal above B. Below 1,024 it stays in B (`512 B`) rather
// than reading as `0.5 KB`; GB is the largest unit.
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  let value = n / 1024;
  let unit = 0;
  // Compare what one decimal will show, so 1023.97 KB reads 1.0 MB, not 1024.0 KB.
  while (Number(value.toFixed(1)) >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${UNITS[unit]}`;
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

// The sync line, or undefined when there is nothing to say. `emptyIndex`
// suppresses "No source has synced yet": the empty-index line already says it.
function syncLine(
  syncs: Record<string, number | null>,
  now: number,
  emptyIndex: boolean,
): string | undefined {
  const entries = Object.entries(syncs);
  if (entries.length === 0) return undefined;
  let newest: [string, number] | undefined;
  for (const [id, at] of entries) {
    if (at === null) continue;
    if (newest === undefined || at > newest[1]) newest = [id, at];
  }
  if (newest === undefined) return emptyIndex ? undefined : "No source has synced yet.";
  if (now - newest[1] <= DAY_MS) return undefined;
  return `No source has synced in the last 24 hours (newest: ${newest[0]}, ${formatRelativeTime(now, newest[1])}).`;
}

// The troubleshooter's index-health lines, from diagSnapshot's `index` (or
// indexMetrics) plus the snapshot's pending consent count. Copy is spec §5.
export function buildIndexHealth(input: {
  index: IndexMetrics;
  pendingConsent?: number;
  now: number;
}): IndexHealth {
  const { index, now } = input;
  const sources = Object.values(index.itemCountByService).filter((n) => n > 0).length;
  const coverage = Math.round(index.embeddingCoveragePercent);
  const lines = [
    `Index: ${plural(index.totalItems, "item", "items")} from ${plural(sources, "source", "sources")} · ${coverage}% with embeddings · ${formatBytes(index.indexSizeBytes)}`,
  ];
  let warn = false;
  const empty = index.totalItems === 0;
  if (empty) {
    warn = true;
    lines.push(
      'The index is empty, so Search and Ask have nothing to draw on — connect a source in the Connectors view, or run "nimbus init" in a repository.',
    );
  } else if (index.embeddingCoveragePercent < LOW_COVERAGE_PERCENT) {
    warn = true;
    lines.push(
      // Rounded down: 49.6 must not read as the 50% that clears the warning.
      `Only ${Math.floor(index.embeddingCoveragePercent)}% of items have embeddings yet, so search leans on keyword matching until the backfill finishes.`,
    );
  }
  const stale = syncLine(index.lastSuccessfulSyncByConnector, now, empty);
  if (stale !== undefined) {
    warn = true;
    lines.push(stale);
  }
  const pending = input.pendingConsent ?? 0;
  if (pending > 0) {
    warn = true;
    const subject =
      pending === 1 ? "1 consent request is" : `${count(pending)} consent requests are`;
    lines.push(
      `${subject} waiting on the Gateway — answer them where Nimbus asks: in the editor, or in the Nimbus CLI.`,
    );
  }
  if (index.queryLatencyP95Ms > SLOW_P95_MS) {
    lines.push(`Search is slow: p95 ${(index.queryLatencyP95Ms / 1000).toFixed(1)} s.`);
  }
  return {
    level: warn ? "warn" : "info",
    lines,
    suggestConnectors: empty || stale !== undefined,
  };
}
