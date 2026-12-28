import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createCompareCommands } from "../../src/compare/commands.js";
import type { AgentChoice } from "../../src/compare/picks.js";
import {
  EgressCancelled,
  type FanOutResult,
  type GatedFanOut,
  GatewayNotConnected,
} from "../../src/egress/gated-client.js";
import { recordDialogs } from "./helpers/fake-dialogs.js";

const ok = (agent: string | undefined, reply: string): FanOutResult => ({
  agent,
  ok: true,
  value: { reply },
  ms: 5,
});

function setup(
  o: {
    connected?: boolean;
    agents?: unknown;
    selection?: string;
    question?: string | undefined;
    pick?: (items: AgentChoice[]) => AgentChoice[] | undefined;
    fanOut?: (agents: readonly (string | undefined)[]) => Promise<FanOutResult[] | "cancelled">;
    buttons?: string[];
    picks?: string[];
  } = {},
) {
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const diffs: Array<[string, string, string]> = [];
  const transport: unknown[] = [];
  const inputs: Array<{ value?: string }> = [];
  const placeholders: string[] = [];
  const sent: Array<{ input: string; agents: readonly (string | undefined)[]; title?: string }> =
    [];
  let settings = 0;
  const buttons = [...(o.buttons ?? [])];
  const picks = [...(o.picks ?? [])];
  const msg = recordDialogs(messages, buttons);
  const ui: CommandUi = {
    pick: (async (items: readonly { label: string }[]) => {
      const want = picks.shift();
      return items.find((i) => i.label === want);
    }) as CommandUi["pick"],
    input: async (opts: { value?: string }) => {
      inputs.push(opts);
      return "question" in o ? o.question : "Why?";
    },
    withProgress: async (_t, body) => body(),
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: (u) => u,
    log: { error() {}, warn() {}, info() {}, debug() {} },
  };
  const fanOut: GatedFanOut = async (input, agents, meta) => {
    sent.push({ input, agents, ...(meta.title === undefined ? {} : { title: meta.title }) });
    return o.fanOut ? o.fanOut(agents) : agents.map((a) => ok(a, `reply ${a ?? "default"}`));
  };
  const cmds = createCompareCommands({
    ...ui,
    connected: () => o.connected ?? true,
    agents: () => ("agents" in o ? o.agents : [{ id: "a" }, { id: "b" }]),
    selection: () => o.selection,
    pickMany: async (items, placeHolder) => {
      placeholders.push(placeHolder);
      return o.pick ? o.pick(items) : items.slice(0, 2);
    },
    fanOut,
    openSettings: () => {
      settings++;
    },
    openDiff: async (t, l, r) => {
      diffs.push([t, l, r]);
    },
    noteTransportFailure: (e) => transport.push(e),
  });
  return {
    cmds,
    opened,
    messages,
    diffs,
    transport,
    inputs,
    placeholders,
    sent,
    settings: () => settings,
  };
}

