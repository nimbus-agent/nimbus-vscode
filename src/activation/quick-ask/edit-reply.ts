/**
 * What becomes of an edit preset's reply: a diff against the file as it is now,
 * never an applied edit.
 */

import { errMsg } from "../../logging.js";
import { redactPath } from "../../quick-ask.js";
import {
  liveTextOf,
  planEditReply,
  type QuickAskTarget,
  SHOW_AS_DIFF,
  showAsDiffPrompt,
} from "../../quick-ask-edit.js";
import type { StreamWriter } from "../../quick-ask-stream.js";

import type { Core } from "../core.js";
import type { Openers } from "../openers.js";

// What an edit preset's tab says once its bare code block is open as a diff.
const DIFF_IS_OPEN = "The suggested change is open as a diff.";

export function createEditReplies(core: Core, openDiff: Openers["openDiff"]) {
  const { window, workspace, log } = core;

  const openQuickAskDiff = async (
    t: QuickAskTarget,
    plan: { left: string; right: string },
    writer: StreamWriter,
    reply: string,
  ): Promise<boolean> => {
    // A diff that cannot open must not lose the reply's code: the whole reply
    // goes back into the tab instead, as Quick Ask always did. True when the
    // diff opened.
    try {
      await openDiff({
        title: `${redactPath(t.path)} ↔ Nimbus quick ask`,
        left: plan.left,
        right: plan.right,
        fileName: redactPath(t.path),
      });
      return true;
    } catch (e) {
      log.error(`nimbus.quickAsk: could not open the diff: ${errMsg(e)}`);
      await writer.replace(reply);
      void window.showErrorMessage(`Nimbus: could not open the diff: ${errMsg(e)}`);
      return false;
    }
  };

  const applyQuickAskEditReply = async (
    reply: string,
    writer: StreamWriter,
    editTarget: QuickAskTarget,
  ): Promise<void> => {
    // The file is re-read by path, never through the focused editor, and only
    // now: an edit made while the reply was in flight must refuse the diff.
    const planFor = () =>
      planEditReply({
        reply,
        target: editTarget,
        live: liveTextOf(workspace.textDocuments, editTarget.path),
      });
    const refuse = async (note: string): Promise<void> => {
      await writer.replace(reply);
      void window.showWarningMessage(note);
    };
    const plan = planFor();
    if (plan.kind === "text") {
      await refuse(plan.note);
      return;
    }
    if (plan.prose.length === 0) {
      // The tab holds the bare code block the diff now shows; say so instead.
      if ((await openQuickAskDiff(editTarget, plan, writer, reply)) && writer.isOpen()) {
        await writer.replace(DIFF_IS_OPEN);
      }
      return;
    }
    // Prose first, so the diff is the tab left in focus — and the file is
    // checked again after that write, which the user can edit through.
    await writer.replace(plan.prose);
    const again = planFor();
    if (again.kind === "text") await refuse(again.note);
    else await openQuickAskDiff(editTarget, again, writer, reply);
  };

  const offerQuickAskDiff = (
    reply: string,
    writer: StreamWriter,
    offerTarget: QuickAskTarget,
  ): void => {
    const planFor = () =>
      planEditReply({
        reply,
        target: offerTarget,
        live: liveTextOf(workspace.textDocuments, offerTarget.path),
      });
    // Checked now as well as at the click: no offer over a file that already
    // changed while Nimbus was answering, or code that would change nothing.
    const offered = planFor();
    if (offered.kind === "text") {
      void window.showWarningMessage(offered.note);
      return;
    }
    // Never awaited: an unanswered offer must not hold the command open. The
    // file is re-checked at the click, against the text captured at send.
    void window
      .showInformationMessage(showAsDiffPrompt(offerTarget), {}, SHOW_AS_DIFF)
      .then(async (clicked) => {
        if (clicked !== SHOW_AS_DIFF) return;
        const plan = planFor();
        if (plan.kind === "text") {
          void window.showWarningMessage(plan.note);
          return;
        }
        await openQuickAskDiff(offerTarget, plan, writer, reply);
      })
      .then(undefined, (e: unknown) =>
        log.error(`nimbus.quickAsk: Show as diff failed: ${errMsg(e)}`),
      );
  };

  return { applyQuickAskEditReply, offerQuickAskDiff };
}
