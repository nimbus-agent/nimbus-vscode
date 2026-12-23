// Routes each message from the extension host to the part of the panel it changes.

import type { ExtensionToWebview } from "../../chat-protocol.js";
import { renderChips, renderTurnChips } from "../render.js";
import { showSuggestion } from "./actions.js";
import { applyMentionResults, forgetMention } from "./mention-menu.js";
import type { Refs } from "./refs.js";
import {
  applyCancelled,
  applyDone,
  applyEmptyState,
  applyError,
  applyHitlInline,
  applyHydrate,
  applyReset,
  applySubTask,
  applyToken,
  applyUserMessage,
  applyWaitingForApproval,
  holdTurnChips,
} from "./transcript.js";

export function applyMessage(r: Refs, msg: ExtensionToWebview): void {
  switch (msg.type) {
    case "reset":
      applyReset(r);
      // The suggestion is NOT cleared: like #attach-mount it is host-owned,
      // and the host posts the new conversation's suggestion just before its
      // "reset" (leaveConversation → onAttachmentsChanged, then reset).
      // forgetMention fences off every query posted so far: a late answer to
      // one of them must not render into the new conversation's dropdown.
      forgetMention(r);
      return;
    case "mentionResults":
      applyMentionResults(r, msg);
      return;
    case "suggestion":
      showSuggestion(r, msg);
      return;
    case "hydrate":
      applyHydrate(r, msg);
      return;
    case "userMessage":
      applyUserMessage(r, msg);
      return;
    case "token":
      applyToken(r, msg.text);
      return;
    case "subTask":
      applySubTask(r, msg);
      return;
    case "hitlInline":
      applyHitlInline(r, msg);
      return;
    case "waitingForApproval":
      applyWaitingForApproval(r);
      return;
    case "done":
      applyDone(r);
      return;
    case "cancelled":
      applyCancelled(r);
      return;
    case "error":
      applyError(r, msg.message);
      return;
    case "emptyState":
      applyEmptyState(r, msg);
      return;
    case "attachments":
      // Full replace, not a patch — this container renders exactly what the
      // host resolved, on every post, and computes nothing itself.
      r.attachMount.innerHTML = renderChips(msg.chips, msg.totalChars, msg.provisional);
      return;
    case "turnAttachments":
      holdTurnChips(renderTurnChips(msg.chips));
      return;
    case "turnAttachmentsFailed":
      holdTurnChips(undefined);
      return;
    case "themeChange":
      return;
  }
}
