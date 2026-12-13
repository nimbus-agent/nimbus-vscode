import { describe, expect, test } from "vitest";

import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { createEgressView, type EgressClientLike } from "../../src/sidebar/egress-view.js";
import type { SidebarConnection } from "../../src/sidebar/tree-view.js";

function makeConnection(initial: ConnectionState): { connection: SidebarConnection } {
  const state = initial;
  const listeners = new Set<(s: ConnectionState) => void>();
  return {
    connection: {
      current: () => state,
      onState: (l) => {
        listeners.add(l);
        return { dispose: () => listeners.delete(l) };
      },
    },
  };
}

const connected: ConnectionState = { kind: "connected", socketPath: "/s" };

function egressRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    timestamp: 1_000,
    destination: "gmail",
    method: "send",
    resultStatus: "authorized",
    hitlStatus: "approved",
    ...over,
  };
}

describe("createEgressView", () => {
  test("shows a not-connected row and never calls the client when the client is missing", async () => {
    let calls = 0;
    const c = makeConnection(connected);
    const view = createEgressView({
      connection: c.connection,
      getClient: () => {
        calls += 1;
        return undefined;
      },
    });
    const rows = await view.getChildren();
    expect(rows[0]?.label).toMatch(/reconnect/i);
    expect(calls).toBe(1);
  });

  test("maps ledger rows to items when connected, dropping unparseable rows", async () => {
    const client: EgressClientLike = {
      egressList: async () => ({
        rows: [
          egressRow({ id: 1, resultStatus: "authorized", timestamp: 1_000 }),
          egressRow({ id: 2, resultStatus: "blocked", timestamp: 2_000 }),
          "garbage",
        ],
      }),
    };
    const c = makeConnection(connected);
    const view = createEgressView({
      connection: c.connection,
      getClient: () => client,
      now: () => 61_000,
    });
    const rows = await view.getChildren();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ label: "gmail.send", iconId: "pass", description: "1m ago" });
    expect(rows[1]).toMatchObject({ iconId: "error" });
  });

  test("shows an empty-state row when connected with no rows", async () => {
    const c = makeConnection(connected);
    const view = createEgressView({
      connection: c.connection,
      getClient: () => ({ egressList: async () => ({ rows: [] }) }),
    });
    expect((await view.getChildren())[0]?.label).toBe("No egress entries yet");
  });

  test("surfaces an error row when egressList rejects", async () => {
    const c = makeConnection(connected);
    const view = createEgressView({
      connection: c.connection,
      getClient: () => ({
        egressList: async () => {
          throw new Error("ipc boom");
        },
      }),
    });
    const rows = await view.getChildren();
    expect(rows[0]?.label).toMatch(/failed to load the egress ledger/i);
    expect(rows[0]?.tooltip).toContain("ipc boom");
    expect(rows[0]?.iconId).toBe("error");
  });

  test("passes the configured limit through to egressList", async () => {
    let seen: number | undefined;
    const c = makeConnection(connected);
    const view = createEgressView({
      connection: c.connection,
      limit: 25,
      getClient: () => ({
        egressList: async (params) => {
          seen = params?.limit;
          return { rows: [] };
        },
      }),
    });
    await view.getChildren();
    expect(seen).toBe(25);
  });
});

