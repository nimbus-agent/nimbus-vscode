import { randomUUID } from "node:crypto";

import type { AskStreamHandle, AskStreamOptions, StreamEvent } from "@nimbus-dev/client";

import { errMsg, type Logger } from "../logging.js";
import type { Attachment } from "./attachments.js";
import { createAttachmentTray } from "./chat-controller/attachment-tray.js";
import type { ChatPanel } from "./chat-panel.js";
import type { ExtensionToWebview } from "./chat-protocol.js";
import type { SessionStore } from "./session-store.js";

export interface ChatClientLike {
  askStream(input: string, opts?: AskStreamOptions): AskStreamHandle;
  cancelStream(streamId: string): Promise<{ ok: boolean }>;
  getSessionTranscript(params: { sessionId: string; limit?: number }): Promise<{
    sessionId: string;
    turns: Array<{ role: "user" | "assistant"; text: string; timestamp: number }>;
    hasMore: boolean;
  }>;
}

export interface ChatControllerDeps {
  client: ChatClientLike;
  panel: ChatPanel;
  sessionStore: SessionStore;
  registerStreamWithHitl(streamId: string): void;
  unregisterStreamWithHitl(streamId: string): void;
  log: Logger;
  agent?: () => string;
  /** Reads a repo-relative path, or undefined when it cannot be read. */
  readFile(path: string): string | undefined;
  /** Fired after the attachment set changes (attach, detach, conversation switch). */
  onAttachmentsChanged?: () => void;
  /**
   * Fired when a turn's stream ends, however it ends: the Gateway may have
   * recorded a new session or a new last write, so the Sessions view refreshes.
   */
  onTurnEnded?: () => void;
  /** Mints the id of a new conversation's session. Defaults to a random UUID. */
  newSessionId?: () => string;
}

export interface ChatController {
  start(input: string): Promise<void>;
  stop(): Promise<void>;
  newConversation(): Promise<void>;
  rehydrateIfNeeded(limit: number): Promise<void>;
  resume(sessionId: string, limit: number): Promise<void>;
  isStreaming(): boolean;
  /** Returns false (changing nothing) for a duplicate file path or index item. */
  attach(attachment: Attachment): boolean;
  detach(id: string): void;
  attachments(): readonly Attachment[];
}

