import type { StreamEvent } from "@nimbus-dev/client";

// Quick Ask's stream consumer: reads an askStream handle into the reply tab.
// Pure — the tab is a StreamWriter, whose real one is src/real-stream-doc.ts.

/**
 * The reply tab as the consumer sees it. `open` happens once; every later write
 * waits behind that one opening, so text can never land before the tab exists.
 */
export interface StreamWriter {
  /** Opens the tab showing `initial`. */
  open(initial: string): Promise<void>;
  /** Adds `text` to the end; shown on the next throttled refresh. */
  append(text: string): void;
  /** Replaces the whole text, opening the tab first if it is not open. */
  replace(text: string): Promise<void>;
  /** Shows any text still waiting on the throttle, once the tab is open. */
  flush(): Promise<void>;
  isOpen(): boolean;
}

export type QuickAskStreamOutcome =
  | { outcome: "done"; reply: string }
  | { outcome: "cancelled" }
  | { outcome: "error"; code: string; message: string };

export interface QuickAskStreamDeps {
  writer: StreamWriter;
  /** Read before every event and once the stream ends: Cancel can land at any point. */
  cancelled(): boolean;
  /** The Gateway is waiting on an approval; the request itself reaches the HITL router. */
  onHitl(): void;
  /** The first token after an approval wait: the answer is moving again. */
  onHitlCleared?(): void;
}

const STOPPED = "\n\n— stopped —";
const errorLine = (message: string): string => `\n\n— error: ${message} —`;

interface StreamState {
  streamed: string;
  waiting: boolean;
}

async function handleStreamEvent(
  ev: StreamEvent,
  state: StreamState,
  deps: QuickAskStreamDeps,
  stopped: () => QuickAskStreamOutcome,
): Promise<QuickAskStreamOutcome | undefined> {
  const { writer } = deps;
  switch (ev.type) {
    case "token":
      if (state.waiting) {
        state.waiting = false;
        deps.onHitlCleared?.();
      }
      state.streamed += ev.text;
      if (writer.isOpen()) writer.append(ev.text);
      else await writer.open(ev.text);
      return undefined;
    case "hitlBatch":
      state.waiting = true;
      deps.onHitl();
      return undefined;
    case "subTaskProgress":
      return undefined;
    case "done": {
      const reply = (ev.reply.trim().length > 0 ? ev.reply : state.streamed).trim();
      if (reply.length > 0 && !writer.isOpen()) {
        await writer.open(reply);
        // Cancel can land while the tab opens; it still wins over `done`.
        if (deps.cancelled()) return stopped();
      }
      return { outcome: "done", reply };
    }
    case "error":
      if (writer.isOpen()) writer.append(errorLine(ev.message));
      return { outcome: "error", code: ev.code, message: ev.message };
  }
}

/**
 * Reads `handle` to its end. The tab opens on the first token (or, for a reply
 * that arrives whole, at `done`); a stop or an error is appended only to a tab
 * that is already open, so a cancel or a failure before any text opens nothing.
 */
export async function consumeQuickAskStream(
  handle: AsyncIterable<StreamEvent>,
  deps: QuickAskStreamDeps,
): Promise<QuickAskStreamOutcome> {
  const { writer } = deps;
  const state: StreamState = { streamed: "", waiting: false };
  const stopped = (): QuickAskStreamOutcome => {
    if (writer.isOpen()) writer.append(STOPPED);
    return { outcome: "cancelled" };
  };
  try {
    for await (const ev of handle) {
      // Checked before each event: once Cancel is pressed, a token or a `done`
      // that was already queued must change nothing — above all, open no diff.
      if (deps.cancelled()) return stopped();
      const outcome = await handleStreamEvent(ev, state, deps, stopped);
      if (outcome !== undefined) return outcome;
    }
    // An aborted stream ends its iterator without yielding anything more.
    if (deps.cancelled()) return stopped();
    const message = "the answer ended before it was complete";
    if (writer.isOpen()) writer.append(errorLine(message));
    return { outcome: "error", code: "stream_ended", message };
  } finally {
    await writer.flush();
  }
}
