// The `askStream` doubles: a reply that completes, a scripted run of events, and one that never ends.
import { vi } from "vitest";

// A minimal askStream handle: one token per entry of `tokens`, then a `done`
// carrying `reply`. A blank reply defaults to no tokens at all — what a Gateway
// that answered nothing sends.
export function replyHandle(
  reply: string,
  tokens: readonly string[] = reply.trim() === "" ? [] : [reply],
): AsyncIterable<unknown> & { streamId: string; cancel: () => Promise<void> } {
  const events: unknown[] = [
    ...tokens.map((text) => ({ type: "token", text })),
    { type: "done", reply, sessionId: "s" },
  ];
  let i = 0;
  return {
    streamId: "qa",
    cancel: async () => undefined,
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        const value = events[i];
        i += 1;
        return value === undefined ? { value: undefined, done: true } : { value, done: false };
      },
    }),
  };
}

// Quick Ask's askStream: records each (input, options) and answers `reply`.
export function replyStream(
  reply: string,
  record?: (input: string, options?: unknown) => void,
): ReturnType<typeof vi.fn> {
  return vi.fn((input: string, options?: unknown) => {
    record?.(input, options);
    return replyHandle(reply);
  });
}

// An askStream yielding `events` in order. `before(i)` runs before event i is
// handed out — the hook a test uses to press Cancel mid-stream. The handle's
// `cancel` is a spy, and every call's options are kept for the abort signal.
export function eventStream(
  events: readonly unknown[],
  before?: (i: number) => void,
): ReturnType<typeof vi.fn> & { handles: Array<{ cancel: ReturnType<typeof vi.fn> }> } {
  const handles: Array<{ cancel: ReturnType<typeof vi.fn> }> = [];
  const fn = vi.fn((_input: string, _options?: unknown) => {
    let i = 0;
    const handle = {
      streamId: "qa",
      cancel: vi.fn(async () => undefined),
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          before?.(i);
          const value = events[i];
          i += 1;
          return value === undefined ? { value: undefined, done: true } : { value, done: false };
        },
      }),
    };
    handles.push(handle);
    return handle;
  });
  return Object.assign(fn, { handles });
}

// An askStream handle that immediately yields a terminal "done" event, so a
// ChatController.start() call completes in one tick.
export function doneAskStream(): ReturnType<typeof vi.fn> {
  return vi.fn(() => ({
    streamId: "s1",
    cancel: async () => undefined,
    [Symbol.asyncIterator]: () => ({
      next: async () => ({ value: { type: "done", reply: "", sessionId: "" }, done: false }),
    }),
  }));
}

// An askStream handle that never completes (its cancel() resolves the same
// gate its iterator awaits), so a test can observe a genuinely in-progress
// stream — e.g. to drive a second submitAsk into the "Stream in progress"
// rejection, or a stopStream whose cancel() rejects.
export function neverEndingAskStream(opts: {
  streamId?: string;
  cancel?: () => Promise<void>;
}): ReturnType<typeof vi.fn> {
  const streamId = opts.streamId ?? "s1";
  return vi.fn(() => ({
    streamId,
    cancel: opts.cancel ?? (async () => undefined),
    [Symbol.asyncIterator]: () => ({
      next: () => new Promise<never>(() => undefined), // never resolves
    }),
  }));
}
