import type {
  ExcellenceParams,
  JanitorParams,
  OncallParams,
  PreflightParams,
  StandupParams,
} from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";

import type { EgressGate, GateDecision } from "../../src/egress/gate.js";
import {
  EgressCancelled,
  GatewayNotConnected,
  gateAgentInvoke,
  gateAskStream,
  gateCheckedAskStream,
  gateLazyAskStream,
  gateOncallBrief,
  gatePremortem,
  gateRawBriefs,
  gateRawParticipantBriefs,
  gateTeamDayBriefs,
  isEgressCancelled,
  type NegotiateSelfParams,
  ONCALL_TIMEOUT_MS,
  PARTICIPANT_DAY_TIMEOUT_MS,
  PREMORTEM_TIMEOUT_MS,
  type RawBriefClient,
  type RawOncallClient,
  type RawParticipantBriefClient,
  type RawPremortemClient,
  type RawTeamDayClient,
  TEAM_DAY_TIMEOUT_MS,
} from "../../src/egress/gated-client.js";
import type { EgressMeta, EgressPayload } from "../../src/egress/preflight.js";

function fakeGate(decision: GateDecision): EgressGate & { recorded: EgressPayload[] } {
  const recorded: EgressPayload[] = [];
  const build = (kind: EgressPayload["kind"], prompt: string, meta: EgressMeta): EgressPayload => ({
    kind,
    prompt,
    roots: [],
    ...meta,
  });
  return {
    recorded,
    check: async (kind, prompt, meta) => {
      recorded.push(build(kind, prompt, meta));
      return decision;
    },
    record: (kind, prompt, meta) => {
      recorded.push(build(kind, prompt, meta));
    },
    lastPayload: () => recorded.at(-1),
  };
}

const META: EgressMeta = { action: "Review Changes", files: [], omissions: [] };

describe("gateAgentInvoke", () => {
  test("forwards input and options when the gate says send", async () => {
    const seen: unknown[] = [];
    const raw = async (input: string, opts: unknown) => {
      seen.push([input, opts]);
      return { reply: "ok" };
    };
    const invoke = gateAgentInvoke(raw, fakeGate("send"), "scm");
    expect(await invoke("diff", { stream: false, agent: "a" }, META)).toEqual({ reply: "ok" });
    expect(seen).toEqual([["diff", { stream: false, agent: "a" }]]);
  });

  test("never calls the raw client when the gate cancels", async () => {
    let called = false;
    const raw = async () => {
      called = true;
      return {};
    };
    const invoke = gateAgentInvoke(raw, fakeGate("cancel"), "scm");
    await expect(invoke("diff", { stream: false }, META)).rejects.toBeInstanceOf(EgressCancelled);
    expect(called).toBe(false);
  });

  test("its rejection is recognisable, so callers stay silent instead of erroring", async () => {
    const invoke = gateAgentInvoke(async () => ({}), fakeGate("cancel"), "quickAsk");
    try {
      await invoke("q", { stream: false }, META);
      expect.unreachable("should have thrown");
    } catch (e) {
      expect(isEgressCancelled(e)).toBe(true);
    }
  });

  test("isEgressCancelled rejects unrelated errors", () => {
    expect(isEgressCancelled(new Error("socket closed"))).toBe(false);
    expect(isEgressCancelled("nope")).toBe(false);
  });

  test("passes the fixed kind through, not one the call site chose", async () => {
    const gate = fakeGate("send");
    await gateAgentInvoke(async () => ({}), gate, "quickAsk")("q", { stream: false }, META);
    expect(gate.recorded[0]?.kind).toBe("quickAsk");
  });
});

