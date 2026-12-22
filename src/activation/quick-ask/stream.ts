/**
 * Quick Ask's picker and its streaming reply: choosing the question, consuming the
 * stream under a cancellable notification, and saying what went wrong.
 */

import { type AskStreamHandle, isJsonRpcError } from "@nimbus-dev/client";
import { GatewayNotConnected, isEgressCancelled } from "../../egress/gated-client.js";
import { errMsg } from "../../logging.js";
import { validateQuestion } from "../../quick-ask.js";
import { filePresetsFor, type QuickAskPreset, resolvePresets } from "../../quick-ask-presets.js";
import { consumeQuickAskStream, type StreamWriter } from "../../quick-ask-stream.js";
import type { QuickPickItemLike } from "../../vscode-shim.js";
import { PROGRESS_LOCATION_NOTIFICATION } from "../../vscode-shim.js";

import type { Core } from "../core.js";

// A quick-ask picker row: a preset action, or (no `preset`) the custom-question
// row. The handler keys off the presence of `preset`, not the label text, so a
// user-defined preset named "Custom question…" is never mistaken for the custom
// row.
type QuickAskPick = QuickPickItemLike & { preset?: QuickAskPreset };

export const QUICK_ASK_NOT_CONNECTED = "Nimbus: not connected to the Gateway.";

const QUICK_ASK_UPDATE = "Nimbus: this Gateway can't answer — update Nimbus.";

const METHOD_NOT_FOUND = -32601;

export function createQuickAskStream(core: Core) {
  const { window, settings, log, connection } = core;

  const couldNotAnswer = (message: string): void => {
    let end = message.length;
    while (end > 0 && message[end - 1] === ".") end -= 1;
    const trimmed = message.slice(0, end);
    log.warn(`nimbus.quickAsk: couldn't answer: ${trimmed}`);
    void window.showWarningMessage(`Nimbus: couldn't answer: ${trimmed}.`);
  };

  const pickQuickAskQuestion = async (
    doc: { fileName: string; languageId: string; getText(): string },
    scope: string,
  ): Promise<{ pick: QuickAskPick; question: string } | undefined> => {
    // Infra files (terraform, k8s/helm YAML, Dockerfile, workflow YAML) get the
    // ops presets prepended — the user's configured/default presets follow.
    // Classification reads the DOCUMENT head, not the selection: a selected
    // manifest subsection without apiVersion/kind must not suppress the presets.
    const opsPresets = filePresetsFor(doc.fileName, doc.languageId, doc.getText().slice(0, 2000));
    const presets = [...opsPresets, ...resolvePresets(settings.quickAskPresets())];
    const items: QuickAskPick[] = [
      ...presets.map(
        (preset): QuickAskPick => ({
          label: preset.label,
          ...(preset.description !== undefined ? { detail: preset.description } : {}),
          preset,
        }),
      ),
      { label: "Custom question…" },
    ];
    const pick = await window.showQuickPick(items, {
      placeHolder: `Pick a quick-ask action for the ${scope}`,
      matchOnDetail: true,
    });
    if (pick === undefined) return undefined;
    const question = await window.showInputBox({
      prompt: `Ask a question about the ${scope}`,
      placeHolder: "e.g. What does this do? How can I simplify it?",
      value: pick.preset?.prompt ?? "",
      validateInput: validateQuestion,
    });
    if (question === undefined || validateQuestion(question) !== undefined) return undefined;
    return { pick, question };
  };

  const runQuickAskStream = async (
    handle: AskStreamHandle,
    ac: AbortController,
    writer: StreamWriter,
  ) => {
    let cancelled = false;
    const result = await window.withProgress(
      {
        location: PROGRESS_LOCATION_NOTIFICATION,
        title: "Nimbus is answering…",
        cancellable: true,
      },
      async (progress, token) => {
        const onCancel = token.onCancellationRequested(() => {
          cancelled = true;
          ac.abort();
          // As well as the abort: the client listens on the signal only once
          // the Gateway has named the stream, and cancel() ends it before then.
          void handle
            .cancel()
            .then(undefined, (e: unknown) =>
              log.debug(`nimbus.quickAsk: cancel failed: ${errMsg(e)}`),
            );
        });
        try {
          return await consumeQuickAskStream(handle, {
            writer,
            cancelled: () => cancelled,
            onHitl: () => progress.report({ message: "Waiting for your approval…" }),
            onHitlCleared: () => progress.report({ message: "" }),
          });
        } finally {
          onCancel.dispose();
        }
      },
    );
    return { cancelled, result };
  };

  const handleQuickAskErrorResult = (result: { code: string; message: string }): void => {
    if (result.code === "transport_closed") {
      // Phrased so the connection manager's dead-transport test matches.
      connection.noteTransportFailure(new Error(`socket closed: ${result.message}`));
    }
    if (result.code === "stream_start_failed" && /method not found|-32601/i.test(result.message)) {
      void window.showInformationMessage(QUICK_ASK_UPDATE, {});
      return;
    }
    // A failed start may be a dead socket; the manager's own test decides.
    if (result.code === "stream_start_failed") {
      connection.noteTransportFailure(new Error(result.message));
    }
    couldNotAnswer(result.message);
  };

  const handleQuickAskException = (e: unknown): void => {
    // Cancelling at the preview is a normal outcome, like dismissing the
    // Quick Pick above — say nothing.
    if (isEgressCancelled(e)) {
      log.debug("nimbus.quickAsk cancelled at the pre-flight preview");
      return;
    }
    if (e instanceof GatewayNotConnected) {
      void window.showErrorMessage(QUICK_ASK_NOT_CONNECTED);
      return;
    }
    if (isJsonRpcError(e) && e.code === METHOD_NOT_FOUND) {
      void window.showInformationMessage(QUICK_ASK_UPDATE, {});
      return;
    }
    if (!isJsonRpcError(e)) connection.noteTransportFailure(e);
    couldNotAnswer(errMsg(e));
  };

  return {
    couldNotAnswer,
    pickQuickAskQuestion,
    runQuickAskStream,
    handleQuickAskErrorResult,
    handleQuickAskException,
  };
}
