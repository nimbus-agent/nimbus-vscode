// The session commands: rename, pin, search, export and clear, and how a reset treats a reply in flight.

import { describe, expect, test, vi } from "vitest";
import { activateWithDeps } from "../../../src/extension.js";
import type { SessionSummary as SessionRow } from "../../../src/sidebar/sessions.js";
import { cmd, flush, makeFixture, waitForConnect } from "./activation-fixture.js";
import { type ClientLike, disconnectedClient, makeFakeClient } from "./fake-gateway-client.js";

describe("activateWithDeps", () => {
  describe("session commands", () => {
    const row = (sessionId: string, extra: Partial<SessionRow> = {}): { payload: SessionRow } => ({
      payload: {
        sessionId,
        lastWriteAt: 1,
        chunkCount: 2,
        title: null,
        pinned: false,
        pinnedAt: null,
        ...extra,
      },
    });
    const ACTIVE_SESSION_KEY = "nimbus.activeSessionId";

    test("registers the seven session commands", async () => {
      const f = makeFixture({});
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      for (const id of [
        "nimbus.renameSession",
        "nimbus.pinSession",
        "nimbus.unpinSession",
        "nimbus.searchInSession",
        "nimbus.exportSession",
        "nimbus.clearSession",
        "nimbus.clearAllSessions",
      ]) {
        expect(f.commandHandlers.has(id), `command ${id} missing`).toBe(true);
      }
    });

    test("a session command returns its promise, so the caller can await it", async () => {
      const sessionSetPinned = vi.fn(async () => ({ ok: true }));
      const f = makeFixture({
        openClient: makeFakeClient({ sessionSetPinned } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      const result = cmd(f, "nimbus.pinSession")(row("s1"));
      expect(result).toBeInstanceOf(Promise);
      await result;
      expect(sessionSetPinned).toHaveBeenCalledWith({ sessionId: "s1", pinned: true });
    });

    test("from the palette, Pin offers a Quick Pick of unpinned sessions and pins the chosen one", async () => {
      const s1 = row("s1").payload;
      const sessionList = vi.fn(async () => ({
        sessions: [s1, row("s2", { pinned: true, pinnedAt: 5 }).payload],
      }));
      const sessionSetPinned = vi.fn(async () => ({ ok: true }));
      const f = makeFixture({
        openClient: makeFakeClient({
          sessionList,
          sessionSetPinned,
        } as unknown as Partial<ClientLike>),
        quickPickAnswers: [{ label: "Session s1", session: s1 }],
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.pinSession")();
      const offered = vi.mocked(f.deps.window.showQuickPick).mock.calls[0]?.[0] as
        | Array<{ label: string }>
        | undefined;
      expect(offered?.map((p) => p.label)).toEqual(["Session s1"]);
      expect(sessionSetPinned).toHaveBeenCalledWith({ sessionId: "s1", pinned: true });
    });

    test("a session command while disconnected says so and prompts for nothing", async () => {
      const f = makeFixture({ openClient: disconnectedClient() });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.renameSession")();
      expect(f.errorMessages).toContain("Nimbus: not connected to Gateway.");
      expect(f.deps.window.showQuickPick).not.toHaveBeenCalled();
    });

    test("Export opens the transcript as an untitled Markdown buffer", async () => {
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "abcdef123456",
        turns: [{ role: "user", text: "hi", timestamp: 0 }],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
      });
      const opened: Array<{ fileName: string; content: string }> = [];
      f.deps.openUntitled = async (o) => {
        opened.push(o);
      };
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.exportSession")(row("abcdef123456"));
      expect(getSessionTranscript).toHaveBeenCalledWith({ sessionId: "abcdef123456", limit: 500 });
      expect(opened).toHaveLength(1);
      expect(opened[0]?.fileName).toMatch(/^session-.+\.md$/);
      expect(opened[0]?.content).toContain("hi");
    });

    test("nimbus.openSession reveals an already-open chat panel", async () => {
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "s5",
        turns: [],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.newConversation")(); // the panel exists...
      const before = f.panelRevealedCount;
      await cmd(f, "nimbus.openSession")("s5"); // ...possibly behind another tab
      expect(f.panelRevealedCount).toBeGreaterThan(before);
      expect(getSessionTranscript).toHaveBeenCalled();
    });

    test("accepting a search hit opens that session and reveals the panel", async () => {
      const sessionRecall = vi.fn(async () => ({
        chunks: [{ role: "assistant", chunkText: "the answer", createdAt: 0, distance: 0 }],
      }));
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "s7",
        turns: [],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({
          sessionRecall,
          getSessionTranscript,
        } as unknown as Partial<ClientLike>),
        inputBoxAnswers: ["answer"],
        quickPickAnswers: [{ label: "the answer", session: row("s7").payload }],
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.newConversation")();
      const before = f.panelRevealedCount;
      await cmd(f, "nimbus.searchInSession")(row("s7"));
      expect(sessionRecall).toHaveBeenCalledWith({ sessionId: "s7", query: "answer", topK: 8 });
      const call = getSessionTranscript.mock.calls.at(-1) as unknown as
        | [{ sessionId: string }]
        | undefined;
      expect(call?.[0].sessionId).toBe("s7");
      expect(f.panelRevealedCount).toBeGreaterThan(before);
    });

    test("clearing the current session with no panel clears the store and opens nothing", async () => {
      const sessionClear = vi.fn(async () => ({ cleared: 1 }));
      const f = makeFixture({
        openClient: makeFakeClient({ sessionClear } as unknown as Partial<ClientLike>),
        warnMessageClicks: ["Clear"],
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.clearSession")(row("s1"));
      expect(sessionClear).toHaveBeenCalledWith({ sessionId: "s1" });
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBeUndefined();
      expect(f.webviewMessageHandlers).toHaveLength(0); // no controller, so no panel
      expect(f.panelRevealedCount).toBe(0);
    });

    test("clearing another session leaves the current one alone", async () => {
      const sessionClear = vi.fn(async () => ({ cleared: 1 }));
      const f = makeFixture({
        openClient: makeFakeClient({ sessionClear } as unknown as Partial<ClientLike>),
        warnMessageClicks: ["Clear"],
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.clearSession")(row("s2"));
      expect(sessionClear).toHaveBeenCalledWith({ sessionId: "s2" });
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBe("s1");
    });

    test("clearing the current session mid-reply still resets and clears when the cancel rejects", async () => {
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel: vi.fn(async () => {
          throw new Error("socket closed");
        }),
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const sessionClear = vi.fn(async () => ({ cleared: 1 }));
      const f = makeFixture({
        inputBoxAnswers: ["hi"],
        panelVisible: true,
        panelActive: true,
        openClient: makeFakeClient({ askStream, sessionClear } as unknown as Partial<ClientLike>),
        warnMessageClicks: ["Clear"],
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")(); // a reply in flight; never resolves
      await flush();
      expect(askStream).toHaveBeenCalledTimes(1);
      await cmd(f, "nimbus.clearSession")(row("s1"));
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBeUndefined();
      expect(sessionClear).toHaveBeenCalledWith({ sessionId: "s1" });
      expect(f.outputAppendLines.some((l) => l.includes("socket closed"))).toBe(true);
    });

    test("New Conversation still resets when cancelling the in-flight reply rejects", async () => {
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel: vi.fn(async () => {
          throw new Error("socket closed");
        }),
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const f = makeFixture({
        inputBoxAnswers: ["hi"],
        panelVisible: true,
        panelActive: true,
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")();
      await flush();
      await expect(cmd(f, "nimbus.newConversation")()).resolves.toBeUndefined();
      expect(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY)).toBeUndefined();
      expect(f.postedToWebview).toContainEqual({ type: "reset" });
    });

    test("closing the chat panel mid-reply stops the reply", async () => {
      const cancel = vi.fn(async () => undefined);
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel,
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const f = makeFixture({
        inputBoxAnswers: ["hi"],
        panelVisible: true,
        panelActive: true,
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")();
      await flush();
      expect(askStream).toHaveBeenCalledTimes(1);
      f.disposeChatPanel();
      await flush();
      expect(cancel).toHaveBeenCalledTimes(1);
    });

    test("closing the panel mid-reply logs a failed stop at debug and still drops the controller", async () => {
      const askStream = vi.fn(() => ({
        streamId: "s-live",
        cancel: vi.fn(async () => {
          throw new Error("socket closed");
        }),
        [Symbol.asyncIterator]: () => ({
          next: async () => await new Promise<never>(() => undefined),
        }),
      }));
      const f = makeFixture({
        inputBoxAnswers: ["hi", "again"],
        panelVisible: true,
        panelActive: true,
        cfg: { logLevel: "debug" },
        openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      cmd(f, "nimbus.ask")();
      await flush();
      f.disposeChatPanel();
      await flush();
      expect(
        f.outputAppendLines.some((l) => l.includes("[debug]") && l.includes("socket closed")),
      ).toBe(true);
      // The controller went with the panel: the next Ask builds a fresh one.
      expect(f.webviewMessageHandlers).toHaveLength(1);
      cmd(f, "nimbus.ask")();
      await flush();
      expect(f.webviewMessageHandlers).toHaveLength(2);
    });

    test("opening the session the panel already shows only reveals it", async () => {
      const getSessionTranscript = vi.fn(async () => ({
        sessionId: "s5",
        turns: [],
        hasMore: false,
      }));
      const f = makeFixture({
        openClient: makeFakeClient({ getSessionTranscript } as unknown as Partial<ClientLike>),
      });
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.openSession")("s5"); // resumes s5: now the current session
      const calls = getSessionTranscript.mock.calls.length;
      const before = f.panelRevealedCount;
      await cmd(f, "nimbus.openSession")("s5");
      expect(getSessionTranscript).toHaveBeenCalledTimes(calls); // no second resume
      expect(f.panelRevealedCount).toBeGreaterThan(before);
    });

    test("clear-all resets the current unpinned session before clearing", async () => {
      const order: string[] = [];
      const sessionList = vi.fn(async () => ({
        sessions: [row("s1").payload, row("s2", { pinned: true, pinnedAt: 3 }).payload],
      }));
      const f = makeFixture({
        warnMessageClicks: ["Clear"],
        openClient: makeFakeClient({
          sessionList,
          sessionClear: vi.fn(async () => {
            order.push(`clear:${String(f.ctx.workspaceState.get(ACTIVE_SESSION_KEY))}`);
            return { cleared: 1, keptPinned: 1 };
          }),
        } as unknown as Partial<ClientLike>),
      });
      await f.ctx.workspaceState.update(ACTIVE_SESSION_KEY, "s1");
      activateWithDeps(f.ctx, f.deps);
      await waitForConnect();
      await cmd(f, "nimbus.clearAllSessions")();
      expect(order).toEqual(["clear:undefined"]);
      expect(f.infoMessages).toContain("Nimbus: sessions cleared — kept 1 pinned");
    });
  });
});