// Every turn carries a session id, minted here for a conversation's first
// turn. Gateway 12.7.4 answers a streamed Ask with `done.sessionId` "" and
// records a session only for an id the client supplies, so waiting for the
// Gateway to assign one left the Sessions view empty and chat resume dead. A
// Gateway that does assign one still wins: handleEvent stores it on "done".
function buildAskStreamOptions(
  sessionId: string,
  agent: (() => string) | undefined,
): AskStreamOptions {
  const opts: AskStreamOptions = { sessionId };
  const agentName = agent?.() ?? "";
  if (agentName.length > 0) opts.agent = agentName;
  return opts;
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

async function persistSessionId(
  sessionStore: ChatControllerDeps["sessionStore"],
  sessionId: string,
  log: ChatControllerDeps["log"],
): Promise<void> {
  // Runs synchronously up to `await`, so sessionStore.set() is issued in the
  // same tick as start(), and catches both synchronous throws and rejections.
  try {
    await sessionStore.set(sessionId);
  } catch (e) {
    log.warn(`ask: couldn't store the session id: ${errMsg(e)}`);
  }
}

export function createChatController(deps: ChatControllerDeps): ChatController {
  let active: AskStreamHandle | undefined;
  // Bumped whenever the display intent changes (start / resume / newConversation
  // / rehydrate). An in-flight hydrate captures the generation at request time
  // and discards its result if a newer intent superseded it while awaiting — so
  // a slow getSessionTranscript can't clobber a session the user has since
  // switched away from, and a started stream invalidates a pending hydrate.
  let generation = 0;

  const post = (m: ExtensionToWebview): void => {
    void deps.panel.postMessage(m);
  };

  const tray = createAttachmentTray({
    post,
    readFile: deps.readFile,
    onChanged: () => deps.onAttachmentsChanged?.(),
  });

  const hydrate = async (sessionId: string, limit: number): Promise<void> => {
    const gen = generation;
    const superseded = (): boolean => active !== undefined || gen !== generation;
    try {
      const r = await deps.client.getSessionTranscript({ sessionId, limit });
      if (superseded()) return;
      post({ type: "hydrate", turns: r.turns });
    } catch (e) {
      deps.log.warn(`getSessionTranscript failed: ${errMsg(e)}`);
      if (superseded()) return;
      post({ type: "emptyState", sub: "no-transcript" });
    }
  };

  const handleEvent = async (ev: StreamEvent, handle: AskStreamHandle): Promise<boolean> => {
    if (active !== handle) return true;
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
      if (
        ev.sessionId.length > 0 &&
        active === handle &&
        ev.sessionId !== deps.sessionStore.get()
      ) {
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
  };

  // Consume the stream: register it for HITL on the first event, dispatch each
  // event via handleEvent, and report whether any content arrived (a stream that
  // ends with none produced no answer). Extracted from start() to keep that
  // function's cognitive complexity in bounds.
  const consumeStream = async (handle: AskStreamHandle): Promise<boolean> => {
    let sawContent = false;
    let registered = false;
    for await (const ev of handle) {
      if (ev.type !== "done") sawContent = true;
      if (!registered && handle.streamId.length > 0) {
        deps.registerStreamWithHitl(handle.streamId);
        registered = true;
      }
      if (await handleEvent(ev, handle)) break;
    }
    return sawContent;
  };

  // Leaving the current conversation — for "New conversation" and for resuming
  // a different session alike, so the two cannot drift apart — drops everything
  // that belongs to it:
  //
  // - Its attachments, which are session-scoped. Not cleared, they would
  //   genuinely be SENT with the next turn of whatever conversation comes next
  //   — not a display-only bug. Cleared but not re-posted, the composer would
  //   keep showing chips for attachments that will not be sent: its chips are
  //   this surface's pre-flight preview, and "reset" clears the transcript and
  //   the pending turn-manifest buffer but never the composer's own
  //   #attach-mount (see main.ts), so the now-empty set is posted explicitly.
  // - Any in-flight hydrate, superseded by the generation bump.
  // - Any in-flight stream, which is cancelled.
  //
  // Returns that cancellation when there was a stream to cancel, and undefined
  // when there was not — rather than a resolved promise — so a caller with
  // nothing to wait for moves straight on, without an extra await tick that
  // would shift when its follow-up hydrate starts.
  const leaveConversation = (): Promise<void> | undefined => {
    tray.clear();
    generation += 1;
    if (active === undefined) return undefined;
    const handle = active;
    active = undefined;
    return handle.cancel();
  };

  return {
    async start(input): Promise<void> {
      if (active !== undefined) {
        throw new Error("Stream in progress; click Stop or wait for it to finish.");
      }
      generation += 1; // a new live turn supersedes any in-flight hydrate
      // Built BEFORE any post: buildAskStreamOptions() invokes the
      // caller-supplied deps.agent() closure, which can throw. If that threw
      // after the manifest below had already been posted, the manifest would
      // stand with no retraction (no synchronous askStream() throw to catch
      // it) and the buffered turn chips would leak into the NEXT turn's
      // bubble instead of this one's.
      const stored = deps.sessionStore.get();
      const sessionId = stored ?? (deps.newSessionId ?? randomUUID)();
      const opts = buildAskStreamOptions(sessionId, deps.agent);
      const turn = tray.send(input);
      let handle: AskStreamHandle;
      try {
        handle = deps.client.askStream(turn.prompt, opts);
      } catch (e) {
        deps.log.error(`ask: askStream failed to start: ${errMsg(e)}`);
        // The turn manifest above was posted BEFORE this call so the resolved
        // preview would reach the webview ahead of the request — but the
        // request never actually left. Retract it, or the transcript ends up
        // claiming attachments were sent on a turn that never started.
        if (turn.posted) {
          post({ type: "turnAttachmentsFailed" });
        }
        post({ type: "userMessage", text: input });
        post({ type: "error", message: `Nimbus couldn't start the request: ${errMsg(e)}` });
        return;
      }
      active = handle;
      // A minted id is stored as soon as the request is out, before the reply,
      // so a session the Gateway records mid-turn is already the current one
      // (Clear Session, resume on reload). Not awaited: start() must not
      // suspend between taking `active` and consuming the stream, or a Stop in
      // that gap would leave it consuming a stream it no longer owns. The
      // write is issued here, synchronously, so a later clear() or set() from
      // newConversation()/resume() is issued after it and wins. A failed write
      // costs only the session link, so it is logged, not shown.
      if (stored === undefined) {
        void persistSessionId(deps.sessionStore, sessionId, deps.log);
      }
      post({ type: "userMessage", text: input });
      try {
        const sawContent = await consumeStream(handle);
        // A stream that ends without any token/error/HITL event produced no
        // answer — common when the Gateway has no working LLM provider. An
        // empty assistant bubble tells the user nothing, so say so explicitly.
        // Guard on `active === handle` so a superseded stream stays silent.
        if (active === handle && !sawContent) {
          post({
            type: "error",
            message:
              "Nimbus reached the Gateway, but no answer came back — this usually means no language model is set up yet. Add an LLM provider (or API key) in your Gateway configuration, then try again.",
          });
        }
      } catch (e) {
        // The client can surface a mid-stream failure (e.g. the agent hitting
        // "No LLM provider available") by throwing from the iterator rather than
        // yielding an error event. Make it visible instead of failing silently.
        deps.log.error(`ask: stream failed: ${errMsg(e)}`);
        if (active === handle) {
          post({
            type: "error",
            message: `Nimbus ran into a problem answering: ${errMsg(e)}. If that mentions a missing model or invalid API key, set up an LLM provider in your Gateway and try again.`,
          });
        }
      } finally {
        if (handle.streamId.length > 0) {
          deps.unregisterStreamWithHitl(handle.streamId);
        }
        if (active === handle) active = undefined;
        deps.onTurnEnded?.();
      }
    },
    async stop(): Promise<void> {
      if (active === undefined) return;
      const handle = active;
      active = undefined;
      // Post before awaiting cancel(): handle.cancel() awaits an IPC round-trip
      // (engine.cancelStream) that can hang on a severed connection, and the
      // webview's return-to-idle must not depend on the Gateway acking it.
      post({ type: "cancelled" });
      await handle.cancel();
    },
    async newConversation(): Promise<void> {
      const cancelling = leaveConversation();
      if (cancelling !== undefined) await cancelling;
      await deps.sessionStore.clear();
      post({ type: "reset" });
    },
    async rehydrateIfNeeded(limit): Promise<void> {
      // A live stream owns the transcript. The webview's "ready" (which drives
      // this on a freshly-created panel) can land mid-stream; rehydrating then
      // would post emptyState/hydrate and clobber the buffered conversation the
      // stream just delivered. Leave the active stream's turns intact.
      if (active !== undefined) return;
      generation += 1;
      const sid = deps.sessionStore.get();
      if (sid === undefined) {
        post({ type: "emptyState", sub: "no-transcript" });
        return;
      }
      await hydrate(sid, limit);
    },
    async resume(sessionId, limit): Promise<void> {
      const cancelling = leaveConversation();
      if (cancelling !== undefined) await cancelling;
      await deps.sessionStore.set(sessionId);
      post({ type: "reset" });
      await hydrate(sessionId, limit);
    },
    isStreaming: () => active !== undefined,
    attach: (attachment) => tray.attach(attachment),
    detach: (id) => tray.detach(id),
    attachments: () => tray.attachments(),
  };
}
