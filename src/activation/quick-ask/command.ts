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

import type { TextEditorLike } from "../../vscode-shim.js";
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
  const { ctx, window, nimbus, register } = core;
  const quickAsk = createQuickAskStream(core);
  const replies = createEditReplies(core, deps.openDiff);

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
    const chosen = await quickAsk.pickQuickAskQuestion(doc, scope);
    if (chosen === undefined) return;
    await send(buildRequest(core, editor, chosen));
  });

  async function send(request: ReturnType<typeof buildRequest>): Promise<void> {
    const ac = new AbortController();
    const options: AskStreamOptions = {
      ...(request.agent.length > 0 ? { agent: request.agent } : {}),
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
      const handle = await stream(request.prompt, options, request.preview);
      // Only now, past the gate: a "Nimbus is answering…" notification must
      // never sit over a preview that is still asking whether to send.
      const { cancelled, result } = await quickAsk.runQuickAskStream(handle, ac, writer);
      // `cancelled` as well: a Cancel landing after `done` arrived — while the
      // tab opened or flushed — must still stop every diff and offer below.
      if (cancelled || result.outcome === "cancelled") return;
      if (result.outcome === "error") {
        quickAsk.handleQuickAskErrorResult(result);
        return;
      }
      await deliverReply(window, replies, result.reply, writer, request);
    } catch (e) {
      quickAsk.handleQuickAskException(e);
    }
  }
}

type QuickAskChoice = NonNullable<
  Awaited<ReturnType<ReturnType<typeof createQuickAskStream>["pickQuickAskQuestion"]>>
>;

/** Capture the context, say if it was cut short, and build what is sent and previewed. */
function buildRequest(core: Core, editor: TextEditorLike, { pick, question }: QuickAskChoice) {
  const doc = editor.document;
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
    void core.window.showWarningMessage(
      `Nimbus: context truncated to ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`,
    );
  }
  const prompt = buildQuickAskPrompt({
    question: editTarget === undefined ? question : `${question}\n\n${editInstruction(editTarget)}`,
    code,
    filePath: redactPath(doc.fileName),
    languageId: doc.languageId,
    truncated,
  });
  const agent = core.settings.askAgent();
  const omissions = [
    ...(truncated ? [`Context truncated at ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`] : []),
    ...(editTarget === undefined ? [] : [editOmission(editTarget)]),
  ];
  const preview = {
    action: "Quick Ask",
    files: [{ name: redactPath(doc.fileName), note: capture.note }],
    omissions,
  };
  return { pick, capture, editTarget, prompt, agent, preview };
}

/** A finished reply: applied as a diff, offered as one, or left in its tab. */
async function deliverReply(
  window: Core["window"],
  replies: ReturnType<typeof createEditReplies>,
  reply: string,
  writer: StreamWriter,
  { pick, capture, editTarget }: ReturnType<typeof buildRequest>,
): Promise<void> {
  if (reply.length === 0) {
    void window.showInformationMessage(NO_REPLY_NOTICE, {});
    return;
  }
  if (editTarget !== undefined) {
    await replies.applyQuickAskEditReply(reply, writer, editTarget);
    return;
  }
  if (pick.preset?.edit === true && capture.target === undefined) {
    void window.showWarningMessage(noTargetNote(capture.noTarget));
    return;
  }
  if (capture.target !== undefined && splitFirstFence(reply) !== undefined) {
    replies.offerQuickAskDiff(reply, writer, capture.target);
  }
}
