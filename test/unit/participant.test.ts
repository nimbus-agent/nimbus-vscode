import type { AskStreamHandle, AskStreamOptions, StreamEvent } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { runParticipantTurn } from "../../src/chat-participant/participant.js";
import type {
  CancellationLike,
  ChatResponseSink,
  CitationRef,
  ParticipantClientLike,
  ParticipantDeps,
  ParticipantRequest,
} from "../../src/chat-participant/participant-types.js";
import type { ParticipantBriefs } from "../../src/egress/gated-client.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

// A stream handle that yields a fixed list of events, then completes.
function streamOf(events: StreamEvent[], streamId = "s1"): AskStreamHandle {
  return {
    streamId,
    cancel: vi.fn(async () => undefined),
    [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
      let i = 0;
      return {
        async next(): Promise<IteratorResult<StreamEvent>> {
          if (i >= events.length) return { value: undefined as never, done: true };
          return { value: events[i++] as StreamEvent, done: false };
        },
      };
    },
  } as unknown as AskStreamHandle;
}

// A capturing fake sink.
function fakeSink(): {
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

const noCancel: CancellationLike = {
  isCancelled: false,
  onCancelled: () => ({ dispose: () => undefined }),
};

function fakeClient(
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

function deps(over: Partial<ParticipantDeps> = {}): ParticipantDeps {
  return {
    client: () => fakeClient(),
    registerStreamWithHitl: vi.fn(),
    unregisterStreamWithHitl: vi.fn(),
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

function req(over: Partial<ParticipantRequest> = {}): ParticipantRequest {
  return { prompt: "why", attachments: [], ...over };
}

describe("runParticipantTurn", () => {
  test("disconnected → friendly note + reconnect button, no stream started", async () => {
    const f = fakeSink();
    const result = await runParticipantTurn(
      req(),
      deps({ client: () => undefined }),
      f.sink,
      noCancel,
    );
    expect(f.md.join(" ")).toMatch(/connect/i);
    expect(f.buttons).toEqual([
      { title: expect.any(String), command: "nimbus.troubleshootConnection" },
    ]);
    expect(result).toEqual({});
  });

  test("streams token events into markdown and returns the session id", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () =>
        streamOf([
          { type: "token", text: "Hello " },
          { type: "token", text: "world" },
          { type: "done", reply: "Hello world", sessionId: "sess-1" },
        ]),
    });
    const result = await runParticipantTurn(
      req(),
      deps({ client: () => client }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toBe("Hello world");
    expect(result).toEqual({ sessionId: "sess-1" });
  });

  test("emits citations from the retrieval envelope", async () => {
    const f = fakeSink();
    const client = fakeClient({
      searchRankedWithRetrieval: async () => ({
        items: [{ name: "a.ts", service: "fs", score: 1, canonicalUrl: "file:///w/a.ts" }] as never,
        retrieval: { vectorRanked: true, reason: null, partial: null, backfill: null },
        notes: [],
      }),
    });
    await runParticipantTurn(
      req({ prompt: "auth flow" }),
      deps({ client: () => client }),
      f.sink,
      noCancel,
    );
    expect(f.citations).toEqual([{ label: "a.ts", target: "file:///w/a.ts" }]);
    // Nothing to disclose on a complete search: no note is added to an otherwise clean answer.
    expect(f.md.join("")).not.toContain("Search note");
  });

  test("the gateway's retrieval notes reach the user, after the citations they qualify", async () => {
    // The point of the whole chain: a keyword-only or mid-backfill result must not reach the reader
    // looking like a complete semantic one. Before this, the participant called `searchRanked`,
    // which cannot carry the disclosure at all.
    const f = fakeSink();
    const client = fakeClient({
      searchRankedWithRetrieval: async () => ({
        items: [{ name: "a.ts", service: "fs", score: 1, canonicalUrl: "file:///w/a.ts" }] as never,
        retrieval: { vectorRanked: false, reason: "warming", partial: null, backfill: null },
        notes: [
          "semantic ranking unavailable (the embedding model is still loading) — keyword-only results",
        ],
      }),
    });
    await runParticipantTurn(
      req({ prompt: "auth flow" }),
      deps({ client: () => client }),
      f.sink,
      noCancel,
    );
    expect(f.citations).toEqual([{ label: "a.ts", target: "file:///w/a.ts" }]);
    const md = f.md.join("");
    expect(md).toContain("Search note");
    expect(md).toContain("keyword-only results");
  });

  test("a failing citation search does not block the answer", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () =>
        streamOf([
          { type: "token", text: "answer" },
          { type: "done", reply: "answer", sessionId: "s" },
        ]),
      searchRankedWithRetrieval: async () => {
        throw new Error("index down");
      },
    });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.md.join("")).toContain("answer");
    expect(f.citations).toEqual([]);
  });

  test("threads priorSessionId into the stream options", async () => {
    const seen: AskStreamOptions[] = [];
    const client = fakeClient({
      askStream: (_input, opts) => {
        seen.push(opts ?? {});
        return streamOf([{ type: "done", reply: "", sessionId: "s2" }]);
      },
    });
    await runParticipantTurn(
      req({ priorSessionId: "prev" }),
      deps({ client: () => client }),
      fakeSink().sink,
      noCancel,
    );
    expect(seen[0]?.sessionId).toBe("prev");
  });

  test("passes the agent setting when non-empty", async () => {
    const seen: AskStreamOptions[] = [];
    const client = fakeClient({
      askStream: (_i, opts) => {
        seen.push(opts ?? {});
        return streamOf([{ type: "done", reply: "", sessionId: "s" }]);
      },
    });
    await runParticipantTurn(
      req(),
      deps({ client: () => client, agent: () => "coder" }),
      fakeSink().sink,
      noCancel,
    );
    expect(seen[0]?.agent).toBe("coder");
  });

  test("registers and unregisters the stream with HITL", async () => {
    const registerStreamWithHitl = vi.fn();
    const unregisterStreamWithHitl = vi.fn();
    const client = fakeClient({
      askStream: () =>
        streamOf(
          [
            { type: "token", text: "x" },
            { type: "done", reply: "x", sessionId: "s" },
          ],
          "stream-9",
        ),
    });
    await runParticipantTurn(
      req(),
      deps({ client: () => client, registerStreamWithHitl, unregisterStreamWithHitl }),
      fakeSink().sink,
      noCancel,
    );
    expect(registerStreamWithHitl).toHaveBeenCalledWith("stream-9");
    expect(unregisterStreamWithHitl).toHaveBeenCalledWith("stream-9");
  });

  test("a stream with no id is neither registered nor unregistered for HITL routing", async () => {
    const registerStreamWithHitl = vi.fn();
    const unregisterStreamWithHitl = vi.fn();
    const f = fakeSink();
    const client = fakeClient({
      askStream: () =>
        streamOf(
          [
            { type: "token", text: "x" },
            { type: "done", reply: "x", sessionId: "s" },
          ],
          "",
        ),
    });
    await runParticipantTurn(
      req(),
      deps({ client: () => client, registerStreamWithHitl, unregisterStreamWithHitl }),
      f.sink,
      noCancel,
    );
    expect(f.md[0]).toBe("x");
    expect(registerStreamWithHitl).not.toHaveBeenCalled();
    expect(unregisterStreamWithHitl).not.toHaveBeenCalled();
  });

  test("the active selection's own file is excluded from the citations", async () => {
    // Citing the file the user is already looking at is noise; the selection's
    // basename is the self-exclusion key.
    const f = fakeSink();
    const client = fakeClient({
      searchRankedWithRetrieval: async () => ({
        items: [
          { name: "session.ts", service: "fs", score: 2, canonicalUrl: "file:///w/src/session.ts" },
          { name: "token.ts", service: "fs", score: 1, canonicalUrl: "file:///w/src/token.ts" },
        ] as never,
        retrieval: { vectorRanked: true, reason: null, partial: null, backfill: null },
        notes: [],
      }),
    });
    await runParticipantTurn(
      req({
        prompt: "auth flow",
        selection: { path: "/home/dev/proj/src/session.ts", languageId: "ts", code: "x" },
      }),
      deps({ client: () => client }),
      f.sink,
      noCancel,
    );
    expect(f.citations).toEqual([{ label: "token.ts", target: "file:///w/src/token.ts" }]);
  });

  test("a blank question with attached code still streams, but runs no citation search", async () => {
    // The attachment makes the prompt non-empty, so the turn goes ahead — yet
    // there is no user text to search the index FOR, and searching "" would
    // return arbitrary rows dressed up as relevant citations.
    const searched = vi.fn(async () => ({
      items: [],
      retrieval: { vectorRanked: true, reason: null, partial: null, backfill: null },
      notes: [],
    }));
    const prompts: string[] = [];
    const f = fakeSink();
    const client = fakeClient({
      searchRankedWithRetrieval: searched,
      askStream: (input) => {
        prompts.push(input);
        return streamOf([{ type: "done", reply: "explained", sessionId: "s" }]);
      },
    });
    await runParticipantTurn(
      req({
        prompt: "   ",
        attachments: [{ path: "/home/dev/proj/src/a.ts", languageId: "ts", code: "const a = 1;" }],
      }),
      deps({ client: () => client }),
      f.sink,
      noCancel,
    );
    expect(searched).not.toHaveBeenCalled();
    expect(prompts).toEqual(["File: a.ts (ts)\n```ts\nconst a = 1;\n```"]);
    expect(f.md).toContain("explained");
  });

  test("aborts the stream signal when cancellation fires, then disposes the listener", async () => {
    let onCancel = (): void => undefined;
    const dispose = vi.fn();
    const cancel: CancellationLike = {
      isCancelled: false,
      onCancelled: (cb) => {
        onCancel = cb;
        return { dispose };
      },
    };
    let capturedSignal: AbortSignal | undefined;
    const client = fakeClient({
      askStream: (_i, opts) => {
        capturedSignal = opts?.signal;
        return streamOf([{ type: "done", reply: "", sessionId: "s" }]);
      },
    });
    await runParticipantTurn(req(), deps({ client: () => client }), fakeSink().sink, cancel);
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    onCancel();
    expect(capturedSignal?.aborted).toBe(true);
    // The turn already completed, so the listener must have been disposed.
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  test("an error event surfaces a message and logs it", async () => {
    const f = fakeSink();
    const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const client = fakeClient({
      askStream: () => streamOf([{ type: "error", code: "E", message: "kaboom" }]),
    });
    await runParticipantTurn(req(), deps({ client: () => client, log }), f.sink, noCancel);
    expect(f.md.join(" ")).toContain("kaboom");
    expect(log.error).toHaveBeenCalled();
  });

  test("a stream that ends with no content shows the no-LLM notice", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () => streamOf([{ type: "done", reply: "", sessionId: "" }]),
    });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.md.join(" ")).toMatch(/no answer|LLM provider|Gateway/i);
  });

  test("a thrown mid-stream error is surfaced, not swallowed", async () => {
    const f = fakeSink();
    const throwing = {
      streamId: "s1",
      cancel: vi.fn(async () => undefined),
      [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
        return {
          async next(): Promise<IteratorResult<StreamEvent>> {
            throw new Error("No LLM provider available");
          },
        };
      },
    } as unknown as AskStreamHandle;
    const client = fakeClient({ askStream: () => throwing });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.md.join(" ")).toContain("No LLM provider available");
  });

  test("empty prompt with no context nudges the user, no stream", async () => {
    const f = fakeSink();
    const askStream = vi.fn();
    await runParticipantTurn(
      req({ prompt: "   " }),
      deps({ client: () => fakeClient({ askStream }) }),
      f.sink,
      noCancel,
    );
    expect(askStream).not.toHaveBeenCalled();
    expect(f.md.join(" ")).toMatch(/ask me|\/incident/i);
  });

  test("a slash command routes to the ops handler, never askStream — bare /incident included", async () => {
    const f = fakeSink();
    const askStream = vi.fn();
    const catchup = vi.fn(async () => ({
      agentVersion: 1 as const,
      generatedAt: 1,
      latencyMs: 1,
      gaps: [],
      kind: "catchup" as const,
      query: { sinceMs: 86_400_000 },
      selfPersonId: null,
      involvement: {
        ownedServices: [],
        activeRepos: [],
        incidentServices: [],
        collaboratorPersonIds: [],
      },
      sections: [],
    }));
    await runParticipantTurn(
      req({ prompt: "", command: "incident" }),
      deps({ client: () => fakeClient({ askStream, briefs: { catchup } }) }),
      f.sink,
      noCancel,
    );
    expect(catchup).toHaveBeenCalled();
    expect(askStream).not.toHaveBeenCalled();
  });

  test("a done event with only a reply (no tokens) renders the reply, not the no-LLM notice", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () => streamOf([{ type: "done", reply: "the whole answer", sessionId: "s" }]),
    });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.md.join("")).toContain("the whole answer");
    expect(f.md.join(" ")).not.toMatch(/no answer|LLM provider/i);
  });

  test("a subTaskProgress event reports its status string", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () =>
        streamOf([
          { type: "subTaskProgress", subTaskId: "t1", status: "Searching the index…" },
          { type: "done", reply: "ok", sessionId: "s" },
        ]),
    });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.progress).toContain("Searching the index…");
  });

  test("a hitlBatch event reports the waiting-for-approval message", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () =>
        streamOf([
          { type: "hitlBatch", requestId: "r1", prompt: "allow?", details: {} },
          { type: "done", reply: "ok", sessionId: "s" },
        ]),
    });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.progress).toContain("Waiting for your approval…");
  });

  test("askStream throwing synchronously at start surfaces the couldn't-start message", async () => {
    const f = fakeSink();
    const client = fakeClient({
      askStream: () => {
        throw new Error("boom");
      },
    });
    await runParticipantTurn(req(), deps({ client: () => client }), f.sink, noCancel);
    expect(f.md.join(" ")).toContain("couldn't start the request");
  });

  test("cancellation suppresses the error message when the iterator throws", async () => {
    const f = fakeSink();
    const alreadyCancelled: CancellationLike = {
      isCancelled: true,
      onCancelled: () => ({ dispose: () => undefined }),
    };
    const throwing = {
      streamId: "s1",
      cancel: vi.fn(async () => undefined),
      [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
        return {
          async next(): Promise<IteratorResult<StreamEvent>> {
            throw new Error("aborted mid-stream");
          },
        };
      },
    } as unknown as AskStreamHandle;
    const client = fakeClient({ askStream: () => throwing });
    const result = await runParticipantTurn(
      req(),
      deps({ client: () => client }),
      f.sink,
      alreadyCancelled,
    );
    expect(f.md.join(" ")).not.toMatch(/ran into a problem/);
    expect(result).toEqual({});
  });
});

