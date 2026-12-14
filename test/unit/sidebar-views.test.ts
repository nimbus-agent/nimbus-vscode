import type { QueryItemsCursor } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";

import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { createAgentsView } from "../../src/sidebar/agents-view.js";
import { type IndexItem, toIndexQuery } from "../../src/sidebar/index.js";
import {
  createIndexView,
  type IndexPage,
  type IndexPageQuery,
} from "../../src/sidebar/index-view.js";
import {
  applyThemeIcons,
  connectionPlaceholder,
  createDataView,
  createPlaceholderView,
  type SidebarConnection,
  toTreeItem,
} from "../../src/sidebar/tree-view.js";

// A controllable SidebarConnection: tests drive state transitions via `set`,
// and `listenerCount` exposes whether the view cleaned up on dispose.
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
        return {
          dispose: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    set: (s) => {
      state = s;
      for (const l of listeners) l(s);
    },
    listenerCount: () => listeners.size,
  };
}

describe("connectionPlaceholder", () => {
  test("returns undefined when connected (the view renders its own data)", () => {
    expect(connectionPlaceholder({ kind: "connected", socketPath: "/s" })).toBeUndefined();
  });

  test("idle / connecting / starting-gateway all show a connecting row", () => {
    const states: ConnectionState[] = [
      { kind: "idle" },
      { kind: "connecting", socketPath: "/s" },
      { kind: "starting-gateway", socketPath: "/s" },
    ];
    for (const s of states) {
      const items = connectionPlaceholder(s);
      expect(items).toHaveLength(1);
      expect(items?.[0]?.label).toMatch(/Connecting/);
      expect(items?.[0]?.command).toBeUndefined();
    }
  });

  test("disconnected renders an empty tree so the viewsWelcome content takes over", () => {
    // Load-bearing: VS Code shows a view's viewsWelcome (the start/troubleshoot
    // buttons, when "!nimbus.connected") only when the tree is EMPTY. A
    // placeholder row here would permanently suppress it.
    const items = connectionPlaceholder({
      kind: "disconnected",
      socketPath: "/s",
      reason: "ECONNREFUSED",
    });
    expect(items).toEqual([]);
  });

  test("permission-denied points at the logs", () => {
    const items = connectionPlaceholder({ kind: "permission-denied", socketPath: "/sock" });
    expect(items?.[0]?.command?.command).toBe("nimbus.openLogs");
    expect(items?.[0]?.tooltip).toContain("/sock");
  });
});

describe("createPlaceholderView", () => {
  test("getChildren reflects the live connection state", async () => {
    const c = makeConnection({ kind: "idle" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "nothing here" });
    expect((await view.getChildren())[0]?.label).toMatch(/Connecting/);
    c.set({ kind: "connected", socketPath: "/s" });
    expect(await view.getChildren()).toEqual([{ label: "nothing here" }]);
  });

  test("getTreeItem maps a row to a leaf TreeItem carrying its command", async () => {
    const c = makeConnection({ kind: "permission-denied", socketPath: "/s" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "x" });
    const [row] = await view.getChildren();
    if (row === undefined) throw new Error("expected a placeholder row");
    const item = view.getTreeItem(row);
    expect(item.collapsibleState).toBe(0);
    expect(item.label).toMatch(/permission denied/i);
    expect(item.command?.command).toBe("nimbus.openLogs");
  });

  test("fires onDidChangeTreeData when the connection state changes", () => {
    const c = makeConnection({ kind: "idle" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "x" });
    let fired = 0;
    view.onDidChangeTreeData?.(() => {
      fired += 1;
    });
    c.set({ kind: "connected", socketPath: "/s" });
    c.set({ kind: "disconnected", socketPath: "/s", reason: "bye" });
    expect(fired).toBe(2);
  });

  test("dispose unsubscribes from the connection", () => {
    const c = makeConnection({ kind: "idle" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "x" });
    expect(c.listenerCount()).toBe(1);
    view.dispose();
    expect(c.listenerCount()).toBe(0);
  });

  test("disposing an onDidChangeTreeData subscription stops further notifications", () => {
    const c = makeConnection({ kind: "connected", socketPath: "/s" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "x" });
    let fired = 0;
    const sub = view.onDidChangeTreeData?.(() => {
      fired += 1;
    });
    c.set({ kind: "idle" });
    sub?.dispose();
    c.set({ kind: "connected", socketPath: "/s" });
    expect(fired).toBe(1);
  });
});

