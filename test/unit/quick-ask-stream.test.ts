import type { StreamEvent } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";

import { consumeQuickAskStream, type StreamWriter } from "../../src/quick-ask-stream.js";

// A recording writer: what the reply tab would show, and how often it opened.
function fakeWriter(): StreamWriter & { text: string; opens: number; flushes: number } {
  const w = {
    text: "",
    opens: 0,
    flushes: 0,
    open: async (initial: string) => {
      w.opens += 1;
      w.text = initial;
    },
    append: (t: string) => {
      w.text += t;
    },
    replace: async (t: string) => {
      if (w.opens === 0) w.opens += 1;
      w.text = t;
    },
    flush: async () => {
      w.flushes += 1;
    },
    isOpen: () => w.opens > 0,
  };
  return w;
}

// Yields `events` in order; `between(i)` runs before event i is handed out, so
// a test can cancel mid-stream exactly as the progress notification would.
function stream(events: StreamEvent[], between?: (i: number) => void): AsyncIterable<StreamEvent> {
  return {
    [Symbol.asyncIterator]: () => {
      let i = 0;
      return {
        next: async () => {
          between?.(i);
          const value = events[i];
          i += 1;
          return value === undefined ? { value: undefined, done: true } : { value, done: false };
        },
      };
    },
  } as AsyncIterable<StreamEvent>;
}

const tok = (text: string): StreamEvent => ({ type: "token", text });
const done = (reply: string): StreamEvent => ({ type: "done", reply, sessionId: "s" });

describe("consumeQuickAskStream", () => {
  test("tokens open the writer once, then append", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([tok("a"), tok("b"), tok("c"), done("abc")]), {
      writer,
      cancelled: () => false,
      onHitl: () => undefined,
    });
    expect(out).toEqual({ outcome: "done", reply: "abc" });
    expect(writer.opens).toBe(1);
    expect(writer.text).toBe("abc");
    expect(writer.flushes).toBeGreaterThanOrEqual(1);
  });

  test("a token-free done with a reply opens the writer with the reply", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([done("whole")]), {
      writer,
      cancelled: () => false,
      onHitl: () => undefined,
    });
    expect(out).toEqual({ outcome: "done", reply: "whole" });
    expect(writer.opens).toBe(1);
    expect(writer.text).toBe("whole");
  });

  test("an empty done opens nothing", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([done("   ")]), {
      writer,
      cancelled: () => false,
      onHitl: () => undefined,
    });
    expect(out).toEqual({ outcome: "done", reply: "" });
    expect(writer.opens).toBe(0);
  });

  test("a done with an empty reply after tokens answers with the tokens", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([tok("x"), tok("y"), done("")]), {
      writer,
      cancelled: () => false,
      onHitl: () => undefined,
    });
    expect(out).toEqual({ outcome: "done", reply: "xy" });
  });

  test("a cancel mid-stream appends stopped and ignores a later done", async () => {
    const writer = fakeWriter();
    let cancelled = false;
    const out = await consumeQuickAskStream(
      stream([tok("half"), done("half and more")], (i) => {
        if (i === 1) cancelled = true;
      }),
      { writer, cancelled: () => cancelled, onHitl: () => undefined },
    );
    expect(out).toEqual({ outcome: "cancelled" });
    expect(writer.text).toBe("half\n\n— stopped —");
    expect(writer.flushes).toBeGreaterThanOrEqual(1);
  });

  test("a cancel that ends the iterator without an event still reads as cancelled", async () => {
    const writer = fakeWriter();
    let cancelled = false;
    const out = await consumeQuickAskStream(
      stream([tok("half")], (i) => {
        if (i === 1) cancelled = true;
      }),
      { writer, cancelled: () => cancelled, onHitl: () => undefined },
    );
    expect(out).toEqual({ outcome: "cancelled" });
    expect(writer.text).toBe("half\n\n— stopped —");
  });

  test("a cancel landing while a token-free done opens the tab reads as cancelled", async () => {
    const writer = fakeWriter();
    let cancelled = false;
    const open = writer.open;
    writer.open = async (initial: string) => {
      await open(initial);
      cancelled = true;
    };
    const out = await consumeQuickAskStream(stream([done("whole")]), {
      writer,
      cancelled: () => cancelled,
      onHitl: () => undefined,
    });
    expect(out).toEqual({ outcome: "cancelled" });
    expect(writer.text).toBe("whole\n\n— stopped —");
  });

  test("a cancel before any token opens nothing", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([tok("late"), done("late")]), {
      writer,
      cancelled: () => true,
      onHitl: () => undefined,
    });
    expect(out).toEqual({ outcome: "cancelled" });
    expect(writer.opens).toBe(0);
  });

  test("an error after tokens appends the error", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(
      stream([tok("part"), { type: "error", code: "boom", message: "it broke" }]),
      { writer, cancelled: () => false, onHitl: () => undefined },
    );
    expect(out).toEqual({ outcome: "error", code: "boom", message: "it broke" });
    expect(writer.text).toBe("part\n\n— error: it broke —");
    expect(writer.flushes).toBeGreaterThanOrEqual(1);
  });

  test("an error before any token opens nothing", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(
      stream([{ type: "error", code: "stream_start_failed", message: "Method not found" }]),
      { writer, cancelled: () => false, onHitl: () => undefined },
    );
    expect(out).toEqual({
      outcome: "error",
      code: "stream_start_failed",
      message: "Method not found",
    });
    expect(writer.opens).toBe(0);
  });

  test("hitlBatch calls onHitl, and the next token clears it", async () => {
    const writer = fakeWriter();
    const onHitl = vi.fn();
    const onHitlCleared = vi.fn();
    await consumeQuickAskStream(
      stream([
        tok("a"),
        { type: "hitlBatch", requestId: "r", prompt: "ok?" },
        { type: "subTaskProgress", subTaskId: "t", status: "running" },
        tok("b"),
        done("ab"),
      ]),
      { writer, cancelled: () => false, onHitl, onHitlCleared },
    );
    expect(onHitl).toHaveBeenCalledTimes(1);
    expect(onHitlCleared).toHaveBeenCalledTimes(1);
    expect(writer.text).toBe("ab");
  });
});
describe("a stream that ends without its reply", () => {
  const ended = {
    outcome: "error",
    code: "stream_ended",
    message: "the answer ended before it was complete",
  };

  test("says so under the text that did arrive", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([tok("half")]), {
      writer,
      cancelled: () => false,
      onHitl: () => undefined,
    });
    expect(out).toEqual(ended);
    expect(writer.text.startsWith("half")).toBe(true);
    expect(writer.text).toContain(ended.message);
  });

  test("opens no tab when nothing arrived", async () => {
    const writer = fakeWriter();
    const out = await consumeQuickAskStream(stream([]), {
      writer,
      cancelled: () => false,
      onHitl: () => undefined,
    });
    expect(out).toEqual(ended);
    expect(writer.opens).toBe(0);
  });
});
