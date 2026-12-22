import { describe, expect, it } from "vitest";
import {
  HANDOFF_PROGRESS,
  ONCALL_HANDOFF_METHOD,
  ONCALL_HANDOFF_UNSUPPORTED,
  ONCALL_NOW_TITLE,
} from "../../src/oncall/commands.js";
import { FROM_PROMPT, SERVICE_PROMPT, UNTIL_PROMPT } from "../../src/oncall/handoff-window.js";
import { ONCALL_NOW_UNSUPPORTED } from "../../src/oncall/now-cache.js";
import { HANDOFF_OK, setup } from "./helpers/oncall-commands-harness.js";

const rpcError = (code: number, message: string) => Object.assign(new Error(message), { code });

describe("showNow", () => {
  it("opens the rendered read", async () => {
    const result = {
      status: "none_on_call",
      asOfMs: 1,
      youAreOnCall: false,
      shifts: [],
      next: [],
      sources: [],
      gaps: [],
    } as never;
    const t = setup({ read: { kind: "ok", result, at: 1 } });
    await t.cmds.showNow();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]?.[0]).toBe(ONCALL_NOW_TITLE);
  });
  it("says so when disconnected", async () => {
    const t = setup({ read: { kind: "disconnected" } });
    await t.cmds.showNow();
    expect(t.messages[0]?.[1]).toBe("Nimbus: not connected to the Gateway.");
    expect(t.opened).toEqual([]);
  });
  it("unsupported has no Retry", async () => {
    const t = setup({ read: { kind: "unsupported", message: ONCALL_NOW_UNSUPPORTED } });
    await t.cmds.showNow();
    expect(t.messages).toEqual([["warn", ONCALL_NOW_UNSUPPORTED, []]]);
  });
  it("-32602 is logged and shown on one line, no Retry", async () => {
    const t = setup({ read: { kind: "failed", message: "bad\nthing", code: -32602 } });
    await t.cmds.showNow();
    expect(t.logs).toHaveLength(1);
    expect(t.messages).toEqual([["error", "bad thing", []]]);
  });
  it("another failure offers Retry, which reads again", async () => {
    const t = setup({
      read: { kind: "failed", message: "boom", code: undefined },
      buttons: ["Retry", undefined as never],
    });
    await t.cmds.showNow();
    expect(t.reads).toHaveLength(2);
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
  });
});

describe("showHandoff", () => {
  it("sends {} under the progress title and opens the tab, without asking", async () => {
    const t = setup();
    await t.cmds.showHandoff();
    expect(t.calls).toEqual([{}]);
    expect(t.progress).toEqual([HANDOFF_PROGRESS]);
    expect(t.opened[0]?.[0]).toBe("On-call handoff.md");
    expect(t.pickItems).toEqual([]);
    expect(t.inputOpts).toEqual([]);
  });
  it("disconnected: not connected, no call", async () => {
    const t = setup({ connected: false });
    await t.cmds.showHandoff();
    expect(t.messages[0]?.[1]).toBe("Nimbus: not connected to the Gateway.");
    expect(t.calls).toEqual([]);
  });
});

