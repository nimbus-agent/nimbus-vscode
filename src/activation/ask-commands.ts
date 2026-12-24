/**
 * Ask Nimbus and Ask About Selection.
 */

import {
  buildQuickAskPrompt,
  clampContext,
  QUICK_ASK_MAX_CONTEXT_CHARS,
  redactPath,
} from "../quick-ask.js";
import type { TextEditorLike } from "../vscode-shim.js";
import type { ChatAttachments } from "./chat-attachments.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";

export function registerAskCommands(deps: {
  core: Core;
  session: ChatSession;
  attachments: ChatAttachments;
  selectionEditor: () => TextEditorLike | undefined;
}): void {
  const { window, register } = deps.core;
  const ensureChatController = deps.session.ensure;
  const { primeAttachments } = deps.attachments;
  const { selectionEditor } = deps;

  register("nimbus.ask", async () => {
    // Checked first: a question typed into the box is lost if the refusal comes after it.
    if (!deps.session.canChat()) return;
    const input = await window.showInputBox({ prompt: "Ask Nimbus" });
    if (input === undefined || input.trim().length === 0) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    await primeAttachments(ctl);
    await ctl.start(input.trim());
  });

  register("nimbus.askAboutSelection", async () => {
    const editor = selectionEditor();
    if (editor === undefined) return;
    const selection = editor.document.getText(editor.selection);
    const trimmed = typeof selection === "string" ? selection.trim() : "";
    if (trimmed.length === 0) return;
    if (!deps.session.canChat()) return;
    const prefix = await window.showInputBox({
      prompt: "Ask about the selected code",
      value: "Explain this:",
    });
    if (prefix === undefined) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    // Clamp and redact on the same terms as quick-ask and the chat participant:
    // an unbounded selection (a minified bundle, a pasted log) must not go to the
    // Gateway verbatim, and the absolute path would leak the OS username and
    // directory layout into the agent context and the egress ledger.
    const { code, truncated } = clampContext(trimmed, QUICK_ASK_MAX_CONTEXT_CHARS);
    if (truncated) {
      void window.showWarningMessage(
        `Nimbus: context truncated to ${QUICK_ASK_MAX_CONTEXT_CHARS} characters.`,
      );
    }
    await primeAttachments(ctl);
    await ctl.start(
      buildQuickAskPrompt({
        question: prefix,
        code,
        filePath: redactPath(editor.document.fileName),
        languageId: editor.document.languageId,
        truncated,
      }),
    );
  });
}
