import type { IncidentListParams, IncidentListResult, IncidentSummary } from "@nimbus-dev/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { ADVISORY_ROW } from "../../src/incidents/advisory.js";
import type { IncidentsClientLike } from "../../src/incidents/client.js";
import { INCIDENTS_UNSUPPORTED } from "../../src/incidents/errors.js";
import {
  CONNECTION_CHANGED,
  createIncidentsView,
  createVisibilityRefresh,
  INCIDENTS_EVENT_DEBOUNCE_MS,
  INCIDENTS_REFRESH_MS,
  RENDER_APPLIED_MS,
} from "../../src/incidents/incidents-view.js";
import { rowId } from "../../src/incidents/list.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../src/rpc-errors.js";
import { silentLog } from "./helpers/fake-loggers.js";
import { NOW, sum } from "./helpers/incident-summary.js";

const log = silentLog;

const result = (status: string, records: IncidentSummary[]): IncidentListResult =>
  ({ status, records, sources: [] }) as unknown as IncidentListResult;

function fakeConnection(initial: ConnectionState = { kind: "connected", socketPath: "s" }) {
  let state = initial;
  const listeners = new Set<(s: ConnectionState) => void>();
  return {
    current: () => state,
    onState: (l: (s: ConnectionState) => void) => {
      listeners.add(l);
      return { dispose: () => listeners.delete(l) };
    },
    set(s: ConnectionState) {
      state = s;
      for (const l of listeners) l(s);
    },
  };
}

function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function client(
  list: (p?: IncidentListParams) => Promise<IncidentListResult>,
  advisory: () => Promise<{ advisory: boolean }> = async () => ({ advisory: false }),
) {
  const incidentList = vi.fn(list);
  const c: IncidentsClientLike = {
    incidentList,
    incidentGet: vi.fn(),
    incidentTimeline: vi.fn(),
    incidentFindings: vi.fn(),
    incidentAdvisory: vi.fn(advisory),
  } as unknown as IncidentsClientLike;
  return { c, incidentList };
}

function make(
  list: (p?: IncidentListParams) => Promise<IncidentListResult>,
  opts: {
    connection?: ReturnType<typeof fakeConnection>;
    latch?: UnsupportedLatch;
    connected?: () => boolean;
    now?: () => number;
    advisory?: () => Promise<{ advisory: boolean }>;
  } = {},
) {
  const { c, incidentList } = client(list, opts.advisory);
  const connection = opts.connection ?? fakeConnection();
  const latch = opts.latch ?? createUnsupportedLatch();
  const connected = opts.connected ?? (() => true);
  const iv = createIncidentsView({
    connection,
    client: () => (connected() ? c : undefined),
    latch,
    now: opts.now ?? (() => NOW),
    log,
  });
  return { iv, incidentList, connection, latch };
}

const okList = (records: IncidentSummary[]) => async () => result("ok", records);

