// The panel, streams and client a ChatController test drives.

import type { AskStreamHandle, StreamEvent } from "@nimbus-dev/client";
import { vi } from "vitest";
import type { ChatClientLike, createChatController } from "../../../src/chat/chat-controller.js";
import { type ChatPanel, createNoopChatPanel } from "../../../src/chat/chat-panel.js";

// A stream handle that blocks forever until cancel() is called, so a test can
// observe an in-flight stream (isStreaming === true) and then tear it down.
export function pendingStream(streamId = "s1"): {
  handle: AskStreamHandle;
  cancel: ReturnType<typeof vi.fn>;
} {
  let release = (): void => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const cancel = vi.fn(async () => {
    release();
  });
  const handle = {
    streamId,
    cancel,
    [Symbol.asyncIterator](): AsyncIterator<never> {
      return {
        async next(): Promise<IteratorResult<never>> {
          await gate;
          return { value: undefined as never, done: true };
        },
      };
    },
  };
  return { handle: handle as unknown as AskStreamHandle, cancel };
}

// A stream handle that yields a fixed list of events, then completes.
export function streamOf(events: StreamEvent[], streamId = "s1"): AskStreamHandle {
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

export function capturingPanel(): { panel: ChatPanel; posted: unknown[] } {
  const panel = createNoopChatPanel();
  const posted: unknown[] = [];
  panel.postMessage = vi.fn(async (m) => {
    posted.push(m);
    return true;
  });
  return { panel, posted };
}

export function baseDeps(
  client: ChatClientLike,
  over: Partial<Parameters<typeof createChatController>[0]> = {},
): Parameters<typeof createChatController>[0] {
  return {
    client,
    panel: createNoopChatPanel(),
    sessionStore: {
      get: () => undefined,
      set: async () => undefined,
      clear: async () => undefined,
    },
    registerStreamWithHitl: () => undefined,
    unregisterStreamWithHitl: () => undefined,
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    readFile: () => undefined,
    ...over,
  };
}

export function postedTypes(posted: unknown[]): string[] {
  return posted.map((m) => (m as { type: string }).type);
}

export function fakeChatClient(over: Partial<ChatClientLike> = {}): ChatClientLike {
  return {
    askStream: () => pendingStream().handle,
    cancelStream: async () => ({ ok: true }),
    getSessionTranscript: async () => ({ sessionId: "", turns: [], hasMore: false }),
    ...over,
  };
}