describe("compare", () => {
  it("asks, sends once to the picked agents, opens the tab, offers the diff", async () => {
    const t = setup({ selection: "sel", buttons: ["Diff Two Answers"] });
    await t.cmds.compare();
    expect(t.inputs[0]?.value).toBe("sel");
    expect(t.sent).toEqual([
      { input: "Why?", agents: [undefined, "a"], title: "Send this to 2 Nimbus agents?" },
    ]);
    expect(t.opened[0]?.[0]).toBe("Compare — Why.md");
    expect(t.diffs).toEqual([["Default agent ↔ a", "reply default", "reply a"]]);
  });

  it("not connected asks nothing", async () => {
    const t = setup({ connected: false });
    await t.cmds.compare();
    expect(t.inputs).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("info");
  });

  it("fewer than two choices offers settings; the skipped count is in the placeholder", async () => {
    const few = setup({ agents: [{ id: "-bad" }], buttons: ["Open Settings"] });
    await few.cmds.compare();
    expect(few.settings()).toBe(1);
    expect(few.inputs).toEqual([]);
    expect(few.sent).toEqual([]);
    const skipped = setup({ agents: [{ id: "a" }, { id: "a" }] });
    await skipped.cmds.compare();
    expect(skipped.placeholders[0]).toContain("1 skipped");
  });

  it("a count outside two to four is refused; a cancelled question or pick sends nothing", async () => {
    const one = setup({ pick: (i) => i.slice(0, 1) });
    await one.cmds.compare();
    expect(one.messages[0]?.[0]).toBe("warn");
    const none = setup({ question: undefined });
    await none.cmds.compare();
    const back = setup({ pick: () => undefined });
    await back.cmds.compare();
    for (const t of [one, none, back]) expect(t.sent).toEqual([]);
  });

  it("declined preview, lost connection, cancelled wait", async () => {
    const d = setup({ fanOut: async () => Promise.reject(new EgressCancelled()) });
    await d.cmds.compare();
    expect(d.opened).toEqual([]);
    expect(d.messages).toEqual([]);
    const g = setup({ fanOut: async () => Promise.reject(new GatewayNotConnected()) });
    await g.cmds.compare();
    expect(g.messages[0]?.[0]).toBe("info");
    const c = setup({ fanOut: async () => "cancelled" });
    await c.cmds.compare();
    expect(c.opened).toEqual([]);
    expect(c.messages[0]?.[1]).toContain("may still finish");
    expect(c.messages[0]?.[1]).toContain("consent");
  });

  it("a transport failure is reported to the connection; one reply means no diff offer", async () => {
    const lost = new Error("socket closed");
    const t = setup({
      fanOut: async (a) => [ok(a[0], "x"), { agent: a[1], ok: false, error: lost, ms: 1 }],
    });
    await t.cmds.compare();
    expect(t.transport).toEqual([lost]);
    expect(t.opened).toHaveLength(1);
    expect(t.messages.find((m) => m[2].includes("Diff Two Answers"))).toBeUndefined();
  });

  it("the diff shows each answer without a bidi override or a control character", async () => {
    const t = setup({
      fanOut: async () => [ok(undefined, "first\u202E\u0085"), ok("a", "second\u202E\u0085")],
      buttons: ["Diff Two Answers"],
    });
    await t.cmds.compare();
    expect(t.diffs).toEqual([["Default agent ↔ a", "first ", "second "]]);
  });

  it("three replies: the diff asks which two", async () => {
    const t = setup({
      pick: (i) => i.slice(0, 3),
      agents: [{ id: "a" }, { id: "b" }],
      buttons: ["Diff Two Answers"],
      picks: ["a", "b"],
    });
    await t.cmds.compare();
    expect(t.diffs).toEqual([["a ↔ b", "reply a", "reply b"]]);
  });
});
describe("compare: stopping, and an error it does not know", () => {
  const three = {
    pick: (i: AgentChoice[]) => i.slice(0, 3),
    buttons: ["Diff Two Answers"],
  };
  it.each([
    ["the first answer", []],
    ["the second answer", ["a"]],
  ])("leaving the pick of %s opens no diff; the tab stays", async (_name, picks) => {
    const t = setup({ ...three, picks });
    await t.cmds.compare();
    expect(t.diffs).toEqual([]);
    expect(t.opened).toHaveLength(1);
  });

  it("leaves the settings closed when their button is not pressed", async () => {
    const t = setup({ agents: [] });
    await t.cmds.compare();
    expect(t.settings()).toBe(0);
    expect(t.inputs).toEqual([]);
  });

  it("hands on an error that is neither a declined preview nor a lost connection", async () => {
    const t = setup({ fanOut: async () => Promise.reject(new Error("a bug")) });
    await expect(t.cmds.compare()).rejects.toThrow("a bug");
    expect(t.opened).toEqual([]);
  });
});
