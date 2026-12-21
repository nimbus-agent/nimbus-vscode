import { AgentTimeoutError, type IncidentSummary, type OncallBrief } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import {
  CHOOSE,
  ONCALL_AGENT_UNSUPPORTED,
  ONCALL_LATCH_METHOD,
  ONCALL_PROGRESS,
  type OncallBriefDeps,
  runOncallBrief,
} from "../../src/briefs/oncall-command.js";
import { renderOncall } from "../../src/briefs/render-oncall.js";
import type { CommandUi } from "../../src/command-ui.js";
import { EgressCancelled, GatewayNotConnected } from "../../src/egress/gated-client.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../src/rpc-errors.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const ME_LABEL = "$(account) Incidents assigned to me";
const SERVICE_LABEL = "$(server) A service…";
const CLI_FLAG = "--incident";

const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

function sum(over: Partial<IncidentSummary>): IncidentSummary {
  return {
    id: "inc_0123456789abcdef",
    triggerItemId: "pagerduty:Q1",
    triggerService: "pagerduty",
    service: "pay",
    title: "Checkout is down",
    severity: "high",
    status: "open",
    openedAtMs: NOW - 3_600_000,
    version: 1,
    assembledAtMs: NOW - 120_000,
    checkedAtMs: NOW - 60_000,
    ...over,
  } as IncidentSummary;
}

const PD = sum({});
const PD2 = sum({ id: "inc_aaaaaaaaaaaaaaaa", triggerItemId: "pagerduty:Q2", title: "Queue lag" });
const JIRA = sum({ id: "inc_bbbbbbbbbbbbbbbb", triggerService: "jira", triggerItemId: "jira:1" });

const BRIEF = {
  agentVersion: 1,
  generatedAt: NOW,
  latencyMs: 5,
  gaps: [],
  kind: "oncall",
  query: { sinceMs: NOW - 24 * 3600_000, nowMs: NOW },
  selection: "explicit",
  incident: null,
  otherActiveIncidents: [],
  syncFreshness: { lastSyncMs: NOW - 60_000, ageMs: 60_000, reason: null },
  onCallNow: null,
  binding: { nimbusServiceId: null, pagerdutyServiceId: null },
  deployment: null,
  change: null,
  ciRun: null,
  messages: [],
  priorIncidents: [],
  counts: { messages: 0, priorIncidents: 0 },
  truncatedCount: 0,
} as unknown as OncallBrief;

type Answer = OncallBrief | Error;

