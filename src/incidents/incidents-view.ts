import type { IncidentListParams, IncidentSummary } from "@nimbus-dev/client";
import { createDebouncer } from "../context/debounce.js";
import type { Logger } from "../logging.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import {
  createDataView,
  NOT_CONNECTED_ROW,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "../sidebar/tree-view.js";
import type { DisposableLike } from "../vscode-shim.js";
import { ADVISORY_ROW, readAdvisory } from "./advisory.js";
import type { IncidentsClientLike } from "./client.js";
import { classifyIncidentError, latchedIncident } from "./errors.js";
import {
  type IncidentLoad,
  incidentRows,
  mergeIncidentReads,
  type ReadOutcome,
  rowId,
} from "./list.js";

// The Incidents view: the two list reads, merged into one load, and a
// host-held map from each row's id to the summary it was built from. Commands
// resolve a row only through that map, never from its payload. Both reads are
// the Gateway's local records and reach no model, so nothing here is gated.
// No `vscode`.

/** How long after an ensureLoaded load lands the tree may render it instead of reading again. */
export const RENDER_APPLIED_MS = 2_000;

/** While the view is visible, how often its rows are re-read. */
export const INCIDENTS_REFRESH_MS = 300_000;

/** How long a burst of `incident.assembled` events must be quiet before the rows are re-read. */
export const INCIDENTS_EVENT_DEBOUNCE_MS = 500;

const OPEN_READ: IncidentListParams = { open: true, limit: 200 };
const RECENT_READ: IncidentListParams = { limit: 50 };

const DISCONNECTED = "Nimbus: not connected to the Gateway.";
export const CONNECTION_CHANGED =
  "The Gateway connection changed while incidents were loading — try again.";

export interface IncidentsView {
  view: SidebarView;
  /** The last load; a new one when there is none, it failed, or `force` is set. */
  ensureLoaded(opts?: { force?: true }): Promise<IncidentLoad>;
  lastLoad(): IncidentLoad | undefined;
  /** The summary behind a row of the last load, by the row's own `id`; anything else is undefined. */
  resolve(arg: unknown): IncidentSummary | undefined;
  refresh(): void;
  dispose(): void;
}

