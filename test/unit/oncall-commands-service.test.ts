// On call for a service: the argument and the read.

import type { OncallNowResult, ServiceView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { serviceArg } from "../../src/oncall/commands.js";
import {
  ONCALL_NOW_METHOD,
  ONCALL_NOW_UNSUPPORTED,
  type OncallRead,
} from "../../src/oncall/now-cache.js";
import { setup } from "./helpers/oncall-commands-harness.js";

const nowResult = (status = "ok"): OncallNowResult => ({
  status,
  asOfMs: 0,
  query: "pay",
  resolvedVia: "binding",
  youAreOnCall: false,
  sources: [],
  shifts: [],
  next: [],
  known: status === "no_match" ? ["Primary"] : [],
  gaps: [],
});
const okRead = (status = "ok"): OncallRead => ({ kind: "ok", result: nowResult(status), at: 0 });
const view = (id: string) => ({ id }) as unknown as ServiceView;
const TYPE = "Type a name…";

describe("serviceArg", () => {
  it("accepts a one-line service of 1–128 characters, trimmed", () => {
    expect(serviceArg({ service: " pay " })).toBe("pay");
    for (const bad of [
      { service: "" },
      { service: "  " },
      { service: 5 },
      { service: "x".repeat(129) },
      { service: "a\nb" },
      "pay",
      undefined,
      null,
    ]) {
      expect(serviceArg(bad)).toBeUndefined();
    }
  });
});

describe("showNowFor", () => {
  it("with a service argument opens directly", async () => {
    const t = setup({ forReads: [okRead()] });
    await t.cmds.showNowFor({ service: " pay " });
    expect(t.forCalls).toEqual([["pay", undefined]]);
    expect(t.pickItems).toEqual([]);
    expect(t.opened[0]?.[0]).toBe("On call — pay.md");
    expect(t.opened[0]?.[1]).toContain("Who is on call for `pay`");
  });

  it("a bad argument falls back to the pick", async () => {
    for (const bad of [
      { service: "" },
      { service: 5 },
      { service: "x".repeat(129) },
      { service: "a\nb" },
      "pay",
    ]) {
      const t = setup({ catalog: { repo: [], all: [view("a")] }, picks: ["ESC"] });
      await t.cmds.showNowFor(bad);
      expect(t.pickItems).toHaveLength(1);
      expect(t.forCalls).toEqual([]);
    }
  });

  it("tells a latched or disconnected Gateway before it asks", async () => {
    const latched = setup({ catalog: { repo: [], all: [view("a")] } });
    latched.deps.latch.set(ONCALL_NOW_METHOD, ONCALL_NOW_UNSUPPORTED);
    await latched.cmds.showNowFor();
    expect(latched.pickItems).toEqual([]);
    expect(latched.messages).toEqual([["warn", ONCALL_NOW_UNSUPPORTED, []]]);
    const off = setup({ connected: false, catalog: { repo: [], all: [view("a")] } });
    await off.cmds.showNowFor();
    expect(off.pickItems).toEqual([]);
    expect(off.messages).toEqual([["info", "Nimbus: not connected to the Gateway.", []]]);
  });

  it("picks repo services first, then the rest, then Type a name…", async () => {
    const t = setup({
      catalog: { repo: [view("pay")], all: [view("ledger"), view("pay"), view("$(alert)")] },
      picks: ["ledger"],
      forReads: [okRead()],
    });
    await t.cmds.showNowFor();
    expect(t.pickItems[0]).toEqual(["pay", "ledger", "\\$(alert)", TYPE]);
    expect(t.forCalls).toEqual([["ledger", undefined]]);
  });

  it("Type a name… reads the trimmed input, validated", async () => {
    const t = setup({
      catalog: { repo: [], all: [view("ledger")] },
      picks: [TYPE],
      inputs: [" Payroll "],
      forReads: [okRead()],
    });
    await t.cmds.showNowFor();
    expect(t.pickItems[0]).toEqual(["ledger", TYPE]);
    const v = t.inputOpts[0]?.validateInput;
    expect(v?.("")).toBeDefined();
    expect(v?.("   ")).toBeDefined();
    expect(v?.("x".repeat(129))).toBeDefined();
    expect(v?.("ok")).toBeUndefined();
    expect(t.forCalls).toEqual([["Payroll", undefined]]);
  });

  it("no catalog: the name is asked for without a list to filter away", async () => {
    for (const catalog of [undefined, { repo: [], all: [] }]) {
      const t = setup({
        ...(catalog === undefined ? {} : { catalog }),
        inputs: [" Payroll "],
        forReads: [okRead()],
      });
      await t.cmds.showNowFor();
      expect(t.pickItems).toEqual([]);
      expect(t.forCalls).toEqual([["Payroll", undefined]]);
    }
  });

  it("no catalog: escaping the name box reads nothing", async () => {
    const t = setup({});
    await t.cmds.showNowFor();
    expect(t.pickItems).toEqual([]);
    expect(t.forCalls).toEqual([]);
  });

  it("no_match opens the tab and offers Choose Another…", async () => {
    const t = setup({
      catalog: { repo: [], all: [view("ledger")] },
      forReads: [okRead("no_match"), okRead()],
      buttons: ["Choose Another…"],
      picks: ["ledger"],
    });
    await t.cmds.showNowFor({ service: "pay" });
    expect(t.opened.map((o) => o[0])).toEqual(["On call — pay.md", "On call — ledger.md"]);
    expect(t.messages[0]).toEqual([
      "info",
      "Nimbus: no rotation matched to pay.",
      ["Choose Another…"],
    ]);
  });

  it("disconnected and unsupported reads say which", async () => {
    const d = setup({ forReads: [{ kind: "disconnected" }] });
    await d.cmds.showNowFor({ service: "pay" });
    expect(d.messages).toEqual([["info", "Nimbus: not connected to the Gateway.", []]]);
    const u = setup({ forReads: [{ kind: "unsupported", message: "old Gateway" }] });
    await u.cmds.showNowFor({ service: "pay" });
    expect(u.messages).toEqual([["warn", "old Gateway", []]]);
  });

  it("-32602: logged, a plain sentence shown, never the Gateway's text", async () => {
    const t = setup({ forReads: [{ kind: "failed", message: "SECRET-GW-TEXT", code: -32602 }] });
    await t.cmds.showNowFor({ service: "pay" });
    expect(t.logs.some((l) => l.includes("oncall.now rejected"))).toBe(true);
    expect(t.messages).toEqual([
      ["error", "Nimbus: the Gateway did not accept that service name.", []],
    ]);
    expect(JSON.stringify(t.messages)).not.toContain("SECRET-GW-TEXT");
  });

  it("a transport failure offers Retry, which skips the backoff", async () => {
    const t = setup({
      forReads: [{ kind: "failed", message: "socket closed", code: undefined }, okRead()],
      buttons: ["Retry"],
    });
    await t.cmds.showNowFor({ service: "pay" });
    expect(t.messages[0]?.[0]).toBe("warn");
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
    expect(t.forCalls).toEqual([
      ["pay", undefined],
      ["pay", { ignoreBackoff: true }],
    ]);
    expect(t.opened).toHaveLength(1);
  });
});
