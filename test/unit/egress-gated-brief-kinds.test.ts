// The gates of the pre-mortem, on-call and team-day briefs.

import { describe, expect, test } from "vitest";
import type { EgressGate } from "../../src/egress/gate.js";
import {
  EgressCancelled,
  GatewayNotConnected,
  gateOncallBrief,
  gatePremortem,
  gateTeamDayBriefs,
  type NegotiateSelfParams,
  ONCALL_TIMEOUT_MS,
  PREMORTEM_TIMEOUT_MS,
  type RawOncallClient,
  type RawPremortemClient,
  type RawTeamDayClient,
  TEAM_DAY_TIMEOUT_MS,
} from "../../src/egress/gated-client.js";
import type { EgressMeta } from "../../src/egress/preflight.js";
import { fakeGate } from "./helpers/egress-gate-fakes.js";

describe("gatePremortem", () => {
  const BRIEF = { brief: "b" } as unknown as import("@nimbus-dev/client").PremortemBrief;
  const META_PM: EgressMeta = { action: "Pre-mortem", files: [], omissions: [] };

  function fakeClient(label: string, calls: unknown[][]): RawPremortemClient {
    return {
      agentsPremortem: async (p, o) => {
        calls.push([label, p, o]);
        return BRIEF;
      },
    };
  }

  test("checks kind premortem with exactly { epicRef } and sends it with the timeout", async () => {
    const calls: unknown[][] = [];
    const gate = fakeGate("send");
    const run = gatePremortem(() => fakeClient("A", calls), gate);
    expect(await run("PROJ-1", META_PM, "Pre-mortem…")).toBe(BRIEF);
    expect(gate.recorded[0]?.kind).toBe("premortem");
    expect(gate.recorded[0]?.prompt).toBe(JSON.stringify({ epicRef: "PROJ-1" }, null, 2));
    expect(calls).toEqual([["A", { epicRef: "PROJ-1" }, { timeoutMs: 120000 }]]);
    expect(PREMORTEM_TIMEOUT_MS).toBe(120_000);
  });

  test("getClient is called only after check resolves send", async () => {
    const calls: unknown[][] = [];
    let current: RawPremortemClient = fakeClient("A", calls);
    const gate: EgressGate = {
      check: async () => {
        current = fakeClient("B", calls);
        return "send";
      },
      record: () => undefined,
      lastPayload: () => undefined,
    };
    await gatePremortem(() => current, gate)("PROJ-1", META_PM, "t");
    expect(calls.map((c) => c[0])).toEqual(["B"]);
  });

  test("no client after Send throws GatewayNotConnected", async () => {
    const run = gatePremortem(() => undefined, fakeGate("send"));
    await expect(run("PROJ-1", META_PM, "t")).rejects.toBeInstanceOf(GatewayNotConnected);
  });

  test("cancel throws EgressCancelled and calls nothing", async () => {
    const calls: unknown[][] = [];
    let asked = false;
    const run = gatePremortem(() => {
      asked = true;
      return fakeClient("A", calls);
    }, fakeGate("cancel"));
    await expect(run("PROJ-1", META_PM, "t")).rejects.toBeInstanceOf(EgressCancelled);
    expect(calls).toEqual([]);
    expect(asked).toBe(false);
  });

  test("runs the send under the progress title, after the gate", async () => {
    const titles: string[] = [];
    const run = gatePremortem(
      () => fakeClient("A", []),
      fakeGate("send"),
      async (t, body) => {
        titles.push(t);
        return body();
      },
    );
    await run("PROJ-1", META_PM, "Pre-mortem…");
    expect(titles).toEqual(["Pre-mortem…"]);
  });
});

describe("gateOncallBrief", () => {
  const BRIEF = { brief: "b" } as unknown as import("@nimbus-dev/client").OncallBrief;
  const META_OC: EgressMeta = { action: "On-call brief", files: [], omissions: [] };
  const PARAMS = { incidentId: "P123" };

  function fakeClient(label: string, calls: unknown[][]): RawOncallClient {
    return {
      agentsOncall: async (p, o) => {
        calls.push([label, p, o]);
        return BRIEF;
      },
    };
  }

  test("checks kind brief with the stringified params and sends exactly them with the timeout", async () => {
    const calls: unknown[][] = [];
    const gate = fakeGate("send");
    const run = gateOncallBrief(() => fakeClient("A", calls), gate);
    expect(await run(PARAMS, META_OC, "On-call brief…")).toBe(BRIEF);
    expect(gate.recorded[0]?.kind).toBe("brief");
    expect(gate.recorded[0]?.prompt).toBe(JSON.stringify(PARAMS, null, 2));
    expect(calls).toEqual([["A", PARAMS, { timeoutMs: 120000 }]]);
    expect(ONCALL_TIMEOUT_MS).toBe(120_000);
  });

  test("getClient is called only after check resolves send", async () => {
    const calls: unknown[][] = [];
    let current: RawOncallClient = fakeClient("A", calls);
    const gate: EgressGate = {
      check: async () => {
        current = fakeClient("B", calls);
        return "send";
      },
      record: () => undefined,
      lastPayload: () => undefined,
    };
    await gateOncallBrief(() => current, gate)(PARAMS, META_OC, "t");
    expect(calls.map((c) => c[0])).toEqual(["B"]);
  });

  test("no client after Send throws GatewayNotConnected", async () => {
    const run = gateOncallBrief(() => undefined, fakeGate("send"));
    await expect(run(PARAMS, META_OC, "t")).rejects.toBeInstanceOf(GatewayNotConnected);
  });

  test("cancel throws EgressCancelled and calls nothing", async () => {
    const calls: unknown[][] = [];
    let asked = false;
    const run = gateOncallBrief(() => {
      asked = true;
      return fakeClient("A", calls);
    }, fakeGate("cancel"));
    await expect(run(PARAMS, META_OC, "t")).rejects.toBeInstanceOf(EgressCancelled);
    expect(calls).toEqual([]);
    expect(asked).toBe(false);
  });
});

