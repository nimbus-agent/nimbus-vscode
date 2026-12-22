/**
 * The editor selection Ask, Search and Attach Selection act on.
 */

import type { TextEditorLike } from "../vscode-shim.js";

import type { Core } from "./core.js";

// Ask, Search and Attach Selection all act on the editor's selection, and
// refuse the same way when there is none to act on.
export const SELECT_TEXT_FIRST = "Nimbus: select text first.";

export function selectionReader(core: Core): () => TextEditorLike | undefined {
  const { window } = core;

  const selectionEditor = (): TextEditorLike | undefined => {
    const editor = window.activeTextEditor;
    if (editor === undefined || editor.selection.isEmpty) {
      void window.showErrorMessage(SELECT_TEXT_FIRST);
      return undefined;
    }
    return editor;
  };

  return selectionEditor;
}
