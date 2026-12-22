// Parsing the day-brief slash commands.

import { describe, expect, it } from "vitest";
import { excellenceMeta, excellenceWindowItems } from "../../src/briefs/excellence-input.js";
import { oncallMeta } from "../../src/briefs/oncall-input.js";
import { standupMeta, standupWindowItems } from "../../src/briefs/self-window.js";
import {
  EXCELLENCE_USAGE,
  ONCALL_USAGE,
  parseExcellence,
  parseOncall,
  parseStandup,
  STANDUP_USAGE,
} from "../../src/chat-participant/day-briefs.js";

function ok<T>(r: { ok: true; params: T } | { ok: false; usage: string }): T {
  if (!r.ok) throw new Error(`expected ok, got usage: ${r.usage}`);
  return r.params;
}

describe("parseOncall", () => {
  it("an empty ask is about you", () => {
    const r = parseOncall("  ");
    expect(r).toEqual({ ok: true, params: {}, meta: oncallMeta({ kind: "me" }) });
  });

  it("a bare word and the service keyword name a service", () => {
    expect(ok(parseOncall("pay"))).toEqual({ service: "pay" });
    expect(ok(parseOncall("service pay"))).toEqual({ service: "pay" });
    const r = parseOncall("service pay");
    expect(r.ok && r.meta).toEqual(oncallMeta({ kind: "service", service: "pay" }));
  });

  it("the incident keyword takes the index item id", () => {
    const r = parseOncall("incident pagerduty:Q1");
    expect(r).toEqual({
      ok: true,
      params: { incidentId: "pagerduty:Q1" },
      meta: oncallMeta({ kind: "incident", incidentId: "pagerduty:Q1" }),
    });
    expect(ok(parseOncall(`incident ${"x".repeat(256)}`))).toEqual({ incidentId: "x".repeat(256) });
  });

  it.each([
    "incident",
    "service",
    "incident a b",
    "service a b",
    "a b",
    "a".repeat(65),
    `incident ${"x".repeat(257)}`,
    "incident pagerduty:Q1\nmore",
    "pay\u0007",
    "pay\u200b",
  ])("%j is usage, echoing nothing", (arg) => {
    const r = parseOncall(arg);
    expect(r).toEqual({ ok: false, usage: ONCALL_USAGE });
  });
});

describe("parseStandup", () => {
  const items = standupWindowItems();
  const item = (ms: number | undefined) => items.find((i) => i.params.sinceMs === ms);

  it("an empty ask and 24h are the Gateway's default", () => {
    for (const a of ["", "24h", "24H"]) {
      const r = parseStandup(a);
      expect(r).toEqual({
        ok: true,
        params: {},
        meta: standupMeta(item(undefined) ?? items[1] ?? ({} as never)),
      });
    }
  });

  it("3d and 7d are the palette's windows", () => {
    expect(ok(parseStandup("3d"))).toEqual({ sinceMs: 259_200_000 });
    expect(ok(parseStandup("3D"))).toEqual({ sinceMs: 259_200_000 });
    expect(ok(parseStandup("7d"))).toEqual({ sinceMs: 604_800_000 });
    const r = parseStandup("7d");
    expect(r.ok && r.meta.inputs).toEqual(["window: last 7 days"]);
  });

  it.each(["2d", "7d 3d", "yesterday", "7d\n"])("%j is usage", (arg) => {
    expect(parseStandup(arg)).toEqual({ ok: false, usage: STANDUP_USAGE });
  });
});

describe("parseExcellence", () => {
  const win = (d: number | undefined) => {
    const w = excellenceWindowItems().find((i) => i.windowDays === d);
    if (w === undefined) throw new Error("no window");
    return w;
  };

  it("an empty ask is every declared service over the default window", () => {
    expect(parseExcellence("")).toEqual({
      ok: true,
      params: {},
      meta: excellenceMeta({ kind: "all" }, win(undefined)),
    });
  });

  it("a window alone is all services over it", () => {
    expect(ok(parseExcellence("30d"))).toEqual({});
    expect(ok(parseExcellence("7d"))).toEqual({ windowDays: 7 });
    const r = parseExcellence("90D");
    expect(r).toEqual({
      ok: true,
      params: { windowDays: 90 },
      meta: excellenceMeta({ kind: "all" }, win(90)),
    });
  });

  it("a service, with or without a window", () => {
    expect(ok(parseExcellence("service pay"))).toEqual({ service: "pay" });
    const r = parseExcellence("service pay 90d");
    expect(r).toEqual({
      ok: true,
      params: { service: "pay", windowDays: 90 },
      meta: excellenceMeta({ kind: "service", service: "pay" }, win(90)),
    });
  });

  it("a team of several words, with or without a window", () => {
    expect(ok(parseExcellence("team Platform Core 30d"))).toEqual({ team: "Platform Core" });
    expect(ok(parseExcellence("team   Platform   Core"))).toEqual({ team: "Platform Core" });
    expect(ok(parseExcellence("team Core 7d"))).toEqual({ team: "Core", windowDays: 7 });
  });

  it("a window token that is the only value is the value", () => {
    expect(ok(parseExcellence("team 30d"))).toEqual({ team: "30d" });
    expect(ok(parseExcellence("service 7d"))).toEqual({ service: "7d" });
  });

  it.each([
    "pay",
    "service",
    "team",
    "service a b",
    `service ${"a".repeat(65)}`,
    `team ${"a".repeat(257)}`,
    "team a@b.co",
    "team Platform\nCore",
    "service pay\u0000",
    "7d 30d",
  ])("%j is usage, echoing nothing", (arg) => {
    expect(parseExcellence(arg)).toEqual({ ok: false, usage: EXCELLENCE_USAGE });
  });

  it("a 256-character team is accepted", () => {
    expect(ok(parseExcellence(`team ${"a".repeat(256)}`))).toEqual({ team: "a".repeat(256) });
  });
});
