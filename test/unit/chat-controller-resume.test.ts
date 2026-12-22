// Resuming a stored session: hydration, stale transcripts and replies from a superseded stream.

import { type AskStreamHandle, MockClient, type StreamEvent } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { type ChatClientLike, createChatController } from "../../src/chat/chat-controller.js";
import {
  baseDeps,
  capturingPanel,
  fakeChatClient,
  pendingStream,
  postedTypes,
} from "./helpers/chat-controller-fakes.js";

describe("ChatController", () => {
  test("resume sets the session, resets the panel, then hydrates the transcript", async () => {
    const set = vi.fn(async () => undefined);
    const getSessionTranscript = vi.fn(async () => ({
      sessionId: "s9",
      turns: [{ role: "user" as const, text: "hi", timestamp: 1 }],
      hasMore: false,
    }));
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ getSessionTranscript }), {
        panel,
        sessionStore: { get: () => undefined, set, clear: async () => undefined },
      }),
    );
    await ctrl.resume("s9", 50);
    expect(set).toHaveBeenCalledWith("s9");
    // "attachments" (empty) first: attachments are session-scoped, so
    // resuming a DIFFERENT session clears them, exactly as newConversation()
    // already does — a stale chip from the session being left would
    // otherwise be sent on the next turn in session s9.
    expect(postedTypes(posted)).toEqual(["attachments", "reset", "hydrate"]);
    expect(getSessionTranscript).toHaveBeenCalledWith({ sessionId: "s9", limit: 50 });
  });

  test("resume cancels an in-flight stream before switching sessions", async () => {
    const { handle, cancel } = pendingStream();
    const { panel } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => handle }), { panel }),
    );
    const p = ctrl.start("hi");
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);
    await ctrl.resume("s2", 10);
    expect(cancel).toHaveBeenCalled();
    expect(ctrl.isStreaming()).toBe(false);
    await p;
  });

  test("a superseded stream's late done does not clobber the resumed session", async () => {
    // A stream that emits done(sessionId:"old") only after cancel() releases it.
    let release = (): void => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const handle = {
      streamId: "s1",
      cancel: vi.fn(async () => release()),
      [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
        let sent = false;
        return {
          async next(): Promise<IteratorResult<StreamEvent>> {
            if (sent) return { value: undefined as never, done: true };
            await gate;
            sent = true;
            return { value: { type: "done", reply: "", sessionId: "old" }, done: false };
          },
        };
      },
    } as unknown as AskStreamHandle;
    const set = vi.fn(async (_id: string) => undefined);
    const { panel } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => handle }), {
        panel,
        sessionStore: { get: () => undefined, set, clear: async () => undefined },
      }),
    );
    const p = ctrl.start("hi");
    await Promise.resolve();
    await ctrl.resume("new", 10);
    await p;
    const written = set.mock.calls.map((c) => c[0]);
    expect(written).toContain("new");
    expect(written).not.toContain("old");
  });

  test("a superseded stream's late event does not clobber the newly active stream", async () => {
    // Stream A blocks until manually released, independent of cancel(), so the
    // test controls exactly when A's late event is delivered relative to B
    // starting — reproducing the race where A's teardown runs after B is active.
    let releaseA = (): void => undefined;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const handleA = {
      streamId: "sA",
      cancel: vi.fn(async () => undefined),
      [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
        let sent = false;
        return {
          async next(): Promise<IteratorResult<StreamEvent>> {
            if (sent) return { value: undefined as never, done: true };
            await gateA;
            sent = true;
            return { value: { type: "token", text: "late-from-A" }, done: false };
          },
        };
      },
    } as unknown as AskStreamHandle;
    const { handle: handleB, cancel: cancelB } = pendingStream("sB");

    let call = 0;
    const askStream = vi.fn(() => (call++ === 0 ? handleA : handleB));
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(baseDeps(fakeChatClient({ askStream }), { panel }));

    const pA = ctrl.start("hi");
    await Promise.resolve();
    await ctrl.stop(); // supersedes A: active becomes undefined, A.cancel() is called
    const pB = ctrl.start("bye"); // active becomes handleB
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);

    // Now let A's late event arrive, after B is already the active stream.
    releaseA();
    await pA;

    expect(ctrl.isStreaming()).toBe(true); // still B — A's teardown must not clear it
    expect(postedTypes(posted)).not.toContain("token"); // A's late event was never posted
    expect(postedTypes(posted)).toEqual(["userMessage", "cancelled", "userMessage"]);

    await ctrl.stop();
    await pB;
    expect(cancelB).toHaveBeenCalledTimes(1);
  });

  test("resume posts an empty state when the transcript load fails", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          getSessionTranscript: async () => {
            throw new Error("nope");
          },
        }),
        { panel },
      ),
    );
    await ctrl.resume("s3", 5);
    // "attachments" (empty) first — see the matching comment above.
    expect(postedTypes(posted)).toEqual(["attachments", "reset", "emptyState"]);
  });

  test("rehydrateIfNeeded posts emptyState when there is no stored session", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(baseDeps(new MockClient(), { panel }));
    await ctrl.rehydrateIfNeeded(50);
    expect(postedTypes(posted)).toContain("emptyState");
  });

  test("rehydrateIfNeeded hydrates the stored transcript turns", async () => {
    const { panel, posted } = capturingPanel();
    const turns = [{ role: "user" as const, text: "hi", timestamp: 1 }];
    const client: ChatClientLike = {
      askStream: () => new MockClient().askStream(""),
      cancelStream: async () => ({ ok: true }),
      getSessionTranscript: async () => ({ sessionId: "s", turns, hasMore: false }),
    };
    const ctrl = createChatController(
      baseDeps(client, {
        panel,
        sessionStore: { get: () => "s", set: async () => undefined, clear: async () => undefined },
      }),
    );
    await ctrl.rehydrateIfNeeded(50);
    const hydrate = posted.find((m) => (m as { type: string }).type === "hydrate") as
      | { turns: unknown[] }
      | undefined;
    expect(hydrate?.turns).toEqual(turns);
  });

  test("rehydrateIfNeeded does not post while a stream is active", async () => {
    // On a fresh panel the webview posts "ready" mid-stream, which drives
    // onReady -> rehydrateIfNeeded. That must NOT run: its emptyState/hydrate
    // would clobber the live conversation the buffered stream just delivered.
    const { handle } = pendingStream();
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => handle }), { panel }),
    );
    const p = ctrl.start("hi");
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);

    await ctrl.rehydrateIfNeeded(50);

    expect(postedTypes(posted)).not.toContain("emptyState");
    expect(postedTypes(posted)).not.toContain("hydrate");

    await ctrl.stop();
    await p;
  });

  test("rehydrateIfNeeded aborts if a stream starts while the transcript is loading", async () => {
    // TOCTOU: the synchronous guard passes (no active stream), then start() sets
    // `active` during the getSessionTranscript await. The resolved hydrate must
    // not post over the now-live stream.
    let releaseTranscript = (): void => undefined;
    const gate = new Promise<void>((r) => {
      releaseTranscript = r;
    });
    const client: ChatClientLike = {
      askStream: () => pendingStream("sX").handle,
      cancelStream: async () => ({ ok: true }),
      getSessionTranscript: async () => {
        await gate;
        return {
          sessionId: "s",
          turns: [{ role: "user" as const, text: "old", timestamp: 1 }],
          hasMore: false,
        };
      },
    };
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(client, {
        panel,
        sessionStore: { get: () => "s", set: async () => undefined, clear: async () => undefined },
      }),
    );
    const pRehydrate = ctrl.rehydrateIfNeeded(50); // passes sync guard, awaits transcript
    await Promise.resolve();
    const pStart = ctrl.start("hi"); // sets active during the await
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);
    releaseTranscript();
    await pRehydrate;
    expect(postedTypes(posted)).not.toContain("hydrate");
    await ctrl.stop();
    await pStart;
  });

  test("a stale resume transcript does not overwrite a newer resumed session", async () => {
    // Two resume()s race: resume("A") is slow to load; resume("B") starts before
    // A resolves. Both pass the active guard (resume clears `active`), so A's
    // late transcript must be invalidated by session generation, not posted.
    let releaseA = (): void => undefined;
    let releaseB = (): void => undefined;
    const gateA = new Promise<void>((r) => {
      releaseA = r;
    });
    const gateB = new Promise<void>((r) => {
      releaseB = r;
    });
    const client: ChatClientLike = {
      askStream: () => pendingStream().handle,
      cancelStream: async () => ({ ok: true }),
      getSessionTranscript: async ({ sessionId }) => {
        await (sessionId === "A" ? gateA : gateB);
        return {
          sessionId,
          turns: [{ role: "user" as const, text: `turns-${sessionId}`, timestamp: 1 }],
          hasMore: false,
        };
      },
    };
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(client, {
        panel,
        sessionStore: {
          get: () => undefined,
          set: async () => undefined,
          clear: async () => undefined,
        },
      }),
    );
    const pA = ctrl.resume("A", 50);
    await Promise.resolve();
    await Promise.resolve();
    const pB = ctrl.resume("B", 50);
    await Promise.resolve();
    await Promise.resolve();
    releaseB();
    await pB;
    releaseA();
    await pA;
    const hydrates = posted.filter((m) => (m as { type: string }).type === "hydrate") as Array<{
      turns: Array<{ text: string }>;
    }>;
    const postedStaleA = hydrates.some((h) => h.turns.some((t) => t.text === "turns-A"));
    expect(postedStaleA).toBe(false);
  });

  test("rehydrateIfNeeded falls back to emptyState when the transcript fetch fails", async () => {
    const { panel, posted } = capturingPanel();
    const warn = vi.fn();
    const client: ChatClientLike = {
      askStream: () => new MockClient().askStream(""),
      cancelStream: async () => ({ ok: true }),
      getSessionTranscript: async () => {
        throw new Error("boom");
      },
    };
    const ctrl = createChatController(
      baseDeps(client, {
        panel,
        sessionStore: { get: () => "s", set: async () => undefined, clear: async () => undefined },
        log: { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() },
      }),
    );
    await ctrl.rehydrateIfNeeded(50);
    expect(postedTypes(posted)).toContain("emptyState");
    expect(warn).toHaveBeenCalled();
  });

  test("a failed transcript load for a superseded resume posts no empty state", async () => {
    // The failure arm of hydrate() has its own supersede check: the user has
    // already moved on (here, to a new conversation), so an "emptyState" for
    // the session they left must not paint over the fresh one.
    let failTranscript = (): void => undefined;
    const gate = new Promise<void>((r) => {
      failTranscript = r;
    });
    const warn = vi.fn();
    const client = fakeChatClient({
      getSessionTranscript: async () => {
        await gate;
        throw new Error("transcript gone");
      },
    });
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(client, { panel, log: { error: vi.fn(), warn, info: vi.fn(), debug: vi.fn() } }),
    );
    const pResume = ctrl.resume("old", 50);
    await Promise.resolve();
    await Promise.resolve();
    await ctrl.newConversation();
    failTranscript();
    await pResume;
    expect(postedTypes(posted)).toEqual(["attachments", "reset", "attachments", "reset"]);
    // Still logged: the failure is real, it is only no longer worth showing.
    expect(warn).toHaveBeenCalledWith("getSessionTranscript failed: transcript gone");
  });
});
