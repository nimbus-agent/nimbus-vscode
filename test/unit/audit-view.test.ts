import { describe, expect, test } from "vitest";

import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { auditSummaryItem } from "../../src/sidebar/audit.js";
import { type AuditClientLike, createAuditView } from "../../src/sidebar/audit-view.js";
import type { SidebarConnection } from "../../src/sidebar/tree-view.js";

function makeConnection(initial: ConnectionState): {
  connection: SidebarConnection;
  set(s: ConnectionState): void;
  listenerCount(): number;
} {
  let state = initial;
  const listeners = new Set<(s: ConnectionState) => void>();
  return {
    connection: {
      current: () => state,
      onState: (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    set: (s) => {
      state = s;
      for (const l of listeners) l(s);
    },
    listenerCount: () => listeners.size,
  };
}

const connected: ConnectionState = { kind: "connected", socketPath: "/s" };

function entryRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1,
    actionType: "github.pr.merge",
    hitlStatus: "approved",
    actionJson: "{}",
    timestamp: 5_000,
    ...over,
  };
}

describe("createAuditView", () => {
  test("shows a connection placeholder and never calls the client when disconnected", async () => {
    let calls = 0;
    const client: AuditClientLike = {
      auditList: async () => {
        calls += 1;
        return [];
      },
    };
    const c = makeConnection({ kind: "disconnected", socketPath: "/s", reason: "down" });
    const view = createAuditView({ connection: c.connection, getClient: () => client });
    const rows = await view.getChildren();
    expect(rows).toEqual([]); // empty tree → the viewsWelcome content renders instead
    expect(calls).toBe(0);
  });

  test("maps audit entries to rows when connected", async () => {
    const client: AuditClientLike = {
      auditList: async () => [
        entryRow({ id: 1, actionType: "a", hitlStatus: "approved", timestamp: 1_000 }),
        entryRow({ id: 2, actionType: "b", hitlStatus: "rejected", timestamp: 2_000 }),
        "garbage-row",
      ],
    };
    const c = makeConnection(connected);
    const view = createAuditView({
      connection: c.connection,
      getClient: () => client,
      now: () => 61_000,
    });
    const rows = await view.getChildren();
    expect(rows).toHaveLength(2); // the unparseable row is dropped
    expect(rows[0]).toMatchObject({ label: "a", iconId: "pass", description: "1m ago" });
    expect(rows[1]).toMatchObject({ label: "b", iconId: "error" });
  });

  test("shows an empty-state row when connected with no entries", async () => {
    const c = makeConnection(connected);
    const view = createAuditView({
      connection: c.connection,
      getClient: () => ({ auditList: async () => [] }),
    });
    expect((await view.getChildren())[0]?.label).toBe("No audit entries yet");
  });

  test("surfaces an error row when auditList rejects", async () => {
    const c = makeConnection(connected);
    const view = createAuditView({
      connection: c.connection,
      getClient: () => ({
        auditList: async () => {
          throw new Error("ipc boom");
        },
      }),
    });
    const rows = await view.getChildren();
    expect(rows[0]?.label).toMatch(/failed to load/i);
    expect(rows[0]?.tooltip).toContain("ipc boom");
    expect(rows[0]?.iconId).toBe("error");
  });

  test("falls back to a not-connected row when connected but the client is missing", async () => {
    const c = makeConnection(connected);
    const view = createAuditView({ connection: c.connection, getClient: () => undefined });
    expect((await view.getChildren())[0]?.label).toMatch(/reconnect/i);
  });

  test("returns no children for a non-root element", async () => {
    const c = makeConnection(connected);
    const view = createAuditView({
      connection: c.connection,
      getClient: () => ({ auditList: async () => [] }),
    });
    expect(await view.getChildren({ label: "row" })).toEqual([]);
  });

  test("passes the configured limit through to auditList", async () => {
    let seen: number | undefined;
    const c = makeConnection(connected);
    const view = createAuditView({
      connection: c.connection,
      limit: 25,
      getClient: () => ({
        auditList: async (limit) => {
          seen = limit;
          return [];
        },
      }),
    });
    await view.getChildren();
    expect(seen).toBe(25);
  });

  test("refresh and connection changes fire onDidChangeTreeData; dispose unsubscribes", async () => {
    const c = makeConnection(connected);
    const view = createAuditView({
      connection: c.connection,
      getClient: () => ({ auditList: async () => [] }),
    });
    let fired = 0;
    view.onDidChangeTreeData?.(() => {
      fired += 1;
    });
    view.refresh();
    c.set({ kind: "idle" });
    expect(fired).toBe(2);
    expect(c.listenerCount()).toBe(1);
    view.dispose();
    expect(c.listenerCount()).toBe(0);
  });
  describe("the summary row", () => {
    const summary = {
      total: 1204,
      byOutcome: { approved: 1150, rejected: 3, not_required: 51 },
      byService: { github: 900, slack: 304 },
    };

    test("comes first, with the total and the outcomes", async () => {
      const c = makeConnection(connected);
      const view = createAuditView({
        connection: c.connection,
        getClient: () => ({
          auditList: async () => [entryRow()],
          auditGetSummary: async () => summary,
        }),
      });
      const rows = await view.getChildren();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        label: "1,204 actions",
        description: "1,150 approved · 3 rejected · 51 no consent required",
        tooltip: "github: 900\nslack: 304",
      });
      expect(rows[0]?.command).toBeUndefined();
      expect(rows[1]?.label).toBe("github.pr.merge");
    });

    test("a total of 0 gives no row", async () => {
      const c = makeConnection(connected);
      const view = createAuditView({
        connection: c.connection,
        getClient: () => ({
          auditList: async () => [entryRow()],
          auditGetSummary: async () => ({ total: 0, byOutcome: {}, byService: {} }),
        }),
      });
      const rows = await view.getChildren();
      expect(rows.map((r) => r.label)).toEqual(["github.pr.merge"]);
    });

    test("a rejecting summary read still shows the list, and logs at debug", async () => {
      const debug: string[] = [];
      const c = makeConnection(connected);
      const view = createAuditView({
        connection: c.connection,
        log: { debug: (m) => debug.push(m) },
        getClient: () => ({
          auditList: async () => [entryRow()],
          auditGetSummary: async () => {
            throw new Error("method not found");
          },
        }),
      });
      const rows = await view.getChildren();
      expect(rows.map((r) => r.label)).toEqual(["github.pr.merge"]);
      expect(debug.some((m) => m.includes("method not found"))).toBe(true);
    });
  });
});

