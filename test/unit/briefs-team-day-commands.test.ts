import {
  AgentTimeoutError,
  type ExcellenceBrief,
  type NegotiateBrief,
  type ServiceView,
  type StandupBrief,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { excellenceMeta, type ScopeList } from "../../src/briefs/excellence-input.js";
import { renderExcellence } from "../../src/briefs/render-excellence.js";
import { OTHER_SUBJECT, renderNegotiate } from "../../src/briefs/render-negotiate.js";
import { renderStandup } from "../../src/briefs/render-standup.js";
import { negotiateMeta, standupMeta, standupWindowItems } from "../../src/briefs/self-window.js";
import {
  CHOOSE_SERVICE,
  createTeamDayCommands,
  EXCELLENCE_METHOD,
  NEGOTIATE_METHOD,
  STANDUP_IDENTITY_UNRESOLVED,
  STANDUP_METHOD,
  type TeamDayDeps,
  teamDayTitle,
} from "../../src/briefs/team-day-commands.js";
import type { CommandUi } from "../../src/command-ui.js";
import { EgressCancelled, GatewayNotConnected } from "../../src/egress/gated-client.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../src/rpc-errors.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";
const FLAG_GAP = { category: "x", detail: "Pass --person to choose", remediation: "or --team" };

const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

const STANDUP = {
  kind: "standup",
  gaps: [FLAG_GAP],
  query: { sinceMs: NOW - 86_400_000, nowMs: NOW },
  identity: { personId: "p_me", displayName: "Dana", source: "git", personRowExists: true },
} as unknown as StandupBrief;

const NEGOTIATE = {
  kind: "negotiate",
  gaps: [FLAG_GAP],
  query: { sinceMs: 90 * 86_400_000, nowMs: NOW },
  subject: { personId: "p_me", displayName: "Dana", source: "git", isOther: false },
} as unknown as NegotiateBrief;

const OTHER = {
  ...NEGOTIATE,
  subject: { personId: "p_zed", displayName: "Zed Secretname", source: "explicit", isOther: true },
} as unknown as NegotiateBrief;

const EXCELLENCE = {
  kind: "excellence",
  gaps: [FLAG_GAP],
  query: { service: "pay", team: null, windowDays: 30 },
  services: [],
  change: { ok: true, value: { rows: [], top: [] } },
  dora: { ok: true, value: [] },
  flags: { ok: true, value: { kind: "unbound" } },
  incidents: { ok: true, value: [] },
} as unknown as ExcellenceBrief;

const svc = (id: string): ServiceView =>
  ({ id, declared: true, owners: [{ value: "Platform", source: "catalog" }] }) as ServiceView;
const CATALOG: ScopeList = { ok: true, repo: [svc("pay")], all: [svc("pay"), svc("ledger")] };

type Answer = unknown;

function setup(
  o: {
    answers?: Answer[];
    connected?: boolean;
    latch?: UnsupportedLatch;
    picks?: Array<string | undefined>;
    buttons?: Array<string | undefined>;
    openFails?: Error;
    catalog?: ScopeList;
    withSelf?: boolean;
  } = {},
) {
  const answers = [...(o.answers ?? [])];
  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const gatedCalls: Array<{ kind: string; params: unknown; meta: unknown; title: string }> = [];
  const pickCalls: Array<{ labels: string[]; ph: string }> = [];
  const messages: Array<[string, string, string[]]> = [];
  const logs: Array<[string, string]> = [];
  const opened: Array<[string, string]> = [];
  const selves: Array<{ personId: string | null; displayName: string | null }> = [];
  const events: string[] = [];
  let servicesCalls = 0;

  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      events.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const log = (level: string) => (m: string) => {
    logs.push([level, m]);
  };
  const gated =
    (kind: string, fallback: unknown) =>
    async (params: unknown, meta: unknown, title: string): Promise<never> => {
      gatedCalls.push({ kind, params, meta, title });
      events.push("gated");
      const next = answers.length > 0 ? answers.shift() : fallback;
      if (next instanceof Error) throw next;
      return next as never;
    };

  const deps: TeamDayDeps = {
    gated: {
      standup: gated("standup", STANDUP),
      negotiate: gated("negotiate", NEGOTIATE),
      excellence: gated("excellence", EXCELLENCE),
    },
    connected: () => o.connected !== false,
    latch: o.latch ?? createUnsupportedLatch(),
    services: async () => {
      servicesCalls++;
      events.push("services");
      return o.catalog ?? CATALOG;
    },
    pick: (async (items: readonly { label: string }[], opts: { placeHolder: string }) => {
      pickCalls.push({ labels: items.map((i) => i.label), ph: opts.placeHolder });
      events.push("pick");
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (_title, body) => body(),
    open: async (t, c) => {
      events.push("open");
      if (o.openFails !== undefined) throw o.openFails;
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: (u) => (u.startsWith("https://") ? u : undefined),
    log: { error: log("error"), warn: log("warn"), info: log("info"), debug: log("debug") },
  };
  if (o.withSelf !== false) {
    deps.onSelf = (self) => {
      selves.push(self);
      events.push("self");
    };
  }
  return {
    deps,
    commands: createTeamDayCommands(deps),
    gatedCalls,
    pickCalls,
    messages,
    logs,
    opened,
    selves,
    events,
    servicesCalls: () => servicesCalls,
  };
}

const LONG = "x".repeat(300);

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

describe("My contribution record", () => {
  it("offers the window items and sends params, meta and progress title", async () => {
    const t = setup({ picks: ["Last 6 months"] });
    await t.commands.negotiate();
    expect(t.pickCalls[0]?.labels).toEqual(["Last 90 days", "Last 6 months", "Last 12 months"]);
    expect(t.gatedCalls).toHaveLength(1);
    const call = t.gatedCalls[0];
    expect(call?.kind).toBe("negotiate");
    expect(call?.params).toEqual({ sinceMs: 15_552_000_000 });
    expect(call?.title).toBe("Nimbus: gathering your contribution record…");
    expect(call?.meta).toEqual(negotiateMeta({ label: "", params: {}, window: "last 6 months" }));
    const rendered = renderNegotiate(NEGOTIATE, NOW, t.deps.safeUrl);
    expect(t.opened).toEqual([["Nimbus — My contribution record.md", rendered?.markdown]]);
    expect(t.logs.some(([l, m]) => l === "info" && m.includes("Pass --person"))).toBe(true);
    expect(t.selves).toEqual([{ personId: "p_me", displayName: "Dana" }]);
  });

  it("ignores any argument a caller passes", async () => {
    const t = setup({ picks: ["Last 90 days"] });
    await (t.commands.negotiate as (a?: unknown) => Promise<void>)({ personId: "x" });
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{}]);
  });

  it("a record about someone else: warned, not opened, logged without a name", async () => {
    const t = setup({ picks: ["Last 90 days"], answers: [OTHER] });
    await t.commands.negotiate();
    expect(t.messages).toEqual([["warn", OTHER_SUBJECT, []]]);
    expect(t.opened).toHaveLength(0);
    expect(t.selves).toHaveLength(0);
    expect(t.logs.length).toBeGreaterThan(0);
    const all = t.logs.map(([, m]) => m).join("\n");
    expect(all).not.toContain("Zed");
    expect(all).not.toContain("p_zed");
  });

  it("an unresolved you: the dropped missing_user_identity gap is logged at info", async () => {
    const unresolved = {
      ...NEGOTIATE,
      gaps: [
        {
          category: "missing_user_identity",
          detail: "No user identity",
          remediation: "set [user] me_person_id",
        },
      ],
      subject: { personId: null, displayName: null, source: "unresolved", isOther: false },
    } as unknown as NegotiateBrief;
    const t = setup({ picks: ["Last 90 days"], answers: [unresolved] });
    await t.commands.negotiate();
    expect(t.opened).toHaveLength(1);
    expect(t.opened[0]?.[1]).not.toContain("No user identity");
    expect(
      t.logs.some(
        ([l, m]) =>
          l === "info" && m.includes("agents.negotiate") && m.includes("No user identity"),
      ),
    ).toBe(true);
    expect(t.selves).toEqual([{ personId: null, displayName: null }]);
  });

  it("Escape at the window sends nothing", async () => {
    const t = setup({ picks: [undefined] });
    await t.commands.negotiate();
    expect(t.gatedCalls).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
  });

  it("open rejects: one error, no Retry, onSelf not called", async () => {
    const t = setup({ picks: ["Last 90 days"], openFails: new Error("nope") });
    await t.commands.negotiate();
    expect(t.messages).toHaveLength(1);
    expect(t.messages[0]?.[1]).toContain("arrived but could not be shown");
    expect(t.messages[0]?.[2]).toEqual([]);
    expect(t.selves).toHaveLength(0);
    expect(t.gatedCalls).toHaveLength(1);
  });

  it("a timeout names the brief, and Retry re-sends", async () => {
    const t = setup({
      picks: ["Last 90 days"],
      answers: [new AgentTimeoutError("negotiate" as never, "", 120_000)],
      buttons: [RETRY],
    });
    await t.commands.negotiate();
    expect(t.messages[0]?.[1]).toBe("My contribution record did not answer within 2 minutes.");
    expect(t.gatedCalls).toHaveLength(2);
  });

  it("an identity token on negotiate is just a failure", async () => {
    const t = setup({
      picks: ["Last 90 days"],
      answers: [rpc(-32000, "ERR_STANDUP_IDENTITY_UNRESOLVED: x")],
    });
    await t.commands.negotiate();
    expect(t.messages[0]?.[1]).toContain("Nimbus My contribution record failed:");
  });
});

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
