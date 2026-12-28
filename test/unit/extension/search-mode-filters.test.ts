// The search filter tokens, the Filter button and saving a query.

import { describe, expect, test, vi } from "vitest";
import type { ThemeIcon } from "vscode";
import { activateWithDeps } from "../../../src/extension.js";
import { cmd, flush, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { connectsOnce, makeFakeClient } from "./fake-gateway-client.js";
import type { FakeQuickPick } from "./fake-quick-pick.js";

describe("search mode filters", () => {
  const GH = { name: "a.ts", service: "github", itemType: "pr", score: 1 };
  const iconOf = (b: unknown): string | undefined =>
    ((b as { iconPath?: unknown }).iconPath as ThemeIcon | undefined)?.id;
  const buttonOf = (qp: FakeQuickPick, icon: string): unknown => {
    const b = qp.buttons.find((x) => iconOf(x) === icon);
    if (b === undefined) throw new Error(`no ${icon} button`);
    return b;
  };
  type Sent = Record<string, unknown>;

  async function open(
    o: {
      rows?: (call: number) => unknown[];
      connectors?: () => Promise<unknown[]>;
      fixture?: Parameters<typeof makeFixture>[0];
    } = {},
  ): Promise<{ f: ReturnType<typeof makeFixture>; qp: FakeQuickPick; calls: Sent[] }> {
    const calls: Sent[] = [];
    const f = makeFixture({
      searchDebounceMs: 0,
      openSource: async () => undefined,
      openClient: makeFakeClient({
        searchRanked: async (p: unknown) => {
          calls.push(p as Sent);
          return o.rows ? o.rows(calls.length) : [GH];
        },
        connectorListStatus: o.connectors ?? (async () => []),
      } as never),
      ...o.fixture,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    await cmd(f, "nimbus.search")();
    const qp = f.quickPicks[0];
    if (qp === undefined) throw new Error("no quick pick opened");
    return { f, qp, calls };
  }

  async function type(qp: FakeQuickPick, value: string): Promise<void> {
    qp.setValueAndFire(value);
    await flush();
  }

  // Scripts the facet and value pickers by label; records every list offered.
  function scriptPicks(
    f: ReturnType<typeof makeFixture>,
    answers: Array<string | undefined>,
  ): Array<string[]> {
    const offered: Array<string[]> = [];
    f.deps.window.showQuickPick = vi.fn(async (items: readonly { label: string }[]) => {
      offered.push(items.map((i) => i.label));
      const want = answers.shift();
      return want === undefined ? undefined : items.find((i) => i.label === want);
    }) as unknown as typeof f.deps.window.showQuickPick;
    return offered;
  }

  async function filterVia(
    f: ReturnType<typeof makeFixture>,
    qp: FakeQuickPick,
    answers: Array<string | undefined>,
  ): Promise<{ next: FakeQuickPick; offered: Array<string[]> }> {
    const before = f.quickPicks.length;
    const offered = scriptPicks(f, answers);
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    const next = f.quickPicks[before];
    if (next === undefined) throw new Error("the search was not re-opened");
    return { next, offered };
  }

  test("filters reach searchRanked, and absent ones are absent", async () => {
    const { qp, calls } = await open();
    await type(qp, "auth service:github type:pr since:2026-12-01 until:2026-12-10");
    expect(calls.at(-1)).toEqual({
      name: "auth",
      service: "github",
      itemType: "pr",
      sinceMs: new Date(2026, 11, 1).getTime(),
      untilMs: new Date(2026, 11, 10, 23, 59, 59, 999).getTime(),
      limit: 50,
    });
    await type(qp, "auth");
    expect(calls.at(-1)).toEqual({ name: "auth", limit: 50 });
  });

  test("a filter-only query omits name and still runs", async () => {
    const { qp, calls } = await open();
    await type(qp, "service:github");
    expect(calls.at(-1)).toEqual({ service: "github", limit: 50 });
    expect((qp.items[0] as { pickKind: string }).pickKind).toBe("result");
  });

  test("the title names the filters", async () => {
    const { qp } = await open();
    expect(qp.title).toBe("Nimbus Search");
    await type(qp, "auth service:github since:7d");
    expect(qp.title).toBe("Nimbus Search — service github · last 7 days");
    await type(qp, "auth");
    expect(qp.title).toBe("Nimbus Search");
  });

  test("a parse error is a first, inert warning row", async () => {
    const { f, qp, calls } = await open();
    await type(qp, "auth since:7x");
    expect(calls.at(-1)).toEqual({ name: "auth", limit: 50 });
    const first = qp.items[0] as { pickKind: string; label: string };
    expect(first.pickKind).toBe("status");
    expect(first.label).toBe('$(warning) since: "7x" is not a duration or date');
    expect((qp.items[1] as { pickKind: string }).pickKind).toBe("result");
    qp.accept([first]);
    expect(qp.disposed).toBe(false);
    expect(f.infoMessages).toEqual([]);
  });

  test("a lone token that cannot be read says why and searches nothing", async () => {
    const { qp, calls } = await open();
    await type(qp, "since:7x");
    expect(calls).toEqual([]);
    expect(qp.items.map((i) => (i as { label: string }).label)).toEqual([
      '$(warning) since: "7x" is not a duration or date',
    ]);
    expect(qp.busy).toBe(false);
  });

  test("a Filter pick that fails re-opens the search with the same text", async () => {
    const { f, qp } = await open();
    await type(qp, "auth service:github");
    f.deps.window.showQuickPick = vi.fn(async () => {
      throw new Error("no picker");
    });
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    expect(f.quickPicks[1]?.value).toBe("auth service:github");
    expect(f.outputAppendLines.some((l) => l.includes("search filter failed: no picker"))).toBe(
      true,
    );
  });

  test("empty results under filters name the filters", async () => {
    const { qp } = await open({ rows: () => [] });
    await type(qp, "auth service:github");
    expect(qp.items.map((i) => (i as { label: string }).label)).toEqual([
      "No matching index records — filters: service github",
    ]);
  });

  test("a plain query with zero rows points at the troubleshooter", async () => {
    const { qp } = await open({ rows: () => [] });
    await type(qp, "auth");
    expect(qp.items.map((i) => (i as { label: string }).label)).toEqual([
      'No results — "Nimbus: Troubleshoot Connection" shows the index\'s health.',
    ]);
    expect((qp.items[0] as { pickKind: string }).pickKind).toBe("status");
  });

  test("the troubleshooter hint is not shown with an active filter or a parse error", async () => {
    const { qp } = await open({ rows: () => [] });
    await type(qp, "auth service:github");
    const labels = (): string[] => qp.items.map((i) => (i as { label: string }).label);
    expect(labels().some((l) => l.includes("Troubleshoot"))).toBe(false);
    await type(qp, "auth since:7x");
    expect(labels().some((l) => l.includes("Troubleshoot"))).toBe(false);
    expect(labels().at(-1)).toBe("No matching index records");
  });

  test("Service… offers configured ∪ seen services, and re-opens with the token and the seen sets", async () => {
    const connectors = async () => [
      { serviceId: "slack", healthState: "ok" },
      { serviceId: "jira", healthState: "not_configured" },
      { serviceId: "github" },
    ];
    // Only the first search returns rows: the re-opened picker's offer must
    // still know github and pr from the seen sets it was handed.
    const { f, qp, calls } = await open({
      connectors,
      rows: (n) => (n === 1 ? [GH, { name: "b", service: "linear", score: 1 }] : []),
    });
    await type(qp, "auth");
    const { next, offered } = await filterVia(f, qp, ["Service…", "slack"]);
    expect(offered[0]).toEqual(["Service…", "Type…", "Modified…", "Clear filters"]);
    expect(offered[1]).toEqual(["github", "linear", "slack", "Any service"]);
    expect(qp.disposed).toBe(true);
    expect(next.value).toBe("auth service:slack");
    expect(calls.at(-1)).toEqual({ name: "auth", service: "slack", limit: 50 });
    const again = await filterVia(f, next, ["Type…", undefined]);
    expect(again.offered[1]).toEqual(["pr", "Other…", "Any type"]);
    const third = await filterVia(f, again.next, ["Service…", undefined]);
    expect(third.offered[1]).toEqual(["github", "linear", "slack", "Any service"]);
  });

  test("the facet pickers keep Search's own wording", async () => {
    const { f, qp } = await open();
    await type(qp, "auth");
    const placeHolders: Array<string | undefined> = [];
    const answers = ["Type…", "Other…"];
    f.deps.window.showQuickPick = vi.fn(
      async (items: readonly { label: string }[], o?: { placeHolder?: string }) => {
        placeHolders.push(o?.placeHolder);
        const want = answers.shift();
        return items.find((i) => i.label === want);
      },
    ) as unknown as typeof f.deps.window.showQuickPick;
    const prompts: unknown[] = [];
    f.deps.window.showInputBox = vi.fn(async (o: unknown) => {
      prompts.push(o);
      return undefined;
    }) as unknown as typeof f.deps.window.showInputBox;
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    expect(placeHolders).toEqual(["Filter the search by…", "Only results of this type"]);
    expect(prompts).toEqual([
      { prompt: "Item type to search for", placeHolder: "e.g. pr, issue, file, email" },
    ]);
  });

  test("Service… on a connector-list failure offers only the seen services", async () => {
    // Fails only once the picker is up: the status-bar poll at connect reads
    // the same list, and a connection that never settles opens no picker.
    let fail = false;
    const { f, qp } = await open({
      connectors: async () => {
        if (fail) throw new Error("socket closed");
        return [];
      },
    });
    fail = true;
    await type(qp, "auth");
    const { next, offered } = await filterVia(f, qp, ["Service…", "Any service"]);
    expect(offered[1]).toEqual(["github", "Any service"]);
    expect(next.value).toBe("auth");
    expect(f.outputAppendLines.some((l) => l.includes("socket closed"))).toBe(true);
  });

  test("Service… waits at most 3 s for the connector list, then offers the seen services", async () => {
    // Hangs only once the picker is up: the status-bar poll at connect reads
    // the same list.
    let hang = false;
    const { f, qp } = await open({
      connectors: () => (hang ? new Promise<unknown[]>(() => undefined) : Promise.resolve([])),
    });
    hang = true;
    await type(qp, "auth");
    const before = f.quickPicks.length;
    const offered = scriptPicks(f, ["Service…", "Any service"]);
    vi.useFakeTimers();
    try {
      qp.triggerTitleButton(buttonOf(qp, "filter"));
      await vi.advanceTimersByTimeAsync(2_999);
      expect(offered).toHaveLength(1); // still waiting on the list
      await vi.advanceTimersByTimeAsync(1);
      expect(offered[1]).toEqual(["github", "Any service"]);
      expect(f.quickPicks[before]?.value).toBe("auth");
    } finally {
      vi.useRealTimers();
    }
  });

  test("a 200-character quoted value survives the round-trip intact", async () => {
    const { f, qp, calls } = await open();
    const long = "x y ".repeat(50).trim(); // 199 chars, spaces inside
    const value = `auth   service:"${long}"`;
    await type(qp, value);
    const { next } = await filterVia(f, qp, ["Type…", "pr"]);
    expect(next.value).toBe(`auth service:"${long}" type:pr`);
    expect(calls.at(-1)).toEqual({ name: "auth", service: long, itemType: "pr", limit: 50 });
  });

  test.each([
    ["Last 24 hours", "auth since:24h"],
    ["Last 7 days", "auth since:7d"],
    ["Last 30 days", "auth since:30d"],
    ["Any time", "auth"],
  ])("Modified… → %s", async (choice, expected) => {
    const { f, qp } = await open();
    await type(qp, "auth since:2026-12-01 until:2026-12-10");
    const { next, offered } = await filterVia(f, qp, ["Modified…", choice]);
    expect(offered[1]).toEqual(["Last 24 hours", "Last 7 days", "Last 30 days", "Any time"]);
    expect(next.value).toBe(expected);
  });

  test("Type… → Other… takes an input box value", async () => {
    const { f, qp } = await open({ fixture: { inputBoxAnswers: ["email"] } });
    await type(qp, "auth type:pr");
    const { next } = await filterVia(f, qp, ["Type…", "Other…"]);
    expect(next.value).toBe("auth type:email");
  });

  test("Type… → Any type removes the token", async () => {
    const { f, qp } = await open();
    await type(qp, "auth t:pr");
    const { next } = await filterVia(f, qp, ["Type…", "Any type"]);
    expect(next.value).toBe("auth");
  });

  test("Clear filters keeps the free text", async () => {
    const { f, qp } = await open();
    await type(qp, "auth s:github type:pr since:7d until:2026-12-10 more");
    const { next } = await filterVia(f, qp, ["Clear filters"]);
    expect(next.value).toBe("auth more");
  });

  test("clearing a filter-only query re-opens an empty box that runs nothing", async () => {
    const { f, qp, calls } = await open();
    await type(qp, "service:github");
    const before = calls.length;
    const { next } = await filterVia(f, qp, ["Clear filters"]);
    await flush();
    expect(next.value).toBe("");
    expect(next.items).toEqual([]);
    expect(calls).toHaveLength(before);
  });

  test.each([
    ["the facet pick", [undefined], []],
    ["the service pick", ["Service…", undefined], []],
    ["the Other… box", ["Type…", "Other…"], [undefined]],
  ])("Esc at %s re-opens the search unchanged", async (_label, answers, inputs) => {
    const { f, qp } = await open({ fixture: { inputBoxAnswers: inputs } });
    const value = 'auth service:"my svc"  type:pr';
    await type(qp, value);
    const { next } = await filterVia(f, qp, answers);
    expect(next.value).toBe(value);
  });

  test("the round-trip hide neither records nor closes the preview", async () => {
    const { f, qp } = await open();
    await type(qp, "auth");
    await filterVia(f, qp, ["Clear filters"]);
    expect(f.preview.closes).toBe(0);
    expect(f.ctx.globalState.get("nimbus.search.recent")).toBeUndefined();
  });

  test("a round-trip that finds the Gateway gone closes the preview and says not connected", async () => {
    const { f, qp } = await open({
      fixture: {
        openClient: connectsOnce(
          makeFakeClient({
            searchRanked: async () => [GH],
            connectorListStatus: async () => [],
          } as never),
        ),
      },
    });
    await type(qp, "auth");
    const before = f.quickPicks.length;
    // The connection drops while the facet picker is up.
    f.deps.window.showQuickPick = vi.fn(async () => {
      void cmd(f, "nimbus.reconnect")();
      return undefined;
    }) as unknown as typeof f.deps.window.showQuickPick;
    qp.triggerTitleButton(buttonOf(qp, "filter"));
    await flush();
    expect(f.quickPicks).toHaveLength(before);
    expect(f.errorMessages).toContain("Nimbus: not connected to Gateway.");
    expect(f.preview.closes).toBe(1);
    teardown(f);
  });

  test("Save with an empty box says so and stores nothing", async () => {
    const { f, qp } = await open();
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: type a search first, then save it."]);
    expect(f.ctx.globalState.get("nimbus.search.saved")).toBeUndefined();
    expect(qp.disposed).toBe(false);
  });

  test("Save stores the query and reports each status", async () => {
    const { f, qp } = await open();
    await type(qp, "  auth service:github ");
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.ctx.globalState.get("nimbus.search.saved")).toEqual(["auth service:github"]);
    expect(f.infoMessages).toEqual([
      'Nimbus: saved the search "auth service:github".',
      'Nimbus: "auth service:github" is already saved.',
    ]);
    expect(qp.disposed).toBe(false);
  });

  test("Save at the limit says so", async () => {
    const { f, qp } = await open();
    await f.ctx.globalState.update(
      "nimbus.search.saved",
      Array.from({ length: 50 }, (_, i) => `q${i}`),
    );
    await type(qp, "auth");
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.infoMessages).toEqual(["Nimbus: 50 saved searches is the limit — remove one first."]);
  });

  test("a rejected save is logged at warn and the picker carries on", async () => {
    const { f, qp } = await open();
    vi.spyOn(f.ctx.globalState, "update").mockRejectedValue(new Error("disk full"));
    await type(qp, "auth");
    qp.triggerTitleButton(buttonOf(qp, "star-empty"));
    await flush();
    expect(f.outputAppendLines.some((l) => l.includes("[warn]") && l.includes("disk full"))).toBe(
      true,
    );
    expect(f.errorMessages).toEqual([]);
    expect(qp.disposed).toBe(false);
    await type(qp, "auth2");
    expect((qp.items[0] as { pickKind: string }).pickKind).toBe("result");
  });
});