describe("createIncidentsView", () => {
  it("issues the open read and the recent read together, with the pinned params", async () => {
    const calls: unknown[] = [];
    const gate = deferred<void>();
    const { iv } = make(async (p) => {
      calls.push(p);
      await gate.promise;
      return result("ok", []);
    });
    const pending = iv.ensureLoaded();
    await Promise.resolve();
    // Both are in flight before either resolves.
    expect(calls).toEqual([{ open: true, limit: 200 }, { limit: 50 }]);
    gate.resolve();
    await pending;
  });

  it("renders the merged rows in the view", async () => {
    const { iv } = make(okList([sum({ id: "a" })]));
    const rows = await iv.view.getChildren();
    expect(rows.map((r) => r.id)).toEqual([rowId("a")]);
    expect(iv.lastLoad()?.kind).toBe("rows");
  });

  it("advisory on: its row comes first, whatever the list says; off or failed: no row", async () => {
    const on = make(okList([sum({ id: "a" })]), { advisory: async () => ({ advisory: true }) });
    const rows = await on.iv.view.getChildren();
    expect(rows.map((r) => r.id)).toEqual([ADVISORY_ROW.id, rowId("a")]);
    const empty = make(okList([]), { advisory: async () => ({ advisory: true }) });
    expect((await empty.iv.view.getChildren())[0]?.id).toBe(ADVISORY_ROW.id);
    const failed = make(okList([sum({ id: "a" })]), {
      advisory: async () => {
        throw new Error("x");
      },
    });
    expect((await failed.iv.view.getChildren()).map((r) => r.id)).toEqual([rowId("a")]);
  });

  it("the advisory row survives a render that reuses an ensureLoaded load", async () => {
    const t = make(okList([sum({ id: "a" })]), { advisory: async () => ({ advisory: true }) });
    await t.iv.ensureLoaded();
    expect((await t.iv.view.getChildren())[0]?.id).toBe(ADVISORY_ROW.id);
    expect(t.incidentList).toHaveBeenCalledTimes(2);
  });

  it("resolves only a row from the last load", async () => {
    let records = [sum({ id: "a" }), sum({ id: "b", status: "closed" })];
    const { iv } = make(async () => result("ok", records));
    const rows = await iv.view.getChildren();
    const rowA = rows[0];
    expect(iv.resolve(rowA)?.id).toBe("a");
    expect(iv.resolve({ id: rowId("b") })?.id).toBe("b");
    expect(iv.resolve({ id: "inc_0123456789abcdef" })).toBeUndefined();
    expect(iv.resolve("incident:x")).toBeUndefined();
    expect(iv.resolve(undefined)).toBeUndefined();
    expect(iv.resolve(null)).toBeUndefined();
    // An inherited id is not the object's own.
    expect(iv.resolve(Object.create({ id: rowId("a") }))).toBeUndefined();

    records = [sum({ id: "b", status: "closed" })];
    await iv.ensureLoaded({ force: true });
    expect(iv.resolve(rowA)).toBeUndefined();
    expect(iv.resolve({ id: rowId("b") })?.id).toBe("b");
  });

  it("never lets an older load that finishes last overwrite a newer one (Review Focus 3)", async () => {
    const a = deferred<IncidentListResult>();
    const b = deferred<IncidentListResult>();
    let n = 0;
    const { iv } = make(() => {
      n++;
      return n <= 2 ? a.promise : b.promise;
    });
    const loadA = iv.ensureLoaded({ force: true });
    const loadB = iv.ensureLoaded({ force: true });
    b.resolve(result("ok", [sum({ id: "b" })]));
    await loadB;
    a.resolve(result("ok", [sum({ id: "a" })]));
    await loadA;
    const last = iv.lastLoad();
    expect(last?.kind === "rows" && last.open.map((s) => s.id)).toEqual(["b"]);
    expect(iv.resolve({ id: rowId("b") })?.id).toBe("b");
    expect(iv.resolve({ id: rowId("a") })).toBeUndefined();
  });

  it("an older view load finishing last renders the newer rows, not its own", async () => {
    const a = deferred<IncidentListResult>();
    const b = deferred<IncidentListResult>();
    let n = 0;
    const { iv } = make(() => {
      n++;
      return n <= 2 ? a.promise : b.promise;
    });
    const rowsA = iv.view.getChildren();
    const rowsB = iv.view.getChildren();
    b.resolve(result("ok", [sum({ id: "b" })]));
    await rowsB;
    a.resolve(result("ok", [sum({ id: "a" })]));
    expect((await rowsA).map((r) => r.id)).toEqual([rowId("b")]);
  });

  it("ensureLoaded loads once with no load yet, and reuses a settled one", async () => {
    for (const status of ["ok", "none", "no_data"]) {
      const { iv, incidentList } = make(async () =>
        result(status, status === "ok" ? [sum({ id: "a" })] : []),
      );
      const first = await iv.ensureLoaded();
      expect(incidentList).toHaveBeenCalledTimes(2);
      expect(await iv.ensureLoaded()).toBe(first);
      expect(incidentList).toHaveBeenCalledTimes(2);
    }
  });

  it("ensureLoaded reuses an unsupported load without a call", async () => {
    const latch = createUnsupportedLatch();
    const { iv, incidentList } = make(
      async () => {
        throw Object.assign(new Error("Method not found"), { code: -32601 });
      },
      { latch },
    );
    const first = await iv.ensureLoaded();
    expect(first).toEqual({ kind: "unsupported", message: INCIDENTS_UNSUPPORTED });
    const calls = incidentList.mock.calls.length;
    expect(await iv.ensureLoaded()).toBe(first);
    expect(incidentList).toHaveBeenCalledTimes(calls);
  });

  it("a latched method short-circuits to its message with no read", async () => {
    const latch = createUnsupportedLatch();
    latch.set("incident.list", INCIDENTS_UNSUPPORTED);
    const { iv, incidentList } = make(okList([sum({ id: "a" })]), { latch });
    expect(await iv.ensureLoaded()).toEqual({
      kind: "unsupported",
      message: INCIDENTS_UNSUPPORTED,
    });
    expect(incidentList).not.toHaveBeenCalled();
  });

  it("ensureLoaded loads again after a failure, and on force", async () => {
    let fail = true;
    const { iv, incidentList } = make(async () => {
      if (fail) throw new Error("boom");
      return result("ok", [sum({ id: "a" })]);
    });
    expect((await iv.ensureLoaded()).kind).toBe("failed");
    fail = false;
    expect((await iv.ensureLoaded()).kind).toBe("rows");
    expect(incidentList).toHaveBeenCalledTimes(4);
    await iv.ensureLoaded({ force: true });
    expect(incidentList).toHaveBeenCalledTimes(6);
  });

  it("a connection change clears the last load and the row map", async () => {
    const { iv, connection } = make(okList([sum({ id: "a" })]));
    await iv.ensureLoaded();
    expect(iv.resolve({ id: rowId("a") })).toBeDefined();
    connection.set({ kind: "disconnected", socketPath: "s", reason: "x" });
    expect(iv.lastLoad()).toBeUndefined();
    expect(iv.resolve({ id: rowId("a") })).toBeUndefined();
  });

  it("a load started before a connection change applies nothing when it lands", async () => {
    const gate = deferred<IncidentListResult>();
    const { iv, connection } = make(() => gate.promise);
    const pending = iv.ensureLoaded();
    connection.set({ kind: "connected", socketPath: "other" });
    gate.resolve(result("ok", [sum({ id: "a" })]));
    const got = await pending;
    expect(got).toEqual({ kind: "failed", message: CONNECTION_CHANGED });
    expect(iv.lastLoad()).toBeUndefined();
    expect(iv.resolve({ id: rowId("a") })).toBeUndefined();
  });

  it("a load dropped by a disconnect says not connected, not that the connection changed", async () => {
    const gate = deferred<IncidentListResult>();
    let connected = true;
    const { iv, connection } = make(() => gate.promise, { connected: () => connected });
    const pending = iv.ensureLoaded();
    connected = false;
    connection.set({ kind: "disconnected", socketPath: "s", reason: "x" });
    gate.resolve(result("ok", [sum({ id: "a" })]));
    expect(await pending).toEqual({
      kind: "failed",
      message: "Nimbus: not connected to the Gateway.",
    });
  });

  it("a load from ensureLoaded is what the tree shows next, with no second read", async () => {
    let records = [sum({ id: "a" })];
    const { iv, incidentList } = make(async () => result("ok", records));
    expect((await iv.view.getChildren()).map((r) => r.id)).toEqual([rowId("a")]);
    const fired = vi.fn();
    iv.view.onDidChangeTreeData?.(fired);
    records = [sum({ id: "b" })];
    await iv.ensureLoaded({ force: true });
    expect(fired).toHaveBeenCalledTimes(1);
    const calls = incidentList.mock.calls.length;
    expect((await iv.view.getChildren()).map((r) => r.id)).toEqual([rowId("b")]);
    expect(incidentList).toHaveBeenCalledTimes(calls);
    // Only that one render reuses it: the next refresh reads again.
    await iv.view.getChildren();
    expect(incidentList).toHaveBeenCalledTimes(calls + 2);
  });

  it("two concurrent ensureLoaded calls share one load", async () => {
    const gate = deferred<void>();
    const { iv, incidentList } = make(async () => {
      await gate.promise;
      return result("ok", [sum({ id: "a" })]);
    });
    const one = iv.ensureLoaded();
    const two = iv.ensureLoaded();
    gate.resolve();
    expect(await two).toBe(await one);
    expect(incidentList).toHaveBeenCalledTimes(2);
  });

  it("a forced load does not join one already in flight", async () => {
    const gate = deferred<void>();
    let n = 0;
    const { iv, incidentList } = make(async () => {
      const id = ++n <= 2 ? "a" : "b";
      await gate.promise;
      return result("ok", [sum({ id })]);
    });
    const one = iv.ensureLoaded();
    const two = iv.ensureLoaded({ force: true });
    gate.resolve();
    const [gotOne, gotTwo] = await Promise.all([one, two]);
    expect(incidentList).toHaveBeenCalledTimes(4);
    expect(gotOne.kind === "rows" && gotOne.open.map((s) => s.id)).toEqual(["a"]);
    expect(gotTwo.kind === "rows" && gotTwo.open.map((s) => s.id)).toEqual(["b"]);
    expect(iv.lastLoad()).toBe(gotTwo);
  });

  it("a load from ensureLoaded is not reused once the render window has passed", async () => {
    let now = NOW;
    let records = [sum({ id: "a" })];
    const { iv, incidentList } = make(async () => result("ok", records), { now: () => now });
    await iv.ensureLoaded();
    const calls = incidentList.mock.calls.length;
    now += RENDER_APPLIED_MS + 1;
    records = [sum({ id: "b" })];
    expect((await iv.view.getChildren()).map((r) => r.id)).toEqual([rowId("b")]);
    expect(incidentList).toHaveBeenCalledTimes(calls + 2);
  });

  it("the public refresh after an ensureLoaded load reads again", async () => {
    let records = [sum({ id: "a" })];
    const { iv, incidentList } = make(async () => result("ok", records));
    await iv.ensureLoaded();
    const calls = incidentList.mock.calls.length;
    records = [sum({ id: "b" })];
    iv.refresh();
    expect((await iv.view.getChildren()).map((r) => r.id)).toEqual([rowId("b")]);
    expect(incidentList).toHaveBeenCalledTimes(calls + 2);
  });

  it("disconnected: the view shows createDataView's placeholder and reads nothing", async () => {
    const connection = fakeConnection({ kind: "disconnected", socketPath: "s", reason: "x" });
    const { iv, incidentList } = make(okList([sum({ id: "a" })]), { connection });
    expect(await iv.view.getChildren()).toEqual([]);
    connection.set({ kind: "connecting", socketPath: "s" });
    expect((await iv.view.getChildren())[0]?.label).toBe("Connecting to the Nimbus Gateway…");
    expect(incidentList).not.toHaveBeenCalled();
  });

  it("refresh fires the view's change event", () => {
    const { iv } = make(okList([]));
    const fired = vi.fn();
    iv.view.onDidChangeTreeData?.(fired);
    iv.refresh();
    expect(fired).toHaveBeenCalledTimes(1);
    iv.dispose();
  });
});

