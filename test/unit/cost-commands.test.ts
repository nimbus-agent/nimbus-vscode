import type { CostWhyReport, CostWhyResult, ServiceView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import type { CostGetOptions, CostRead } from "../../src/cost/cache.js";
import { COST_WHY_METHOD, type CostPeriod } from "../../src/cost/client.js";
import {
  type CostCommandDeps,
  costArg,
  createCostCommands,
  PERIODS,
  validateCostTarget,
} from "../../src/cost/commands.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { recordDialogs } from "./helpers/fake-dialogs.js";

const REPORT = {
  empty: false,
  target: { kind: "service", name: "payment-service" },
  range: { fromDay: "2026-12-07", toDay: "2026-12-20", label: "last 14 days" },
  previous: { fromDay: "2026-11-23", toDay: "2026-12-06", label: "the 14 days before" },
  byCurrency: {},
  services: [],
  provisionalFrom: null,
  coverage: {},
  unassigned: {},
  freshness: [],
  excludedSources: [],
  notes: [],
  context: [],
  attribution: [],
} satisfies CostWhyReport;

const EMPTY: CostWhyResult = {
  empty: true,
  range: REPORT.range,
  previous: REPORT.previous,
  context: [],
};

const svc = (id: string) => ({ id }) as ServiceView;

function setup(
  o: {
    picks?: string[];
    inputs?: Array<string | undefined>;
    buttons?: string[];
    reads?: CostRead[];
    connected?: boolean;
    catalog?: { repo: readonly ServiceView[]; all: readonly ServiceView[] };
  } = {},
) {
  const picks = [...(o.picks ?? [])];
  const inputs = [...(o.inputs ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const reads = [...(o.reads ?? [])];
  const readCalls: Array<[string, CostPeriod, CostGetOptions | undefined]> = [];
  const opened: Array<[string, string]> = [];
  const pickItems: string[][] = [];
  const messages: Array<[string, string, string[]]> = [];
  const progress: string[] = [];
  const logs: string[] = [];
  const msg = recordDialogs(messages, buttons);
  const latch = createUnsupportedLatch();
  const deps: CostCommandDeps = {
    pick: (async (items: readonly { label: string }[]) => {
      pickItems.push(items.map((i) => i.label));
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => inputs.shift(),
    withProgress: async (title, body) => {
      progress.push(title);
      return body();
    },
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: () => undefined,
    log: {
      error: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      info: (m) => logs.push(m),
      debug: (m) => logs.push(m),
    },
    read: async (target, period, opts) => {
      readCalls.push([target, period, opts]);
      return reads.shift() ?? { kind: "disconnected" };
    },
    services: async () => o.catalog,
    latch,
    client: () => (o.connected === false ? undefined : {}),
  };
  return {
    cmds: createCostCommands(deps),
    readCalls,
    opened,
    pickItems,
    messages,
    progress,
    logs,
    latch,
  };
}

const ok = (result: CostWhyResult): CostRead => ({ kind: "ok", result, at: 0 });

describe("costArg", () => {
  it("accepts a plain { service } of 1–64 characters, trimmed", () => {
    expect(costArg({ service: "a" })).toBe("a");
    expect(costArg({ service: "  pay  " })).toBe("pay");
    expect(costArg({ service: "x".repeat(64) })).toBe("x".repeat(64));
  });
  it("refuses anything else", () => {
    for (const bad of [
      { service: "" },
      { service: "   " },
      { service: "x".repeat(65) },
      { service: "a\u0007" },
      { service: "a\u200b" },
      { service: 7 },
      "a",
      null,
      undefined,
      Object.create({ service: "a" }),
    ]) {
      expect(costArg(bad)).toBeUndefined();
    }
  });
  it("validateCostTarget explains a refusal", () => {
    expect(validateCostTarget("pay")).toBeUndefined();
    expect(validateCostTarget("")).toBeTypeOf("string");
    expect(validateCostTarget("x".repeat(65))).toBeTypeOf("string");
  });
});

describe("showCostFor", () => {
  it("from a panel row: no pick, a cached 14-day read, a tab", async () => {
    const s = setup({ reads: [ok(REPORT)] });
    await s.cmds.showCostFor({ service: "payment-service" });
    expect(s.pickItems).toEqual([]);
    expect(s.readCalls).toEqual([["payment-service", "14d", undefined]]);
    expect(s.progress).toEqual(["Reading the cost from the index…"]);
    expect(s.opened[0]?.[0]).toBe("Cost — payment-service.md");
    expect(s.opened[0]?.[1]).toContain("Built from the local index");
  });

  it("latched: says so before any pick", async () => {
    const s = setup();
    s.latch.set(COST_WHY_METHOD, "no cost here");
    await s.cmds.showCostFor();
    expect(s.pickItems).toEqual([]);
    expect(s.messages).toEqual([["warn", "no cost here", []]]);
  });

  it("not connected: says so before any pick", async () => {
    const s = setup({ connected: false });
    await s.cmds.showCostFor();
    expect(s.pickItems).toEqual([]);
    expect(s.messages[0]?.[1]).toContain("not connected");
  });

  it("an invalid argument falls back to the pick", async () => {
    const s = setup({ catalog: { repo: [svc("pay")], all: [] } });
    await s.cmds.showCostFor({ service: "" });
    expect(s.pickItems).toHaveLength(1);
  });

  it("with no service to list, the name is asked for without a list to filter away", async () => {
    // A list whose only row is "Type a name…" invites typing the name into the
    // filter, which hides that row and leaves nothing to choose.
    const s = setup({
      catalog: { repo: [], all: [] },
      picks: ["Last 14 days"],
      inputs: ["  checkout  "],
      reads: [ok(REPORT)],
    });
    await s.cmds.showCostFor();
    expect(s.pickItems).toEqual([PERIODS.map((p) => p.label)]);
    expect(s.readCalls[0]?.[0]).toBe("checkout");
  });

  it("the palette: repository services first, then others, deduped, then Type a name…, then a period", async () => {
    const s = setup({
      catalog: { repo: [svc("pay")], all: [svc("pay"), svc("$(zap)web")] },
      picks: ["pay", "This month"],
      reads: [ok(REPORT)],
    });
    await s.cmds.showCostFor();
    expect(s.pickItems[0]).toEqual(["pay", "\\$(zap)web", "Type a name…"]);
    expect(s.pickItems[1]).toEqual(PERIODS.map((p) => p.label));
    expect(PERIODS.map((p) => p.period)).toEqual(["14d", "week", "month", "30d", "90d"]);
    expect(s.readCalls).toEqual([["pay", "month", { uncached: true, ignoreBackoff: true }]]);
  });

  it("Type a name…: the trimmed name is read", async () => {
    const s = setup({
      catalog: { repo: [svc("pay")], all: [] },
      picks: ["Type a name…", "Last 14 days"],
      inputs: ["  checkout  "],
      reads: [ok(REPORT)],
    });
    await s.cmds.showCostFor();
    expect(s.readCalls[0]?.[0]).toBe("checkout");
  });

  it("escape at either pick reads nothing", async () => {
    const a = setup({ catalog: { repo: [], all: [] }, picks: ["ESC"] });
    await a.cmds.showCostFor();
    const b = setup({ catalog: { repo: [svc("pay")], all: [] }, picks: ["pay", "ESC"] });
    await b.cmds.showCostFor();
    expect(a.readCalls).toEqual([]);
    expect(b.readCalls).toEqual([]);
  });

  it("an unknown name: a warning with Choose Another…, which asks for the service only", async () => {
    const s = setup({
      catalog: { repo: [svc("pay")], all: [svc("web")] },
      picks: ["pay", "This week", "web"],
      buttons: ["Choose Another…"],
      reads: [{ kind: "unknown-target" }, ok(REPORT)],
    });
    await s.cmds.showCostFor();
    expect(s.messages[0]).toEqual([
      "warn",
      "Nimbus has no cost lines for pay.",
      ["Choose Another…"],
    ]);
    expect(s.pickItems).toHaveLength(3);
    expect(s.readCalls[1]).toEqual(["web", "week", { uncached: true, ignoreBackoff: true }]);
    expect(s.opened).toHaveLength(1);
  });

  it("no cost lines in either period: a message, no tab", async () => {
    const s = setup({ reads: [ok(EMPTY)] });
    await s.cmds.showCostFor({ service: "pay" });
    expect(s.opened).toEqual([]);
    expect(s.messages[0]?.[1]).toBe(
      "Nimbus: no cost lines for pay in the last 14 days or the period before.",
    );
  });

  it("a failure offers Retry, which ignores the backoff", async () => {
    const s = setup({
      buttons: ["Retry"],
      reads: [{ kind: "failed", message: "boom\nline" }, ok(REPORT)],
    });
    await s.cmds.showCostFor({ service: "pay" });
    expect(s.messages[0]).toEqual([
      "warn",
      "Nimbus: could not read the cost: boom line",
      ["Retry"],
    ]);
    expect(s.readCalls[1]).toEqual(["pay", "14d", { ignoreBackoff: true }]);
    expect(s.opened).toHaveLength(1);
  });

  it("a read that found the Gateway gone says so, once", async () => {
    const s = setup({ reads: [{ kind: "disconnected" }] });
    await s.cmds.showCostFor({ service: "pay" });
    expect(s.messages.map(([level, m]) => [level, m])).toEqual([
      ["info", "Nimbus: not connected to the Gateway."],
    ]);
    expect(s.opened).toEqual([]);
    expect(s.readCalls).toHaveLength(1);
  });

  it("declining Choose Another… asks nothing more", async () => {
    const s = setup({ reads: [{ kind: "unknown-target" }] });
    await s.cmds.showCostFor({ service: "pay" });
    expect(s.pickItems).toEqual([]);
    expect(s.readCalls).toHaveLength(1);
  });

  it("escape at the pick that Choose Another… opens reads nothing more", async () => {
    const s = setup({
      catalog: { repo: [svc("ledger")], all: [] },
      buttons: ["Choose Another…"],
      picks: ["ESC"],
      reads: [{ kind: "unknown-target" }],
    });
    await s.cmds.showCostFor({ service: "pay" });
    expect(s.pickItems).toHaveLength(1);
    expect(s.readCalls).toHaveLength(1);
  });

  it("unsupported: its message", async () => {
    const s = setup({ reads: [{ kind: "unsupported", message: "no cost.why" }] });
    await s.cmds.showCostFor({ service: "pay" });
    expect(s.messages).toEqual([["warn", "no cost.why", []]]);
  });
});