describe("egress delta footer", () => {
  function headSeq(counts: number[]): () => Promise<{ head: string; count: number }> {
    let i = 0;
    return async () => {
      const count = counts[Math.min(i, counts.length - 1)] ?? 0;
      i += 1;
      return { head: "h", count };
    };
  }

  test("a free-form answer reports rows appended during the turn", async () => {
    const f = fakeSink();
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({ client: () => fakeClient({ egressHead: headSeq([5, 7]) }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toContain("2 rows appended");
  });

  test("a zero delta says nothing left the machine", async () => {
    const f = fakeSink();
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({ client: () => fakeClient({ egressHead: headSeq([5, 5]) }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toContain("nothing left this machine");
  });

  test("a failing egressHead suppresses the footer without breaking the answer", async () => {
    const f = fakeSink();
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({
        client: () =>
          fakeClient({
            egressHead: async () => {
              throw new Error("no ledger");
            },
          }),
      }),
      f.sink,
      noCancel,
    );
    expect(f.md.join(" ")).toContain("hi"); // the answer still rendered
    expect(f.md.join(" ")).not.toContain("Egress:");
  });

  test("a ledger that fails only AFTER the answer drops the footer rather than guessing", async () => {
    // The "before" read succeeded, so the turn had a baseline — but with no
    // "after" count there is no delta to state, and a guessed zero would be the
    // one false receipt this footer exists to prevent.
    const f = fakeSink();
    const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    let reads = 0;
    await runParticipantTurn(
      req({ prompt: "q" }),
      deps({
        log,
        client: () =>
          fakeClient({
            egressHead: async () => {
              reads += 1;
              if (reads === 1) return { head: "h", count: 5 };
              throw new Error("ledger locked");
            },
          }),
      }),
      f.sink,
      noCancel,
    );
    expect(reads).toBe(2);
    expect(f.md.join(" ")).toContain("hi");
    expect(f.md.join(" ")).not.toContain("Egress:");
    expect(log.warn).toHaveBeenCalledWith("participant: egressHead (after) failed: ledger locked");
  });

  test("ops commands get the footer too", async () => {
    const f = fakeSink();
    const catchup = vi.fn(async () => ({
      agentVersion: 1 as const,
      generatedAt: 1,
      latencyMs: 1,
      gaps: [],
      kind: "catchup" as const,
      query: { sinceMs: 86_400_000 },
      selfPersonId: null,
      involvement: {
        ownedServices: [],
        activeRepos: [],
        incidentServices: [],
        collaboratorPersonIds: [],
      },
      sections: [],
    }));
    await runParticipantTurn(
      req({ prompt: "", command: "incident" }),
      deps({ client: () => fakeClient({ briefs: { catchup }, egressHead: headSeq([1, 2]) }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).toContain("1 row appended");
  });
});

describe("runParticipantTurn: the day briefs", () => {
  const dayDeps = {
    latch: { get: () => undefined, set: vi.fn(), delete: vi.fn(), clear: vi.fn() },
    now: () => 0,
    safeUrl: (u: string) => u,
  };

  test("a usage answer sends nothing and prints no egress footer", async () => {
    const f = fakeSink();
    const head = vi.fn(async () => ({ head: "h", count: 3 }));
    await runParticipantTurn(
      req({ prompt: "2d", command: "standup" }),
      deps({ ...dayDeps, client: () => fakeClient({ egressHead: head }) }),
      f.sink,
      noCancel,
    );
    expect(f.md.join("")).not.toContain("Egress:");
  });

  test("a turn cancelled while the brief waits prints no egress footer", async () => {
    const f = fakeSink();
    let fire: () => void = () => undefined;
    let cancelled = false;
    const cancel: CancellationLike = {
      get isCancelled() {
        return cancelled;
      },
      onCancelled: (cb) => {
        fire = () => {
          cancelled = true;
          cb();
        };
        return { dispose: () => undefined };
      },
    };
    const client = fakeClient({
      egressHead: async () => ({ head: "h", count: 3 }),
      briefs: { standup: () => new Promise(() => undefined) },
    });
    const turn = runParticipantTurn(
      req({ prompt: "", command: "standup" }),
      deps({ ...dayDeps, client: () => client }),
      f.sink,
      cancel,
    );
    await new Promise((r) => setTimeout(r, 0));
    fire();
    await turn;
    expect(f.md).toEqual([]);
  });

  test("a sent brief is followed by the egress footer", async () => {
    const f = fakeSink();
    let count = 3;
    const client = fakeClient({
      egressHead: async () => ({ head: "h", count: count++ }),
      briefs: {
        excellence: async () =>
          ({
            agentVersion: 1,
            generatedAt: 0,
            latencyMs: 0,
            gaps: [],
            kind: "excellence",
          }) as never,
      },
    });
    await runParticipantTurn(
      req({ prompt: "", command: "excellence" }),
      deps({ ...dayDeps, client: () => client }),
      f.sink,
      noCancel,
    );
    expect(f.md.at(-1)).toContain("Egress: 1 row");
  });

  test("the empty-prompt hint names the day briefs", async () => {
    const f = fakeSink();
    await runParticipantTurn(req({ prompt: "" }), deps(dayDeps), f.sink, noCancel);
    expect(f.md.join("")).toContain("`/oncall`");
    expect(f.md.join("")).toContain("`/standup`");
    expect(f.md.join("")).toContain("`/excellence`");
  });
});
