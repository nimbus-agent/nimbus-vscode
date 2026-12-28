// The gated brief clients, the participant ones included.

import type {
  ExcellenceParams,
  JanitorParams,
  OncallParams,
  PreflightParams,
  StandupParams,
} from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import type { EgressGate } from "../../src/egress/gate.js";
import {
  EgressCancelled,
  type GatedBriefs,
  gateRawBriefs,
  gateRawParticipantBriefs,
  PARTICIPANT_DAY_TIMEOUT_MS,
  type RawBriefClient,
  type RawParticipantBriefClient,
} from "../../src/egress/gated-client.js";
import type { EgressMeta } from "../../src/egress/preflight.js";
import { fakeGate, META } from "./helpers/egress-gate-fakes.js";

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

  // Typed over both interfaces, so a brief added to one of them has to be added here.
  const METHOD: Record<keyof GatedBriefs, keyof RawBriefClient> = {
    why: "agentsWhy",
    ghost: "agentsGhost",
    conflicts: "agentsConflicts",
    huddle: "agentsHuddle",
    janitor: "agentsJanitor",
    preflight: "agentsPreflight",
    ownership: "agentsOwnership",
    decisions: "agentsDecisions",
    glossary: "agentsGlossary",
    changelog: "agentsChangelog",
  };

  test.each(Object.entries(METHOD))(
    "%s previews its params and sends exactly them to %s, and to no other",
    async (name, method) => {
      const calls: unknown[] = [];
      const client = Object.fromEntries(
        Object.values(METHOD).map((m) => [m, async (p: unknown) => calls.push([m, p])]),
      ) as unknown as RawBriefClient;
      const gate = fakeGate("send");
      const briefs = gateRawBriefs(client, gate) as unknown as Record<
        string,
        (p: unknown, meta: EgressMeta, title: string) => Promise<unknown>
      >;
      await briefs[name]?.({ only: name }, META, "…");
      expect(gate.recorded.map((r) => r.prompt)).toEqual([`{\n  "only": "${name}"\n}`]);
      expect(calls).toEqual([[method, { only: name }]]);
    },
  );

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