function setup(
  o: {
    answers?: Answer[];
    connected?: boolean;
    latch?: UnsupportedLatch;
    picks?: Array<string | undefined>; // labels; undefined = escape
    inputs?: Array<string | undefined>;
    buttons?: Array<string | undefined>;
    rows?: Map<string, IncidentSummary>;
    records?: IncidentSummary[];
    listFails?: string;
    firstService?: string;
    openFails?: Error;
  } = {},
) {
  const answers = [...(o.answers ?? [BRIEF])];
  const picks = [...(o.picks ?? [])];
  const inputs = [...(o.inputs ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const gatedCalls: Array<{ params: unknown; meta: unknown; title: string }> = [];
  const pickCalls: Array<{ labels: string[]; ph: string }> = [];
  const inputCalls: Array<{
    prompt: string;
    value: string;
    validateInput(v: string): string | undefined;
  }> = [];
  const messages: Array<[string, string, string[]]> = [];
  const logs: string[] = [];
  const opened: Array<[string, string]> = [];
  const events: string[] = [];
  let listCalls = 0;

  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      events.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const log = (m: string) => {
    logs.push(m);
  };

  const deps: OncallBriefDeps = {
    gated: async (params, meta, title) => {
      gatedCalls.push({ params, meta, title });
      events.push("gated");
      const next = answers.length > 0 ? answers.shift() : BRIEF;
      if (next instanceof Error) throw next;
      return next as OncallBrief;
    },
    connected: () => o.connected !== false,
    listOpen: async () => {
      listCalls++;
      events.push("list");
      return o.listFails !== undefined
        ? { ok: false, reason: o.listFails }
        : { ok: true, records: o.records ?? [PD, PD2, JIRA] };
    },
    resolveRow: (arg) => {
      if (typeof arg !== "object" || arg === null) return undefined;
      const id: unknown = (arg as { id?: unknown }).id;
      return typeof id === "string" ? o.rows?.get(id) : undefined;
    },
    firstDeclaredService: () => o.firstService,
    latch: o.latch ?? createUnsupportedLatch(),
    pick: (async (items: readonly { label: string }[], opts: { placeHolder: string }) => {
      pickCalls.push({ labels: items.map((i) => i.label), ph: opts.placeHolder });
      events.push("pick");
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async (opts) => {
      inputCalls.push(opts);
      events.push("input");
      return inputs.shift();
    },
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
    log: { error: log, warn: log, info: log, debug: log },
  };
  return {
    deps,
    gatedCalls,
    pickCalls,
    inputCalls,
    messages,
    logs,
    opened,
    events,
    listCalls: () => listCalls,
  };
}

const shown = (t: ReturnType<typeof setup>): string =>
  t.messages.map(([, m, items]) => [m, ...items].join(" ")).join("\n");

describe("before anything is asked", () => {
  it("a latched agents.oncall is said before the list, the pick or the gate", async () => {
    const latch = createUnsupportedLatch();
    latch.set(ONCALL_LATCH_METHOD, ONCALL_AGENT_UNSUPPORTED);
    const t = setup({ latch, picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(ONCALL_LATCH_METHOD).toBe("agents.oncall");
    expect(t.messages.map(([, m]) => m)).toEqual([
      "This Gateway has no on-call agent — update the Nimbus Gateway (7.22 or later).",
    ]);
    expect(t.listCalls()).toBe(0);
    expect(t.pickCalls).toHaveLength(0);
    expect(t.gatedCalls).toHaveLength(0);
  });

  it("disconnected: says so, and lists, picks and sends nothing", async () => {
    const t = setup({ connected: false, picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.messages.map(([, m]) => m)).toEqual([NOT_CONNECTED]);
    expect(t.listCalls()).toBe(0);
    expect(t.pickCalls).toHaveLength(0);
    expect(t.gatedCalls).toHaveLength(0);
  });
});

describe("choosing what to brief", () => {
  it("a row on a PagerDuty record sends its trigger item, with no pick", async () => {
    const t = setup({ rows: new Map([["row1", PD]]) });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.pickCalls).toHaveLength(0);
    expect(t.listCalls()).toBe(0);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.gatedCalls[0]?.params).toEqual({ incidentId: "pagerduty:Q1" });
    expect(t.gatedCalls[0]?.title).toBe(ONCALL_PROGRESS);
    expect(ONCALL_PROGRESS).toBe("Nimbus: building the on-call brief…");
  });

  it("a non-PagerDuty or unknown row falls back to the pick", async () => {
    for (const arg of [{ id: "jira" }, { id: "nope" }, undefined, "x"]) {
      const t = setup({ rows: new Map([["jira", JIRA]]), picks: [ME_LABEL] });
      await runOncallBrief(t.deps, arg);
      expect(t.pickCalls).toHaveLength(1);
      expect(t.gatedCalls.map((c) => c.params)).toEqual([{}]);
    }
  });

  it("the pick lists PagerDuty records; choosing one sends its trigger item", async () => {
    const t = setup({ picks: ["Queue lag"] });
    await runOncallBrief(t.deps);
    expect(t.pickCalls[0]?.labels).toContain("Checkout is down");
    expect(t.pickCalls[0]?.labels).toContain(SERVICE_LABEL);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{ incidentId: "pagerduty:Q2" }]);
  });

  it("a failed list still offers me and a service", async () => {
    const t = setup({ listFails: "boom", picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.pickCalls[0]?.labels[0]).toBe(ME_LABEL);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{}]);
  });

  it("Escape at the pick sends nothing", async () => {
    const t = setup({ picks: [undefined] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(0);
    expect(t.messages).toHaveLength(0);
  });

  it("A service… is prefilled with the first declared service and validated", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: ["  pay  "], firstService: "pay" });
    await runOncallBrief(t.deps);
    expect(t.inputCalls[0]?.value).toBe("pay");
    expect(t.inputCalls[0]?.validateInput("")).toBe("Enter a service id.");
    expect(t.inputCalls[0]?.validateInput("x".repeat(65))).toBe("At most 64 characters.");
    expect(t.inputCalls[0]?.validateInput("pay")).toBeUndefined();
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{ service: "pay" }]);
  });

  it("A service… with no declared service is prefilled empty", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: ["auth"] });
    await runOncallBrief(t.deps);
    expect(t.inputCalls[0]?.value).toBe("");
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{ service: "auth" }]);
  });

  it("Escape at the service box sends nothing", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: [undefined] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(0);
  });

  it("an invalid service that slips past the box sends nothing", async () => {
    const t = setup({ picks: [SERVICE_LABEL], inputs: ["a\nb"] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(0);
  });

  it("the gate's meta names what is sent", async () => {
    const t = setup({ picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls[0]?.meta).toMatchObject({
      action: "On-call brief",
      inputs: ["the incidents assigned to you"],
    });
  });
});

describe("the tab", () => {
  it("opens On-call brief.md with the rendered brief", async () => {
    const t = setup({ picks: [ME_LABEL] });
    await runOncallBrief(t.deps);
    expect(t.opened).toEqual([["On-call brief.md", renderOncall(BRIEF, NOW, t.deps.safeUrl)]]);
    expect(t.messages).toHaveLength(0);
  });

  it("a failing open is not a Gateway failure: no second send, no Retry", async () => {
    const t = setup({ picks: [ME_LABEL], openFails: new Error("tab\nbroke"), buttons: ["Retry"] });
    await runOncallBrief(t.deps);
    expect(t.gatedCalls).toHaveLength(1);
    for (const [, , items] of t.messages) expect(items).not.toContain("Retry");
    expect(t.messages.every(([, m]) => !m.includes("\n"))).toBe(true);
    expect(t.messages).toEqual([
      ["error", "The on-call brief arrived but could not be shown: tab broke", []],
    ]);
  });
});

describe("errors", () => {
  it("a cancel at the preview shows nothing", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new EgressCancelled()] });
    await runOncallBrief(t.deps);
    expect(t.messages).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
  });

  it("GatewayNotConnected says not connected, no buttons", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new GatewayNotConnected()] });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([[expect.any(String), NOT_CONNECTED, []]]);
  });

  it("no active incident after {}: information, with Choose an Incident…", async () => {
    const t = setup({
      picks: [ME_LABEL],
      answers: [rpc(-32000, `ERR_ONCALL_NO_ACTIVE_INCIDENT: none; pass ${CLI_FLAG} <id>`)],
    });
    await runOncallBrief(t.deps);
    expect(CHOOSE).toBe("Choose an Incident…");
    expect(t.messages).toEqual([
      [
        "info",
        "No active incident is assigned to you in the Nimbus index. The index counts an incident active until it has synced it resolved.",
        [CHOOSE],
      ],
    ]);
    expect(shown(t)).not.toContain(CLI_FLAG);
    expect(t.logs.join("\n")).toContain(CLI_FLAG);
  });

  it("no active incident after a service: information naming it", async () => {
    const t = setup({
      picks: [SERVICE_LABEL],
      inputs: ["pay"],
      answers: [rpc(-32000, `ERR_ONCALL_NO_ACTIVE_INCIDENT: use ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([
      ["info", "No active incident on pay in the Nimbus index.", [CHOOSE]],
    ]);
    expect(shown(t)).not.toContain(CLI_FLAG);
  });

  it("identity unresolved: a warning naming me_person_id, with Choose an Incident…", async () => {
    const t = setup({
      picks: [ME_LABEL],
      answers: [rpc(-32000, `ERR_ONCALL_IDENTITY_UNRESOLVED: pass ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps);
    expect(t.messages).toHaveLength(1);
    const [kind, m, items] = t.messages[0] ?? ["", "", []];
    expect(kind).toBe("warn");
    expect(m).toContain("Nimbus could not tell which indexed person you are");
    expect(m).toContain("me_person_id");
    expect(m).not.toContain("mePersonId");
    expect(m).toContain("under [user] in nimbus.toml");
    expect(m).toContain("nimbus people list");
    expect(items).toEqual([CHOOSE]);
    expect(shown(t)).not.toContain(CLI_FLAG);
    expect(t.logs.join("\n")).toContain(CLI_FLAG);
  });

  it("incident not found: information, with Choose an Incident…", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      answers: [rpc(-32000, `ERR_ONCALL_INCIDENT_NOT_FOUND: try ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.messages).toEqual([
      ["info", "That incident is no longer in the Nimbus index.", [CHOOSE]],
    ]);
    expect(shown(t)).not.toContain(CLI_FLAG);
  });

  it("-32602: the Gateway's message on one line, no Retry", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [rpc(-32602, "bad\nparams")] });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([[expect.any(String), "bad params", []]]);
  });

  it("-32602: a long message is clamped", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [rpc(-32602, "x".repeat(5000))] });
    await runOncallBrief(t.deps);
    expect(t.messages[0]?.[1]).toBe(`${"x".repeat(80)}…`);
  });

  it("a generic failure's message is clamped to 80", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new Error("y".repeat(5000))] });
    await runOncallBrief(t.deps);
    expect(t.messages[0]?.[1]).toBe(`Nimbus On-call brief failed: ${"y".repeat(80)}…`);
  });

  it("no active incident after an incidentId reads as not found", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      answers: [rpc(-32000, `ERR_ONCALL_NO_ACTIVE_INCIDENT: use ${CLI_FLAG}`)],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.messages).toEqual([
      ["info", "That incident is no longer in the Nimbus index.", [CHOOSE]],
    ]);
  });

  it("an ERR_ONCALL_* token under another code is still a refusal, its text never shown", async () => {
    for (const code of [-32603, -32602, 1]) {
      const t = setup({
        picks: [ME_LABEL],
        answers: [rpc(code, `ERR_ONCALL_IDENTITY_UNRESOLVED: pass ${CLI_FLAG}`)],
      });
      await runOncallBrief(t.deps);
      expect(t.messages[0]?.[0]).toBe("warn");
      expect(t.messages[0]?.[2]).toEqual([CHOOSE]);
      expect(shown(t)).not.toContain(CLI_FLAG);
    }
  });

  it("-32601: latched and said; the next run stops before the pick", async () => {
    const latch = createUnsupportedLatch();
    const t = setup({ latch, picks: [ME_LABEL], answers: [rpc(-32601, "Method not found")] });
    await runOncallBrief(t.deps);
    expect(t.messages.map(([, m, items]) => [m, items])).toEqual([[ONCALL_AGENT_UNSUPPORTED, []]]);
    expect(latch.get(ONCALL_LATCH_METHOD)).toBe(ONCALL_AGENT_UNSUPPORTED);
    const again = setup({ latch, picks: [ME_LABEL] });
    await runOncallBrief(again.deps);
    expect(again.pickCalls).toHaveLength(0);
  });

  it("a timeout offers Retry, which re-sends the same params through the gate", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      answers: [new AgentTimeoutError("oncall" as never, "", 120_000), BRIEF],
      buttons: ["Retry"],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.messages).toEqual([
      [expect.any(String), "The on-call brief did not answer within 2 minutes.", ["Retry"]],
    ]);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([
      { incidentId: "pagerduty:Q1" },
      { incidentId: "pagerduty:Q1" },
    ]);
    expect(t.opened).toHaveLength(1);
  });

  it("anything else: Nimbus On-call brief failed, with Retry; dismissing stops", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [new Error("kaput\nsoon")] });
    await runOncallBrief(t.deps);
    expect(t.messages).toEqual([
      [expect.any(String), "Nimbus On-call brief failed: kaput soon", ["Retry"]],
    ]);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });

  it("an unknown -32000 token is an ordinary failure with Retry", async () => {
    const t = setup({ picks: [ME_LABEL], answers: [rpc(-32000, "ERR_SOMETHING_ELSE: hm")] });
    await runOncallBrief(t.deps);
    expect(t.messages[0]?.[1]).toBe("Nimbus On-call brief failed: ERR_SOMETHING_ELSE: hm");
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
  });

  it("Choose an Incident… reopens the pick, and the new choice goes through the gate", async () => {
    const t = setup({
      picks: [ME_LABEL, "Queue lag"],
      answers: [rpc(-32000, "ERR_ONCALL_NO_ACTIVE_INCIDENT: none"), BRIEF],
      buttons: [CHOOSE],
    });
    await runOncallBrief(t.deps);
    expect(t.pickCalls).toHaveLength(2);
    expect(t.gatedCalls.map((c) => c.params)).toEqual([{}, { incidentId: "pagerduty:Q2" }]);
    expect(t.opened).toHaveLength(1);
  });

  it("Choose an Incident… then Escape sends nothing more", async () => {
    const t = setup({
      rows: new Map([["row1", PD]]),
      picks: [undefined],
      answers: [rpc(-32000, "ERR_ONCALL_INCIDENT_NOT_FOUND: gone")],
      buttons: [CHOOSE],
    });
    await runOncallBrief(t.deps, { id: "row1" });
    expect(t.pickCalls).toHaveLength(1);
    expect(t.gatedCalls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });
});

describe("the shared refusal sentences", () => {
  it("maps the Gateway's on-call refusals, and nothing else", async () => {
    const { oncallRefusal, ONCALL_TIMEOUT_MESSAGE } = await import(
      "../../src/briefs/oncall-command.js"
    );
    const r = oncallRefusal("ERR_ONCALL_NO_ACTIVE_INCIDENT", { service: "pay" });
    expect(r?.kind).toBe("info");
    expect(r?.message).toContain("pay");
    expect(oncallRefusal("ERR_ONCALL_IDENTITY_UNRESOLVED", {})?.kind).toBe("warn");
    expect(oncallRefusal("ERR_OTHER", {})).toBeUndefined();
    expect(oncallRefusal(undefined, {})).toBeUndefined();
    expect(ONCALL_TIMEOUT_MESSAGE).toBe("The on-call brief did not answer within 2 minutes.");
  });

  it("exports the standup identity token and the undeclared phrase", async () => {
    const m = await import("../../src/briefs/team-day-commands.js");
    expect(m.STANDUP_IDENTITY_TOKEN).toBe("ERR_STANDUP_IDENTITY_UNRESOLVED");
    expect(m.NOT_DECLARED).toBe("is not a declared service");
  });
});
