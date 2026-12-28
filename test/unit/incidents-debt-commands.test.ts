import { join } from "node:path";
import type { IncidentDebtParams, IncidentDebtResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { DEBT_METHOD, DEBT_TITLE, renderDebt } from "../../src/incidents/debt.js";
import {
  createDebtCommand,
  DEBT_EMPTY,
  DEBT_FORBIDDEN,
  DEBT_MOVED,
  DEBT_NO_RESULT,
  DEBT_NONE_HERE,
  DEBT_TIMEOUT_MS,
  DEBT_UNAVAILABLE,
  DEBT_UNSUPPORTED,
  type DebtClientLike,
  GO_TO_SYMBOL,
} from "../../src/incidents/debt-commands.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { DEBT_REPO, debtSymbol } from "./helpers/debt-symbol.js";
import { nextTurn } from "./helpers/next-turn.js";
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

const WITH_CODE: IncidentDebtResult = {
  ...RESULT,
  status: "ok",
  symbols: [
    debtSymbol("refund", "src/refunds.ts"),
    debtSymbol("elsewhere", "src/x.ts", `${DEBT_REPO}-other`),
    debtSymbol("settle", "src/settle.ts"),
  ],
};
/** Lets the offer, which nothing awaits, run to its end. */
const settled = nextTurn;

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
  let goneOnceSent = false;
  const missing = new Set<string>();
  const jumped: Array<[string, string]> = [];
  let openError: Error | undefined;
  let goneAfterPick: string | undefined;
  let diskError: Error | undefined;
  const client: DebtClientLike = {
    incidentDebt: async (p, opts) => {
      sent.push([p, opts]);
      if (goneOnceSent) connected = false;
      const a = answers.shift() ?? RESULT;
      if (a instanceof Error) throw a;
      return a;
    },
  };
  const cmd = createDebtCommand({
    ...f.ui,
    pick: async (items, opts) => {
      const picked = await f.ui.pick(items, opts);
      if (goneAfterPick !== undefined) missing.add(goneAfterPick);
      return picked;
    },
    client: () => (connected ? client : undefined),
    latch,
    folders: () => [DEBT_REPO],
    realpath: async (p) => p,
    isFile: async (p) => {
      if (diskError !== undefined) throw diskError;
      return !missing.has(p);
    },
    openSymbol: async (p, s) => {
      if (openError !== undefined) throw openError;
      jumped.push([p, s]);
    },
  });
  return {
    ...f,
    cmd,
    sent,
    latch,
    goneOncePicked: (p: string) => {
      goneAfterPick = p;
    },
    jumped,
    failDisk: (e: Error) => {
      diskError = e;
    },
    failOpen: (e: Error) => {
      openError = e;
    },
    disconnect: () => {
      connected = false;
    },
    disconnectOnceSent: () => {
      goneOnceSent = true;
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

describe("Go to Incident Debt Symbol…", () => {
  const OFFER = "Incident debt: 2 of 3 listed can be opened in this window.";

  it("is offered after the tab, and opens the picked symbol's file", async () => {
    const t = setup({
      answers: [WITH_CODE],
      picks: ["Last 90 days", "settle"],
      buttons: [GO_TO_SYMBOL],
    });
    await t.cmd.show();
    await settled();
    expect(t.opened).toHaveLength(1);
    expect(t.messages).toEqual([["info", OFFER, [GO_TO_SYMBOL]]]);
    expect(t.pickItems[1]).toEqual(["refund", "settle"]);
    expect(t.jumped).toEqual([[join(DEBT_REPO, "src", "settle.ts"), "settle"]]);
  });

  it("is not offered when no listed file is here", async () => {
    const t = setup({
      answers: [{ ...WITH_CODE, symbols: [debtSymbol("a", "a.ts", `${DEBT_REPO}-other`)] }],
    });
    await t.cmd.show();
    await settled();
    expect(t.messages).toEqual([]);
    await t.cmd.goTo();
    expect(t.messages).toEqual([["info", DEBT_NONE_HERE, []]]);
    expect(t.pickItems).toHaveLength(1);
  });

  it("works from the last result while disconnected, sending nothing", async () => {
    const t = setup({ answers: [WITH_CODE], picks: ["Last 90 days", "refund"] });
    await t.cmd.show();
    await settled();
    t.disconnect();
    await t.cmd.goTo();
    expect(t.sent).toHaveLength(1);
    expect(t.jumped).toHaveLength(1);
  });

  it("tells no result from an empty one, which replaces an earlier result", async () => {
    const t = setup({ answers: [WITH_CODE, RESULT], picks: ["Last 90 days", "Last year"] });
    await t.cmd.goTo();
    expect(t.messages.at(-1)).toEqual(["info", DEBT_NO_RESULT, []]);
    await t.cmd.show();
    await t.cmd.show();
    await settled();
    await t.cmd.goTo();
    expect(t.messages.at(-1)).toEqual(["info", DEBT_EMPTY, []]);
  });

  it("checks the file again at the click", async () => {
    const t = setup({ answers: [WITH_CODE], picks: ["Last 90 days", "refund"] });
    await t.cmd.show();
    await settled();
    t.goneOncePicked(join(DEBT_REPO, "src", "refunds.ts"));
    await t.cmd.goTo();
    expect(t.messages.at(-1)).toEqual(["info", DEBT_MOVED, []]);
    expect(t.jumped).toEqual([]);
  });

  it("an offer that fails is logged without the error, never an unhandled rejection", async () => {
    const t = setup({ answers: [WITH_CODE], picks: ["Last 90 days"] });
    t.failDisk(new Error(`EIO ${DEBT_REPO}`));
    await t.cmd.show();
    await settled();
    expect(t.logs.some((l) => l.includes("offer to open a file failed"))).toBe(true);
    expect(JSON.stringify(t.logs)).not.toContain("work");
  });

  it("a file that fails to open is told without its path, in the message or the log", async () => {
    const t = setup({ answers: [WITH_CODE], picks: ["Last 90 days", "refund"] });
    t.failOpen(new Error(`cannot open ${DEBT_REPO}`));
    await t.cmd.show();
    await settled();
    await t.cmd.goTo();
    expect(t.messages.at(-1)?.[0]).toBe("error");
    expect(JSON.stringify([t.messages, t.logs])).not.toContain("work");
  });
});
describe("a connection that goes away while incident debt is worked out", () => {
  it("says so, offers no Retry and remembers no refusal", async () => {
    const t = setup({
      answers: [Object.assign(new Error("Method not found"), { code: -32601 })],
      buttons: ["Retry"],
    });
    t.disconnectOnceSent();
    await t.cmd.show();
    expect(t.sent).toHaveLength(1);
    expect(t.messages).toEqual([
      [
        "warn",
        "The Gateway connection changed while incident debt was being worked out. Try again.",
        [],
      ],
    ]);
    expect(t.latch.get(DEBT_METHOD)).toBeUndefined();
  });
});
