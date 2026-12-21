import type { IncidentDebtParams, IncidentDebtResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { DEBT_TITLE, renderDebt } from "../../src/incidents/debt.js";
import {
  createDebtCommand,
  DEBT_FORBIDDEN,
  DEBT_TIMEOUT_MS,
  DEBT_UNAVAILABLE,
  DEBT_UNSUPPORTED,
  type DebtClientLike,
} from "../../src/incidents/debt-commands.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { fakeUi } from "./memory-tribal-fake-ui.js";

const RESULT: IncidentDebtResult = {
  status: "none",
  windowDays: 365,
  untouchedDays: 180,
  minIncidents: 2,
  symbols: [],
  omitted: 0,
  gaps: [],
  counts: { incidentsScanned: 3, rootsScanned: 1, filesJudged: 9 },
};

const refusal = (token: string) =>
  Object.assign(new Error(`${token}: at C:/secret`), { code: -32000, data: { code: token } });

function setup(
  o: { answers?: Array<IncidentDebtResult | Error>; picks?: string[]; buttons?: string[] } = {},
) {
  const f = fakeUi({ picks: o.picks ?? ["Last 90 days"], buttons: o.buttons ?? [] });
  const latch = createUnsupportedLatch();
  const answers = [...(o.answers ?? [RESULT])];
  const sent: Array<[IncidentDebtParams | undefined, unknown]> = [];
  let connected = true;
  const client: DebtClientLike = {
    incidentDebt: async (p, opts) => {
      sent.push([p, opts]);
      const a = answers.shift() ?? RESULT;
      if (a instanceof Error) throw a;
      return a;
    },
  };
  const cmd = createDebtCommand({ ...f.ui, client: () => (connected ? client : undefined), latch });
  return {
    ...f,
    cmd,
    sent,
    latch,
    disconnect: () => {
      connected = false;
    },
  };
}

describe("Show Incident Debt…", () => {
  it("picks a window, sends its params with a long timeout, opens the tab", async () => {
    const t = setup();
    await t.cmd.show();
    expect(t.pickItems[0]).toEqual(["Last 90 days", "Last year", "Last 2 years"]);
    expect(t.sent).toEqual([[{ since: 90, untouched: 30 }, { timeoutMs: DEBT_TIMEOUT_MS }]]);
    expect(DEBT_TIMEOUT_MS).toBe(120_000);
    expect(t.opened).toEqual([
      [DEBT_TITLE, renderDebt(RESULT, Date.parse("2026-12-20T12:00:00Z"))],
    ]);
  });

  it("the year sends an empty object; escape sends nothing", async () => {
    const y = setup({ picks: ["Last year"] });
    await y.cmd.show();
    expect(y.sent[0]?.[0]).toEqual({});
    const none = setup({ picks: [] });
    await none.cmd.show();
    expect(none.sent).toEqual([]);
  });

  it.each([
    [refusal("ERR_DEBT_UNAVAILABLE"), "info", DEBT_UNAVAILABLE],
    [refusal("ERR_INCIDENT_FORBIDDEN_CLIENT"), "warn", DEBT_FORBIDDEN],
    [Object.assign(new Error("Method not found"), { code: -32601 }), "warn", DEBT_UNSUPPORTED],
  ])(
    "a refusal is told and latched, and the next run sends nothing",
    async (err, kind, message) => {
      const t = setup({ answers: [err as Error] });
      await t.cmd.show();
      await t.cmd.show();
      expect(t.sent).toHaveLength(1);
      expect(t.messages).toEqual([
        [kind, message, []],
        [kind, message, []],
      ]);
      expect(t.opened).toEqual([]);
    },
  );

  it("a failure offers Retry; the Gateway's message is neither shown nor logged", async () => {
    const t = setup({ answers: [new Error("boom at C:/secret"), RESULT], buttons: ["Retry"] });
    await t.cmd.show();
    expect(t.sent).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
    expect(JSON.stringify(t.messages)).not.toContain("secret");
    expect(t.logs.join("\n")).not.toContain("secret");
  });

  it("not connected: no pick, nothing sent", async () => {
    const t = setup();
    t.disconnect();
    await t.cmd.show();
    expect(t.pickItems).toEqual([]);
    expect(t.sent).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("info");
  });
});