describe("createAgentsView", () => {
  const connected: ConnectionState = { kind: "connected", socketPath: "/s" };

  // The view is never empty now: the built-in briefs group always has rows.
  // That is the whole point of the change — the view named after the product's
  // core used to render "No agents configured" on a fresh install.
  test("with no configured agents it still shows the built-in briefs", async () => {
    const view = createAgentsView({
      connection: makeConnection(connected).connection,
      loadAgents: () => [],
      activeAgentId: () => undefined,
    });
    const groups = await view.getChildren();
    expect(groups[0]?.label).toBe("Built-in briefs");
    expect((groups[0]?.children ?? []).length).toBeGreaterThan(0);
  });

  test("with no configured agents the second group keeps settings discoverable", async () => {
    const view = createAgentsView({
      connection: makeConnection(connected).connection,
      loadAgents: () => [],
      activeAgentId: () => undefined,
    });
    const configured = (await view.getChildren())[1];
    expect(configured?.label).toBe("Configured agents");
    expect(configured?.children?.[0]?.label).toMatch(/configure agents in settings/i);
  });

  test("renders configured agents as clickable rows", async () => {
    const view = createAgentsView({
      connection: makeConnection(connected).connection,
      loadAgents: () => [{ id: "researcher", label: "Researcher" }],
      activeAgentId: () => undefined,
    });
    const row = (await view.getChildren())[1]?.children?.[0];
    expect(row?.label).toBe("Researcher");
    expect(row?.command?.command).toBe("nimbus.openAgentChat");
    expect(row?.description).toBeUndefined();
  });

  test("marks the active agent", async () => {
    const view = createAgentsView({
      connection: makeConnection(connected).connection,
      loadAgents: () => [{ id: "researcher", label: "Researcher" }],
      activeAgentId: () => "researcher",
    });
    const row = (await view.getChildren())[1]?.children?.[0];
    expect(row?.description).toBe("(active)");
  });
});

