/**
 * The Ask panel's controller, created on first use, and the state tied to it: the
 * chosen agent, the streams waiting on consent, New Conversation and resume.
 */

import type { AskStreamHandle, AskStreamOptions } from "@nimbus-dev/client";
import type { createAttachmentCache } from "../chat/attachment-cache.js";
import {
  type ChatClientLike,
  type ChatController,
  createChatController,
} from "../chat/chat-controller.js";
import { createRealChatPanelFactory } from "../chat/real-chat-panel.js";
import type { createSessionStore } from "../chat/session-store.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateLazyAskStream } from "../egress/gated-client.js";
import type { HitlDecision } from "../hitl/hitl-router.js";
import { errMsg } from "../logging.js";

import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";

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

  const pendingInlineHitl = new Map<string, (d: HitlDecision | undefined) => void>();

  const ensureChatController = (opts?: { preserveFocus?: boolean }): ChatController | undefined => {
    if (chatController !== undefined) return chatController;
    const c = connection.client();
    if (c === undefined) {
      void window.showErrorMessage(
        'Nimbus is not connected to the Gateway yet. Try again in a moment, or run "Nimbus: Reconnect to Gateway".',
      );
      return undefined;
    }
    const panel = chatPanelFactory.createOrReveal(opts);
    // Pass-through: the user typed this, so the gate records rather than
    // prompts. Routing it anyway is what makes "no call site bypasses the
    // seam" true rather than aspirational.
    //
    // NimbusClient is a class — every method lives on its prototype, not as an
    // own property — so `{ ...full }` would copy none of them (only `ipc`
    // survives the spread). Each member ChatClientLike needs is named and
    // forwarded explicitly instead, with `this` preserved by wrapping in an
    // arrow rather than passing the method off `full` directly.
    // Resolve the client PER CALL rather than closing over the instance that is
    // live at creation time. `chatController` is cached for the life of the
    // panel and reset only by `panel.onDispose`, so a closed-over client
    // outlived every reconnect: `closeClient()` closes the old instance and
    // `tryConnect()` binds a NEW one, after which every call through the stale
    // handle throws "IPC client is not connected" — while the status bar reads
    // connected and the HITL subscription beside it HAS been re-bound.
    //
    // Rebuilding the controller on reconnect is the other candidate fix and is
    // the wrong one here: `ensureChatController` also registers
    // `panel.onMessage` and `panel.onDispose`, both of which append to listener
    // arrays on a panel that `createOrReveal` REUSES — so a rebuild would
    // double-handle every webview message. Lazy resolution matches what
    // `auditView`, `egressView`, `scm` and `briefCommands` already do
    // (`getClient: () => nimbus()`).
    const NOT_CONNECTED_MESSAGE =
      'Nimbus is not connected to the Gateway. Run "Nimbus: Reconnect to Gateway".';
    const requireLive = (): NonNullable<ReturnType<typeof nimbus>> => {
      const live = nimbus();
      if (live === undefined) throw new Error(NOT_CONNECTED_MESSAGE);
      return live;
    };
    const gatedChatClient: ChatClientLike = {
      // `gateLazyAskStream` rather than resolving the client and invoking the
      // raw stream method here: that call shape must stay inside the choke
      // point, which `egress-choke-point.test.ts` proves by scanning this file
      // for it. Doing the lazy hop inline is the obvious shortcut and the test
      // rejects it — including when it appears only inside a comment, as an
      // earlier draft of this one did.
      askStream: gateLazyAskStream<AskStreamHandle, AskStreamOptions>(
        () => nimbus(),
        egressGate,
        "ask",
        "Ask panel",
        NOT_CONNECTED_MESSAGE,
      ),
      cancelStream: async (streamId) => requireLive().cancelStream(streamId),
      getSessionTranscript: async (params) => requireLive().getSessionTranscript(params),
    };
    chatController = createChatController({
      client: gatedChatClient,
      panel,
      sessionStore,
      registerStreamWithHitl: (id) => registeredHitlStreams.add(id),
      unregisterStreamWithHitl: (id) => {
        registeredHitlStreams.delete(id);
      },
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
      for (const [, resolve] of pendingInlineHitl) resolve(undefined);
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
    current: (): ChatController | undefined => chatController,
    activeAgent: (): string | undefined => activeAgent,
    pinAgent: (id: string): void => {
      activeAgent = id;
    },
    streams: {
      register: (id: string): void => {
        registeredHitlStreams.add(id);
      },
      unregister: (id: string): void => {
        registeredHitlStreams.delete(id);
      },
      has: (id: string): boolean => registeredHitlStreams.has(id),
    },
    pendingInlineHitl,
    resetChat,
    resetConversation,
    openSession,
  };
}

export type ChatSession = ReturnType<typeof createChatSession>;
