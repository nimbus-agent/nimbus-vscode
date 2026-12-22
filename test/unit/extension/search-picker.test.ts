// The search Quick Pick: ranked results, opening them, and the searches seeded from a selection or a row.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, deferred, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";
import type { FakeQuickPick } from "./fake-quick-pick.js";

describe("activateWithDeps", () => {
  test("typing runs a ranked search and lists results with alwaysShow", async () => {
    const calls: Array<{ name?: string; limit?: number }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async (p: { name?: string; limit?: number }) => {
          calls.push(p);
          return [
            {
              name: "Report.pdf",
              service: "gdrive",
              itemType: "file",
              score: 0.91,
              url: "https://x/r",
            },
          ];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("report");
    await flush();
    expect(calls).toEqual([{ name: "report", limit: 50 }]);
    expect(qp.items).toHaveLength(1);
    expect((qp.items[0] as { label: string; alwaysShow?: boolean }).label).toBe("Report.pdf");
    expect((qp.items[0] as { alwaysShow?: boolean }).alwaysShow).toBe(true);
    expect(qp.shown).toBe(true);
  });

  test("uses the configured search.limit setting", async () => {
    const calls: Array<{ name?: string; limit?: number }> = [];
    const f = makeFixture({
      cfg: { "search.limit": 200 },
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async (p: { name?: string; limit?: number }) => {
          calls.push(p);
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("report");
    await flush();
    expect(calls).toEqual([{ name: "report", limit: 200 }]);
  });

  test("clamps a malformed search.limit back to the default", async () => {
    const calls: Array<{ limit?: number }> = [];
    const f = makeFixture({
      cfg: { "search.limit": "lots" },
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async (p: { limit?: number }) => {
          calls.push(p);
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("report");
    await flush();
    expect(calls[0]?.limit).toBe(50);
  });

  test("an empty value never calls the Gateway", async () => {
    let searchCalls = 0;
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => {
          searchCalls += 1;
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    (f.quickPicks[0] as FakeQuickPick).setValueAndFire("   ");
    await flush();
    expect(searchCalls).toBe(0);
  });

  test("a slow earlier query does not overwrite a newer one (latest wins)", async () => {
    const d1 = deferred<unknown[]>();
    const d2 = deferred<unknown[]>();
    const queue = [d1, d2];
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => (queue.shift() as { promise: Promise<unknown[]> }).promise,
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("a");
    await flush();
    qp.setValueAndFire("ab");
    await flush();
    d2.resolve([{ name: "New", service: "s", score: 1, url: "u2" }]);
    await flush();
    d1.resolve([{ name: "Old", service: "s", score: 1, url: "u1" }]);
    await flush();
    expect((qp.items as Array<{ label: string }>).map((i) => i.label)).toEqual(["New"]);
  });

  test("zero results shows a non-selectable status row", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("zzz");
    await flush();
    expect(qp.items).toHaveLength(1);
    expect((qp.items[0] as { pickKind?: string }).pickKind).toBe("status");
    qp.accept([qp.items[0]]);
    expect(f.infoMessages.some((m) => /No source to open/.test(m))).toBe(false);
  });

  test("accepting an openable result opens it via openSource", async () => {
    const opened: Array<{ url?: string }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async (item) => {
        opened.push(item);
      },
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "R", service: "s", score: 1, url: "https://x" }],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("r");
    await flush();
    qp.accept([qp.items[0]]);
    expect(opened).toEqual([{ url: "https://x" }]);
    expect(qp.disposed).toBe(true);
  });

  test("accepting a result with no source shows an info toast, not openSource", async () => {
    const opened: Array<{ url?: string }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async (item) => {
        opened.push(item);
      },
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "NoUrl", service: "s", score: 1 }],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("n");
    await flush();
    qp.accept([qp.items[0]]);
    expect(opened).toHaveLength(0);
    expect(f.infoMessages.some((m) => /No source to open/.test(m))).toBe(true);
  });

  test("accepting an openable result whose openSource rejects shows a warning toast", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async () => {
        throw new Error("declined");
      },
      openClient: makeFakeClient({
        searchRanked: async () => [{ name: "R", service: "s", score: 1, url: "https://x" }],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("r");
    await flush();
    qp.accept([qp.items[0]]);
    await flush();
    expect(f.warnMessages.some((m) => /Couldn't open/.test(m))).toBe(true);
  });

  test("Search Selection prefills the box with the normalized selection and searches", async () => {
    const calls: Array<{ name?: string }> = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      activeEditor: { empty: false, text: "  multi\nline   selection  " },
      openClient: makeFakeClient({
        searchRanked: async (p: { name?: string }) => {
          calls.push(p);
          return [];
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.searchSelection")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    expect(qp.value).toBe("multi line selection");
    await flush();
    expect(calls[0]?.name).toBe("multi line selection");
  });

  test("results arriving after the pick is hidden do not mutate it", async () => {
    const d = deferred<unknown[]>();
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({ searchRanked: async () => d.promise } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("r");
    await flush(); // search in-flight
    qp.hide(); // onDidHide → disposed = true, dispose()
    expect(qp.disposed).toBe(true);
    d.resolve([{ name: "Late", service: "s", score: 1, url: "u" }]);
    await flush();
    expect(qp.items).toHaveLength(0); // guard blocked the post-dispose write
  });

  test("clearing the box to empty drops a still-in-flight query's stale result", async () => {
    const d = deferred<unknown[]>();
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({ searchRanked: async () => d.promise } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("abc"); // in-flight (mine = 1)
    await flush();
    qp.setValueAndFire(""); // empty branch — must bump seq so the stale result is dropped
    await flush();
    d.resolve([{ name: "Stale", service: "s", score: 1, url: "u" }]);
    await flush();
    expect(qp.items).toHaveLength(0);
  });

  test("search warns and opens no QuickPick when disconnected", async () => {
    const f = makeFixture({ openClient: disconnectedClient() });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    expect(f.errorMessages.some((m) => /not connected/i.test(m))).toBe(true);
    expect(f.quickPicks).toHaveLength(0);
    for (const s of f.ctx.subscriptions) s.dispose();
  });

  test("a searchRanked rejection shows an error toast and clears busy", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => {
          throw new Error("idx down");
        },
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0] as FakeQuickPick;
    qp.setValueAndFire("x");
    await flush();
    expect(f.errorMessages.some((m) => /search failed: idx down/i.test(m))).toBe(true);
    expect(qp.busy).toBe(false);
  });

  test("nimbus.searchSelection errors when there is no selection", async () => {
    const f = makeFixture({});
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.searchSelection")();
    expect(f.errorMessages.some((m) => m.includes("select text first"))).toBe(true);
  });

  test("nimbus.findRelated warns and shows no picker when there is no selection", async () => {
    const f = makeFixture({ activeEditor: { text: "", empty: true } });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.findRelated")();
    expect(f.errorMessages).toContain("Nimbus: select text to find related items.");
    expect(f.quickPicks).toHaveLength(0);
  });

  test("nimbus.findRelated runs a search seeded from the selection", async () => {
    const f = makeFixture({
      activeEditor: { text: "auth service", selectionText: "auth service", empty: false },
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.findRelated")();
    expect(f.quickPicks).toHaveLength(1);
    expect(f.quickPicks[0]?.placeholder).toBe("Related to selection…");
  });

  test("nimbus.findRelatedFromIndex runs a search seeded from the node payload", async () => {
    const f = makeFixture({
      openClient: makeFakeClient({ searchRanked: async () => [] } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(
      f,
      "nimbus.findRelatedFromIndex",
    )({
      payload: { id: "1", name: "billing", service: "gdrive" },
    });
    expect(f.quickPicks).toHaveLength(1);
    expect(f.quickPicks[0]?.placeholder).toBe('Related to "billing"…');
  });

  test("nimbus.findRelatedFromIndex excludes the source item (by url and by name) from ranked results", async () => {
    const f = makeFixture({
      searchDebounceMs: 0,
      openClient: makeFakeClient({
        searchRanked: async () => [
          { name: "billing", service: "gdrive", score: 1, url: "https://x/billing" }, // same url -> excluded
          { name: "Billing", service: "gdrive", score: 0.9 }, // same name, no url -> excluded
          { name: "invoices", service: "gdrive", score: 0.5, url: "https://x/invoices" }, // kept
        ],
      } as never),
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(
      f,
      "nimbus.findRelatedFromIndex",
    )({
      payload: { id: "1", name: "billing", service: "gdrive", url: "https://x/billing" },
    });
    await flush();
    const qp = f.quickPicks[0] as FakeQuickPick;
    const labels = (qp.items as Array<{ label: string }>).map((i) => i.label);
    expect(labels).toEqual(["invoices"]);
  });
});

describe("search picker lifecycle", () => {
  test("a search that fails after the picker closed reports nothing", async () => {
    let fail = (_e: Error): void => undefined;
    const searchRanked = vi.fn(
      () =>
        new Promise<never>((_r, reject) => {
          fail = reject;
        }),
    );
    const f = makeFixture({
      openClient: makeFakeClient({ searchRanked } as never),
      searchDebounceMs: 0,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0];
    if (qp === undefined) throw new Error("no quick pick opened");
    qp.setValueAndFire("auth");
    await flush();
    expect(searchRanked).toHaveBeenCalledTimes(1);
    qp.hide();
    fail(new Error("index went away"));
    await flush();
    expect(f.errorMessages).toEqual([]);
    expect(f.outputAppendLines.some((l) => l.includes("nimbus.search failed"))).toBe(false);
  });

  test("closing the picker before typing anything disposes it and searches nothing", async () => {
    const searchRanked = vi.fn(async () => []);
    const f = makeFixture({ openClient: makeFakeClient({ searchRanked } as never) });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0];
    qp?.hide();
    expect(qp?.disposed).toBe(true);
    await flush();
    expect(searchRanked).not.toHaveBeenCalled();
  });
});
