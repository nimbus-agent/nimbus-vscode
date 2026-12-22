import { AgentTimeoutError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { renderStandup } from "../../src/briefs/render-standup.js";
import { standupMeta, standupWindowItems } from "../../src/briefs/self-window.js";
import {
  CHOOSE_SERVICE,
  EXCELLENCE_METHOD,
  NEGOTIATE_METHOD,
  STANDUP_IDENTITY_UNRESOLVED,
  STANDUP_METHOD,
  teamDayTitle,
} from "../../src/briefs/team-day-commands.js";
import { EgressCancelled, GatewayNotConnected } from "../../src/egress/gated-client.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { LONG, NOW, RETRY, rpc, STANDUP, setup } from "./helpers/briefs-team-day-harness.js";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";

describe("titles and constants", () => {
  it("builds every tab title from the catalog label", () => {
    expect(teamDayTitle("standup")).toBe("Nimbus — My standup.md");
    expect(teamDayTitle("negotiate")).toBe("Nimbus — My contribution record.md");
    expect(teamDayTitle("excellence")).toBe("Nimbus — How are our services doing?.md");
    expect(STANDUP_METHOD).toBe("agents.standup");
    expect(NEGOTIATE_METHOD).toBe("agents.negotiate");
    expect(EXCELLENCE_METHOD).toBe("agents.excellence");
    expect(CHOOSE_SERVICE).toBe("Choose a Service…");
  });

  it("the identity warning is plain text naming the right key", () => {
    expect(STANDUP_IDENTITY_UNRESOLVED).toBe(
      "Nimbus could not tell which indexed person you are, so it cannot build your standup. Set me_person_id under [user] in the Gateway's nimbus.toml (nimbus people list shows your id), or make git config user.email on the Gateway's machine the address your commits use.",
    );
    expect(STANDUP_IDENTITY_UNRESOLVED).not.toContain("`");
  });
});

describe("before anything is asked", () => {
  const cases = [
    [
      "standup",
      STANDUP_METHOD,
      "This Gateway has no standup agent — update the Nimbus Gateway (7.21 or later).",
    ],
    [
      "negotiate",
      NEGOTIATE_METHOD,
      "This Gateway has no contribution-record agent — update the Nimbus Gateway (2.2 or later).",
    ],
    [
      "excellence",
      EXCELLENCE_METHOD,
      "This Gateway has no service-health agent — update the Nimbus Gateway (11.25 or later).",
    ],
  ] as const;

  for (const [name, method, message] of cases) {
    it(`${name}: a latched method is said before the pick, the catalog or the gate`, async () => {
      const latch = createUnsupportedLatch();
      latch.set(method, message);
      const t = setup({ latch, picks: ["Last 24 hours"] });
      await t.commands[name]();
      expect(t.messages).toEqual([["warn", message, []]]);
      expect(t.pickCalls).toHaveLength(0);
      expect(t.servicesCalls()).toBe(0);
      expect(t.gatedCalls).toHaveLength(0);
    });

    it(`${name}: disconnected says so and does nothing else`, async () => {
      const t = setup({ connected: false });
      await t.commands[name]();
      expect(t.messages.map(([, m]) => m)).toEqual([NOT_CONNECTED]);
      expect(t.pickCalls).toHaveLength(0);
      expect(t.servicesCalls()).toBe(0);
      expect(t.gatedCalls).toHaveLength(0);
    });

    it(`${name}: -32601 latches and says the message; the next run stops first`, async () => {
      const latch = createUnsupportedLatch();
      const byName = {
        standup: ["Last 7 days", "Last 7 days"],
        negotiate: ["Last 12 months", "Last 12 months"],
        excellence: ["pay", "Last 30 days", "pay", "Last 30 days"],
      };
      const picks = byName[name];
      const t = setup({ latch, picks, answers: [rpc(-32601, "Method not found")] });
      await t.commands[name]();
      expect(latch.get(method)).toBe(message);
      expect(t.messages).toEqual([["warn", message, []]]);
      await t.commands[name]();
      expect(t.gatedCalls).toHaveLength(1);
    });
  }
});

describe("My standup", () => {
  it("offers the window items and sends the chosen params, meta and progress title", async () => {
    const t = setup({ picks: ["Last 3 days"] });
    await t.commands.standup();
    expect(t.pickCalls[0]?.labels).toEqual(["Last 24 hours", "Last 3 days", "Last 7 days"]);
    const item = standupWindowItems()[1];
    if (item === undefined) throw new Error("no item");
    expect(t.gatedCalls).toEqual([
      {
        kind: "standup",
        params: { sinceMs: 259_200_000 },
        meta: standupMeta(item),
        title: "Nimbus: building your standup…",
      },
    ]);
    expect(t.opened).toEqual([
      ["Nimbus — My standup.md", renderStandup(STANDUP, NOW, t.deps.safeUrl).markdown],
    ]);
  });

  it("the default window sends {}", async () => {
    const t = setup({ picks: ["Last 24 hours"] });
    await t.commands.standup();
    expect(t.gatedCalls[0]?.params).toEqual({});
  });

  it("logs each redacted note at info, and hands you on after the tab opens", async () => {
    const t = setup({ picks: ["Last 24 hours"] });
    await t.commands.standup();
    const infos = t.logs.filter(([l]) => l === "info").map(([, m]) => m);
    expect(infos.some((m) => m.includes("Pass --person to choose (or --team)"))).toBe(true);
    expect(t.selves).toEqual([{ personId: "p_me", displayName: "Dana" }]);
    expect(t.events.indexOf("self")).toBeGreaterThan(t.events.indexOf("open"));
  });

  it("a null identity hands on nulls; no onSelf dep is fine", async () => {
    const brief = { ...STANDUP, identity: { personId: null, displayName: null, source: "git" } };
    const t = setup({ picks: ["Last 24 hours"], answers: [brief] });
    await t.commands.standup();
    expect(t.selves).toEqual([{ personId: null, displayName: null }]);
    const u = setup({ picks: ["Last 24 hours"], withSelf: false });
    await u.commands.standup();
    expect(u.opened).toHaveLength(1);
  });

  it("Escape at the window sends nothing and opens nothing", async () => {
    const t = setup({ picks: [undefined] });
    await t.commands.standup();
    expect(t.gatedCalls).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
    expect(t.messages).toHaveLength(0);
  });

  it("identity unresolved: the warning, no buttons, the Gateway message logged", async () => {
    const gw = "ERR_STANDUP_IDENTITY_UNRESOLVED: set [user] mePersonId in nimbus.toml";
    const t = setup({ picks: ["Last 24 hours"], answers: [rpc(-32000, gw)] });
    await t.commands.standup();
    expect(t.messages).toEqual([["warn", STANDUP_IDENTITY_UNRESOLVED, []]]);
    const shown = t.messages.map(([, m]) => m).join("\n");
    expect(shown).toContain("me_person_id");
    expect(shown).not.toContain("mePersonId");
    expect(shown).not.toContain("`");
    expect(t.logs.some(([l, m]) => l === "info" && m.includes("mePersonId"))).toBe(true);
    expect(t.opened).toHaveLength(0);
  });

  it("a -32000 is never latched", async () => {
    const latch = createUnsupportedLatch();
    const gw = "ERR_STANDUP_IDENTITY_UNRESOLVED: nope";
    const t = setup({ latch, picks: ["Last 24 hours"], answers: [rpc(-32000, gw)] });
    await t.commands.standup();
    expect(latch.get(STANDUP_METHOD)).toBeUndefined();
  });

  it("timeout: says so with Retry; Retry re-sends the same params", async () => {
    const t = setup({
      picks: ["Last 7 days"],
      answers: [new AgentTimeoutError("standup" as never, "", 120_000)],
      buttons: [RETRY],
    });
    await t.commands.standup();
    expect(t.messages[0]).toEqual([
      "error",
      "My standup did not answer within 2 minutes.",
      [RETRY],
    ]);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([
      { sinceMs: 604_800_000 },
      { sinceMs: 604_800_000 },
    ]);
    expect(t.opened).toHaveLength(1);
  });

  it("anything else: Nimbus My standup failed, clamped, with Retry", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [new Error(LONG)] });
    await t.commands.standup();
    const [kind, m, items] = t.messages[0] ?? [];
    expect(kind).toBe("error");
    expect(m).toBe(`Nimbus My standup failed: ${"x".repeat(80)}…`);
    expect(items).toEqual([RETRY]);
    expect(t.gatedCalls).toHaveLength(1);
  });

  it("other -32602: the message clamped, no Retry", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [rpc(-32602, LONG)] });
    await t.commands.standup();
    expect(t.messages).toEqual([["error", `${"x".repeat(80)}…`, []]]);
  });

  it("other -32602: the Gateway's message is logged at info only", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [rpc(-32602, "bad sinceMs")] });
    await t.commands.standup();
    const withMessage = t.logs.filter(([, m]) => m.includes("bad sinceMs"));
    expect(withMessage.length).toBeGreaterThan(0);
    expect(withMessage.every(([l]) => l === "info")).toBe(true);
  });

  it("a timeout logs the method, never a message", async () => {
    const t = setup({
      picks: ["Last 24 hours"],
      answers: [new AgentTimeoutError("standup" as never, "", 120_000)],
    });
    await t.commands.standup();
    expect(t.logs.some(([, m]) => m.includes("agents.standup") && m.includes("timed out"))).toBe(
      true,
    );
  });

  it("anything else logs the method and the code, never the message", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [rpc(-32000, "Dana's private text")] });
    await t.commands.standup();
    expect(t.logs.some(([, m]) => m.includes("agents.standup") && m.includes("-32000"))).toBe(true);
    expect(t.logs.map(([, m]) => m).join("\n")).not.toContain("private text");
    const u = setup({ picks: ["Last 24 hours"], answers: [new Error("Dana's private text")] });
    await u.commands.standup();
    expect(u.logs.some(([, m]) => m.includes("agents.standup") && m.includes("failed"))).toBe(true);
    expect(u.logs.map(([, m]) => m).join("\n")).not.toContain("private text");
  });

  it("-32601 logs the method and the code, never the message", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [rpc(-32601, "Dana's private text")] });
    await t.commands.standup();
    expect(t.logs.some(([, m]) => m.includes("agents.standup") && m.includes("-32601"))).toBe(true);
    expect(t.logs.map(([, m]) => m).join("\n")).not.toContain("private text");
  });

  it("the identity token is matched before the -32601 code", async () => {
    const latch = createUnsupportedLatch();
    const t = setup({
      latch,
      picks: ["Last 24 hours"],
      answers: [rpc(-32601, "ERR_STANDUP_IDENTITY_UNRESOLVED: who are you")],
    });
    await t.commands.standup();
    expect(t.messages).toEqual([["warn", STANDUP_IDENTITY_UNRESOLVED, []]]);
    expect(latch.get(STANDUP_METHOD)).toBeUndefined();
  });

  it("an onSelf throw after a successful open is logged, not shown", async () => {
    const t = setup({ picks: ["Last 24 hours"] });
    t.deps.onSelf = () => {
      throw new Error("registry broke");
    };
    await t.commands.standup();
    expect(t.opened).toHaveLength(1);
    expect(t.messages).toHaveLength(0);
    expect(t.logs.some(([, m]) => m.includes("registry broke"))).toBe(true);
  });

  it("EgressCancelled is silent", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [new EgressCancelled()] });
    await t.commands.standup();
    expect(t.messages).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
  });

  it("GatewayNotConnected says disconnected", async () => {
    const t = setup({ picks: ["Last 24 hours"], answers: [new GatewayNotConnected()] });
    await t.commands.standup();
    expect(t.messages.map(([, m]) => m)).toEqual([NOT_CONNECTED]);
  });

  it("open rejects: arrived but could not be shown, once, no Retry, no second send", async () => {
    const t = setup({ picks: ["Last 24 hours"], openFails: new Error("tab broke") });
    await t.commands.standup();
    expect(t.messages).toHaveLength(1);
    const [kind, m, items] = t.messages[0] ?? [];
    expect(kind).toBe("error");
    expect(m).toContain("arrived but could not be shown");
    expect(items).toEqual([]);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.selves).toHaveLength(0);
  });
});

describe("who the reply is about", () => {
  it("hands on no identity when the reply carries none", async () => {
    const t = setup({
      picks: [standupWindowItems()[0]?.label],
      answers: [{ ...STANDUP, identity: undefined }],
    });
    await t.commands.standup();
    expect(t.opened).toHaveLength(1);
    expect(t.selves).toEqual([{ personId: null, displayName: null }]);
  });
});