describe("createEgressView appendLatest", () => {
  type ListParams = { since?: number; until?: number; limit?: number };

  // A client whose egressList answers from a queue of responders, recording
  // every call's params so a test can count reads and check their shape.
  function programmableClient(): {
    client: EgressClientLike;
    calls: Array<ListParams | undefined>;
    next: (respond: (p: ListParams | undefined) => Promise<{ rows: unknown[] }>) => void;
  } {
    const calls: Array<ListParams | undefined> = [];
    const queue: Array<(p: ListParams | undefined) => Promise<{ rows: unknown[] }>> = [];
    return {
      calls,
      next: (respond) => queue.push(respond),
      client: {
        egressList: (params) => {
          calls.push(params);
          const respond = queue.shift();
          return respond === undefined ? Promise.resolve({ rows: [] }) : respond(params);
        },
      },
    };
  }

  const rowsOf = (...ids: number[]): { rows: unknown[] } => ({
    rows: ids.map((id) => egressRow({ id, timestamp: id * 1_000, method: `m${id}` })),
  });

  function setup(extra: { noteTransportFailure?: (e: unknown) => void } = {}): {
    view: ReturnType<typeof createEgressView>;
    p: ReturnType<typeof programmableClient>;
    warnings: string[];
    changes: () => number;
  } {
    const p = programmableClient();
    const warnings: string[] = [];
    const c = makeConnection(connected);
    const view = createEgressView({
      connection: c.connection,
      getClient: () => p.client,
      now: () => 100_000,
      log: { warn: (m) => warnings.push(m) },
      ...extra,
    });
    let changed = 0;
    view.onDidChangeTreeData?.(() => {
      changed += 1;
    });
    return { view, p, warnings, changes: () => changed };
  }

  const labels = async (view: ReturnType<typeof createEgressView>): Promise<string[]> =>
    (await view.getChildren()).map((r) => r.label);

  test("before any load, appendLatest reads nothing", async () => {
    const { view, p } = setup();
    await view.appendLatest(5);
    expect(p.calls).toHaveLength(0);
  });

  test("an empty load followed by appendLatest falls back to a full reload", async () => {
    const { view, p } = setup();
    await view.getChildren();
    await view.appendLatest(5);
    p.next(async () => rowsOf(5));
    expect(await labels(view)).toEqual(["gmail.m5"]);
    expect(p.calls).toEqual([{ limit: 200 }, { limit: 200 }]);
  });

  test("an append merges by id, newest id first, without a second fetch", async () => {
    const { view, p, changes } = setup();
    p.next(async () => rowsOf(3, 2));
    await view.getChildren();
    p.next(async () => rowsOf(4, 3));
    const before = changes();
    await view.appendLatest(4);
    expect(changes()).toBe(before + 1);
    expect(p.calls[1]).toEqual({ since: 0, limit: 200 });
    expect(await labels(view)).toEqual(["gmail.m4", "gmail.m3", "gmail.m2"]);
    expect(p.calls).toHaveLength(2);
  });

  test("the append window starts 5 s before the newest loaded row", async () => {
    const { view, p } = setup();
    p.next(async () => ({ rows: [egressRow({ id: 7, timestamp: 60_000 })] }));
    await view.getChildren();
    p.next(async () => ({ rows: [egressRow({ id: 8, timestamp: 61_000 })] }));
    await view.appendLatest(8);
    expect(p.calls[1]).toEqual({ since: 55_000, limit: 200 });
  });

  test("an append read of 200 rows falls back to a full reload", async () => {
    const { view, p } = setup();
    p.next(async () => rowsOf(1));
    await view.getChildren();
    const many = Array.from({ length: 200 }, (_, i) => 300 - i);
    p.next(async () => rowsOf(...many));
    await view.appendLatest(300);
    p.next(async () => rowsOf(9));
    expect(await labels(view)).toEqual(["gmail.m9"]);
    expect(p.calls[2]).toEqual({ limit: 200 });
  });

  test("a headId missing from the merged rows falls back to a full reload", async () => {
    const { view, p } = setup();
    p.next(async () => rowsOf(3));
    await view.getChildren();
    p.next(async () => rowsOf(4));
    await view.appendLatest(9);
    p.next(async () => rowsOf(9, 4, 3));
    expect(await labels(view)).toEqual(["gmail.m9", "gmail.m4", "gmail.m3"]);
    expect(p.calls).toHaveLength(3);
    expect(p.calls[2]).toEqual({ limit: 200 });
  });

  test("a higher id sorts first even with an older timestamp", async () => {
    const { view, p } = setup();
    p.next(async () => ({ rows: [egressRow({ id: 4, timestamp: 9_000, method: "m4" })] }));
    await view.getChildren();
    p.next(async () => ({ rows: [egressRow({ id: 5, timestamp: 2_000, method: "m5" })] }));
    await view.appendLatest(5);
    expect(await labels(view)).toEqual(["gmail.m5", "gmail.m4"]);
  });

  test("a refresh while an append is pending discards the stale append", async () => {
    const { view, p } = setup();
    p.next(async () => rowsOf(2));
    await view.getChildren();
    let release: (v: { rows: unknown[] }) => void = () => undefined;
    p.next(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    const pending = view.appendLatest(3);
    view.refresh();
    p.next(async () => rowsOf(10, 2));
    expect(await labels(view)).toEqual(["gmail.m10", "gmail.m2"]);
    release(rowsOf(3));
    await pending;
    expect(await labels(view)).toEqual(["gmail.m10", "gmail.m2"]);
    expect(p.calls).toHaveLength(3);
  });

  test("a failed append leaves the rows alone, warns and reports the failure", async () => {
    const noted: unknown[] = [];
    const { view, p, warnings } = setup({ noteTransportFailure: (e) => noted.push(e) });
    p.next(async () => rowsOf(3, 2));
    await view.getChildren();
    const boom = new Error("pipe gone");
    p.next(async () => {
      throw boom;
    });
    await view.appendLatest(4);
    expect(await labels(view)).toEqual(["gmail.m3", "gmail.m2"]);
    expect(noted).toEqual([boom]);
    expect(warnings.some((w) => w.includes("pipe gone"))).toBe(true);
    expect(p.calls).toHaveLength(2);
  });

  test("after a failed first load, an append does a full reload", async () => {
    const { view, p, changes } = setup();
    p.next(async () => {
      throw new Error("boom");
    });
    expect(await labels(view)).toEqual([expect.stringContaining("Failed to load")]);
    const before = changes();
    await view.appendLatest(2);
    expect(changes()).toBe(before + 1);
    p.next(async () => rowsOf(2, 1));
    expect(await labels(view)).toEqual(["gmail.m2", "gmail.m1"]);
    expect(p.calls).toEqual([{ limit: 200 }, { limit: 200 }]);
  });

  test("a connection change forces the next render to reload", async () => {
    const p = programmableClient();
    const listeners = new Set<(s: ConnectionState) => void>();
    const view = createEgressView({
      connection: {
        current: () => connected,
        onState: (l) => {
          listeners.add(l);
          return { dispose: () => listeners.delete(l) };
        },
      },
      getClient: () => p.client,
    });
    p.next(async () => rowsOf(1));
    await view.getChildren();
    for (const l of listeners) l(connected);
    await view.appendLatest(2);
    expect(p.calls).toHaveLength(1);
    p.next(async () => rowsOf(2, 1));
    expect((await view.getChildren()).map((r) => r.label)).toEqual(["gmail.m2", "gmail.m1"]);
  });
});
