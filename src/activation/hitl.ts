/**
 * Where a consent request is shown and how its answer goes back: inline in the chat
 * panel, else a toast or a modal.
 */

import type { ChatPanel } from "../chat/chat-panel.js";
import { hitlDetailsText } from "../hitl/hitl-details.js";
import { createModalSurface } from "../hitl/hitl-modal.js";
import { createHitlRouter, type HitlDecision } from "../hitl/hitl-router.js";
import { createToastSurface } from "../hitl/hitl-toast.js";
import { createTypedConfirmSurface } from "../hitl/hitl-typed.js";
import { errMsg } from "../logging.js";
import type { ChatSession, PendingInlineHitl } from "./chat-session.js";
import type { Core } from "./core.js";
import type { Openers } from "./openers.js";
import type { StatusPolling } from "./status-polling.js";

export interface InlineHitlReq {
  requestId: string;
  prompt: string;
  details?: unknown;
  streamId?: string;
}

export function createInlineHitlSurface(args: {
  getPanel: () => ChatPanel | undefined;
  pending: PendingInlineHitl;
  fallback: (req: InlineHitlReq) => Promise<HitlDecision | undefined>;
}): (req: InlineHitlReq) => Promise<HitlDecision | undefined> {
  return async (req) => {
    const panel = args.getPanel();
    if (panel === undefined) return await args.fallback(req);
    return await new Promise<HitlDecision | undefined>((resolve) => {
      args.pending.set(req.requestId, { resolve, streamId: req.streamId });
      const payload: Record<string, unknown> = {
        type: "hitlInline",
        requestId: req.requestId,
        prompt: req.prompt,
      };
      if (req.details !== undefined) payload["details"] = req.details;
      void panel.postMessage(payload);
    });
  };
}

/** The Gateway's refusal of an answer to a request it no longer holds (`ipc/consent.ts`). */
const NO_LONGER_ASKED = "Unknown or foreign consent request";

export function createHitl(
  core: Core,
  session: ChatSession,
  status: StatusPolling,
  openReadonly: Openers["openReadonlyJson"],
) {
  const { window, settings, log, connection, nimbus } = core;
  const { panels: chatPanelFactory, pendingInlineHitl } = session;

  const showInlineInWebview = createInlineHitlSurface({
    getPanel: () => chatPanelFactory.current(),
    pending: pendingInlineHitl,
    // Unreachable in practice: a request is asked inline only while the panel is on the screen.
    fallback: async () => undefined,
  });

  return createHitlRouter({
    chatPanelVisibleAndFocused: () => {
      const p = chatPanelFactory.current();
      return p?.isVisible() === true && p.isActive();
    },
    streamRegistered: (streamId) => session.streams.has(streamId),
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    showInline: showInlineInWebview,
    showToast: createToastSurface(window),
    showModal: createModalSurface(window),
    askTyped: createTypedConfirmSurface(window),
    alreadyAnswered: () => {
      void window.showInformationMessage(
        "Nimbus: you had already answered this one. Your first answer stands.",
        {},
      );
    },
    openDetails: async (req) => {
      try {
        await openReadonly("Nimbus approval.txt", hitlDetailsText(req), "source");
      } catch (e) {
        log.error(`HITL details failed: ${errMsg(e)}`);
      }
    },
    sendResponse: async (requestId, decision, typed) => {
      const c = nimbus();
      if (c === undefined) {
        log.warn("HITL response dropped: no Gateway connection");
        void window.showWarningMessage(
          "Nimbus: your answer was not sent, because the Gateway is not connected. Nothing was approved.",
          {},
        );
        return;
      }
      try {
        await c.consentRespond({
          requestId,
          approved: decision === "approve",
          ...(typed === undefined ? {} : { typed }),
          // Every answer reaching here was given by a person (a click or typed text).
          answerSource: "human",
        });
      } catch (e) {
        const reason = errMsg(e);
        log.error(`HITL sendResponse failed: ${reason}`);
        void window.showWarningMessage(
          reason.includes(NO_LONGER_ASKED)
            ? "Nimbus: your answer came too late. The Gateway had stopped waiting for it (it waits 2 minutes), so nothing was approved. Run the action again to be asked again."
            : `Nimbus: your answer may not have reached the Gateway: ${reason}`,
          {},
        );
      }
    },
    onCountChange: (count) => {
      status.setPendingHitl(count);
      status.render(connection.current());
    },
    alwaysModal: () => settings.hitlAlwaysModal(),
  });
}