describe("showHandoffFor", () => {
  it.each([
    ["Your shift, else the last 12 hours", {}],
    ["Last 24 hours", { since: "-24h" }],
    ["Last 3 days", { since: "-3d" }],
    ["Last 7 days", { since: "-7d" }],
  ])("%s sends its params", async (label, params) => {
    const t = setup({ picks: [label] });
    await t.cmds.showHandoffFor();
    expect(t.calls).toEqual([params]);
  });

  it("Escape at the pick sends and opens nothing", async () => {
    const t = setup({ picks: ["ESC"] });
    await t.cmds.showHandoffFor();
    expect(t.calls).toEqual([]);
    expect(t.opened).toEqual([]);
  });

  it("Custom with empty Until sends since only, trimmed", async () => {
    const t = setup({ picks: ["Custom…"], inputs: ["  -36h ", ""] });
    await t.cmds.showHandoffFor();
    expect(t.calls).toEqual([{ since: "-36h" }]);
    expect(t.inputOpts.map((i) => i.prompt)).toEqual([FROM_PROMPT, UNTIL_PROMPT]);
  });

  it("Custom sends both, trimmed", async () => {
    const t = setup({ picks: ["Custom…"], inputs: [" -3d", " -1d "] });
    await t.cmds.showHandoffFor();
    expect(t.calls).toEqual([{ since: "-3d", until: "-1d" }]);
  });

  it("Escape at From or at Until sends and opens nothing", async () => {
    for (const inputs of [[undefined], ["-2d", undefined]]) {
      const t = setup({ picks: ["Custom…"], inputs });
      await t.cmds.showHandoffFor();
      expect(t.calls).toEqual([]);
      expect(t.opened).toEqual([]);
    }
  });

  it("For one service asks the service prefilled, then the pick without the service item", async () => {
    const t = setup({
      picks: ["For one service…", "Last 24 hours"],
      inputs: [" pay "],
      service: "acme",
    });
    await t.cmds.showHandoffFor();
    expect(t.inputOpts[0]?.prompt).toBe(SERVICE_PROMPT);
    expect(t.inputOpts[0]?.value).toBe("acme");
    expect(t.pickItems[1]).not.toContain("For one service…");
    expect(t.calls).toEqual([{ since: "-24h", service: "pay" }]);
  });

  it("prefills an empty service when none is declared", async () => {
    const t = setup({ picks: ["For one service…", "ESC"], inputs: ["pay"] });
    await t.cmds.showHandoffFor();
    expect(t.inputOpts[0]?.value).toBe("");
    expect(t.calls).toEqual([]);
  });

  it("Escape at the service box sends nothing", async () => {
    const t = setup({ picks: ["For one service…"], inputs: [undefined] });
    await t.cmds.showHandoffFor();
    expect(t.calls).toEqual([]);
  });

  describe("-32602 from a custom window", () => {
    it("an until message reopens Until, prefilled, with the message as its validation", async () => {
      const t = setup({
        picks: ["Custom…"],
        inputs: ["-3d", "bogus", "-1d"],
        sends: [rpcError(-32602, "oncall.handoff: until: not a time\nsecond"), undefined],
      });
      await t.cmds.showHandoffFor();
      const reopened = t.inputOpts[2];
      // The reason leads the prompt too: an editor does not validate a box's initial value.
      expect(reopened?.prompt).toBe(`oncall.handoff: until: not a time second — ${UNTIL_PROMPT}`);
      expect(reopened?.value).toBe("bogus");
      expect(reopened?.validateInput("bogus")).toBe("oncall.handoff: until: not a time second");
      expect(reopened?.validateInput("-1d")).toBeUndefined();
      expect(t.calls).toEqual([
        { since: "-3d", until: "bogus" },
        { since: "-3d", until: "-1d" },
      ]);
    });

    it("any other message reopens From then Until, both prefilled", async () => {
      const t = setup({
        picks: ["Custom…"],
        inputs: ["nope", "", "-2d", ""],
        sends: [rpcError(-32602, "oncall.handoff: since: bad"), undefined],
      });
      await t.cmds.showHandoffFor();
      expect(t.inputOpts.slice(2).map((i) => [i.prompt, i.value])).toEqual([
        [`oncall.handoff: since: bad — ${FROM_PROMPT}`, "nope"],
        [UNTIL_PROMPT, ""],
      ]);
      expect(t.inputOpts[2]?.validateInput("nope")).toBe("oncall.handoff: since: bad");
      expect(t.calls[1]).toEqual({ since: "-2d" });
    });

    it("Escape at a reopened box sends nothing more", async () => {
      for (const reopen of [[undefined], ["-2d", undefined]]) {
        const t = setup({
          picks: ["Custom…"],
          inputs: ["nope", "", ...reopen],
          sends: [rpcError(-32602, "oncall.handoff: since: bad")],
        });
        await t.cmds.showHandoffFor();
        expect(t.calls).toHaveLength(1);
        expect(t.opened).toEqual([]);
      }
    });

    it("Escape at the reopened Until (an until message) sends nothing more", async () => {
      const t = setup({
        picks: ["Custom…"],
        inputs: ["-3d", "bogus", undefined],
        sends: [rpcError(-32602, "oncall.handoff: until: not a time")],
      });
      await t.cmds.showHandoffFor();
      expect(t.inputOpts.map((i) => i.prompt)).toEqual([
        FROM_PROMPT,
        UNTIL_PROMPT,
        `oncall.handoff: until: not a time — ${UNTIL_PROMPT}`,
      ]);
      expect(t.calls).toHaveLength(1);
      expect(t.opened).toEqual([]);
      expect(t.messages).toEqual([]);
    });

    it("keeps the service through For one service then Custom", async () => {
      const t = setup({
        picks: ["For one service…", "Custom…"],
        inputs: ["pay", "nope", "", "-2d", ""],
        sends: [rpcError(-32602, "oncall.handoff: since: bad"), undefined],
      });
      await t.cmds.showHandoffFor();
      expect(t.calls).toEqual([
        { since: "nope", service: "pay" },
        { since: "-2d", service: "pay" },
      ]);
    });
  });

  it("-32602 from a non-custom pick shows the message with no Retry", async () => {
    const t = setup({
      picks: ["Last 7 days"],
      sends: [rpcError(-32602, "oncall.handoff: no\nway")],
    });
    await t.cmds.showHandoffFor();
    expect(t.messages).toEqual([["error", "oncall.handoff: no way", []]]);
    expect(t.calls).toHaveLength(1);
  });
});

