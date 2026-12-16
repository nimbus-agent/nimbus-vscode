import { errMsg } from "../logging.js";
import { type EgressRow, egressRowToItem, parseEgressRow } from "./egress.js";
import { parseAll } from "./parse-helpers.js";
import {
  createDataView,
  errorRow,
  NOT_CONNECTED_ROW,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "./tree-view.js";

// The Gateway client capability this view needs. The real NimbusClient
// satisfies it; tests pass a fake.
export interface EgressClientLike {
  egressList(params?: {
    since?: number;
    until?: number;
    limit?: number;
  }): Promise<{ rows: unknown[] }>;
}

export interface EgressView extends SidebarView {
  /**
   * Fold the rows appended since the last load into the view, `headId` being
   * the newest row the Gateway announced. Does nothing until the view has
   * loaded on this connection, so a view nobody opened costs no reads.
   */
  appendLatest(headId: number): Promise<void>;
}

// Default number of ledger rows to pull. The Gateway clamps to 1..5000; we cap
// lower to keep the tree responsive (cf. INDEX_LIMIT).
const EGRESS_LIMIT = 200;

// How far before the newest loaded row an append read starts, so a small
// Gateway clock step cannot hide a row between two reads.
const APPEND_OVERLAP_MS = 5_000;

// The most rows one egressList call asks for. The Gateway would return up to
// 5,000, but the client refuses any reply line over 1 MB and then drops the
// whole connection, failing every other call in flight. 5,000 rows of about
// 220 bytes passed 1 MB on a real 12.7.4 ledger with a busy day of syncs. No
// row count is a hard bound: the Gateway cuts a redacted summary at 256
// characters, not bytes, and some summaries are not cut at all. At 500 rows a
// reply passes 1 MB only if rows average over 2 KB, about nine times the
// measured row and several times the largest redacted summary serialized.
const READ_MAX = 500;

// The windows a full load tries, newest first, widening until one holds at
// least `limit` rows. The last is unbounded: the whole ledger.
const LOAD_WINDOWS_MS = [
  5 * 60_000,
  60 * 60_000,
  24 * 60 * 60_000,
  7 * 24 * 60 * 60_000,
  30 * 24 * 60 * 60_000,
  365 * 24 * 60 * 60_000,
] as const;

// How many times a window that overflowed READ_MAX is halved toward the last
// window that held too few rows, looking for one that fits.
const MAX_BISECT = 12;

// Reads the newest `limit` rows. egressList returns rows OLDEST first — with
// only a limit, it returns the first rows the ledger ever wrote (on a real
// 12.7.4 install, rows four months old out of 37,000) — so the view reads a
// recent time window instead, widened until it holds `limit` rows, and keeps
// the newest of them. A window holding READ_MAX rows was cut off at its OLD
// end, so it is not used as is: it is narrowed by halving toward the last
// window known to hold fewer than `limit`, which is complete.
//
// If halving never finds a window that fits (thousands of rows inside one
// step, or one millisecond), the result is the complete smaller window's rows
// joined to the narrowest overflowing window's. The smaller window's are the
// newest; the overflow's are only its OLDEST 500, so a burst too dense to
// split shows its earliest rows, not its last. That is the best the
// oldest-first read allows, and never nothing for a ledger that has rows. `stale` stops a scan a newer load has superseded.
async function bisectWindow(
  read: (since: number | undefined) => Promise<unknown[]>,
  now: number,
  want: number,
  stale: () => boolean,
  bounds: { lo: number; hi: number; small: unknown[]; overflow: unknown[] },
): Promise<unknown[]> {
  let { lo, hi, small, overflow } = bounds;
  for (let i = 0; i < MAX_BISECT; i++) {
    const mid = Math.floor((lo + hi) / 2);
    if (mid <= lo || mid >= hi) break;
    const rowsMid = await read(now - mid);
    if (stale()) return [];
    if (rowsMid.length >= READ_MAX) {
      hi = mid;
      overflow = rowsMid;
    } else if (rowsMid.length >= want) {
      return rowsMid;
    } else {
      lo = mid;
      small = rowsMid;
    }
  }
  return [...small, ...overflow];
}

async function readNewest(
  client: EgressClientLike,
  now: number,
  limit: number,
  stale: () => boolean,
): Promise<unknown[]> {
  // A window holding READ_MAX rows is cut off, so the most rows a complete
  // window can show is one fewer.
  const want = Math.min(limit, READ_MAX - 1);
  const read = async (since: number | undefined): Promise<unknown[]> =>
    (
      await client.egressList(
        since === undefined ? { limit: READ_MAX } : { since, limit: READ_MAX },
      )
    ).rows;
  let small: unknown[] = []; // the widest complete window with < want rows
  let smallSpan = 0;
  for (const span of [...LOAD_WINDOWS_MS, Number.POSITIVE_INFINITY]) {
    // A window reaching back past the epoch is the whole ledger, and the last.
    const whole = now - span <= 0;
    const got = await read(whole ? undefined : now - span);
    if (stale()) return [];
    if (got.length < READ_MAX && (got.length >= want || whole)) return got;
    if (got.length < want) {
      small = got;
      smallSpan = span;
      continue;
    }
    // Overflow: some window between smallSpan and span holds at least `want`
    // rows but fewer than READ_MAX.
    return await bisectWindow(read, now, want, stale, {
      lo: smallSpan,
      hi: whole ? now : span,
      small,
      overflow: got,
    });
  }
  return small;
}

// Egress ledger viewer. Lists recent rows from client.egressList(), one row per
// entry (destination.method + relative time, icon by resultStatus). Clicking a
// row opens its detail via nimbus.openEgressEntry.
//
// The view holds the rows it last showed. A refresh or a connection change is
// a full reload; `appendLatest` reads only the window after the newest row and
// merges it in. Every fetch takes a `loadSeq` ticket, and a result whose ticket
// is no longer current is dropped, so a stale append never lands over a newer
// reload.
export function createEgressView(deps: {
  connection: SidebarConnection;
  getClient: () => EgressClientLike | undefined;
  limit?: number;
  now?: () => number;
  log?: { warn(m: string): void };
  noteTransportFailure?: (e: unknown) => void;
}): EgressView {
  const limit = deps.limit ?? EGRESS_LIMIT;
  let rows: EgressRow[] = [];
  let loadedOnThisConnection = false;
  // The last full load failed: there are no rows to merge into, so an append
  // reloads in full instead of waiting for a load that will never come.
  let loadFailed = false;
  let loadSeq = 0;

  const invalidate = (): void => {
    loadSeq += 1;
    loadedOnThisConnection = false;
    loadFailed = false;
  };

  const render = (): SidebarItem[] => {
    if (rows.length === 0) return [{ label: "No egress entries yet" }];
    const now = (deps.now ?? Date.now)();
    return rows.map((row) => egressRowToItem(row, now));
  };

  const loadData = async (): Promise<SidebarItem[]> => {
    const client = deps.getClient();
    if (client === undefined) return [NOT_CONNECTED_ROW];
    if (loadedOnThisConnection) return render();
    const seq = ++loadSeq;
    try {
      const read = await readNewest(client, (deps.now ?? Date.now)(), limit, () => seq !== loadSeq);
      // Newest first, the order an append keeps. The highest id is the newest
      // row: ids follow the chain's append order.
      // The fallback joins two reads that can share rows: keep one per id.
      const byId = new Map<number, EgressRow>();
      for (const r of parseAll(read, parseEgressRow)) byId.set(r.id, r);
      const parsed: EgressRow[] = [...byId.values()].sort((a, b) => b.id - a.id).slice(0, limit);
      if (seq === loadSeq) {
        rows = parsed;
        loadedOnThisConnection = true;
        loadFailed = false;
      }
      if (parsed.length === 0) return [{ label: "No egress entries yet" }];
      const now = (deps.now ?? Date.now)();
      return parsed.map((row) => egressRowToItem(row, now));
    } catch (err) {
      if (seq === loadSeq) loadFailed = true;
      return [errorRow("Failed to load the egress ledger", err)];
    }
  };

  const base = createDataView({
    connection: deps.connection,
    loadData,
    onConnectionChange: invalidate,
  });

  const refresh = (): void => {
    invalidate();
    base.refresh();
  };

  const appendLatest = async (headId: number): Promise<void> => {
    if (loadFailed) {
      refresh();
      return;
    }
    if (!loadedOnThisConnection) return;
    // The highest id is the newest row: ids follow the chain's append order.
    const newest = rows.reduce<EgressRow | undefined>(
      (best, r) => (best === undefined || r.id > best.id ? r : best),
      undefined,
    );
    if (newest === undefined) {
      refresh();
      return;
    }
    const client = deps.getClient();
    if (client === undefined) return;
    const seq = ++loadSeq;
    let result: { rows: unknown[] };
    try {
      result = await client.egressList({
        since: Math.max(0, newest.timestamp - APPEND_OVERLAP_MS),
        limit,
      });
    } catch (e) {
      deps.log?.warn(`egress view append read failed: ${errMsg(e)}`);
      deps.noteTransportFailure?.(e);
      return;
    }
    if (seq !== loadSeq) return;
    const byId = new Map<number, EgressRow>();
    for (const r of rows) byId.set(r.id, r);
    for (const r of parseAll(result.rows, parseEgressRow)) byId.set(r.id, r);
    // A full window may have skipped rows before it, and a missing head means
    // the window missed rows (a larger clock step): either way, reload.
    if (result.rows.length >= limit || !byId.has(headId)) {
      refresh();
      return;
    }
    rows = [...byId.values()].sort((a, b) => b.id - a.id).slice(0, limit);
    base.refresh();
  };

  return { ...base, refresh, appendLatest };
}
