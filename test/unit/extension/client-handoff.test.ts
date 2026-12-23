// What the participant, the language-model tools and the client wrappers are handed of the Gateway client.

import { describe, expect, test, vi } from "vitest";
import type { ParticipantDeps } from "../../../src/chat-participant/participant-types.js";
import { activateWithDeps } from "../../../src/extension.js";
import type { LmToolsDeps } from "../../../src/lm-tools/lm-tools.js";
import { cmd, makeFixture, teardown, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

// Regression guard for the own-vs-prototype spread bug: the real NimbusClient
// is a CLASS, so every method (searchRanked, metricsDora, egressHead,
// getSessionTranscript, askStream, agents*, …) lives on its PROTOTYPE, not as
// an own enumerable property — only `ipc` is. `{ ...client }` copies own
// properties only, so it silently drops every method. `makeFakeClient` above
// builds a PLAIN OBJECT, whose methods ARE own properties, so it cannot
// reproduce that failure — every test using it passes whether or not a spread
// site actually forwards anything. This class reproduces the real shape so a
// wrapper that merely spreads (rather than naming and forwarding each member)
// fails loudly here.
class FakeClassClient {
  readonly calls: Record<string, unknown[]> = {};
  private record(name: string, args: unknown[]): void {
    this.calls[name] = args;
  }
  close(): Promise<void> {
    return Promise.resolve();
  }
  subscribeHitl(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeConnectorConfigChanged(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeEgressAppended(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeApprovalsChanged(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeIncidentAssembled(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  subscribeBriefingReady(): { dispose(): void } {
    return { dispose: () => undefined };
  }
  connectorListStatus(): Promise<unknown[]> {
    return Promise.resolve([]);
  }
  askStream(input: string, opts?: unknown): unknown {
    this.record("askStream", [input, opts]);
    return {
      streamId: "s1",
      cancel: async () => undefined,
      [Symbol.asyncIterator]: () => ({
        next: async () => ({ value: { type: "done", reply: "", sessionId: "" }, done: false }),
      }),
    };
  }
  cancelStream(streamId: string): Promise<{ ok: boolean }> {
    this.record("cancelStream", [streamId]);
    return Promise.resolve({ ok: true });
  }
  getSessionTranscript(
    params: { sessionId: string; limit?: number } = { sessionId: "" },
  ): Promise<{ sessionId: string; turns: never[]; hasMore: boolean }> {
    this.record("getSessionTranscript", [params]);
    return Promise.resolve({ sessionId: params.sessionId, turns: [], hasMore: false });
  }
  gatewayPing(): Promise<{
    version: string;
    uptime: number;
    agentLimits: { maxAgentDepth: number; maxToolCallsPerSession: number };
  }> {
    return Promise.resolve({
      version: "0.0.0-test",
      uptime: 1,
      agentLimits: { maxAgentDepth: 1, maxToolCallsPerSession: 1 },
    });
  }
  searchRanked(params?: unknown): Promise<unknown[]> {
    this.record("searchRanked", [params]);
    return Promise.resolve([{ name: "found.ts" }]);
  }
  metricsDora(params: unknown): Promise<unknown> {
    this.record("metricsDora", [params]);
    return Promise.resolve({ service: "checkout" });
  }
  egressHead(): Promise<{ head: string; count: number }> {
    return Promise.resolve({ head: "h", count: 3 });
  }
  agentsImpact(params: unknown): Promise<unknown> {
    this.record("agentsImpact", [params]);
    return Promise.resolve({ kind: "impact" });
  }
  agentsExpert(params: unknown): Promise<unknown> {
    this.record("agentsExpert", [params]);
    return Promise.resolve({ kind: "expert" });
  }
  agentsCatchup(params?: unknown): Promise<unknown> {
    this.record("agentsCatchup", [params]);
    return Promise.resolve({ kind: "catchup" });
  }
}

describe("activateWithDeps", () => {
  test("participant deps proxy the Gateway client, HITL stream registry, and active agent", async () => {
    let captured: ParticipantDeps | undefined;
    const f = makeFixture({ cfg: { askAgent: "researcher" } });
    f.deps.registerChatParticipant = ({ deps }) => {
      captured = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(captured).toBeDefined();
    expect(captured?.client()).toBeDefined();
    expect(() => captured?.registerStreamWithHitl("stream-x")).not.toThrow();
    expect(() => captured?.unregisterStreamWithHitl("stream-x")).not.toThrow();
    expect(captured?.agent()).toBe("researcher");
  });

  test("LM tools are registered once with a lazy client and the configured agent", async () => {
    let captured: LmToolsDeps | undefined;
    let registrations = 0;
    const f = makeFixture({ cfg: { askAgent: "ops" } });
    f.deps.registerLmTools = ({ deps }) => {
      registrations += 1;
      captured = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();
    expect(registrations).toBe(1);
    expect(captured?.client()).toBeDefined();
    expect(captured?.askAgent()).toBe("ops");
  });
});

describe("client wrappers forward to the real NimbusClient prototype (own-vs-prototype regression)", () => {
  test("the participant client wrapper forwards searchRanked/metricsDora/egressHead/briefs, not just askStream", async () => {
    const fake = new FakeClassClient();
    let captured: ParticipantDeps | undefined;
    const f = makeFixture({ openClient: async () => fake as unknown as ClientLike });
    f.deps.registerChatParticipant = (opts) => {
      captured = opts.deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    const client = captured?.client();
    if (client === undefined) throw new Error("participant client did not connect");

    // Each of these would throw "... is not a function" under a bare
    // `{ ...client }` spread, because none of them are own properties of a
    // real NimbusClient instance.
    await expect(client.searchRanked({ name: "q" })).resolves.toEqual([{ name: "found.ts" }]);
    await expect(client.metricsDora({ service: "s", since: "7d" })).resolves.toEqual({
      service: "checkout",
    });
    await expect(client.egressHead()).resolves.toEqual({ head: "h", count: 3 });
    await expect(
      client.briefs.impact({ fileOrPrUrl: "a.ts" }, { action: "a", files: [], omissions: [] }),
    ).resolves.toEqual({ kind: "impact" });

    // And each call actually reached the real instance with its real params —
    // not a stand-in that merely resolved without throwing.
    expect(fake.calls["searchRanked"]?.[0]).toEqual({ name: "q" });
    expect(fake.calls["metricsDora"]?.[0]).toEqual({ service: "s", since: "7d" });
    expect(fake.calls["agentsImpact"]?.[0]).toEqual({ fileOrPrUrl: "a.ts" });
  });

  test("the Ask-panel client wrapper forwards askStream and getSessionTranscript to the real instance", async () => {
    const fake = new FakeClassClient();
    const f = makeFixture({
      inputBoxAnswers: ["hi there"],
      openClient: async () => fake as unknown as ClientLike,
    });
    activateWithDeps(f.ctx, f.deps);
    await waitForConnect();

    // Creates the chat controller with the gated wrapper and drives askStream.
    await cmd(f, "nimbus.ask")();
    expect(fake.calls["askStream"]?.[0]).toBe("hi there");

    // Reuses the same controller/wrapper — proves getSessionTranscript, a
    // member the old spread silently dropped, is forwarded too.
    await cmd(f, "nimbus.openSession")("s9");
    const call = fake.calls["getSessionTranscript"]?.[0] as { sessionId: string } | undefined;
    expect(call?.sessionId).toBe("s9");
  });
});

describe("participant and LM-tool clients", () => {
  test("the participant gets no client while disconnected, and a forwarded retrieval search once connected", async () => {
    let offline: ParticipantDeps | undefined;
    const down = makeFixture({ openClient: disconnectedClient() });
    down.deps.registerChatParticipant = ({ deps }) => {
      offline = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(down.ctx, down.deps);
    await waitForConnect();
    expect(offline?.client()).toBeUndefined();
    teardown(down);

    const retrieval = {
      items: [],
      retrieval: { vectorRanked: true, reason: null, partial: null, backfill: null },
      notes: [],
    };
    const searchRankedWithRetrieval = vi.fn(async () => retrieval);
    let online: ParticipantDeps | undefined;
    const up = makeFixture({
      openClient: makeFakeClient({ searchRankedWithRetrieval } as never),
    });
    up.deps.registerChatParticipant = ({ deps }) => {
      online = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(up.ctx, up.deps);
    await waitForConnect();
    await expect(
      online?.client()?.searchRankedWithRetrieval({ name: "q", limit: 5 }),
    ).resolves.toBe(retrieval);
    expect(searchRankedWithRetrieval).toHaveBeenCalledWith({ name: "q", limit: 5 });
  });

  test("the LM tools get no client while disconnected, and a forwarded search once connected", async () => {
    let offline: LmToolsDeps | undefined;
    const down = makeFixture({ openClient: disconnectedClient() });
    down.deps.registerLmTools = ({ deps }) => {
      offline = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(down.ctx, down.deps);
    await waitForConnect();
    expect(offline?.client()).toBeUndefined();
    teardown(down);

    const searchRanked = vi.fn(async () => [{ name: "a.ts" }]);
    let online: LmToolsDeps | undefined;
    const up = makeFixture({ openClient: makeFakeClient({ searchRanked } as never) });
    up.deps.registerLmTools = ({ deps }) => {
      online = deps;
      return { dispose: () => undefined };
    };
    activateWithDeps(up.ctx, up.deps);
    await waitForConnect();
    await expect(online?.client()?.searchRanked({ name: "a" })).resolves.toEqual([
      { name: "a.ts" },
    ]);
    expect(searchRanked).toHaveBeenCalledWith({ name: "a" });
  });
});
