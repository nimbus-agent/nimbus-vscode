import type { AskStreamHandle, StreamEvent } from "@nimbus-dev/client";
import { MockClient } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import { type ChatClientLike, createChatController } from "../../src/chat/chat-controller.js";
import { createNoopChatPanel } from "../../src/chat/chat-panel.js";
import {
  baseDeps,
  capturingPanel,
  fakeChatClient,
  pendingStream,
  postedTypes,
} from "./helpers/chat-controller-fakes.js";
import { spyLogger } from "./helpers/fake-loggers.js";
import { streamOf } from "./helpers/stream-of.js";

// A stream handle whose cancel() itself stays unresolved (awaiting the same
// gate as the iterator) until the test calls releaseCancel(). Unlike
// pendingStream() — whose cancel() resolves as soon as its synchronous release()
// call runs, i.e. almost immediately — this lets a test observe state WHILE
// cancel() is still genuinely in flight, over multiple microtask turns.
function pendingCancelStream(streamId = "s1"): {
  handle: AskStreamHandle;
  releaseCancel: () => void;
} {
  let releaseCancel = (): void => undefined;
  const gate = new Promise<void>((r) => {
    releaseCancel = r;
  });
  const handle = {
    streamId,
    cancel: vi.fn(async () => {
      await gate;
    }),
    [Symbol.asyncIterator](): AsyncIterator<never> {
      return {
        async next(): Promise<IteratorResult<never>> {
          await gate;
          return { value: undefined as never, done: true };
        },
      };
    },
  };
  return { handle: handle as unknown as AskStreamHandle, releaseCancel };
}