describe("createIndexView", () => {
  const connected: ConnectionState = { kind: "connected", socketPath: "/s" };
  const NOW = Date.UTC(2026, 11, 13);

  function item(id: string, service = "github", itemType?: string): IndexItem {
    return { id, name: id, service, ...(itemType !== undefined ? { itemType } : {}) };
  }
  function cursor(id: string, modifiedAt = 1): QueryItemsCursor {
    return { modifiedAt, indexPrimaryKey: id };
  }
  function page(
    items: IndexItem[],
    more: { hasMore?: boolean; nextCursor?: QueryItemsCursor; rawCount?: number } = {},
  ): IndexPage {
    return {
      items,
      rawCount: more.rawCount ?? items.length,
      hasMore: more.hasMore,
      nextCursor: more.nextCursor,
    };
  }
  function deferred<T>(): {
    promise: Promise<T>;
    resolve: (v: T) => void;
    reject: (e: unknown) => void;
  } {
    let resolve: (v: T) => void = () => {};
    let reject: (e: unknown) => void = () => {};
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  // A loadPage whose every call parks on its own deferred, so a test settles
  // pages in whatever order it is probing.
  function makeLoader(): {
    loadPage: ReturnType<typeof vi.fn<(q: IndexPageQuery) => Promise<IndexPage>>>;
    calls: Array<{ q: IndexPageQuery; d: ReturnType<typeof deferred<IndexPage>> }>;
  } {
    const calls: Array<{ q: IndexPageQuery; d: ReturnType<typeof deferred<IndexPage>> }> = [];
    const loadPage = vi.fn((q: IndexPageQuery) => {
      const d = deferred<IndexPage>();
      calls.push({ q, d });
      return d.promise;
    });
    return { loadPage, calls };
  }
  function call(
    calls: Array<{ q: IndexPageQuery; d: ReturnType<typeof deferred<IndexPage>> }>,
    n: number,
  ): { q: IndexPageQuery; d: ReturnType<typeof deferred<IndexPage>> } {
    const c = calls[n];
    if (c === undefined) throw new Error(`expected loadPage call #${n}`);
    return c;
  }
  const labels = (rows: Array<{ label: string }>): string[] => rows.map((r) => r.label);

  function setup(
    opts: {
      now?: () => number;
      connection?: SidebarConnection;
      onState?: (s: { filtered: boolean; hasMore: boolean }) => void;
    } = {},
  ) {
    const c = makeConnection(connected);
    const l = makeLoader();
    const view = createIndexView({
      connection: opts.connection ?? c.connection,
      loadPage: l.loadPage,
      limit: 100,
      now: opts.now ?? (() => NOW),
      ...(opts.onState !== undefined ? { onState: opts.onState } : {}),
    });
    return { c, l, view };
  }

  // Renders page one, resolving it with `first`.
  async function firstRender(
    s: ReturnType<typeof setup>,
    first: IndexPage,
  ): Promise<Array<{ label: string }>> {
    const rows = s.view.getChildren();
    await flush();
    call(s.l.calls, s.l.calls.length - 1).d.resolve(first);
    return (await rows) as Array<{ label: string }>;
  }

  test("empty index shows the empty-state row", async () => {
    const s = setup();
    expect(labels(await firstRender(s, page([])))).toEqual(["No indexed items yet"]);
  });

  test("loaded items render as collapsible service groups", async () => {
    const s = setup();
    const [group] = await firstRender(s, page([{ ...item("a", "gdrive"), name: "Doc" }]));
    if (group === undefined) throw new Error("expected a service group");
    expect(group.label).toBe("Google Drive");
    expect(s.view.getTreeItem(group).collapsibleState).toBe(1);
    expect((await s.view.getChildren(group))[0]?.label).toBe("Doc");
  });

  test("a failing page one renders a single error row", async () => {
    const s = setup();
    const rows = s.view.getChildren();
    await flush();
    call(s.l.calls, 0).d.reject(new Error("index offline"));
    const out = (await rows) as Array<{ label: string; tooltip?: string }>;
    expect(labels(out)).toEqual(["Failed to load index"]);
    expect(out[0]?.tooltip).toBe("index offline");
  });

  test("a failing page one keeps the filter row above the error", async () => {
    const s = setup();
    s.view.setFilter("service:github");
    const rows = s.view.getChildren();
    await flush();
    call(s.l.calls, 0).d.reject(new Error("boom"));
    expect(labels((await rows) as Array<{ label: string }>)).toEqual([
      "Filtered: service github",
      "Failed to load index",
    ]);
  });

  test("the first render asks for page one once, with the frozen query and no cursor", async () => {
    const s = setup();
    s.view.setFilter("service:github type:pr since:7d");
    const a = s.view.getChildren();
    const b = s.view.getChildren();
    await flush();
    expect(s.l.loadPage).toHaveBeenCalledTimes(1);
    const q = call(s.l.calls, 0).q;
    expect(q).toEqual(toIndexQuery("service:github type:pr since:7d", NOW));
    expect("cursor" in q).toBe(false);
    call(s.l.calls, 0).d.resolve(page([item("a")]));
    await Promise.all([a, b]);
    // From memory now: a re-render without a reset fetches nothing.
    await s.view.getChildren();
    expect(s.l.loadPage).toHaveBeenCalledTimes(1);
  });

  test("loadMore sends the next cursor, appends, and keeps the first-seen copy of a duplicate", async () => {
    const s = setup();
    await firstRender(
      s,
      page([{ ...item("a"), name: "A1" }, item("b")], { hasMore: true, nextCursor: cursor("b") }),
    );
    const more = s.view.loadMore();
    expect(call(s.l.calls, 1).q).toEqual({ cursor: cursor("b") });
    call(s.l.calls, 1).d.resolve(page([{ ...item("a"), name: "A2" }, item("c")]));
    await more;
    const [group] = await s.view.getChildren();
    if (group === undefined) throw new Error("expected a group");
    expect(labels(await s.view.getChildren(group))).toEqual(["A1", "b", "c"]);
    expect(group.description).toBe("3");
  });

  test("page one is de-duplicated by id too", async () => {
    const s = setup();
    const [group] = await firstRender(
      s,
      page([
        { ...item("a"), name: "A1" },
        { ...item("a"), name: "A2" },
      ]),
    );
    if (group === undefined) throw new Error("expected a group");
    expect(labels(await s.view.getChildren(group))).toEqual(["A1"]);
  });

  test("has-more needs hasMore === true and a cursor; otherwise loadMore does nothing", async () => {
    for (const more of [
      { hasMore: true },
      { nextCursor: cursor("a") },
      { hasMore: false, nextCursor: cursor("a") },
    ]) {
      const s = setup();
      const rows = await firstRender(s, page([item("a")], more));
      expect(labels(rows)).not.toContain("Load more");
      await s.view.loadMore();
      expect(s.l.loadPage).toHaveBeenCalledTimes(1);
    }
    const s = setup();
    const rows = (await firstRender(
      s,
      page([item("a"), item("b")], { hasMore: true, nextCursor: cursor("b") }),
    )) as Array<{ label: string; description?: string; command?: { command: string } }>;
    expect(rows.at(-1)).toMatchObject({
      label: "Load more",
      description: "2 loaded",
      command: { command: "nimbus.indexLoadMore" },
    });
  });

  test("two concurrent loadMore calls make one request", async () => {
    const s = setup();
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    const one = s.view.loadMore();
    const two = s.view.loadMore();
    expect(s.l.loadPage).toHaveBeenCalledTimes(2);
    call(s.l.calls, 1).d.resolve(page([item("b")]));
    await Promise.all([one, two]);
    expect(s.l.loadPage).toHaveBeenCalledTimes(2);
  });

  test("Loading more… shows while a page is in flight", async () => {
    const s = setup();
    const changes = vi.fn();
    s.view.onDidChangeTreeData?.(changes);
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    const more = s.view.loadMore();
    expect(changes).toHaveBeenCalledTimes(1);
    expect(labels((await s.view.getChildren()) as Array<{ label: string }>).at(-1)).toBe(
      "Loading more…",
    );
    call(s.l.calls, 1).d.resolve(page([item("b")]));
    await more;
    expect(changes).toHaveBeenCalledTimes(2);
    expect(labels((await s.view.getChildren()) as Array<{ label: string }>)).not.toContain(
      "Loading more…",
    );
  });

  test("refresh() mid-loadMore drops the stale page and does not tangle the guards", async () => {
    const s = setup();
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    const stale = s.view.loadMore(); // call #1
    s.view.refresh();
    await firstRender(s, page([item("x")], { hasMore: true, nextCursor: cursor("x") })); // call #2
    const fresh = s.view.loadMore(); // call #3 — not coalesced onto #1
    expect(s.l.loadPage).toHaveBeenCalledTimes(4);
    expect(call(s.l.calls, 3).q).toEqual({ cursor: cursor("x") });
    // The old completion lands: its page is dropped and the new guard stands.
    call(s.l.calls, 1).d.resolve(page([item("stale")]));
    await stale;
    void s.view.loadMore();
    expect(s.l.loadPage).toHaveBeenCalledTimes(4);
    call(s.l.calls, 3).d.resolve(page([item("y")]));
    await fresh;
    const [group] = await s.view.getChildren();
    if (group === undefined) throw new Error("expected a group");
    expect(labels(await s.view.getChildren(group))).toEqual(["x", "y"]);
  });

  test("setFilter with an equivalent filter keeps the pages and fetches nothing", async () => {
    const s = setup();
    s.view.setFilter("service:github");
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    const more = s.view.loadMore();
    call(s.l.calls, 1).d.resolve(page([item("b")]));
    await more;
    s.view.setFilter("service:github some free text");
    expect(s.view.filter()).toBe("service:github");
    const rows = (await s.view.getChildren()) as Array<{ label: string }>;
    expect(labels(rows)).toEqual(["Filtered: service github", "GitHub"]);
    const [, group] = rows;
    if (group === undefined) throw new Error("expected a group");
    expect(labels(await s.view.getChildren(group))).toEqual(["a", "b"]);
    expect(s.l.loadPage).toHaveBeenCalledTimes(2);
  });

  test("setFilter with a changed filter starts over from page one", async () => {
    const s = setup();
    const changes = vi.fn();
    s.view.onDidChangeTreeData?.(changes);
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    s.view.setFilter("type:pr");
    expect(s.view.filter()).toBe("type:pr");
    expect(changes).toHaveBeenCalledTimes(1);
    const rows = await firstRender(s, page([item("p", "github", "pr")]));
    expect(call(s.l.calls, 1).q).toEqual({ types: ["pr"] });
    expect(labels(rows)).toEqual(["Filtered: type pr", "GitHub"]);
  });

  test("since: is parsed once per generation, so a later page asks for the same window", async () => {
    let now = NOW;
    const s = setup({ now: () => now });
    s.view.setFilter("since:7d");
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    now += 60 * 60 * 1000;
    const more = s.view.loadMore();
    expect(call(s.l.calls, 1).q.sinceMs).toBe(call(s.l.calls, 0).q.sinceMs);
    call(s.l.calls, 1).d.resolve(page([item("b")]));
    await more;
  });

  test("a page adding nothing new, or echoing the cursor it was sent, ends paging", async () => {
    const s = setup();
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    let more = s.view.loadMore();
    call(s.l.calls, 1).d.resolve(page([item("a")], { hasMore: true, nextCursor: cursor("z") }));
    await more;
    expect(labels((await s.view.getChildren()) as Array<{ label: string }>)).not.toContain(
      "Load more",
    );

    const t = setup();
    await firstRender(t, page([item("a")], { hasMore: true, nextCursor: cursor("a", 5) }));
    more = t.view.loadMore();
    // A structurally equal (not identical) cursor still counts as an echo.
    call(t.l.calls, 1).d.resolve(page([item("b")], { hasMore: true, nextCursor: cursor("a", 5) }));
    await more;
    expect(labels((await t.view.getChildren()) as Array<{ label: string }>)).not.toContain(
      "Load more",
    );
    await t.view.loadMore();
    expect(t.l.loadPage).toHaveBeenCalledTimes(2);
  });

  test("a connection change resets, reports hasMore:false before the refresh, and refetches page one", async () => {
    const events: string[] = [];
    const c = makeConnection(connected);
    const l = makeLoader();
    const view = createIndexView({
      connection: c.connection,
      loadPage: l.loadPage,
      limit: 100,
      now: () => NOW,
      onState: (st) => events.push(`state:${st.hasMore}`),
    });
    view.onDidChangeTreeData?.(() => events.push("refresh"));
    const rows = view.getChildren();
    await flush();
    call(l.calls, 0).d.resolve(page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    await rows;
    expect(events.at(-1)).toBe("state:true");
    events.length = 0;
    c.set({ kind: "disconnected", socketPath: "/s", reason: "x" });
    expect(events).toEqual(["state:false", "refresh"]);
    c.set(connected);
    const again = view.getChildren();
    await flush();
    expect(l.loadPage).toHaveBeenCalledTimes(2);
    expect("cursor" in call(l.calls, 1).q).toBe(false);
    call(l.calls, 1).d.resolve(page([item("b")]));
    await again;
  });

  test("a connection that reports its state on subscribe does not break construction", async () => {
    const c = makeConnection(connected);
    const eager: SidebarConnection = {
      current: c.connection.current,
      onState: (listener) => {
        listener(c.connection.current());
        return c.connection.onState(listener);
      },
    };
    const s = setup({ connection: eager });
    expect(labels(await firstRender(s, page([item("a")])))).toEqual(["GitHub"]);
  });

  test("a failing loadMore keeps the pages, offers a retry, and a later loadMore retries", async () => {
    const s = setup();
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    let more = s.view.loadMore();
    call(s.l.calls, 1).d.reject(new Error("pipe closed"));
    await more;
    const rows = (await s.view.getChildren()) as Array<{
      label: string;
      tooltip?: string;
      iconId?: string;
      command?: { command: string };
    }>;
    expect(labels(rows)).toEqual(["GitHub", "Couldn't load more — click to retry"]);
    expect(rows[1]).toMatchObject({
      tooltip: "pipe closed",
      iconId: "warning",
      command: { command: "nimbus.indexLoadMore" },
    });
    more = s.view.loadMore();
    expect(call(s.l.calls, 2).q).toEqual({ cursor: cursor("a") });
    call(s.l.calls, 2).d.resolve(page([item("b")]));
    await more;
    expect(labels((await s.view.getChildren()) as Array<{ label: string }>)).toEqual(["GitHub"]);
  });

  test("seen() accumulates services and types across filters, sorted and de-duplicated", async () => {
    const s = setup();
    await firstRender(s, page([item("a", "slack", "message"), item("b", "github", "pr")]));
    s.view.setFilter("service:gdrive");
    await firstRender(s, page([item("c", "gdrive", "file"), item("d", "github", "pr")]));
    expect(s.view.seen()).toEqual({
      services: ["gdrive", "github", "slack"],
      types: ["file", "message", "pr"],
    });
  });

  test("onState reports filtered and hasMore as they change", async () => {
    const states: Array<{ filtered: boolean; hasMore: boolean }> = [];
    const s = setup({ onState: (st) => states.push(st) });
    await firstRender(s, page([item("a")], { hasMore: true, nextCursor: cursor("a") }));
    expect(states.at(-1)).toEqual({ filtered: false, hasMore: true });
    s.view.setFilter("service:github");
    expect(states.at(-1)).toEqual({ filtered: true, hasMore: false });
    await firstRender(s, page([item("b")]));
    expect(states.at(-1)).toEqual({ filtered: true, hasMore: false });
    s.view.setFilter("");
    expect(states.at(-1)).toEqual({ filtered: false, hasMore: false });
  });

  test("an older Gateway's full, unpaged page one gets the truncation note", async () => {
    const s = setup();
    const rows = await firstRender(s, page([item("a")], { rawCount: 100 }));
    expect(labels(rows)).toEqual(["GitHub", "Showing the first 100 items"]);
    const t = setup();
    expect(labels(await firstRender(t, page([item("a")], { rawCount: 99 })))).toEqual(["GitHub"]);
    const u = setup();
    const paged = await firstRender(u, page([item("a")], { rawCount: 100, hasMore: false }));
    expect(labels(paged)).toEqual(["GitHub"]);
  });
});

describe("createDataView onConnectionChange", () => {
  test("runs before listeners of onDidChangeTreeData see a connection change", () => {
    const c = makeConnection({ kind: "connected", socketPath: "/s" });
    const order: string[] = [];
    const view = createDataView({
      connection: c.connection,
      loadData: () => [],
      onConnectionChange: () => order.push("hook"),
    });
    view.onDidChangeTreeData?.(() => order.push("refresh"));
    c.set({ kind: "disconnected", socketPath: "/s", reason: "x" });
    expect(order).toEqual(["hook", "refresh"]);
    view.refresh();
    expect(order).toEqual(["hook", "refresh", "refresh"]);
  });
});

describe("applyThemeIcons", () => {
  test("resolves iconId to iconPath via the factory and strips iconId", () => {
    const c = makeConnection({ kind: "disconnected", socketPath: "/s", reason: "x" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "e" });
    const wrapped = applyThemeIcons(view, (id) => ({ themeIcon: id }));
    const item = wrapped.getTreeItem({ label: "row", iconId: "debug-disconnect" });
    expect(item.iconPath).toEqual({ themeIcon: "debug-disconnect" });
    expect(item.iconId).toBeUndefined();
  });

  test("passes rows without an icon through untouched", () => {
    const c = makeConnection({ kind: "connected", socketPath: "/s" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "empty" });
    let calls = 0;
    const wrapped = applyThemeIcons(view, (id) => {
      calls += 1;
      return id;
    });
    const item = wrapped.getTreeItem({ label: "empty" });
    expect(item.iconPath).toBeUndefined();
    expect(calls).toBe(0);
  });

  test("forwards getChildren and onDidChangeTreeData to the wrapped view", async () => {
    const c = makeConnection({ kind: "connected", socketPath: "/s" });
    const view = createPlaceholderView({ connection: c.connection, emptyLabel: "empty" });
    const wrapped = applyThemeIcons(view, (id) => id);
    expect(await wrapped.getChildren()).toEqual([{ label: "empty" }]);
    let fired = 0;
    wrapped.onDidChangeTreeData?.(() => {
      fired += 1;
    });
    c.set({ kind: "idle" });
    expect(fired).toBe(1);
  });

  test("a view with no change event gets a provider without one, not an undefined member", () => {
    // VS Code reads the PRESENCE of onDidChangeTreeData; a key holding
    // `undefined` is not the same thing as no key under
    // exactOptionalPropertyTypes, and is not what the view declared.
    const staticView = {
      getTreeItem: (item: { label: string }) => item,
      getChildren: () => [{ label: "fixed row" }],
      refresh: () => undefined,
      dispose: () => undefined,
    };
    const wrapped = applyThemeIcons(staticView, (id) => id);
    expect("onDidChangeTreeData" in wrapped).toBe(false);
    expect(wrapped.getChildren()).toEqual([{ label: "fixed row" }]);
  });
});

describe("one-level nesting", () => {
  test("toTreeItem marks a row with children collapsible and forwards contextValue", () => {
    const item = toTreeItem({ label: "svc", contextValue: "grp", children: [{ label: "kid" }] });
    expect(item.collapsibleState).toBe(1);
    expect(item.contextValue).toBe("grp");
  });

  test("toTreeItem forwards a row's id, so VS Code keeps its expansion across a relabel", () => {
    expect(toTreeItem({ label: "Comments (1 of 2 left)", id: "g" }).id).toBe("g");
    expect("id" in toTreeItem({ label: "plain" })).toBe(false);
  });

  test("toTreeItem opens an expanded collapsible row (2), and leaves a leaf at 0", () => {
    expect(toTreeItem({ label: "g", collapsible: true, expanded: true }).collapsibleState).toBe(2);
    expect(toTreeItem({ label: "g", collapsible: true }).collapsibleState).toBe(1);
    expect(toTreeItem({ label: "leaf", expanded: true }).collapsibleState).toBe(0);
  });

  test("toTreeItem leaves a childless row as a leaf", () => {
    expect(toTreeItem({ label: "leaf" }).collapsibleState).toBe(0);
    expect(toTreeItem({ label: "leaf", children: [] }).collapsibleState).toBe(0);
  });

  test("createDataView returns a parent's children, and [] for leaves", async () => {
    const connected: ConnectionState = { kind: "connected", socketPath: "/s" };
    const c = makeConnection(connected);
    const view = createDataView({
      connection: c.connection,
      loadData: async () => [{ label: "svc", children: [{ label: "kid" }] }],
    });
    const [parent] = await view.getChildren();
    if (parent === undefined) throw new Error("expected a parent row");
    expect(await view.getChildren(parent)).toEqual([{ label: "kid" }]);
    const [kid] = (await view.getChildren(parent)) as Array<{ label: string }>;
    expect(await view.getChildren(kid as never)).toEqual([]);
  });
});

describe("lazily loaded children", () => {
  const connected: ConnectionState = { kind: "connected", socketPath: "/s" };

  test("without loadChildren, createDataView behaves exactly as before", async () => {
    // The other five views pass no loadChildren and must be untouched by it.
    const c = makeConnection(connected);
    const view = createDataView({
      connection: c.connection,
      loadData: async () => [{ label: "svc", children: [{ label: "eager" }] }],
    });
    const [parent] = await view.getChildren();
    if (parent === undefined) throw new Error("expected a parent row");
    expect(await view.getChildren(parent)).toEqual([{ label: "eager" }]);
  });

  test("loadChildren resolves a non-root element's children on demand", async () => {
    const c = makeConnection(connected);
    const view = createDataView({
      connection: c.connection,
      loadData: async () => [{ label: "svc", children: [], collapsible: true }],
      loadChildren: async (item) => [{ label: `lazy child of ${item.label}` }],
    });
    const [parent] = await view.getChildren();
    if (parent === undefined) throw new Error("expected a parent row");
    expect(await view.getChildren(parent)).toEqual([{ label: "lazy child of svc" }]);
  });

  test("loadChildren is not consulted for the root", async () => {
    const c = makeConnection(connected);
    let calls = 0;
    const view = createDataView({
      connection: c.connection,
      loadData: async () => [{ label: "svc", children: [], collapsible: true }],
      loadChildren: async () => {
        calls += 1;
        return [];
      },
    });
    await view.getChildren();
    expect(calls).toBe(0);
  });

  test("toTreeItem honours an explicit collapsible on a row with no children yet", () => {
    // Without this, a lazy parent (children: []) would render as a leaf and
    // could never be expanded to trigger the load.
    expect(toTreeItem({ label: "lazy", children: [], collapsible: true }).collapsibleState).toBe(1);
  });

  test("collapsible: false keeps a row with children a leaf", () => {
    expect(
      toTreeItem({ label: "x", children: [{ label: "kid" }], collapsible: false }).collapsibleState,
    ).toBe(0);
  });
});

describe("createDataView parents", () => {
  test("each loaded child names the row it was loaded under, at every level", async () => {
    const c = makeConnection({ kind: "connected", socketPath: "/s" });
    const leaf = { label: "leaf" };
    const group = { label: "group", children: [leaf] };
    const view = createDataView({
      connection: c.connection,
      loadData: () => [{ id: "connector:github", label: "github", children: [] }],
      loadChildren: async (item) => (item.label === "github" ? [group] : (item.children ?? [])),
    });
    const [root] = await view.getChildren();
    if (root === undefined) throw new Error("no root row");
    const [g] = await view.getChildren(root);
    if (g === undefined) throw new Error("no group row");
    const [l] = await view.getChildren(g);
    if (l === undefined) throw new Error("no leaf row");
    expect(view.getParent?.(root)).toBeUndefined();
    expect(view.getParent?.(g)).toBe(root);
    expect(view.getParent?.(l)).toBe(g);
  });

  test("applyThemeIcons hands VS Code the same getParent", async () => {
    const c = makeConnection({ kind: "connected", socketPath: "/s" });
    const view = createDataView({ connection: c.connection, loadData: () => [] });
    expect(applyThemeIcons(view, (id) => id).getParent).toBe(view.getParent);
  });
});