describe("auditSummaryItem", () => {
  test("one action is singular", () => {
    const item = auditSummaryItem({ total: 1, byOutcome: { approved: 1 }, byService: { a: 1 } });
    expect(item?.label).toBe("1 action");
    expect(item?.description).toBe("1 approved");
  });

  test("zeros are omitted and other outcomes follow alphabetically", () => {
    const item = auditSummaryItem({
      total: 20,
      byOutcome: { zeta: 2, rejected: 0, approved: 10, not_required: 5, alpha: 3 },
      byService: {},
    });
    expect(item?.description).toBe("10 approved · 5 no consent required · 3 alpha · 2 zeta");
  });

  test("the tooltip lists the top 10 services by count", () => {
    const byService: Record<string, number> = {};
    for (let i = 1; i <= 12; i++) byService[`s${String(i).padStart(2, "0")}`] = i * 1000;
    const item = auditSummaryItem({ total: 78_000, byOutcome: {}, byService });
    const lines = String(item?.tooltip).split("\n");
    expect(lines).toHaveLength(10);
    expect(lines[0]).toBe("s12: 12,000");
    expect(lines[9]).toBe("s03: 3,000");
  });

  test("a total of 0 gives no item", () => {
    expect(auditSummaryItem({ total: 0, byOutcome: {}, byService: {} })).toBeUndefined();
  });
});