// A progress notification reading "Nimbus: asking…" while the preview is still
// on screen says the send already happened. Nothing leaks — the gate is still
// the await — but the user is being told the opposite of the truth at the exact
// moment they are deciding. Ordering it here rather than at the call sites means
// no call site can get it wrong.
describe("gateAgentInvoke progress ordering", () => {
  const runner =
    (events: string[]) =>
    async <R>(title: string, body: () => Promise<R>) => {
      events.push(`progress:${title}`);
      return body();
    };

  test("does not start progress until the gate has cleared the send", async () => {
    const events: string[] = [];
    const gate = fakeGate("send");
    const wrapped: EgressGate = {
      ...gate,
      check: async (kind, prompt, meta) => {
        events.push("gate");
        return gate.check(kind, prompt, meta);
      },
    };
    const invoke = gateAgentInvoke(
      async () => {
        events.push("send");
        return {};
      },
      wrapped,
      "quickAsk",
      runner(events),
    );
    await invoke("q", { stream: false }, META, "Nimbus: asking…");
    expect(events).toEqual(["gate", "progress:Nimbus: asking…", "send"]);
  });

  test("shows no progress at all when the gate cancels", async () => {
    const events: string[] = [];
    const invoke = gateAgentInvoke(
      async () => {
        events.push("send");
        return {};
      },
      fakeGate("cancel"),
      "scm",
      runner(events),
    );
    await expect(
      invoke("diff", { stream: false }, META, "Nimbus: reviewing changes…"),
    ).rejects.toBeInstanceOf(EgressCancelled);
    expect(events).toEqual([]);
  });

  test("sends without progress when the call site asks for none", async () => {
    const events: string[] = [];
    const invoke = gateAgentInvoke(
      async () => {
        events.push("send");
        return { reply: "ok" };
      },
      fakeGate("send"),
      "lmTool",
      runner(events),
    );
    expect(await invoke("q", { stream: false }, META)).toEqual({ reply: "ok" });
    expect(events).toEqual(["send"]);
  });

  test("with no runner injected, a progress title still sends — bare, after the gate", async () => {
    // The default runner exists for callers with no progress surface (the
    // nimbus_ask LM tool): asking for a title must not make the send vanish.
    const order: string[] = [];
    const gate = fakeGate("send");
    const invoke = gateAgentInvoke(
      async (input: string) => {
        order.push(`send:${input}`);
        return { reply: "ok" };
      },
      {
        ...gate,
        check: async (kind, prompt, meta) => {
          order.push("gate");
          return gate.check(kind, prompt, meta);
        },
      },
      "lmTool",
    );
    expect(await invoke("q", { stream: false }, META, "Nimbus: asking…")).toEqual({ reply: "ok" });
    expect(order).toEqual(["gate", "send:q"]);
  });
});

describe("gateAskStream", () => {
  test("records and returns the handle synchronously", () => {
    const handle = { streamId: "s1" };
    const gate = fakeGate("send");
    const askStream = gateAskStream(() => handle, gate, "ask", "Ask");
    // Not awaited: askStream's contract is a synchronous return.
    expect(askStream("hello", { sessionId: "x" })).toBe(handle);
    expect(gate.recorded[0]?.kind).toBe("ask");
    expect(gate.recorded[0]?.prompt).toBe("hello");
  });

  test("forwards the options object untouched", () => {
    const seen: unknown[] = [];
    const opts = { sessionId: "x" };
    const askStream = gateAskStream(
      (input: string, o?: unknown) => {
        seen.push([input, o]);
        return {};
      },
      fakeGate("send"),
      "participant",
      "Chat",
    );
    askStream("hi", opts);
    expect(seen).toEqual([["hi", opts]]);
  });
});