describe("ChatController", () => {
  test("askStream messages get translated to webview postMessage", async () => {
    const panel = createNoopChatPanel();
    const posted: unknown[] = [];
    panel.postMessage = vi.fn(async (msg) => {
      posted.push(msg);
      return true;
    });
    const client = new MockClient({ streamTokens: ["a", "b"], reply: "ab" });
    const ctrl = createChatController({
      client,
      panel,
      sessionStore: {
        get: () => undefined,
        set: async () => undefined,
        clear: async () => undefined,
      },
      registerStreamWithHitl: () => undefined,
      unregisterStreamWithHitl: () => undefined,
      log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      readFile: () => undefined,
    });
    await ctrl.start("hi");
    const types = posted.map((m) => (m as { type: string }).type);
    expect(types).toContain("userMessage");
    expect(types).toContain("token");
    expect(types).toContain("done");
  });

  test("a stream error event posts an error message and logs it", async () => {
    const { panel, posted } = capturingPanel();
    const log = spyLogger();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () => streamOf([{ type: "error", code: "E_BOOM", message: "kaboom" }]),
        }),
        { panel, log },
      ),
    );
    await ctrl.start("hi");
    const err = posted.find((m) => (m as { type: string }).type === "error") as
      | { message?: string }
      | undefined;
    expect(err?.message).toBe("kaboom");
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("kaboom"));
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("surfaces a thrown stream error as an error message in the panel", async () => {
    // The Gateway agent can fail mid-stream (e.g. "No LLM provider available"),
    // which the client surfaces by throwing from the async iterator rather than
    // yielding an error event. That must still reach the user as a visible turn.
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
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => throwing }), { panel }),
    );
    await ctrl.start("hi");
    const err = posted.find((m) => (m as { type: string }).type === "error") as
      | { message?: string }
      | undefined;
    expect(err?.message).toContain("No LLM provider available");
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("shows a no-answer notice when the stream ends without producing content", async () => {
    // A Gateway with no working model can complete the stream immediately with
    // an empty reply and no tokens; an empty assistant bubble tells the user
    // nothing, so surface an explicit notice instead.
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () => streamOf([{ type: "done", reply: "", sessionId: "" }]),
        }),
        { panel },
      ),
    );
    await ctrl.start("hi");
    const err = posted.find((m) => (m as { type: string }).type === "error") as
      | { message?: string }
      | undefined;
    expect(err?.message).toMatch(/no answer|LLM provider|Gateway/i);
  });

  test("a hitlBatch event posts an inline HITL prompt", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "hitlBatch", requestId: "req-1", prompt: "allow?", details: { foo: 1 } },
              { type: "done", reply: "", sessionId: "" },
            ]),
        }),
        { panel },
      ),
    );
    await ctrl.start("hi");
    const inline = posted.find((m) => (m as { type: string }).type === "hitlInline") as
      | { requestId?: string; prompt?: string }
      | undefined;
    expect(inline?.requestId).toBe("req-1");
    expect(inline?.prompt).toBe("allow?");
  });

  test("rejects start while a stream is in progress", async () => {
    const panel = createNoopChatPanel();
    const client = new MockClient({ streamTokens: ["a"] });
    const ctrl = createChatController({
      client,
      panel,
      sessionStore: {
        get: () => undefined,
        set: async () => undefined,
        clear: async () => undefined,
      },
      registerStreamWithHitl: () => undefined,
      unregisterStreamWithHitl: () => undefined,
      log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      readFile: () => undefined,
    });
    const p = ctrl.start("first");
    await expect(ctrl.start("second")).rejects.toThrow(/in progress/i);
    await p;
  });

  test("newConversation clears sessionId and posts reset", async () => {
    const panel = createNoopChatPanel();
    const posted: unknown[] = [];
    panel.postMessage = vi.fn(async (m) => {
      posted.push(m);
      return true;
    });
    const cleared = vi.fn(async () => undefined);
    const client = new MockClient();
    const ctrl = createChatController({
      client,
      panel,
      sessionStore: {
        get: () => "sess-old",
        set: async () => undefined,
        clear: cleared,
      },
      registerStreamWithHitl: () => undefined,
      unregisterStreamWithHitl: () => undefined,
      log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
      readFile: () => undefined,
    });
    await ctrl.newConversation();
    expect(cleared).toHaveBeenCalled();
    expect(posted.some((m) => (m as { type: string }).type === "reset")).toBe(true);
  });

  test("newConversation posts an empty attachments manifest, so the composer stops showing dropped chips", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(baseDeps(fakeChatClient(), { panel }));
    ctrl.attach({ kind: "selection", path: "a.ts", startLine: 1, endLine: 2, text: "hello" });
    posted.length = 0; // discard the attach()-triggered post
    await ctrl.newConversation();
    const attachmentsMsgs = posted.filter(
      (m) => (m as { type: string }).type === "attachments",
    ) as Array<{ chips: readonly unknown[] }>;
    expect(attachmentsMsgs).toHaveLength(1);
    expect(attachmentsMsgs[0]?.chips).toEqual([]);
    expect(ctrl.attachments()).toEqual([]);
  });

  test("stop() cancels the in-flight stream and clears the streaming flag", async () => {
    const { handle, cancel } = pendingStream();
    const ctrl = createChatController(
      baseDeps({ askStream: () => handle } as unknown as ChatClientLike),
    );
    const p = ctrl.start("hi");
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);
    await ctrl.stop();
    await p;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("stop() posts the cancelled message before cancel() resolves", async () => {
    // cancel() stays pending until we release it, so if the implementation
    // ever posted "cancelled" AFTER `await handle.cancel()`, this test would
    // observe no "cancelled" message yet at the assertion point below.
    const { handle, releaseCancel } = pendingCancelStream();
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => handle }), { panel }),
    );
    const pStart = ctrl.start("hi");
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);

    const pStop = ctrl.stop();
    await Promise.resolve(); // flush the microtask that posts "cancelled"
    expect(postedTypes(posted)).toContain("cancelled"); // posted while cancel() is still pending

    releaseCancel();
    await pStop;
    await pStart;
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("stop() is a no-op when nothing is streaming", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(baseDeps(new MockClient(), { panel }));
    await expect(ctrl.stop()).resolves.toBeUndefined();
    expect(posted).toEqual([]);
  });

  test("stop() posts a cancelled message to the webview when a stream is active", async () => {
    const { handle } = pendingStream();
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => handle }), { panel }),
    );
    const p = ctrl.start("hi");
    await Promise.resolve();
    await ctrl.stop();
    await p;
    expect(postedTypes(posted)).toContain("cancelled");
  });

  test("stop() posts no cancelled message when nothing is streaming", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(baseDeps(new MockClient(), { panel }));
    await ctrl.stop();
    expect(postedTypes(posted)).not.toContain("cancelled");
  });

  test("newConversation cancels an in-flight stream before resetting", async () => {
    const { handle, cancel } = pendingStream();
    const { panel, posted } = capturingPanel();
    const cleared = vi.fn(async () => undefined);
    const ctrl = createChatController(
      baseDeps({ askStream: () => handle } as unknown as ChatClientLike, {
        panel,
        sessionStore: { get: () => "old", set: async () => undefined, clear: cleared },
      }),
    );
    const p = ctrl.start("hi");
    await Promise.resolve();
    expect(ctrl.isStreaming()).toBe(true);
    await ctrl.newConversation();
    await p;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(postedTypes(posted)).toContain("reset");
  });

  test("subTaskProgress events post subTask messages, with progress only when present", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              { type: "subTaskProgress", subTaskId: "t1", status: "running", progress: 0.5 },
              { type: "subTaskProgress", subTaskId: "t2", status: "queued" },
              { type: "done", reply: "", sessionId: "" },
            ]),
        }),
        { panel },
      ),
    );
    await ctrl.start("hi");
    const subTasks = posted.filter((m) => (m as { type: string }).type === "subTask") as Array<{
      subTaskId: string;
      status: string;
      progress?: number;
    }>;
    expect(subTasks).toHaveLength(2);
    expect(subTasks[0]).toEqual({
      type: "subTask",
      subTaskId: "t1",
      status: "running",
      progress: 0.5,
    });
    expect(subTasks[1]).toEqual({ type: "subTask", subTaskId: "t2", status: "queued" });
    expect("progress" in (subTasks[1] as object)).toBe(false);
  });

  test("start() surfaces a synchronous askStream failure as an error message", async () => {
    const { panel, posted } = capturingPanel();
    const log = spyLogger();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () => {
            throw new Error("ENOENT: nimbus binary not found");
          },
        }),
        { panel, log },
      ),
    );
    await ctrl.start("hi");
    expect(postedTypes(posted)).toEqual(["userMessage", "error"]);
    const err = posted.find((m) => (m as { type: string }).type === "error") as
      | { message?: string }
      | undefined;
    expect(err?.message).toContain("couldn't start the request");
    expect(err?.message).toContain("ENOENT: nimbus binary not found");
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining("askStream failed to start"));
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("a synchronous askStream failure retracts the turn's attachment manifest instead of leaving it standing", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () => {
            throw new Error("boom");
          },
        }),
        { panel },
      ),
    );
    // Give the turn something to attach, so a turnAttachments manifest is
    // actually posted before the synchronous throw.
    ctrl.attach({ kind: "selection", path: "a.ts", startLine: 1, endLine: 2, text: "hello" });
    posted.length = 0; // discard the attach()-triggered "attachments" post
    await ctrl.start("hi");
    // The manifest was posted BEFORE askStream (required — the resolved
    // preview must reach the webview before the request leaves), then
    // retracted in the catch path once the request turned out never to have
    // gone out. The webview must never be left claiming attachments were sent
    // on a turn that failed to start.
    expect(postedTypes(posted)).toEqual([
      "attachments",
      "turnAttachments",
      "attachments",
      "turnAttachmentsFailed",
      "userMessage",
      "error",
    ]);
  });

  test("a synchronous askStream failure with nothing attached posts no manifest to retract", async () => {
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () => {
            throw new Error("boom");
          },
        }),
        { panel },
      ),
    );
    await ctrl.start("hi");
    expect(postedTypes(posted)).toEqual(["userMessage", "error"]);
  });

  test("an event type this controller does not know is skipped, and the stream carries on", async () => {
    // A newer Gateway may emit an event this build has never heard of. It must
    // neither end the turn nor reach the webview; what follows it still counts.
    const unknown = { type: "retrievalDisclosure", items: [] } as unknown as StreamEvent;
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf([
              unknown,
              { type: "token", text: "hello" },
              { type: "done", reply: "hello", sessionId: "" },
            ]),
        }),
        { panel },
      ),
    );
    await ctrl.start("hi");
    expect(postedTypes(posted)).toEqual(["userMessage", "token", "done"]);
    expect(ctrl.isStreaming()).toBe(false);
  });

  test("a stream that throws after the user stopped it posts no error over the cancel", async () => {
    let throwNow = (): void => undefined;
    const gate = new Promise<void>((r) => {
      throwNow = r;
    });
    const log = spyLogger();
    const handle = {
      streamId: "s7",
      cancel: vi.fn(async () => undefined),
      [Symbol.asyncIterator](): AsyncIterator<StreamEvent> {
        return {
          async next(): Promise<IteratorResult<StreamEvent>> {
            await gate;
            throw new Error("socket hang up");
          },
        };
      },
    } as unknown as AskStreamHandle;
    const unregister = vi.fn();
    const { panel, posted } = capturingPanel();
    const ctrl = createChatController(
      baseDeps(fakeChatClient({ askStream: () => handle }), {
        panel,
        log,
        unregisterStreamWithHitl: unregister,
      }),
    );
    const pStart = ctrl.start("hi");
    await Promise.resolve();
    await ctrl.stop();
    throwNow();
    await pStart;
    expect(postedTypes(posted)).toEqual(["userMessage", "cancelled"]);
    // Logged, and the stream still unregistered from HITL routing.
    expect(log.error).toHaveBeenCalledWith("ask: stream failed: socket hang up");
    expect(unregister).toHaveBeenCalledWith("s7");
  });

  test("a stream with no id is never registered or unregistered for HITL routing", async () => {
    const register = vi.fn();
    const unregister = vi.fn();
    const ctrl = createChatController(
      baseDeps(
        fakeChatClient({
          askStream: () =>
            streamOf(
              [
                { type: "token", text: "a" },
                { type: "done", reply: "a", sessionId: "" },
              ],
              "",
            ),
        }),
        { registerStreamWithHitl: register, unregisterStreamWithHitl: unregister },
      ),
    );
    await ctrl.start("hi");
    expect(register).not.toHaveBeenCalled();
    expect(unregister).not.toHaveBeenCalled();
  });
});
