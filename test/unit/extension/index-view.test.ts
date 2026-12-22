// The Index view: its rows, filter and load-more, and what a row does.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps, createIndexPageLoader } from "../../../src/extension.js";
import type { Logger } from "../../../src/logging.js";
import { cmd, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { doneAskStream } from "./fake-ask-stream.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  test("the registered index provider groups items via queryItems", async () => {
    const queryItems = vi.fn(async () => ({
      items: [
        { id: "a", name: "Doc", service: "gdrive", itemType: "file", url: "https://x" },
        { id: "b", name: "Note", service: "gdrive", itemType: "file" },
      ],
      meta: { limit: 100, total: 2 },
    }));
    const f = makeFixture({
      openClient: makeFakeClient({ queryItems } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.indexView");
    if (provider === undefined) throw new Error("index provider not registered");
    const groups = await provider.getChildren(undefined);
    expect(queryItems).toHaveBeenCalledTimes(1);
    expect(queryItems).toHaveBeenCalledWith({ limit: 100 });
    expect(groups[0]).toMatchObject({ label: "Google Drive", description: "2" });
    teardown(f);
  });

  test("the index provider shows an error row when queryItems fails", async () => {
    const queryItems = vi.fn(async () => {
      throw new Error("index offline");
    });
    const f = makeFixture({
      openClient: makeFakeClient({ queryItems } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    const provider = f.treeProviders.get("nimbus.indexView");
    if (provider === undefined) throw new Error("index provider not registered");
    const rows = (await provider.getChildren(undefined)) as Array<{ label: string }>;
    expect(rows[0]?.label).toMatch(/failed to load index/i);
    // The failure is reported as a transport failure, which schedules a reconnect.
    teardown(f);
  });

  describe("index filter and load-more commands", () => {
    const CURSOR = { modifiedAt: 5, indexPrimaryKey: 9 };
    const ROWS = [
      { id: "a", name: "Doc", service: "github", itemType: "pr" },
      { id: "b", name: "Note", service: "slack", itemType: "message" },
    ];
    type Picked = { labels: string[]; placeHolder: string | undefined };

    function indexFixture(
      queryItems: ReturnType<typeof vi.fn>,
      extra: Record<string, unknown> = {},
    ): ReturnType<typeof makeFixture> {
      return makeFixture({
        openClient: makeFakeClient({
          queryItems,
          connectorListStatus: async () => [],
          ...extra,
        } as unknown as Partial<ClientLike>),
      });
    }

    function scriptIndexPicks(
      f: ReturnType<typeof makeFixture>,
      answers: Array<string | undefined>,
    ): Picked[] {
      const offered: Picked[] = [];
      f.deps.window.showQuickPick = vi.fn(
        async (items: readonly { label: string }[], opts?: { placeHolder?: string }) => {
          offered.push({ labels: items.map((i) => i.label), placeHolder: opts?.placeHolder });
          const want = answers.shift();
          return want === undefined ? undefined : items.find((i) => i.label === want);
        },
      ) as unknown as typeof f.deps.window.showQuickPick;
      return offered;
    }

    async function rootRows(f: ReturnType<typeof makeFixture>): Promise<Array<{ label: string }>> {
      const provider = f.treeProviders.get("nimbus.indexView");
      if (provider === undefined) throw new Error("index provider not registered");
      return (await provider.getChildren(undefined)) as Array<{ label: string }>;
    }

    const contextFlags = (f: ReturnType<typeof makeFixture>, key: string): unknown[] =>
      (f.deps.commands.executeCommand as unknown as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === "setContext" && c[1] === key)
        .map((c) => c[2]);

    test("Filter Index while disconnected says so and opens no picker", async () => {
      const f = makeFixture({ openClient: disconnectedClient() });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const offered = scriptIndexPicks(f, []);
      await cmd(f, "nimbus.filterIndex")();
      expect(f.errorMessages).toEqual(["Nimbus: not connected to Gateway."]);
      expect(offered).toEqual([]);
      teardown(f);
    });

    test("Filter Index offers the seen services in index wording and applies the pick", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      const offered = scriptIndexPicks(f, ["Service…", "github"]);
      await cmd(f, "nimbus.filterIndex")();
      expect(offered[0]).toEqual({
        labels: ["Service…", "Type…", "Modified…", "Clear filters"],
        placeHolder: "Filter the index by…",
      });
      expect(offered[1]).toEqual({
        labels: ["github", "slack", "Any service"],
        placeHolder: "Only items from this service",
      });
      const rows = await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({ services: ["github"], limit: 100 });
      expect(rows[0]?.label).toBe("Filtered: service github");
      expect(contextFlags(f, "nimbus.indexFiltered").at(-1)).toBe(true);
      teardown(f);
    });

    test("Filter Index starts from the view's current filter", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      scriptIndexPicks(f, ["Type…", "pr"]);
      await cmd(f, "nimbus.filterIndex")();
      scriptIndexPicks(f, ["Service…", "slack"]);
      await cmd(f, "nimbus.filterIndex")();
      await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({
        services: ["slack"],
        types: ["pr"],
        limit: 100,
      });
      teardown(f);
    });

    test("Other… in the Filter Index type picker asks in index wording", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      const offered = scriptIndexPicks(f, ["Type…", "Other…"]);
      const prompts: unknown[] = [];
      f.deps.window.showInputBox = vi.fn(async (o: unknown) => {
        prompts.push(o);
        return "issue";
      }) as unknown as typeof f.deps.window.showInputBox;
      await cmd(f, "nimbus.filterIndex")();
      expect(offered[1]?.placeHolder).toBe("Only items of this type");
      expect(prompts[0]).toMatchObject({ prompt: "Item type to filter the index by" });
      await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({ types: ["issue"], limit: 100 });
      teardown(f);
    });

    test("Esc in the Filter Index picker keeps the loaded pages", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      const calls = queryItems.mock.calls.length;
      scriptIndexPicks(f, [undefined]);
      await cmd(f, "nimbus.filterIndex")();
      await rootRows(f);
      expect(queryItems.mock.calls).toHaveLength(calls);
      teardown(f);
    });

    test("Clear Index Filter drops the filter", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      scriptIndexPicks(f, ["Service…", "github"]);
      await cmd(f, "nimbus.filterIndex")();
      await rootRows(f);
      await cmd(f, "nimbus.clearIndexFilter")();
      const rows = await rootRows(f);
      expect(queryItems).toHaveBeenLastCalledWith({ limit: 100 });
      expect(rows.some((r) => r.label.startsWith("Filtered:"))).toBe(false);
      expect(contextFlags(f, "nimbus.indexFiltered").at(-1)).toBe(false);
      teardown(f);
    });

    test("both context keys start false and follow the view", async () => {
      const queryItems = vi.fn(async () => ({ items: ROWS, hasMore: true, nextCursor: CURSOR }));
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      expect(contextFlags(f, "nimbus.indexFiltered")[0]).toBe(false);
      expect(contextFlags(f, "nimbus.indexHasMore")[0]).toBe(false);
      await waitForConnect();
      await rootRows(f);
      expect(contextFlags(f, "nimbus.indexHasMore").at(-1)).toBe(true);
      teardown(f);
    });

    test("Load More Index Items fetches the next page through the view", async () => {
      const queryItems = vi.fn(async (q: { cursor?: unknown }) =>
        q.cursor === undefined
          ? { items: ROWS, hasMore: true, nextCursor: CURSOR }
          : { items: [{ id: "c", name: "More", service: "github" }], hasMore: false },
      );
      const f = indexFixture(queryItems);
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await rootRows(f);
      await cmd(f, "nimbus.indexLoadMore")();
      expect(queryItems).toHaveBeenLastCalledWith({ limit: 100, cursor: CURSOR });
      expect(contextFlags(f, "nimbus.indexHasMore").at(-1)).toBe(false);
      teardown(f);
    });
  });

  test("nimbus.openIndexItem opens a url via the injected opener", async () => {
    const opened: string[] = [];
    const f = makeFixture({});
    f.deps.openSource = async (item) => {
      if (item.url !== undefined) opened.push(item.url);
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openIndexItem")({ id: "a", name: "Doc", service: "s", url: "https://x" });
    expect(opened).toEqual(["https://x"]);
  });

  test("nimbus.openIndexItem is a no-op for an item without a url", async () => {
    const opener = vi.fn(async () => undefined);
    const f = makeFixture({});
    f.deps.openSource = opener;
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openIndexItem")({ id: "a", name: "Doc", service: "s" });
    expect(opener).not.toHaveBeenCalled();
  });

  test("nimbus.openIndexItem warns (not errors) when the open throws", async () => {
    const f = makeFixture({});
    f.deps.openSource = async () => {
      throw new Error("file is gone");
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.openIndexItem")({ id: "a", name: "Doc", service: "s", url: "file:///x" });
    expect(f.warnMessages.some((m) => m.includes("file is gone"))).toBe(true);
  });

  test("nimbus.askAboutIndexItem seeds the chat from the node payload", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    // The argument shape VS Code passes to a context-menu command: the tree
    // NODE (a SidebarItem), carrying the IndexItem on `payload`. A bare
    // IndexItem here would (correctly) fail to extract — that's the bug guard.
    await cmd(
      f,
      "nimbus.askAboutIndexItem",
    )({
      label: "Q3 Deck",
      contextValue: "nimbusIndexItem",
      payload: { id: "a", name: "Q3 Deck", service: "gdrive", itemType: "file" },
    });
    const sent = (askStream.mock.calls[0]?.[0] as string | undefined) ?? "";
    expect(sent).toContain("Q3 Deck");
    expect(sent).toContain("- Service: gdrive");
  });

  test("nimbus.askAboutIndexItem is a no-op for a node without a payload", async () => {
    const askStream = doneAskStream();
    const f = makeFixture({
      openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.askAboutIndexItem")({ label: "x", contextValue: "nimbusIndexItem" });
    expect(askStream).not.toHaveBeenCalled();
  });
});

describe("createIndexPageLoader", () => {
  type Query = Parameters<ClientLike["queryItems"]>[0];
  type Result = Awaited<ReturnType<ClientLike["queryItems"]>>;
  const log = (): Pick<Logger, "warn"> & { warns: string[] } => {
    const warns: string[] = [];
    return { warns, warn: (m: string) => warns.push(m) };
  };
  function loaderWith(queryItems: (q: Query) => Promise<Result>) {
    const spy = vi.fn(queryItems);
    const l = log();
    const failures: unknown[] = [];
    const load = createIndexPageLoader({
      client: () => ({ queryItems: spy }),
      limit: 100,
      log: l,
      noteTransportFailure: (e) => failures.push(e),
    });
    return { load, spy, warns: l.warns, failures };
  }
  const row = (key: string) => ({ indexPrimaryKey: key, id: key, name: key, service: "github" });

  test("throws rather than returning an empty page when there is no client", async () => {
    const failures: unknown[] = [];
    const load = createIndexPageLoader({
      client: () => undefined,
      limit: 100,
      log: log(),
      noteTransportFailure: (e) => failures.push(e),
    });
    await expect(load({})).rejects.toThrow("not connected");
    expect(failures).toEqual([]);
  });

  test("sends the query and the limit, with no cursor key on page one", async () => {
    const t = loaderWith(async () => ({ items: [], meta: { limit: 100, total: 0 } }));
    await t.load({ services: ["github"], sinceMs: 5 });
    const sent = t.spy.mock.calls[0]?.[0];
    expect(sent).toEqual({ services: ["github"], sinceMs: 5, limit: 100 });
    expect(sent !== undefined && "cursor" in sent).toBe(false);
    expect(sent !== undefined && "types" in sent).toBe(false);
  });

  test("passes the cursor on a later page and maps the result", async () => {
    const t = loaderWith(async () => ({
      items: [row("github:a"), { nope: true }, row("github:a"), row("github:b")] as Result["items"],
      meta: { limit: 100, total: 4 },
      hasMore: true,
      nextCursor: { modifiedAt: 3, indexPrimaryKey: "github:b" },
    }));
    const page = await t.load({ cursor: { modifiedAt: 9, indexPrimaryKey: "github:z" } });
    expect(t.spy.mock.calls[0]?.[0]).toEqual({
      limit: 100,
      cursor: { modifiedAt: 9, indexPrimaryKey: "github:z" },
    });
    expect(page.items.map((i) => i.id)).toEqual(["github:a", "github:b"]);
    expect(page.rawCount).toBe(4);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toEqual({ modifiedAt: 3, indexPrimaryKey: "github:b" });
  });

  test("a null nextCursor and an absent hasMore come back undefined", async () => {
    const t = loaderWith(async () => ({
      items: [row("github:a")] as Result["items"],
      meta: { limit: 100, total: 1 },
      nextCursor: null,
    }));
    const page = await t.load({});
    expect(page.nextCursor).toBeUndefined();
    expect(page.hasMore).toBeUndefined();
  });

  test("a rejection is logged, reported as a transport failure, and rethrown", async () => {
    const boom = new Error("pipe closed");
    const t = loaderWith(async () => {
      throw boom;
    });
    await expect(t.load({})).rejects.toBe(boom);
    expect(t.failures).toEqual([boom]);
    expect(t.warns.join("\n")).toMatch(/queryItems failed: pipe closed/);
  });
});
