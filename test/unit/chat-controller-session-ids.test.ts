// The session id the client mints for a conversation.

import { describe, expect, test, vi } from "vitest";
import { createChatController } from "../../src/chat/chat-controller.js";
import {
  baseDeps,
  capturingPanel,
  fakeChatClient,
  postedTypes,
} from "./helpers/chat-controller-fakes.js";
import { spyLogger } from "./helpers/fake-loggers.js";
import { streamOf } from "./helpers/stream-of.js";

describe("ChatController — client-minted session ids", () => {
  // Gateway 12.7.4 answers a streamed Ask with done.sessionId "" and creates a
  // session only for an id the client supplies, so the controller mints one.
  function memStore(initial?: string): {
    store: { get(): string | undefined; set(id: string): Promise<void>; clear(): Promise<void> };
    writes: string[];
  } {
    let value = initial;
    const writes: string[] = [];
    return {
      writes,
      store: {
        get: () => value,
        set: async (id) => {
          value = id;
          writes.push(id);
        },
        clear: async () => {
          value = undefined;
        },
      },
    };
  }

  test("the first turn sends a minted id and stores it", async () => {
    const { store, writes } = memStore();
    const askStream = vi.fn((_p: string, _o?: { sessionId?: string }) =>
      streamOf([
        { type: "token", text: "hi" },
        { type: "done", reply: "", sessionId: "" },
      ]),
    );
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream }), {
        sessionStore: store,
        newSessionId: () => "minted-1",
      }),
    );
    await ctrl.start("hello");
    expect(askStream.mock.calls[0]?.[1]?.sessionId).toBe("minted-1");
    expect(writes).toEqual(["minted-1"]);
    expect(store.get()).toBe("minted-1");
  });

  test("a follow-up turn reuses the stored id and mints nothing", async () => {
    const { store } = memStore("existing");
    const askStream = vi.fn((_p: string, _o?: { sessionId?: string }) =>
      streamOf([
        { type: "token", text: "x" },
        { type: "done", reply: "", sessionId: "" },
      ]),
    );
    const newSessionId = vi.fn(() => "never");
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream }), { sessionStore: store, newSessionId }),
    );
    await ctrl.start("again");
    expect(askStream.mock.calls[0]?.[1]?.sessionId).toBe("existing");
    expect(newSessionId).not.toHaveBeenCalled();
  });

  test("an id the Gateway assigns replaces the minted one", async () => {
    const { store } = memStore();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "token", text: "x" },
              { type: "done", reply: "", sessionId: "gw-7" },
            ]),
        }),
        { sessionStore: store, newSessionId: () => "minted-2" },
      ),
    );
    await ctrl.start("q");
    expect(store.get()).toBe("gw-7");
  });

  test("newConversation then a turn mints a fresh id", async () => {
    const { store } = memStore("old");
    const askStream = vi.fn((_p: string, _o?: { sessionId?: string }) =>
      streamOf([
        { type: "token", text: "x" },
        { type: "done", reply: "", sessionId: "" },
      ]),
    );
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream }), {
        sessionStore: store,
        newSessionId: () => "fresh",
      }),
    );
    await ctrl.newConversation();
    await ctrl.start("q");
    expect(askStream.mock.calls[0]?.[1]?.sessionId).toBe("fresh");
    expect(store.get()).toBe("fresh");
  });

  test("a second start during the first is still refused", async () => {
    const { store } = memStore();
    const ctrl = createChatController(
      baseDeps(fakeChatClient(), { sessionStore: store, newSessionId: () => "m" }),
    );
    const p = ctrl.start("first");
    await expect(ctrl.start("second")).rejects.toThrow(/in progress/i);
    await ctrl.stop();
    await p;
  });

  test("a failed id write is logged and the reply still streams", async () => {
    const { panel, posted } = capturingPanel();
    const log = spyLogger();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "token", text: "hi" },
              { type: "done", reply: "", sessionId: "" },
            ]),
        }),
        {
          panel,
          log,
          sessionStore: {
            get: () => undefined,
            set: async () => {
              throw new Error("disk full");
            },
            clear: async () => undefined,
          },
          newSessionId: () => "m",
        },
      ),
    );
    await ctrl.start("q");
    await Promise.resolve();
    expect(postedTypes(posted)).toContain("token");
    expect(postedTypes(posted)).not.toContain("error");
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });

  test("a store that throws synchronously still lets the turn end", async () => {
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "token", text: "x" },
              { type: "done", reply: "", sessionId: "" },
            ]),
        }),
        {
          sessionStore: {
            get: () => undefined,
            set: () => {
              throw new Error("sync boom");
            },
            clear: async () => undefined,
          },
          newSessionId: () => "m",
        },
      ),
    );
    await ctrl.start("q");
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("a done carrying the minted id writes it once", async () => {
    const { store, writes } = memStore();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "token", text: "x" },
              { type: "done", reply: "", sessionId: "m" },
            ]),
        }),
        { sessionStore: store, newSessionId: () => "m" },
      ),
    );
    await ctrl.start("q");
    expect(writes).toEqual(["m"]);
  });

  test("a stream that fails to start stores no minted id", async () => {
    const { store, writes } = memStore();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () => {
            throw new Error("no socket");
          },
        }),
        { sessionStore: store, newSessionId: () => "m" },
      ),
    );
    await ctrl.start("q");
    expect(writes).toEqual([]);
  });

  test("Stop right after Send still records the minted id and ends the turn", async () => {
    const { store } = memStore();
    const onTurnEnded = vi.fn();
    const ctrl = createChatController(
      baseDeps(fakeChatClient(), { sessionStore: store, newSessionId: () => "m", onTurnEnded }),
    );
    const p = ctrl.start("q");
    await ctrl.stop();
    await p;
    expect(store.get()).toBe("m");
    expect(ctrl.isStreaming()).toBe(false);
    expect(onTurnEnded).toHaveBeenCalledTimes(1);
  });

  test("onTurnEnded fires once per finished turn", async () => {
    const onTurnEnded = vi.fn();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "token", text: "x" },
              { type: "done", reply: "", sessionId: "" },
            ]),
        }),
        { onTurnEnded },
      ),
    );
    await ctrl.start("q");
    expect(onTurnEnded).toHaveBeenCalledTimes(1);
  });

  test("the default minter produces a UUID", async () => {
    const { store } = memStore();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "token", text: "x" },
              { type: "done", reply: "", sessionId: "" },
            ]),
        }),
        { sessionStore: store },
      ),
    );
    await ctrl.start("q");
    expect(store.get()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});
