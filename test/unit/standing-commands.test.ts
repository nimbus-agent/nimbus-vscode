import type { StandingFire, StandingRuleView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  STANDING_CONNECTION_CHANGED,
  STANDING_GONE,
  STANDING_METHOD,
  STANDING_UNSUPPORTED,
  type StandingClientLike,
} from "../../src/standing/client.js";
import {
  createStandingCommands,
  NO_STANDING,
  type StandingCommandDeps,
} from "../../src/standing/commands.js";
import { renderStandingRule, standingTitle } from "../../src/standing/render.js";
import { ruleLabel } from "../../src/standing/rows.js";
import { fire, ID, NOW, rule } from "./standing-fixtures.js";

const notFound = () =>
  Object.assign(new Error("no such rule"), {
    code: -32001,
    data: { code: "ERR_STANDING_NOT_FOUND" },
  });
const badId = () =>
  Object.assign(new Error("bad"), { code: -32602, data: { code: "ERR_STANDING_BAD_ID" } });
const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });

type Answer<T> = T | Error | (() => Promise<T>);

function fakeClient(o: {
  list?: Answer<StandingRuleView[]>[];
  show?: Answer<StandingRuleView>[];
  fires?: Answer<StandingFire[]>[];
}): StandingClientLike & { calls: unknown[] } {
  const calls: unknown[] = [];
  const next = async <T>(q: Answer<T>[] | undefined, dflt: T): Promise<T> => {
    const a = q?.shift();
    if (a === undefined) return dflt;
    if (a instanceof Error) throw a;
    if (typeof a === "function") return (a as () => Promise<T>)();
    return a;
  };
  return {
    calls,
    standingList: async () => {
      calls.push(["list"]);
      return { rules: await next(o.list, [rule()]) };
    },
    standingShow: async (id) => {
      calls.push(["show", id]);
      return { rule: await next(o.show, rule()) };
    },
    standingFires: async (p) => {
      calls.push(["fires", p]);
      return { fires: await next(o.fires, [fire(1)]) };
    },
    standingSuggestions: async () => ({ suggestions: [] }),
  };
}

