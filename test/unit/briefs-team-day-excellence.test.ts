// How are our services doing?

import { describe, expect, it } from "vitest";
import { excellenceMeta } from "../../src/briefs/excellence-input.js";
import { renderExcellence } from "../../src/briefs/render-excellence.js";
import { CHOOSE_SERVICE } from "../../src/briefs/team-day-commands.js";
import { EXCELLENCE, LONG, RETRY, rpc, setup } from "./helpers/briefs-team-day-harness.js";

describe("How are our services doing?", () => {
  const notDeclared = (id: string) =>
    rpc(-32602, `agents.excellence: "${id}" is not a declared service (see nimbus.toml)`);

  it("scope pick, then window pick; merged params and meta reach the gate", async () => {
    const t = setup({ picks: ["pay", "Last 7 days"] });
    await t.commands.excellence();
    expect(t.servicesCalls()).toBe(1);
    expect(t.pickCalls).toHaveLength(2);
    expect(t.pickCalls[0]?.labels).toContain("pay");
    expect(t.pickCalls[1]?.labels).toEqual(["Last 30 days", "Last 7 days", "Last 90 days"]);
    expect(t.gatedCalls).toEqual([
      {
        kind: "excellence",
        params: { service: "pay", windowDays: 7 },
        meta: excellenceMeta(
          { kind: "service", service: "pay" },
          { label: "", windowDays: 7, window: "7 days" },
        ),
        title: "Nimbus: measuring your services…",
      },
    ]);
    expect(t.opened).toEqual([
      ["Nimbus — How are our services doing?.md", renderExcellence(EXCELLENCE).markdown],
    ]);
    expect(t.logs.some(([l, m]) => l === "info" && m.includes("Pass --person"))).toBe(true);
  });

  it("all declared services and a team", async () => {
    const t = setup({ picks: ["$(list-flat) All declared services", "Last 30 days"] });
    await t.commands.excellence();
    expect(t.gatedCalls[0]?.params).toEqual({});
    const u = setup({ picks: ["Platform", "Last 90 days"] });
    await u.commands.excellence();
    expect(u.gatedCalls[0]?.params).toEqual({ team: "Platform", windowDays: 90 });
  });

  it("Escape at the scope or at the window sends nothing", async () => {
    const t = setup({ picks: [undefined] });
    await t.commands.excellence();
    expect(t.pickCalls).toHaveLength(1);
    expect(t.gatedCalls).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
    const u = setup({ picks: ["pay", undefined] });
    await u.commands.excellence();
    expect(u.pickCalls).toHaveLength(2);
    expect(u.gatedCalls).toHaveLength(0);
    expect(u.opened).toHaveLength(0);
  });

  it("an undeclared service: Choose a Service… reopens the scope, keeps the window", async () => {
    const t = setup({
      picks: ["pay", "Last 90 days", "ledger"],
      answers: [notDeclared("pay")],
      buttons: [CHOOSE_SERVICE],
    });
    await t.commands.excellence();
    expect(t.messages[0]).toEqual([
      "info",
      "pay is not declared in the Gateway's config, so Nimbus cannot measure it. Choose another service.",
      [CHOOSE_SERVICE],
    ]);
    expect(t.logs.some(([l, m]) => l === "info" && m.includes("is not a declared service"))).toBe(
      true,
    );
    expect(t.servicesCalls()).toBe(2);
    expect(t.pickCalls).toHaveLength(3);
    expect(t.pickCalls[2]?.labels).not.toContain("pay");
    expect(t.pickCalls[2]?.labels).toContain("ledger");
    expect(t.gatedCalls.map((c) => c.params)).toEqual([
      { service: "pay", windowDays: 90 },
      { service: "ledger", windowDays: 90 },
    ]);
    expect(t.opened).toHaveLength(1);
  });

  it("every refused service stays out of later reopens in that run", async () => {
    const t = setup({
      picks: ["pay", "Last 30 days", "ledger", "$(list-flat) All declared services"],
      answers: [notDeclared("pay"), notDeclared("ledger")],
      buttons: [CHOOSE_SERVICE, CHOOSE_SERVICE],
    });
    await t.commands.excellence();
    expect(t.servicesCalls()).toBe(3);
    expect(t.pickCalls[3]?.labels).not.toContain("pay");
    expect(t.pickCalls[3]?.labels).not.toContain("ledger");
    expect(t.gatedCalls.map((c) => c.params)).toEqual([
      { service: "pay" },
      { service: "ledger" },
      {},
    ]);
    // A new run starts with the full catalog again.
    const again = setup({ picks: [undefined] });
    await again.commands.excellence();
    expect(again.pickCalls[0]?.labels).toContain("pay");
  });

  it("dismissing the undeclared-service message stops", async () => {
    const t = setup({ picks: ["pay", "Last 30 days"], answers: [notDeclared("pay")] });
    await t.commands.excellence();
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.pickCalls).toHaveLength(2);
    expect(t.opened).toHaveLength(0);
  });

  it("Escape at a reopened scope pick sends nothing more", async () => {
    const t = setup({
      picks: ["pay", "Last 30 days", undefined],
      answers: [notDeclared("pay")],
      buttons: [CHOOSE_SERVICE],
    });
    await t.commands.excellence();
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });

  it("any other -32602: the message clamped, no Retry", async () => {
    const t = setup({ picks: ["pay", "Last 30 days"], answers: [rpc(-32602, LONG)] });
    await t.commands.excellence();
    expect(t.messages).toEqual([["error", `${"x".repeat(80)}…`, []]]);
  });

  it("anything else offers Retry with the same params", async () => {
    const t = setup({
      picks: ["Platform", "Last 7 days"],
      answers: [new Error("boom")],
      buttons: [RETRY],
    });
    await t.commands.excellence();
    expect(t.messages[0]).toEqual([
      "error",
      "Nimbus How are our services doing? failed: boom",
      [RETRY],
    ]);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([
      { team: "Platform", windowDays: 7 },
      { team: "Platform", windowDays: 7 },
    ]);
  });

  it("a failed catalog still offers all declared services", async () => {
    const t = setup({
      catalog: { ok: false, reason: "not connected to the Gateway" },
      picks: ["$(list-flat) All declared services", "Last 30 days"],
    });
    await t.commands.excellence();
    expect(t.gatedCalls[0]?.params).toEqual({});
  });

  it("open rejects: one error, no Retry", async () => {
    const t = setup({ picks: ["pay", "Last 30 days"], openFails: new Error("nope") });
    await t.commands.excellence();
    expect(t.messages).toHaveLength(1);
    expect(t.messages[0]?.[1]).toContain("arrived but could not be shown");
    expect(t.messages[0]?.[2]).toEqual([]);
    expect(t.gatedCalls).toHaveLength(1);
  });
});
