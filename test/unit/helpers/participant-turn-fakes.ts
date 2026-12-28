// A chat turn: the response sink, the client, the dependencies and the request.

import { vi } from "vitest";
import type {
  CancellationLike,
  ChatResponseSink,
  CitationRef,
  ParticipantClientLike,
  ParticipantDeps,
  ParticipantRequest,
} from "../../../src/chat-participant/participant-types.js";
import type { ParticipantBriefs } from "../../../src/egress/gated-client.js";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";
import { streamOf } from "./stream-of.js";

// A capturing fake sink.
export function fakeSink(): {
  sink: ChatResponseSink;
  md: string[];
  progress: string[];
  citations: CitationRef[];
  buttons: Array<{ title: string; command: string }>;
} {
  const md: string[] = [];
  const progress: string[] = [];
  const citations: CitationRef[] = [];
  const buttons: Array<{ title: string; command: string }> = [];
  return {
    md,
    progress,
    citations,
    buttons,
    sink: {
      markdown: (t) => md.push(t),
      progress: (t) => progress.push(t),
      citation: (c) => citations.push(c),
      button: (title, command) => buttons.push({ title, command }),
    },
  };
}

export const noCancel: CancellationLike = {
  isCancelled: false,
  onCancelled: () => ({ dispose: () => undefined }),
};

export function fakeClient(
  over: Partial<Omit<ParticipantClientLike, "briefs">> & {
    briefs?: Partial<ParticipantBriefs>;
  } = {},
): ParticipantClientLike {
  const { briefs, ...rest } = over;
  return {
    askStream: () => streamOf([{ type: "done", reply: "hi", sessionId: "sess" }]),
    searchRanked: async () => [],
    // Default: a complete vector-ranked search with nothing to disclose, so existing cases keep
    // asserting the same output and only a test that opts in sees a note.
    searchRankedWithRetrieval: async () => ({
      items: [],
      retrieval: { vectorRanked: true, reason: null, partial: null, backfill: null },
      notes: [],
    }),
    briefs: {
      expert: async () => {
        throw new Error("expert not faked");
      },
      impact: async () => {
        throw new Error("impact not faked");
      },
      catchup: async () => {
        throw new Error("catchup not faked");
      },
      oncall: async () => {
        throw new Error("oncall not faked");
      },
      standup: async () => {
        throw new Error("standup not faked");
      },
      excellence: async () => {
        throw new Error("excellence not faked");
      },
      ...briefs,
    },
    metricsDora: async () => {
      throw new Error("metricsDora not faked");
    },
    egressHead: async () => {
      throw new Error("egressHead not faked");
    },
    ...rest,
  };
}

export function deps(over: Partial<ParticipantDeps> = {}): ParticipantDeps {
  return {
    client: () => fakeClient(),
    agent: () => "",
    citationLimit: 5,
    reconnectCommand: "nimbus.troubleshootConnection",
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    latch: createUnsupportedLatch(),
    now: () => 0,
    safeUrl: (u: string) => u,
    ...over,
  };
}

export function req(over: Partial<ParticipantRequest> = {}): ParticipantRequest {
  return { prompt: "why", attachments: [], ...over };
}

/** A request with nothing typed and nothing attached. */
export function bareRequest(over: Partial<ParticipantRequest>): ParticipantRequest {
  return { prompt: "", attachments: [], ...over };
}