function setup(
  o: {
    client?: StandingClientLike;
    picks?: string[];
    buttons?: string[];
    resolve?: Record<string, StandingRuleView>;
  } = {},
) {
  let client: StandingClientLike | undefined = o.client ?? fakeClient({});
  const picks = [...(o.picks ?? [ruleLabel(rule())])];
  const buttons = [...(o.buttons ?? [])];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const pickItems: Array<Array<{ label: string; description?: string }>> = [];
  const logs: string[] = [];
  let refreshed = 0;
  const latch = createUnsupportedLatch();
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  let onPick: () => void = () => undefined;
  const deps: StandingCommandDeps = {
    pick: (async (items: readonly { label: string; description?: string }[]) => {
      pickItems.push([...items]);
      onPick();
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (_t, body) => body(),
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: (u) => u,
    log: {
      error: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
    client: () => client,
    latch,
    resolve: (k) => o.resolve?.[k],
    refreshView: () => {
      refreshed++;
    },
  };
  return {
    cmds: createStandingCommands(deps),
    opened,
    messages,
    pickItems,
    logs,
    latch,
    refreshed: () => refreshed,
    setClient: (c: StandingClientLike | undefined) => {
      client = c;
    },
    onPick: (f: () => void) => {
      onPick = f;
    },
  };
}

describe("showAll", () => {
  it("picks a rule and opens it, both reads through one client", async () => {
    const c = fakeClient({});
    const t = setup({ client: c });
    await t.cmds.showAll();
    expect(c.calls).toEqual([["list"], ["show", ID], ["fires", { id: ID }]]);
    expect(t.opened).toEqual([[standingTitle(rule()), renderStandingRule(rule(), [fire(1)], NOW)]]);
  });

  it("orders the pick and keeps its text plain", async () => {
    const c = fakeClient({
      list: [
        [
          rule({ id: "sr_000000000000000a", state: "paused" }),
          rule({ workflowName: "$(alert) x" }),
        ],
      ],
    });
    const t = setup({ client: c, picks: [] });
    await t.cmds.showAll();
    const labels = t.pickItems[0]?.map((i) => i.label) ?? [];
    expect(labels[0]).toContain("\\$(alert) x");
    expect(labels[1]).toContain("nightly-report");
    expect(t.opened).toEqual([]);
  });

  it("latched, disconnected and empty send nothing", async () => {
    const t = setup();
    t.latch.set(STANDING_METHOD, STANDING_UNSUPPORTED);
    await t.cmds.showAll();
    expect(t.messages[0]).toEqual(["warn", STANDING_UNSUPPORTED, []]);
    const d = setup();
    d.setClient(undefined);
    await d.cmds.showAll();
    expect(d.messages[0]?.[0]).toBe("info");
    const c = fakeClient({ list: [[]] });
    const e = setup({ client: c });
    await e.cmds.showAll();
    expect(e.messages[0]).toEqual(["info", NO_STANDING, []]);
  });

  it("a client replaced at the pick sends no read anywhere", async () => {
    const first = fakeClient({});
    const second = fakeClient({});
    const t = setup({ client: first });
    t.onPick(() => t.setClient(second));
    await t.cmds.showAll();
    expect(first.calls).toEqual([["list"]]);
    expect(second.calls).toEqual([]);
    expect(t.messages.at(-1)).toEqual(["warn", STANDING_CONNECTION_CHANGED, []]);
  });

  it("a failed fire history still opens the tab", async () => {
    const c = fakeClient({ fires: [new Error("disk")] });
    const t = setup({ client: c });
    await t.cmds.showAll();
    expect(t.opened).toEqual([[standingTitle(rule()), renderStandingRule(rule(), undefined, NOW)]]);
  });

  it.each([
    ["show not found", { show: [notFound()] }],
    ["show bad id", { show: [badId()] }],
    ["fires not found", { fires: [notFound()] }],
  ])("%s: gone, refreshed, no Retry, no tab", async (_n, answers) => {
    const t = setup({ client: fakeClient(answers) });
    await t.cmds.showAll();
    expect(t.opened).toEqual([]);
    expect(t.messages.at(-1)).toEqual(["warn", STANDING_GONE, []]);
    expect(t.refreshed()).toBe(1);
  });

  it("another show failure offers Retry, which reads again", async () => {
    const c = fakeClient({ show: [new Error("busy")] });
    const t = setup({ client: c, buttons: ["Retry"] });
    await t.cmds.showAll();
    expect(t.messages[0]?.[0]).toBe("error");
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
    expect(t.opened).toHaveLength(1);
  });

  it("a failed list offers Retry", async () => {
    const c = fakeClient({ list: [new Error("busy")] });
    const t = setup({ client: c, buttons: ["Retry"] });
    await t.cmds.showAll();
    expect(c.calls.filter((x) => (x as string[])[0] === "list")).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
  });

  it("-32601 latches from the live client only", async () => {
    const t = setup({ client: fakeClient({ list: [methodNotFound()] }) });
    await t.cmds.showAll();
    expect(t.latch.get(STANDING_METHOD)).toBe(STANDING_UNSUPPORTED);
    expect(t.messages.at(-1)).toEqual(["warn", STANDING_UNSUPPORTED, []]);

    const first = fakeClient({
      show: [
        async () => {
          u.setClient(fakeClient({}));
          throw methodNotFound();
        },
      ],
    });
    const u = setup({ client: first });
    await u.cmds.showAll();
    expect(u.latch.get(STANDING_METHOD)).toBeUndefined();
    expect(u.opened).toEqual([]);
  });
});

describe("showOne", () => {
  it("resolves the row's key and runs the full read", async () => {
    const c = fakeClient({ show: [rule({ actionsUsed: 3 })] });
    const t = setup({ client: c, resolve: { [`standing:${ID}`]: rule() } });
    await t.cmds.showOne(`standing:${ID}`);
    expect(c.calls).toEqual([
      ["show", ID],
      ["fires", { id: ID }],
    ]);
    expect(t.opened[0]?.[1]).toContain("3 of 5");
  });

  it("an unknown key or a non-string sends nothing", async () => {
    const c = fakeClient({});
    const t = setup({ client: c });
    await t.cmds.showOne("standing:nope");
    await t.cmds.showOne({ id: ID });
    await t.cmds.showOne(undefined);
    expect(c.calls).toEqual([]);
    expect(t.opened).toEqual([]);
    expect(t.logs.length).toBeGreaterThan(0);
  });

  it("a latched namespace sends nothing", async () => {
    const c = fakeClient({});
    const t = setup({ client: c, resolve: { [`standing:${ID}`]: rule() } });
    t.latch.set(STANDING_METHOD, STANDING_UNSUPPORTED);
    await t.cmds.showOne(`standing:${ID}`);
    expect(c.calls).toEqual([]);
  });
});