export function createIncidentsView(deps: {
  connection: SidebarConnection;
  client(): IncidentsClientLike | undefined;
  latch: UnsupportedLatch;
  now(): number;
  log: Logger;
}): IncidentsView {
  // Every load takes the next sequence number and applies only when it is
  // newer than the last applied one, so an older load finishing last (a
  // Refresh during the 5-minute load) can never replace the newer rows.
  let seq = 0;
  let appliedSeq = 0;
  let last: IncidentLoad | undefined;
  // Read with each load, applied with it: true only when the Gateway said so.
  let advisory = false;
  let byRowId = new Map<string, IncidentSummary>();
  // A non-forced ensureLoaded joins the one in flight rather than reading twice.
  let inflight: Promise<IncidentLoad> | undefined;
  // When an ensureLoaded load landed: a render within RENDER_APPLIED_MS shows
  // that load instead of reading again, so the rows and the row map agree.
  // Later (the view was closed when a command loaded) it reads as usual.
  let renderAppliedAt: number | undefined;

  const read = async (c: IncidentsClientLike, p: IncidentListParams): Promise<ReadOutcome> => {
    const latched = latchedIncident("incident.list", deps.latch);
    if (latched !== undefined) {
      return { ok: false, failure: { kind: "unsupported", message: latched } };
    }
    try {
      return { ok: true, result: await c.incidentList(p) };
    } catch (e) {
      return {
        ok: false,
        failure: classifyIncidentError(e, "incident.list", deps.latch, deps.log),
      };
    }
  };

  const apply = (load: IncidentLoad): void => {
    last = load;
    const next = new Map<string, IncidentSummary>();
    if (load.kind === "rows") {
      for (const s of [...load.open, ...load.recent]) next.set(rowId(s.id), s);
    }
    byRowId = next;
  };

  /** Loads; returns the load now current, which is this one unless a newer one landed first. */
  const load = async (c: IncidentsClientLike): Promise<IncidentLoad> => {
    const mine = ++seq;
    const [open, recent, adv] = await Promise.all([
      read(c, OPEN_READ),
      read(c, RECENT_READ),
      readAdvisory(c, deps.latch, deps.log),
    ]);
    const merged = mergeIncidentReads(open, recent);
    if (mine <= appliedSeq) {
      deps.log.debug(`incidents: an older load (${merged.kind}) landed late and was dropped`);
      if (last !== undefined) return last;
      const message = deps.client() === undefined ? DISCONNECTED : CONNECTION_CHANGED;
      return { kind: "failed", message };
    }
    appliedSeq = mine;
    advisory = adv;
    apply(merged);
    if (merged.kind === "rows") {
      deps.log.debug(
        `incidents: loaded ${merged.open.length} open, ${merged.recent.length} recent`,
      );
    } else {
      deps.log.debug(`incidents: load ${merged.kind}`);
    }
    return merged;
  };

  /** Whatever the list's status: the mode matters even with no incident on screen. */
  const withAdvisory = (rows: SidebarItem[]): SidebarItem[] =>
    advisory ? [ADVISORY_ROW, ...rows] : rows;

  const view = createDataView({
    connection: deps.connection,
    loadData: async (): Promise<SidebarItem[]> => {
      const c = deps.client();
      if (c === undefined) return [NOT_CONNECTED_ROW];
      const appliedAt = renderAppliedAt;
      renderAppliedAt = undefined;
      const now = deps.now();
      if (appliedAt !== undefined && last !== undefined && now - appliedAt <= RENDER_APPLIED_MS) {
        return withAdvisory(incidentRows(last, now));
      }
      const current = await load(c);
      // A load dropped by a connection change has nothing to show; the
      // change has already asked the view to render again.
      if (last === undefined) return [];
      return withAdvisory(incidentRows(current, deps.now()));
    },
    onConnectionChange: () => {
      // Nothing from the previous Gateway survives, and no load already in
      // flight can land.
      seq++;
      appliedSeq = seq;
      last = undefined;
      advisory = false;
      byRowId = new Map();
      inflight = undefined;
      renderAppliedAt = undefined;
    },
  });

  return {
    view,
    ensureLoaded: async (opts) => {
      const force = opts?.force === true;
      if (!force && last !== undefined && last.kind !== "failed") return last;
      if (!force && inflight !== undefined) return inflight;
      const c = deps.client();
      if (c === undefined) return { kind: "failed", message: DISCONNECTED };
      const p = load(c).then((current) => {
        // The load applied (it is the one now held): let the tree show it.
        if (current === last) {
          renderAppliedAt = deps.now();
          view.refresh();
        }
        return current;
      });
      inflight = p;
      const clear = (): void => {
        if (inflight === p) inflight = undefined;
      };
      p.then(clear, clear);
      return p;
    },
    lastLoad: () => last,
    resolve: (arg) => {
      if (typeof arg !== "object" || arg === null || !Object.hasOwn(arg, "id")) return undefined;
      const id: unknown = (arg as { id?: unknown }).id;
      return typeof id === "string" ? byRowId.get(id) : undefined;
    },
    // An explicit Refresh always reads.
    refresh: () => {
      renderAppliedAt = undefined;
      view.refresh();
    },
    dispose: () => view.dispose(),
  };
}

/**
 * Re-reads every INCIDENTS_REFRESH_MS while the view is visible, and soon after
 * the Gateway says a record changed. Never while it is hidden: a change then is
 * remembered, and read once when the view is next shown.
 */
export function createVisibilityRefresh(deps: {
  refresh(): void;
  every(ms: number, fn: () => void): DisposableLike;
}): {
  visibilityChanged(visible: boolean): void;
  /** The Gateway said a record was created or got a new version. */
  changed(): void;
  /** The connection changed, which reloads the view itself: nothing is owed for the old one. */
  reset(): void;
  dispose(): void;
} {
  let timer: DisposableLike | undefined;
  let shown = false;
  let stale = false;
  const event = createDebouncer(INCIDENTS_EVENT_DEBOUNCE_MS, () => {
    stale = false;
    deps.refresh();
  });
  const stop = (): void => {
    timer?.dispose();
    timer = undefined;
  };
  return {
    visibilityChanged: (visible) => {
      shown = visible;
      if (!visible) {
        stop();
        // A re-read still waiting is owed to the next showing; `stale` says so.
        event.dispose();
        return;
      }
      if (stale) {
        stale = false;
        deps.refresh();
      }
      timer ??= deps.every(INCIDENTS_REFRESH_MS, () => deps.refresh());
    },
    changed: () => {
      stale = true;
      if (shown) event.trigger();
    },
    reset: () => {
      stale = false;
      event.dispose();
    },
    dispose: () => {
      stop();
      event.dispose();
    },
  };
}