describe("gateRawBriefs", () => {
  const base = { agentVersion: 1 as const, generatedAt: 0, latencyMs: 1, gaps: [] };

  function fakeClient(calls: unknown[]) {
    return {
      agentsWhy: async (p: unknown) => {
        calls.push(["why", p]);
        return {
          ...base,
          kind: "why",
          query: { ref: "a", line: null },
          subject: null,
          findings: [],
        };
      },
      agentsGhost: async (p: unknown) => {
        calls.push(["ghost", p]);
        return { ...base, kind: "ghost", query: { file: "a" }, startEntityId: null, findings: [] };
      },
      agentsConflicts: async (p: unknown) => {
        calls.push(["conflicts", p]);
        return {
          ...base,
          kind: "conflict",
          query: { file: "a" },
          startEntityId: null,
          collisions: [],
        };
      },
      agentsHuddle: async (p: unknown) => {
        calls.push(["huddle", p]);
        return { ...base, kind: "huddle", query: { sinceMs: 1 }, contributions: [] };
      },
      agentsJanitor: async (p: unknown) => {
        calls.push(["janitor", p]);
        return {
          ...base,
          kind: "janitor",
          query: { resourceRef: "a", idleDays: 30 },
          idle: false,
          proposalSuppressed: false,
          cleanupAction: null,
          peersClear: 0,
          peersTouched: [],
        };
      },
      agentsPreflight: async (p: unknown) => {
        calls.push(["preflight", p]);
        return {
          ...base,
          kind: "preflight",
          query: { ref: "a", namespace: "a" },
          downstreams: [],
          anyFailed: false,
          anyIncomplete: false,
        };
      },
    } as unknown as RawBriefClient;
  }

  test("sends the params as the verbatim prompt, pretty-printed, under the brief kind", async () => {
    const gate = fakeGate("send");
    const briefs = gateRawBriefs(fakeClient([]), gate);
    await briefs.why({ ref: "src/a.ts", line: 42 }, META, "…");
    expect(gate.recorded[0]?.kind).toBe("brief");
    expect(gate.recorded[0]?.prompt).toBe('{\n  "ref": "src/a.ts",\n  "line": 42\n}');
  });

  test("throws EgressCancelled and never calls the client when the gate cancels", async () => {
    const calls: unknown[] = [];
    const briefs = gateRawBriefs(fakeClient(calls), fakeGate("cancel"));
    await expect(briefs.ghost({ file: "src/a.ts" }, META, "…")).rejects.toBeInstanceOf(
      EgressCancelled,
    );
    expect(calls).toEqual([]);
  });

  test("janitor passes its params through the gate before sending", async () => {
    const gate = fakeGate("send");
    const briefs = gateRawBriefs(fakeClient([]), gate);
    const params: JanitorParams = { resourceRef: "svc/legacy", idleDays: 30 };
    await briefs.janitor(params, META, "…");
    expect(gate.recorded[0]?.kind).toBe("brief");
    expect(gate.recorded[0]?.prompt).toBe('{\n  "resourceRef": "svc/legacy",\n  "idleDays": 30\n}');
  });

  test("a cancelled preflight never reaches the client", async () => {
    const calls: unknown[] = [];
    const briefs = gateRawBriefs(fakeClient(calls), fakeGate("cancel"));
    const params: PreflightParams = { ref: "release-1.4", namespace: "billing" };
    await expect(briefs.preflight(params, META, "…")).rejects.toBeInstanceOf(EgressCancelled);
    expect(calls).toEqual([]);
  });

  test("forwards each brief to its own client method", async () => {
    const calls: unknown[] = [];
    const briefs = gateRawBriefs(fakeClient(calls), fakeGate("send"));
    await briefs.conflicts({ file: "src/a.ts" }, META, "…");
    await briefs.huddle({}, META, "…");
    expect(calls).toEqual([
      ["conflicts", { file: "src/a.ts" }],
      ["huddle", {}],
    ]);
  });

  test("shows progress only after the gate clears", async () => {
    const order: string[] = [];
    const gate = fakeGate("send");
    const wrapped: EgressGate = {
      ...gate,
      check: async (kind, prompt, meta) => {
        order.push("gate");
        return gate.check(kind, prompt, meta);
      },
    };
    const briefs = gateRawBriefs(fakeClient([]), wrapped, async (_t, body) => {
      order.push("progress");
      return body();
    });
    await briefs.huddle({}, META, "…");
    expect(order).toEqual(["gate", "progress"]);
  });
});

describe("gateRawParticipantBriefs", () => {
  test("participant briefs record without ever prompting", async () => {
    const recorded: Array<{ kind: string; prompt: string }> = [];
    let checked = false;
    const gate = {
      check: async () => {
        checked = true;
        return "send";
      },
      record: (kind: string, prompt: string) => {
        recorded.push({ kind, prompt });
      },
      lastPayload: () => undefined,
    } as unknown as EgressGate;
    const client = {
      agentsImpact: async () => ({ kind: "impact" }),
    } as unknown as RawParticipantBriefClient;

    await gateRawParticipantBriefs(client, gate).impact(
      { fileOrPrUrl: "session.ts" },
      { action: "Blast radius (agents.impact)", files: [], omissions: [] },
    );

    expect(checked).toBe(false);
    expect(recorded[0]?.kind).toBe("participant");
    expect(recorded[0]?.prompt).toContain('"fileOrPrUrl": "session.ts"');
  });

  // Restricted Mode changes nothing here: isTrusted is read only inside check,
  // where it suppresses a stored skip. record never reads it, and nothing was
  // being suppressed.
  test("an untrusted workspace does not change participant brief routing", async () => {
    let checked = false;
    const gate = {
      check: async () => {
        checked = true;
        return "send";
      },
      record: () => undefined,
      lastPayload: () => undefined,
    } as unknown as EgressGate;
    const client = {
      agentsCatchup: async () => ({ kind: "catchup" }),
    } as unknown as RawParticipantBriefClient;
    await gateRawParticipantBriefs(client, gate).catchup(
      { sinceMs: 1 },
      { action: "a", files: [], omissions: [] },
    );
    expect(checked).toBe(false);
  });

  test("expert records its own params and forwards them to agentsExpert, and only there", async () => {
    const gate = fakeGate("send");
    const calls: Array<[string, unknown]> = [];
    const client: RawParticipantBriefClient = {
      agentsOncall: async () => ({}) as never,
      agentsStandup: async () => ({}) as never,
      agentsExcellence: async () => ({}) as never,
      agentsCatchup: async (p) => {
        calls.push(["catchup", p]);
        return {} as never;
      },
      agentsExpert: async (p) => {
        calls.push(["expert", p]);
        return { kind: "expert" } as never;
      },
      agentsImpact: async (p) => {
        calls.push(["impact", p]);
        return {} as never;
      },
    };
    const meta: EgressMeta = { action: "Owners (agents.expert)", files: [], omissions: [] };
    const brief = await gateRawParticipantBriefs(client, gate).expert(
      { topicOrFile: "session.ts", limit: 3 },
      meta,
    );
    expect(brief).toEqual({ kind: "expert" });
    expect(calls).toEqual([["expert", { topicOrFile: "session.ts", limit: 3 }]]);
    expect(gate.recorded).toEqual([
      {
        kind: "participant",
        prompt: JSON.stringify({ topicOrFile: "session.ts", limit: 3 }, null, 2),
        roots: [],
        ...meta,
      },
    ]);
  });
});

