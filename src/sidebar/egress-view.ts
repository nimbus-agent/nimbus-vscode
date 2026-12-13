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
      const result = await client.egressList({ limit });
      // A full load keeps the order the Gateway returned.
      const parsed: EgressRow[] = parseAll(result.rows, parseEgressRow);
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
