// One reply's stream shown in the panel, event by event.

import type { AskStreamHandle, StreamEvent } from "@nimbus-dev/client";
import type { ChatControllerDeps } from "../chat-controller.js";
import type { ExtensionToWebview } from "../chat-protocol.js";

/** What a stream's events act on. */
export interface Turn {
  deps: ChatControllerDeps;
  post(m: ExtensionToWebview): void;
  /** Whether this stream is still the conversation's active one. */
  isCurrent(): boolean;
}

function buildSubTaskMessage(ev: {
  subTaskId: string;
  status: string;
  progress?: number;
}): ExtensionToWebview {
  if (typeof ev.progress === "number") {
    return {
      type: "subTask",
      subTaskId: ev.subTaskId,
      status: ev.status,
      progress: ev.progress,
    };
  }
  return { type: "subTask", subTaskId: ev.subTaskId, status: ev.status };
}

/** Shows one event; true ends the stream. */
async function handleEvent(turn: Turn, ev: StreamEvent): Promise<boolean> {
  const { deps, post, isCurrent } = turn;
  if (!isCurrent()) return true;
  if (ev.type === "token") {
    post({ type: "token", text: ev.text });
    return false;
  }
  if (ev.type === "subTaskProgress") {
    post(buildSubTaskMessage(ev));
    return false;
  }
  if (ev.type === "hitlBatch") {
    post({
      type: "hitlInline",
      requestId: ev.requestId,
      prompt: ev.prompt,
      details: ev.details,
    });
    return false;
  }
  if (ev.type === "done") {
    post({ type: "done", reply: ev.reply, sessionId: ev.sessionId });
    // Only persist when this stream is still the active one — a concurrent
    // resume()/stop()/newConversation() may have superseded it, and a late
    // "done" must not clobber the session they switched to.
    if (ev.sessionId.length > 0 && isCurrent() && ev.sessionId !== deps.sessionStore.get()) {
      await deps.sessionStore.set(ev.sessionId);
    }
    return true;
  }
  if (ev.type === "error") {
    post({ type: "error", message: ev.message });
    deps.log.error(`Stream error: ${ev.code}: ${ev.message}`);
    return true;
  }
  return false;
}

// Consume the stream: register it for HITL on the first event, dispatch each
// event via handleEvent, and report whether any content arrived (a stream that
// ends with none produced no answer).
export async function consumeStream(turn: Turn, handle: AskStreamHandle): Promise<boolean> {
  let sawContent = false;
  let registered = false;
  for await (const ev of handle) {
    if (ev.type !== "done") sawContent = true;
    if (!registered && handle.streamId.length > 0) {
      turn.deps.registerStreamWithHitl(handle.streamId);
      registered = true;
    }
    if (await handleEvent(turn, ev)) break;
  }
  return sawContent;
}