/**
 * `gateLazyAskStream` exists because a consumer built once can outlive a
 * reconnect. `connection-manager` closes the old `NimbusClient` and binds a NEW
 * one; the chat controller is cached for the life of its panel, so a client
 * captured at construction is stale from the first reconnect onward and every
 * call through it throws "IPC client is not connected" — while the status bar
 * still reads connected.
 */
describe("gateLazyAskStream", () => {
  const streamer = (id: string): { askStream: (i: string) => string } => ({
    askStream: (i: string) => `${id}:${i}`,
  });

  test("resolves the client at CALL time, not at construction", () => {
    let current = streamer("first");
    const gated = gateLazyAskStream(() => current, fakeGate("send"), "ask", "Ask panel", "nope");

    expect(gated("a")).toBe("first:a");

    // The reconnect: the old client is closed and a new instance is bound.
    current = streamer("second");
    expect(gated("b")).toBe("second:b");
  });

  test("keeps working across repeated reconnects", () => {
    let current = streamer("c1");
    const gated = gateLazyAskStream(() => current, fakeGate("send"), "ask", "Ask panel", "nope");
    for (const id of ["c2", "c3", "c4"]) {
      current = streamer(id);
      expect(gated("x")).toBe(`${id}:x`);
    }
  });

  test("throws the caller's not-connected message when there is no client", () => {
    const gated = gateLazyAskStream(
      () => undefined,
      fakeGate("send"),
      "ask",
      "Ask panel",
      "Nimbus is not connected to the Gateway.",
    );
    expect(() => gated("a")).toThrow(/not connected to the Gateway/);
  });

  /**
   * `gateAskStream` RECORDS rather than checks — its own comment says so: the
   * handle is returned synchronously and both askStream surfaces are
   * pass-through by design, because the text is what the user just typed. So
   * the contract to pin is that the prompt still reaches the gate's ledger, not
   * that a decision can block it. (An earlier draft of this test asserted a
   * cancelled gate would stop the call; it does not, and asserting otherwise
   * would have encoded a gate that does not exist.)
   */
  test("records the prompt on the gate before reaching the client", () => {
    const gate = fakeGate("send");
    const gated = gateLazyAskStream(() => streamer("live"), gate, "ask", "Ask panel", "nope");

    expect(gated("hello")).toBe("live:hello");
    expect(gate.recorded.at(-1)).toMatchObject({
      kind: "ask",
      prompt: "hello",
      action: "Ask panel",
    });
  });
});

/**
 * `gateCheckedAskStream` is Quick Ask's: the extension chooses that content, so
 * unlike the pass-through askStream surfaces it CHECKS — the modal decides —
 * and only then resolves the client, so a reconnect during the preview is
 * survived rather than sending through a closed one.
 */