describe("createVisibilityRefresh", () => {
  function setup() {
    const refresh = vi.fn();
    const timers: Array<{ ms: number; fn: () => void; disposed: boolean }> = [];
    const every = vi.fn((ms: number, fn: () => void) => {
      const t = { ms, fn, disposed: false };
      timers.push(t);
      return {
        dispose: () => {
          t.disposed = true;
        },
      };
    });
    return { refresh, timers, every, r: createVisibilityRefresh({ refresh, every }) };
  }

  it("pins the cadence at five minutes", () => {
    expect(INCIDENTS_REFRESH_MS).toBe(300_000);
  });

  it("starts one 300,000 ms timer while visible, calling refresh", () => {
    const { r, timers, every, refresh } = setup();
    r.visibilityChanged(true);
    expect(every).toHaveBeenCalledTimes(1);
    expect(timers[0]?.ms).toBe(300_000);
    timers[0]?.fn();
    expect(refresh).toHaveBeenCalledTimes(1);
    r.visibilityChanged(true);
    expect(every).toHaveBeenCalledTimes(1);
  });

  it("stops when hidden, restarts when shown again, and stops on dispose", () => {
    const { r, timers, every } = setup();
    r.visibilityChanged(true);
    r.visibilityChanged(false);
    expect(timers[0]?.disposed).toBe(true);
    r.visibilityChanged(false);
    r.visibilityChanged(true);
    expect(every).toHaveBeenCalledTimes(2);
    r.dispose();
    expect(timers[1]?.disposed).toBe(true);
  });

  describe("after the Gateway says a record changed", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("reads once, half a second after a burst ends, while visible", () => {
      const { r, refresh } = setup();
      r.visibilityChanged(true);
      r.changed();
      vi.advanceTimersByTime(400);
      r.changed();
      vi.advanceTimersByTime(INCIDENTS_EVENT_DEBOUNCE_MS - 1);
      expect(refresh).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(refresh).toHaveBeenCalledTimes(1);
      r.visibilityChanged(false);
      r.visibilityChanged(true);
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("reads nothing while hidden, then once when shown", () => {
      const { r, refresh } = setup();
      r.changed();
      r.changed();
      vi.advanceTimersByTime(10_000);
      expect(refresh).not.toHaveBeenCalled();
      r.visibilityChanged(true);
      vi.advanceTimersByTime(10_000);
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("a view hidden before the read keeps it for the next showing", () => {
      const { r, refresh } = setup();
      r.visibilityChanged(true);
      r.changed();
      r.visibilityChanged(false);
      vi.advanceTimersByTime(10_000);
      expect(refresh).not.toHaveBeenCalled();
      r.visibilityChanged(true);
      expect(refresh).toHaveBeenCalledTimes(1);
    });

    it("a connection change drops what was owed for the old one, waiting or remembered", () => {
      const { r, refresh } = setup();
      r.visibilityChanged(true);
      r.changed();
      r.reset();
      vi.advanceTimersByTime(10_000);
      r.visibilityChanged(false);
      r.changed();
      r.reset();
      r.visibilityChanged(true);
      expect(refresh).not.toHaveBeenCalled();
    });

    it("dispose drops a read still waiting", () => {
      const { r, refresh } = setup();
      r.visibilityChanged(true);
      r.changed();
      r.dispose();
      vi.advanceTimersByTime(10_000);
      expect(refresh).not.toHaveBeenCalled();
    });
  });
});
