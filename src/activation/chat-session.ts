/**
 * The Ask panel's controller, created on first use, and the state tied to it: the
 * chosen agent, the streams waiting on consent, New Conversation and resume.
 */

import type { createAttachmentCache } from "../chat/attachment-cache.js";
import { type ChatController, createChatController } from "../chat/chat-controller.js";
import { createRealChatPanelFactory } from "../chat/real-chat-panel.js";
import type { createSessionStore } from "../chat/session-store.js";
import type { createEgressGate } from "../egress/gate.js";
import type { HitlDecision } from "../hitl/hitl-router.js";
import { errMsg } from "../logging.js";

import { createGatedChatClient } from "./chat-client.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";

/** Approvals drawn in the panel and not answered yet, by request id. */
export type PendingInlineHitl = Map<
  string,
  { resolve: (d: HitlDecision | undefined) => void; streamId: string | undefined }
>;

export interface ChatSessionDeps {
  readonly core: Core;
  readonly sessionStore: ReturnType<typeof createSessionStore>;
  readonly egressGate: ReturnType<typeof createEgressGate>;
  readonly chatPanelFactory: ActivateDeps["chatPanelFactory"];
  readonly readAttachment: ReturnType<typeof createAttachmentCache>["read"];
  /** The attach path, which is built on this session and so reached late. */
  readonly attachments: () => { reset(): void; postSuggestion(): void };
  readonly handleMessage: (type: string, msg: Record<string, unknown>) => Promise<void>;
  readonly refreshSessionsView: () => void;
  readonly refreshAgentsView: () => void;
}

export function createChatSession(deps: ChatSessionDeps) {
  const { core, sessionStore, egressGate, readAttachment, attachments, handleMessage } = deps;
  const { window, settings, log, connection, nimbus } = core;

  const chatPanelFactory = deps.chatPanelFactory?.({ log }) ?? createRealChatPanelFactory(log);

  let chatController: ChatController | undefined;
  let activeAgent: string | undefined;
  const registeredHitlStreams = new Set<string>();

  const pendingInlineHitl: PendingInlineHitl = new Map();

  // The panel clears a stream's cards when it ends or is stopped, so nobody can
  // answer them any more: settle them with no decision, as closing the panel does.
  const unregisterStream = (id: string): void => {
    registeredHitlStreams.delete(id);
    for (const [requestId, entry] of pendingInlineHitl) {
      if (entry.streamId !== id) continue;
      pendingInlineHitl.delete(requestId);
      entry.resolve(undefined);
    }
  };

  /**
   * Whether a chat can be started now; says why not when it cannot. For a
   * command to call BEFORE it asks the user for anything, so a typed question
   * is never thrown away by a refusal that was already known. It reads the live
   * connection each time: an open chat panel says nothing about it, since the
   * Gateway can go while the panel stays.
   */
  const canChat = (): boolean => {
    if (connection.client() !== undefined) return true;
    void window.showErrorMessage(
      'Nimbus is not connected to the Gateway yet. Try again in a moment, or run "Nimbus: Reconnect to Gateway".',
    );
    return false;
  };

  const ensureChatController = (opts?: { preserveFocus?: boolean }): ChatController | undefined => {
    if (chatController !== undefined) return chatController;
    if (!canChat()) return undefined;
    const c = connection.client();
    if (c === undefined) return undefined;
    const panel = chatPanelFactory.createOrReveal(opts);
    const gatedChatClient = createGatedChatClient(nimbus, egressGate);
    chatController = createChatController({
      client: gatedChatClient,
      panel,
      sessionStore,
      registerStreamWithHitl: (id) => registeredHitlStreams.add(id),
      unregisterStreamWithHitl: unregisterStream,
      log,
      agent: () => activeAgent ?? settings.askAgent(),
      readFile: readAttachment,
      // Keeps the suggested chip honest: a file attached by any route stops
      // being suggested, and one detached is offered again.
      onAttachmentsChanged: () => attachments().postSuggestion(),
      // A turn can create a session (its id is minted here) or move one's last
      // write, and nothing else tells the Sessions view.
      onTurnEnded: () => deps.refreshSessionsView(),
    });
    panel.onMessage((msg) => {
      if (msg === null || typeof msg !== "object") return;
      const m = msg as Record<string, unknown>;
      const t = m["type"];
      if (typeof t !== "string") return;
      void handleMessage(t, m);
    });
    panel.onDispose(() => {
      // A reply nobody can see must not later land its `done` and rewrite the
      // stored session (perhaps one just cleared), so stop it with the panel.
      const closing = chatController;
      if (closing?.isStreaming() === true) {
        closing.stop().catch((e: unknown) => {
          log.debug(`chat panel closed: stopping the reply failed: ${errMsg(e)}`);
        });
      }
      chatController = undefined;
      attachments().reset();
      for (const [, entry] of pendingInlineHitl) entry.resolve(undefined);
      pendingInlineHitl.clear();
    });
    return chatController;
  };

  // The reset New Conversation and the session commands share. `newConversation`
  // awaits the in-flight reply's cancel, which rejects on a severed connection —
  // and a reset that stopped there would leave the cleared session as the
  // current one. The first call has already dropped the reply, so a second one
  // has nothing to cancel: it clears the store and resets the webview.
  const resetChat = async (ctl: ChatController): Promise<void> => {
    activeAgent = undefined;
    attachments().reset();
    try {
      await ctl.newConversation();
    } catch (e) {
      log.warn(`new conversation: stopping the reply failed: ${errMsg(e)}`);
      await ctl.newConversation();
    }
    deps.refreshAgentsView();
  };

  // Resume a session in the chat panel and bring the panel forward: on an
  // already-open panel ensureChatController() returns the cached controller
  // without revealing it, so a resume from the sidebar behind another tab
  // would otherwise look like nothing happened.
  const openSession = async (sessionId: string): Promise<void> => {
    // Already showing it: just bring it forward, since a resume would cancel
    // a reply in flight there.
    if (chatController !== undefined && sessionStore.get() === sessionId) {
      chatPanelFactory.current()?.reveal();
      return;
    }
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    attachments().reset();
    chatPanelFactory.current()?.reveal();
    await ctl.resume(sessionId, settings.transcriptHistoryLimit());
  };

  // Clearing the current session must not open the panel just to reset it:
  // with no controller, clearing the store is the whole reset.
  const resetConversation = async (): Promise<void> => {
    if (chatController !== undefined) {
      await resetChat(chatController);
      return;
    }
    activeAgent = undefined;
    attachments().reset();
    await sessionStore.clear();
    deps.refreshAgentsView();
  };

  return {
    panels: chatPanelFactory,
    ensure: ensureChatController,
    canChat,
    current: (): ChatController | undefined => chatController,
    activeAgent: (): string | undefined => activeAgent,
    pinAgent: (id: string): void => {
      activeAgent = id;
    },
    streams: {
      has: (id: string): boolean => registeredHitlStreams.has(id),
    },
    pendingInlineHitl,
    resetChat,
    resetConversation,
    openSession,
  };
}

export type ChatSession = ReturnType<typeof createChatSession>;
