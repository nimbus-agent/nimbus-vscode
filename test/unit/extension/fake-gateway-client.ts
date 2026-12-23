// The Gateway client double activation is given, and the ways of opening it: connected, refused, or
// lost after the first connection.
import type { activateWithDeps } from "../../../src/extension.js";
import { replyHandle } from "./fake-ask-stream.js";

export type ActivateDeps = Parameters<typeof activateWithDeps>[1];
export type ClientLike = Awaited<ReturnType<NonNullable<ActivateDeps["openClient"]>>>;

export function makeFakeClient(overrides: Partial<ClientLike> = {}): () => Promise<ClientLike> {
  const base: ClientLike = {
    close: async () => undefined,
    subscribeHitl: () => ({ dispose: () => undefined }),
    subscribeConnectorConfigChanged: () => ({ dispose: () => undefined }),
    subscribeEgressAppended: () => ({ dispose: () => undefined }),
    subscribeApprovalsChanged: () => ({ dispose: () => undefined }),
    subscribeIncidentAssembled: () => ({ dispose: () => undefined }),
    subscribeBriefingReady: () => ({ dispose: () => undefined }),
    askStream: () => replyHandle(""),
    cancelStream: async () => ({ ok: true }),
    getSessionTranscript: async () => ({ sessionId: "", turns: [], hasMore: false }),
    connectorListStatus: async () => [],
    oncallNow: async () => ({
      status: "no_data",
      asOfMs: 0,
      query: null,
      resolvedVia: null,
      youAreOnCall: false,
      sources: [],
      shifts: [],
      next: [],
      known: [],
      gaps: [],
    }),
    gatewayPing: async () => ({
      version: "0.0.0-test",
      uptime: 60_000,
      agentLimits: { maxAgentDepth: 1, maxToolCallsPerSession: 1 },
    }),
  } as unknown as ClientLike;
  const merged = { ...base, ...overrides } as ClientLike;
  return async () => merged;
}

// An openClient that rejects, leaving the connection manager disconnected so
// connection.client() stays undefined (the "not connected" command paths).
export function disconnectedClient(): () => Promise<ClientLike> {
  return async () => {
    throw new Error("ECONNREFUSED");
  };
}

// Connects once, then refuses every later attempt — so a test can build state
// while connected and then lose the Gateway underneath it: nimbus.reconnect
// drops the live client before it re-dials, and the re-dial fails.
export function connectsOnce(client: () => Promise<ClientLike>): () => Promise<ClientLike> {
  let opened = false;
  return async () => {
    if (opened) throw new Error("ECONNREFUSED");
    opened = true;
    return await client();
  };
}