describe("errors", () => {
  it("-32601 is latched and the next call says so before any pick or call", async () => {
    const t = setup({ picks: ["Last 7 days"], sends: [rpcError(-32601, "Method not found")] });
    await t.cmds.showHandoffFor();
    expect(t.messages[0]?.[1]).toBe(ONCALL_HANDOFF_UNSUPPORTED);
    expect(t.deps.latch.get(ONCALL_HANDOFF_METHOD)).toBe(ONCALL_HANDOFF_UNSUPPORTED);
    const picksBefore = t.pickItems.length;
    await t.cmds.showHandoffFor();
    await t.cmds.showHandoff();
    expect(t.pickItems).toHaveLength(picksBefore);
    expect(t.calls).toHaveLength(1);
    expect(t.messages.filter((m) => m[1] === ONCALL_HANDOFF_UNSUPPORTED)).toHaveLength(3);
  });

  it("a -32601 from a connection that has since been replaced is not latched; the read goes to the new one", async () => {
    const t = setup({ picks: ["Last 24 hours"] });
    const sent: string[] = [];
    const newer = {
      oncallHandoff: async () => {
        sent.push("new");
        return HANDOFF_OK;
      },
    };
    let current: typeof newer | undefined = {
      oncallHandoff: async () => {
        sent.push("old");
        // The reconnect lands while the old Gateway's answer is in flight.
        current = newer;
        throw rpcError(-32601, "Method not found");
      },
    };
    t.deps.client = () => current;
    await t.cmds.showHandoffFor();
    expect(t.deps.latch.get(ONCALL_HANDOFF_METHOD)).toBeUndefined();
    expect(sent).toEqual(["old", "new"]);
    expect(t.opened).toHaveLength(1);
    expect(t.messages.filter((m) => m[1] === ONCALL_HANDOFF_UNSUPPORTED)).toHaveLength(0);
  });

  it("another error offers Retry which re-sends the same params", async () => {
    const t = setup({
      picks: ["Last 24 hours"],
      sends: [new Error("boom")],
      buttons: ["Retry"],
    });
    await t.cmds.showHandoffFor();
    expect(t.calls).toEqual([{ since: "-24h" }, { since: "-24h" }]);
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
    expect(t.opened).toHaveLength(1);
  });

  it("logs no title or name from a result", async () => {
    const event = {
      source: "pagerduty",
      kind: "opened",
      itemId: "i1",
      title: "SECRET-NAME-123",
      url: null,
      atMs: 1,
      atBasis: "provider",
      key: "k",
      from: null,
      to: null,
    };
    const result = { ...(HANDOFF_OK as object), events: { items: [event], total: 1 } };
    const t = setup({ sends: [result] });
    await t.cmds.showHandoff();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]?.[1]).toContain("SECRET-NAME-123");
    expect(t.logs.join("\n")).not.toContain("SECRET-NAME-123");
  });

  it("an open failure is not a failed read: no read message, no Retry, sent once", async () => {
    const t = setup({ buttons: ["Retry"] });
    t.deps.open = async () => {
      throw new Error("open broke");
    };
    await expect(t.cmds.showHandoff()).rejects.toThrow("open broke");
    expect(t.calls).toHaveLength(1);
    expect(t.messages).toEqual([]);
  });

  it("a render failure is not a failed read: no read message, no Retry, sent once", async () => {
    const malformed = { ...(HANDOFF_OK as object), events: [] };
    const t = setup({ sends: [malformed, malformed], buttons: ["Retry"] });
    await expect(t.cmds.showHandoff()).rejects.toThrow();
    expect(t.calls).toHaveLength(1);
    expect(t.messages).toEqual([]);
    expect(t.opened).toEqual([]);
  });
});