describe("gateCheckedAskStream", () => {
  const META_QA: EgressMeta = { action: "Quick Ask", files: [], omissions: [] };

  test("does not call askStream when the gate cancels", async () => {
    let called = 0;
    const gated = gateCheckedAskStream(
      () => ({
        askStream: () => {
          called += 1;
          return "h";
        },
      }),
      fakeGate("cancel"),
      "quickAsk",
    );
    await expect(gated("p", {}, META_QA)).rejects.toBeInstanceOf(EgressCancelled);
    expect(called).toBe(0);
  });

  test("checks under the given kind, then forwards input and options", async () => {
    const gate = fakeGate("send");
    const seen: unknown[] = [];
    const gated = gateCheckedAskStream(
      () => ({
        askStream: (i: string, o?: { agent?: string }) => {
          seen.push([i, o]);
          return "handle";
        },
      }),
      gate,
      "quickAsk",
    );
    expect(await gated("p", { agent: "a" }, META_QA)).toBe("handle");
    expect(seen).toEqual([["p", { agent: "a" }]]);
    expect(gate.recorded).toEqual([expect.objectContaining({ kind: "quickAsk", prompt: "p" })]);
  });

  test("resolves the client after the gate, so a reconnect during the preview is survived", async () => {
    let current: { askStream: (i: string) => string } | undefined = {
      askStream: (i) => `old:${i}`,
    };
    const gate = fakeGate("send");
    const check = gate.check;
    gate.check = async (kind, prompt, meta) => {
      // The reconnect lands while the modal is still open.
      current = { askStream: (i) => `new:${i}` };
      return check(kind, prompt, meta);
    };
    const gated = gateCheckedAskStream(() => current, gate, "quickAsk");
    expect(await gated("p", undefined, META_QA)).toBe("new:p");
  });

  test("throws not connected when no client is left after the gate", async () => {
    let current: { askStream: (i: string) => string } | undefined = { askStream: (i) => i };
    const gate = fakeGate("send");
    const check = gate.check;
    gate.check = async (kind, prompt, meta) => {
      current = undefined;
      return check(kind, prompt, meta);
    };
    const gated = gateCheckedAskStream(() => current, gate, "quickAsk");
    const err = await gated("p", undefined, META_QA).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GatewayNotConnected);
    expect((err as Error).message).toBe("not connected");
  });
});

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

describe("gateRawParticipantBriefs: the day briefs", () => {
  function setup() {
    const gate = fakeGate("cancel");
    let checked = 0;
    const wrapped: EgressGate = {
      ...gate,
      check: async (k, p, m) => {
        checked++;
        return gate.check(k, p, m);
      },
    };
    const calls: unknown[] = [];
    const client = {
      agentsOncall: async (p: unknown, o: unknown) => {
        calls.push(["oncall", p, o]);
        return { kind: "oncall" };
      },
      agentsStandup: async (p: unknown, o: unknown) => {
        calls.push(["standup", p, o]);
        return { kind: "standup" };
      },
      agentsExcellence: async (p: unknown, o: unknown) => {
        calls.push(["excellence", p, o]);
        return { kind: "excellence" };
      },
    } as unknown as RawParticipantBriefClient;
    return {
      gate,
      calls,
      briefs: gateRawParticipantBriefs(client, wrapped),
      checked: () => checked,
    };
  }

  test("each records once, sends only its named fields, waits 120 s, never prompts", async () => {
    const t = setup();
    const meta: EgressMeta = { action: "x", files: [], omissions: [] };
    await t.briefs.oncall({ service: "pay", personId: "p1" } as unknown as OncallParams, meta);
    await t.briefs.standup({ sinceMs: 5, extra: 1 } as unknown as StandupParams, meta);
    await t.briefs.excellence(
      { team: "Core", windowDays: 7, other: 2 } as unknown as ExcellenceParams,
      meta,
    );
    const o = { timeoutMs: PARTICIPANT_DAY_TIMEOUT_MS };
    expect(PARTICIPANT_DAY_TIMEOUT_MS).toBe(120_000);
    expect(t.calls).toEqual([
      ["oncall", { service: "pay" }, o],
      ["standup", { sinceMs: 5 }, o],
      ["excellence", { team: "Core", windowDays: 7 }, o],
    ]);
    expect(t.checked()).toBe(0);
    expect(t.gate.recorded.map((r) => [r.kind, r.prompt])).toEqual([
      ["participant", '{\n  "service": "pay"\n}'],
      ["participant", '{\n  "sinceMs": 5\n}'],
      ["participant", '{\n  "team": "Core",\n  "windowDays": 7\n}'],
    ]);
  });

  test("an incident and an empty ask send exactly that", async () => {
    const t = setup();
    const meta: EgressMeta = { action: "x", files: [], omissions: [] };
    await t.briefs.oncall({ incidentId: "pagerduty:Q1" }, meta);
    await t.briefs.oncall({}, meta);
    await t.briefs.excellence({}, meta);
    expect(t.calls.map((c) => (c as unknown[])[1])).toEqual([
      { incidentId: "pagerduty:Q1" },
      {},
      {},
    ]);
  });
});