describe("gateTeamDayBriefs", () => {
  const META_TD: EgressMeta = { action: "Team day", files: [], omissions: [] };
  type Member = "standup" | "negotiate" | "excellence";
  const METHOD = {
    standup: "agentsStandup",
    negotiate: "agentsNegotiate",
    excellence: "agentsExcellence",
  } as const;

  function fakeClient(label: string, calls: unknown[][]): RawTeamDayClient {
    const rec = (m: string) => async (p: unknown, o: unknown) => {
      calls.push([label, m, p, o]);
      return { brief: m } as never;
    };
    return {
      agentsStandup: rec("agentsStandup"),
      agentsNegotiate: rec("agentsNegotiate"),
      agentsExcellence: rec("agentsExcellence"),
    };
  }

  const CASES: ReadonlyArray<readonly [Member, unknown, unknown]> = [
    ["standup", { sinceMs: 259_200_000 }, { sinceMs: 259_200_000 }],
    ["negotiate", { sinceMs: 1 }, { sinceMs: 1 }],
    ["excellence", { team: "@payments", windowDays: 7 }, { team: "@payments", windowDays: 7 }],
  ];

  for (const [member, params, wire] of CASES) {
    describe(member, () => {
      const call = (g: ReturnType<typeof gateTeamDayBriefs>) =>
        (g[member] as (p: unknown, m: EgressMeta, t: string) => Promise<unknown>)(
          params,
          META_TD,
          "t",
        );

      test("previews exactly the wire object and sends it with the timeout", async () => {
        const calls: unknown[][] = [];
        const gate = fakeGate("send");
        await call(gateTeamDayBriefs(() => fakeClient("A", calls), gate));
        expect(gate.recorded[0]?.kind).toBe("brief");
        expect(gate.recorded[0]?.prompt).toBe(JSON.stringify(wire, null, 2));
        expect(calls).toEqual([["A", METHOD[member], wire, { timeoutMs: 120000 }]]);
        expect(TEAM_DAY_TIMEOUT_MS).toBe(120_000);
      });

      test("runs the send inside the progress body, under the given title", async () => {
        const calls: unknown[][] = [];
        const titles: string[] = [];
        const seen: number[] = [];
        const g = gateTeamDayBriefs(
          () => fakeClient("A", calls),
          fakeGate("send"),
          async (title, body) => {
            titles.push(title);
            seen.push(calls.length);
            const result = await body();
            seen.push(calls.length);
            return result;
          },
        );
        await call(g);
        expect(titles).toEqual(["t"]);
        expect(seen).toEqual([0, 1]);
        expect(calls.map((c) => c[1])).toEqual([METHOD[member]]);
      });

      test("getClient is called only after check resolves send", async () => {
        const calls: unknown[][] = [];
        let current = fakeClient("A", calls);
        const gate: EgressGate = {
          check: async () => {
            current = fakeClient("B", calls);
            return "send";
          },
          record: () => undefined,
          lastPayload: () => undefined,
        };
        await call(gateTeamDayBriefs(() => current, gate));
        expect(calls.map((c) => c[0])).toEqual(["B"]);
      });

      test("no client after Send throws GatewayNotConnected", async () => {
        await expect(
          call(gateTeamDayBriefs(() => undefined, fakeGate("send"))),
        ).rejects.toBeInstanceOf(GatewayNotConnected);
      });

      test("cancel throws EgressCancelled and calls nothing", async () => {
        const calls: unknown[][] = [];
        let asked = false;
        const g = gateTeamDayBriefs(() => {
          asked = true;
          return fakeClient("A", calls);
        }, fakeGate("cancel"));
        await expect(call(g)).rejects.toBeInstanceOf(EgressCancelled);
        expect(calls).toEqual([]);
        expect(asked).toBe(false);
      });
    });
  }

  test("negotiate drops a forged personId from the wire and the preview", async () => {
    const calls: unknown[][] = [];
    const gate = fakeGate("send");
    const g = gateTeamDayBriefs(() => fakeClient("A", calls), gate);
    await g.negotiate({ sinceMs: 1, personId: "x" } as NegotiateSelfParams, META_TD, "t");
    expect(calls[0]?.[2]).toEqual({ sinceMs: 1 });
    expect(gate.recorded[0]?.prompt).not.toContain("personId");
  });

  test("negotiate with no window sends {}", async () => {
    const calls: unknown[][] = [];
    const g = gateTeamDayBriefs(() => fakeClient("A", calls), fakeGate("send"));
    await g.negotiate({}, META_TD, "t");
    expect(calls[0]?.[2]).toEqual({});
  });

  test("standup drops an extra key", async () => {
    const calls: unknown[][] = [];
    const g = gateTeamDayBriefs(() => fakeClient("A", calls), fakeGate("send"));
    await g.standup({ sinceMs: 259_200_000, extra: 1 } as never, META_TD, "t");
    expect(calls[0]?.[2]).toEqual({ sinceMs: 259_200_000 });
  });

  test("excellence passes service as is and drops an extra key", async () => {
    const calls: unknown[][] = [];
    const g = gateTeamDayBriefs(() => fakeClient("A", calls), fakeGate("send"));
    await g.excellence({ service: "pay", extra: 1 } as never, META_TD, "t");
    expect(calls[0]?.[2]).toEqual({ service: "pay" });
  });
});
