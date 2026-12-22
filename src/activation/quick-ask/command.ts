/**
 * `nimbus.quickAsk`: capture the selection or file, pass the pre-flight gate,
 * stream the reply into one tab.
 */

import type { AskStreamHandle, AskStreamOptions } from "@nimbus-dev/client";
import type { createEgressGate } from "../../egress/gate.js";
import { gateCheckedAskStream } from "../../egress/gated-client.js";
import {
  buildQuickAskPrompt,
  NO_REPLY_NOTICE,
  QUICK_ASK_MAX_CONTEXT_CHARS,
  redactPath,
} from "../../quick-ask.js";
import {
  captureQuickAsk,
  editInstruction,
  editOmission,
  noTargetNote,
  splitFirstFence,
} from "../../quick-ask-edit.js";
import type { StreamWriter } from "../../quick-ask-stream.js";
import { createStreamDocs } from "../../real-stream-doc.js";

import type { Core } from "../core.js";
import type { ActivateDeps } from "../deps.js";
import type { Openers } from "../openers.js";
import { createEditReplies } from "./edit-reply.js";
import { createQuickAskStream, QUICK_ASK_NOT_CONNECTED } from "./stream.js";

export function registerQuickAsk(deps: {
  core: Core;
  egressGate: ReturnType<typeof createEgressGate>;
  openDiff: Openers["openDiff"];
  overrides: Pick<ActivateDeps, "streamDocs">;
}): void {
  const { core, egressGate, overrides } = deps;
  const { ctx, window, settings, nimbus, register } = core;
  const {
    pickQuickAskQuestion,
    runQuickAskStream,
    handleQuickAskErrorResult,
    handleQuickAskException,
  } = createQuickAskStream(core);
  const { applyQuickAskEditReply, offerQuickAskDiff } = createEditReplies(core, deps.openDiff);

  // Built on first use, so activation never registers a provider Quick Ask has
  // not needed yet.
  let realStreamDocs: ReturnType<typeof createStreamDocs> | undefined;
  const streamDocs = (): { writerFor(title: string): StreamWriter } => {
    if (overrides.streamDocs !== undefined) return overrides.streamDocs;
    if (realStreamDocs === undefined) {
      realStreamDocs = createStreamDocs();
      ctx.subscriptions.push(realStreamDocs);
    }
    return realStreamDocs;
  };

  register("nimbus.quickAsk", async () => {
    const editor = window.activeTextEditor;
    if (editor === undefined) {
      void window.showErrorMessage("Nimbus: open a file first.");
      return;
    }
    // The document is held now; its text and selection are captured only once
    // the question is final (below), so an edit made while the picker or the
    // input box is open is what gets sent — and what a diff is checked against.
    const doc = editor.document;
    // A whitespace-only selection is treated as no selection → whole-file context.
    const hasSelection =
      !editor.selection.isEmpty && doc.getText(editor.selection).trim().length > 0;
    const scope = hasSelection ? "selected code" : "active file";
    if (nimbus() === undefined) {
      void window.showErrorMessage(QUICK_ASK_NOT_CONNECTED);
      return;
    }
    const chosen = await pickQuickAskQuestion(doc, scope);
    if (chosen === undefined) return;
    const { pick, question } = chosen;
    const capture = captureQuickAsk({
      fullText: doc.getText(),
      scheme: doc.uri.scheme,
      path: doc.fileName,
      selection: editor.selection,
      max: QUICK_ASK_MAX_CONTEXT_CHARS,
    });
    const { code, truncated, target } = capture;
    // An edit preset with a target asks for the replacement of exactly the
    // lines sent; without one it is sent as a plain question.
    const editTarget = pick.preset?.edit === true ? target : undefined;
    if (truncated) {
      void window.showWarningMessage(
        `Nimbus: context truncated to ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`,
      );
    }
    const prompt = buildQuickAskPrompt({
      question:
        editTarget === undefined ? question : `${question}\n\n${editInstruction(editTarget)}`,
      code,
      filePath: redactPath(editor.document.fileName),
      languageId: editor.document.languageId,
      truncated,
    });
    const agent = settings.askAgent();
    const ac = new AbortController();
    const options: AskStreamOptions = {
      ...(agent.length > 0 ? { agent } : {}),
      signal: ac.signal,
    };
    // One tab for the whole answer: it streams the reply, and an edit preset's
    // prose, refusal or fallback text replaces its content rather than opening
    // a second `Nimbus reply.md`.
    const writer = streamDocs().writerFor("Nimbus reply.md");
    try {
      const stream = gateCheckedAskStream<AskStreamHandle, AskStreamOptions>(
        () => nimbus(),
        egressGate,
        "quickAsk",
      );
      const handle = await stream(prompt, options, {
        action: "Quick Ask",
        files: [
          {
            name: redactPath(editor.document.fileName),
            note: capture.note,
          },
        ],
        omissions: [
          ...(truncated ? [`Context truncated at ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`] : []),
          ...(editTarget === undefined ? [] : [editOmission(editTarget)]),
        ],
      });
      // Only now, past the gate: a "Nimbus is answering…" notification must
      // never sit over a preview that is still asking whether to send.
      const { cancelled, result } = await runQuickAskStream(handle, ac, writer);
      // `cancelled` as well: a Cancel landing after `done` arrived — while the
      // tab opened or flushed — must still stop every diff and offer below.
      if (cancelled || result.outcome === "cancelled") return;
      if (result.outcome === "error") {
        handleQuickAskErrorResult(result);
        return;
      }
      const reply = result.reply;
      if (reply.length === 0) {
        void window.showInformationMessage(NO_REPLY_NOTICE, {});
        return;
      }
      if (editTarget !== undefined) {
        await applyQuickAskEditReply(reply, writer, editTarget);
        return;
      }
      if (pick.preset?.edit === true && capture.target === undefined) {
        void window.showWarningMessage(noTargetNote(capture.noTarget));
        return;
      }
      if (capture.target !== undefined && splitFirstFence(reply) !== undefined) {
        offerQuickAskDiff(reply, writer, capture.target);
      }
    } catch (e) {
      handleQuickAskException(e);
    }
  });
}
