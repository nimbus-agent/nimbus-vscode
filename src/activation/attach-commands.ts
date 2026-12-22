/**
 * Attaching to Ask from a command: a selection, the function around the cursor, the
 * Ask Nimbus lens and an Index row.
 */

import { toRepoRelative } from "../chat/attachment-paths.js";
import { createFunctionAttachCommands } from "../codelens/commands.js";
import {
  ATTACH_FUNCTION_COMMAND,
  fetchFunctionCandidates,
  registerFunctionCodeLens,
  toggleCodeLensSetting,
} from "../codelens/real-code-lens.js";
import { parseIndexRow } from "../sidebar/index.js";
import { nodePayload } from "../sidebar/parse-helpers.js";
import type { TextEditorLike } from "../vscode-shim.js";
import type { ChatAttachments } from "./chat-attachments.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import { SELECT_TEXT_FIRST } from "./selection.js";

export function registerAttachCommands(deps: {
  core: Core;
  session: ChatSession;
  attachments: ChatAttachments;
  selectionEditor: () => TextEditorLike | undefined;
}): void {
  const { ctx, window, workspace, settings, log, register } = deps.core;
  const { panels: chatPanelFactory, ensure: ensureChatController } = deps.session;
  const { attachPicker, attachIndexItem, workspaceRoot } = deps.attachments;
  const { selectionEditor } = deps;

  register("nimbus.attachContext", () => attachPicker());

  // The one way a snapshot of editor text becomes an attachment — shared by
  // Attach Selection, the Ask Nimbus lens and Attach Enclosing Function, so
  // the three cannot drift on path or line base. Lines arrive zero-based.
  const attachSnapshot = (
    fsPath: string,
    startLine: number,
    endLine: number,
    text: string,
  ): void => {
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    ctl.attach({
      kind: "selection",
      path: toRepoRelative(workspaceRoot(), fsPath),
      // One-based, matching every other line number this codebase sends
      // outward (see briefs/params.ts's whyParams and diagnostics/context.ts).
      startLine: startLine + 1,
      endLine: endLine + 1,
      text,
    });
    // ensureChatController() only creates+reveals the panel on FIRST use; see
    // the matching comment in attachIndexItem.
    chatPanelFactory.current()?.reveal();
  };

  register("nimbus.attachSelectionToAsk", () => {
    const editor = selectionEditor();
    if (editor === undefined) return;
    // Captured NOW: a stored range drifts under edits, and the assembler wants
    // the text as it looked at attach time, not a pointer that can go stale.
    const text = editor.document.getText(editor.selection);
    // Same message as the empty-selection case above: a whitespace-only
    // selection is not usefully "selected text" either, and a silent no-op
    // here would look identical to the command doing nothing at all.
    if (text.trim().length === 0) {
      void window.showErrorMessage(SELECT_TEXT_FIRST);
      return;
    }
    attachSnapshot(
      editor.document.fileName,
      editor.selection.start.line,
      editor.selection.end.line,
      text,
    );
  });

  // The Ask Nimbus lens and its keyboard twin. Both snapshot the function's
  // CURRENT text — the lens re-resolves its function at click, since the
  // range it was drawn with may be stale (see src/codelens/symbols.ts).
  const functionAttach = createFunctionAttachCommands({
    candidates: (path) => fetchFunctionCandidates(path, log),
    // The live buffer when the file is open, so unsaved edits are what attach.
    readText: async (path) => (await workspace.openTextDocument(path)).getText(),
    activeEditor: () => {
      const editor = window.activeTextEditor;
      return editor === undefined
        ? undefined
        : {
            path: editor.document.fileName,
            scheme: editor.document.uri.scheme,
            line: editor.selection.active.line,
            text: editor.document.getText(),
          };
    },
    attach: attachSnapshot,
    showError: (message) => void window.showErrorMessage(message),
  });
  register(ATTACH_FUNCTION_COMMAND, (arg) => functionAttach.attachFromLens(arg));
  register("nimbus.attachEnclosingFunctionToAsk", () => functionAttach.attachEnclosing());
  register("nimbus.toggleCodeLens", () => toggleCodeLensSetting());
  ctx.subscriptions.push(registerFunctionCodeLens({ enabled: settings.codeLensEnabled, log }));

  register("nimbus.attachIndexItemToAsk", async (...args) => {
    // A view/item/context command receives the tree NODE element, not the
    // row's command.arguments — the IndexItem rides on node.payload (see
    // itemToRow), exactly as nimbus.askAboutIndexItem reads it.
    const item = parseIndexRow(nodePayload(args[0]));
    if (item === undefined) return;
    const ctl = ensureChatController();
    if (ctl === undefined) return;
    // The row carries no snippet at all (NimbusItem has no such field) — pass
    // "" so attachIndexItem tries a named searchRanked lookup and, failing
    // that, falls back to the buildAskPrompt metadata block, exactly as the
    // picker's index rows do when theirs turns out empty too.
    await attachIndexItem(ctl, item, "");
  });
}
