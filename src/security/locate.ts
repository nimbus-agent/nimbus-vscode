// Finds where a code finding lives, through the local index. Pure: no `vscode`.
// The Gateway does not return a finding's path, so each one is matched to its
// indexed item by `service:external_id` inside a window around `modified_at_ms`.

import type { IndexedItem, QueryItemsCursor } from "@nimbus-dev/client";
import type { FindingLocation } from "./findings.js";
import type { ScanFinding } from "./scope.js";

/** Structural: `QueryItemsParams` / `QueryItemsResult` are not exported by the client. */
export type QueryItemsParams = {
  services?: string[];
  types?: string[];
  sinceMs?: number;
  untilMs?: number;
  limit?: number;
  cursor?: QueryItemsCursor;
};
export type QueryItemsResult = {
  items: IndexedItem[];
  hasMore?: boolean;
  nextCursor?: QueryItemsCursor | null;
};

export interface LocateClientLike {
  queryItems(p: QueryItemsParams): Promise<QueryItemsResult>;
}

export type LocateLimits = {
  maxCalls: number;
  concurrency: number;
  pageLimit: number;
  maxPages: number;
  windowMs: number;
};

const DEFAULTS: LocateLimits = {
  maxCalls: 50,
  concurrency: 4,
  pageLimit: 200,
  maxPages: 5,
  windowMs: 1000,
};

type Window = { service: string; modifiedAt: number; indexes: number[] };

function codeLocation(rawMeta: unknown): FindingLocation {
  const meta =
    typeof rawMeta === "object" && rawMeta !== null ? (rawMeta as Record<string, unknown>) : {};
  const { repoRoot, file, excerptStartLine } = meta;
  if (
    typeof repoRoot === "string" &&
    repoRoot !== "" &&
    typeof file === "string" &&
    file !== "" &&
    typeof excerptStartLine === "number" &&
    Number.isSafeInteger(excerptStartLine) &&
    excerptStartLine >= 1
  ) {
    return { kind: "code", repoRoot, file, startLine: excerptStartLine };
  }
  return { kind: "unknown", reason: "no-metadata" };
}

function buildWantedMap(
  indexes: readonly number[],
  findings: readonly ScanFinding[],
): Map<string, number[]> {
  const wanted = new Map<string, number[]>();
  for (const i of indexes) {
    const f = findings[i];
    if (!f) continue;
    const key = `${f.service}:${f.external_id}`;
    wanted.set(key, [...(wanted.get(key) ?? []), i]);
  }
  return wanted;
}

function applyPageItems(
  items: readonly IndexedItem[],
  wanted: Map<string, number[]>,
  out: FindingLocation[],
): number {
  let matched = 0;
  for (const item of items) {
    const idx = wanted.get(item.indexPrimaryKey);
    if (!idx) continue;
    const loc = codeLocation((item as { rawMeta?: unknown }).rawMeta);
    for (const i of idx) out[i] = loc;
    wanted.delete(item.indexPrimaryKey);
    matched++;
  }
  return matched;
}

function markChanged(wanted: Map<string, number[]>, out: FindingLocation[]): void {
  for (const idx of wanted.values()) {
    for (const i of idx) out[i] = { kind: "unknown", reason: "changed" };
  }
}

async function resolveWindow(
  w: Window,
  findings: readonly ScanFinding[],
  client: LocateClientLike,
  lim: LocateLimits,
  out: FindingLocation[],
  budget: { left: number },
): Promise<void> {
  const wanted = buildWantedMap(w.indexes, findings);
  let remaining = wanted.size;
  let cursor: QueryItemsParams["cursor"];
  // Only a lookup that read every page may call a missing item changed; one
  // the page cap stopped leaves it not-looked-up.
  let exhausted = false;
  try {
    for (let page = 0; page < lim.maxPages && remaining > 0; page++) {
      if (budget.left <= 0) return; // out of calls: the rest stay not-looked-up
      budget.left--;
      const params: QueryItemsParams = {
        services: [w.service],
        types: ["code_symbol"],
        sinceMs: w.modifiedAt - lim.windowMs,
        untilMs: w.modifiedAt + lim.windowMs,
        limit: lim.pageLimit,
        ...(cursor ? { cursor } : {}),
      };
      const res = await client.queryItems(params);
      remaining -= applyPageItems(res.items, wanted, out);
      if (res.hasMore !== true || !res.nextCursor) {
        exhausted = true;
        break;
      }
      cursor = res.nextCursor;
    }
  } catch {
    return; // unresolved findings keep `not-looked-up`
  }
  if (exhausted) markChanged(wanted, out);
}

export async function locateFindings(
  findings: readonly ScanFinding[],
  client: LocateClientLike,
  limits: Partial<LocateLimits> = {},
): Promise<FindingLocation[]> {
  const lim = { ...DEFAULTS, ...limits };
  const out: FindingLocation[] = findings.map(
    (f): FindingLocation =>
      f.type === "code_symbol" ? { kind: "unknown", reason: "not-looked-up" } : { kind: "none" },
  );
  const windows = new Map<string, Window>();
  findings.forEach((f, i) => {
    if (f.type !== "code_symbol") return;
    const key = `${f.service}\u0000${f.modified_at_ms}`;
    const w = windows.get(key);
    if (w) w.indexes.push(i);
    else windows.set(key, { service: f.service, modifiedAt: f.modified_at_ms, indexes: [i] });
  });
  const queue = [...windows.values()];
  const budget = { left: lim.maxCalls };
  const worker = async (): Promise<void> => {
    for (let w = queue.shift(); w; w = queue.shift()) {
      await resolveWindow(w, findings, client, lim, out, budget);
    }
  };
  await Promise.all(Array.from({ length: Math.min(lim.concurrency, queue.length) }, worker));
  return out;
}
