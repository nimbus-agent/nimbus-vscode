/**
 * What the chat webview may ask the extension to do, one handler per message type.
 * The webview is untrusted, so every field is checked before it is used.
 */

import type { DropEntry } from "../chat/attach-entry.js";
import { DROP_MAX, DROP_URI_MAX } from "../chat/drop.js";
import { errMsg } from "../logging.js";
import type { ChatAttachments } from "./chat-attachments.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { EditorHost } from "./editor-host.js";

/** A webview-supplied number that is a safe integer: finite, whole and within ±2^53−1. */
function isInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v);
}

function m_str(msg: Record<string, unknown>, key: string): string {
  const v = msg[key];
  return typeof v === "string" ? v : "";
}

export function createChatMessageHandler(deps: {
  core: Core;
  session: ChatSession;
  attachments: ChatAttachments;
  out: { show(preserveFocus?: boolean): void };
  editor: EditorHost;
}) {
  const { core, session, attachments, out, editor } = deps;
  const { commands, settings, log } = core;
  const { ensure: ensureChatController, pendingInlineHitl } = session;
  const { attachEntry, attachPicker, primeAttachments } = attachments;

  const onReady = (): void => {
    void session.current()?.rehydrateIfNeeded(settings.transcriptHistoryLimit());
  };

  const onSubmitAsk = async (msg: Record<string, unknown>): Promise<void> => {
    const text = m_str(msg, "text").trim();
    if (text.length === 0) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    try {
      await primeAttachments(ctl);
      await ctl.start(text);
    } catch (e) {
      log.error(`submitAsk failed: ${errMsg(e)}`);
    }
  };

  const onStopStream = async (): Promise<void> => {
    try {
      await session.current()?.stop();
    } catch (e) {
      log.warn(`stopStream failed: ${errMsg(e)}`);
    }
  };

  const onHitlResponse = (msg: Record<string, unknown>): void => {
    const requestId = m_str(msg, "requestId");
    const decision = m_str(msg, "decision");
    if (requestId.length === 0) return;
    const resolver = pendingInlineHitl.get(requestId);
    if (resolver === undefined) return;
    pendingInlineHitl.delete(requestId);
    const valid = decision === "approve" || decision === "reject";
    resolver(valid ? decision : undefined);
  };

  // Mirrors onSubmitAsk's guard: with no try/catch here, a thrown
  // findFiles/searchRanked/showQuickPick (a very large or virtual workspace
  // can throw rather than reject gracefully) left the Attach button doing
  // nothing at all — no message, no log — because panel.onMessage's caller
  // void-s this handler's promise.
  const onOpenAttachPicker = async (): Promise<void> => {
    try {
      await attachPicker();
    } catch (e) {
      log.error(`openAttachPicker failed: ${errMsg(e)}`);
    }
  };

  const onOpenExternal = async (msg: Record<string, unknown>): Promise<void> => {
    const url = m_str(msg, "url");
    if (url.length === 0) return;
    try {
      await editor.openExternal(url);
    } catch (e) {
      log.warn(`openExternal failed: ${errMsg(e)}`);
    }
  };

  // The webview is untrusted: every field is checked here before attachEntry,
  // which trusts its argument types, sees it. A message that does not conform
  // is ignored.
  const onMentionQuery = async (msg: Record<string, unknown>): Promise<void> => {
    const seq = msg["seq"];
    const query = msg["query"];
    if (!isInt(seq) || seq < 0 || typeof query !== "string") return;
    await attachEntry.mentionQuery(seq, query);
  };

  const onDropFiles = async (msg: Record<string, unknown>): Promise<void> => {
    const uris = msg["uris"];
    if (!Array.isArray(uris)) return;
    if (uris.length > DROP_MAX) {
      log.info(
        `attach drop: ${uris.length} entries dropped, only the first ${DROP_MAX} considered`,
      );
    }
    const entries = uris.slice(0, DROP_MAX).map((u: unknown): DropEntry => {
      if (typeof u !== "string" || u.length > DROP_URI_MAX) return "invalid";
      try {
        const parsed = editor.parseUri(u);
        return { scheme: parsed.scheme, authority: parsed.authority, fsPath: parsed.fsPath };
      } catch {
        return "invalid";
      }
    });
    await attachEntry.dropFiles(entries);
  };

  // Mirrors onOpenAttachPicker: panel.onMessage void-s these, so a throw would
  // otherwise vanish without a trace.
  const logged =
    (name: string, fn: (msg: Record<string, unknown>) => Promise<void>) =>
    async (msg: Record<string, unknown>): Promise<void> => {
      try {
        await fn(msg);
      } catch (e) {
        log.error(`${name} failed: ${errMsg(e)}`);
      }
    };

  const messageHandlers: Record<string, (msg: Record<string, unknown>) => unknown> = {
    ready: () => {
      onReady();
      attachEntry.postSuggestion();
    },
    mentionQuery: logged("mentionQuery", onMentionQuery),
    mentionPick: logged("mentionPick", async (msg) => {
      const key = msg["key"];
      if (typeof key === "string") await attachEntry.mentionPick(key);
    }),
    acceptSuggestion: logged("acceptSuggestion", async (msg) => {
      const gen = msg["gen"];
      if (isInt(gen)) await attachEntry.acceptSuggestion(gen);
    }),
    dropFiles: logged("dropFiles", onDropFiles),
    requestRehydrate: onReady,
    submitAsk: onSubmitAsk,
    stopStream: onStopStream,
    hitlResponse: onHitlResponse,
    openLogs: () => out.show(true),
    startGateway: () => commands.executeCommand("nimbus.startGateway"),
    openExternal: onOpenExternal,
    openAttachPicker: onOpenAttachPicker,
    detachContext: (msg) => {
      const id = m_str(msg, "id");
      if (id.length === 0) return;
      session.current()?.detach(id);
    },
  };

  const handleWebviewMessage = async (
    type: string,
    msg: Record<string, unknown>,
  ): Promise<void> => {
    const handler = messageHandlers[type];
    if (handler === undefined) return;
    await handler(msg);
  };

  return handleWebviewMessage;
}
