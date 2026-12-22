/**
 * Search, Search Selection, Find Related and clearing the recent searches.
 */

import { errMsg } from "../../logging.js";
import { type RankedResult, sameName } from "../../search.js";
import type { createSearchHistory } from "../../search-history.js";
import { parseIndexRow } from "../../sidebar/index.js";
import { nodePayload } from "../../sidebar/parse-helpers.js";
import type { TextEditorLike } from "../../vscode-shim.js";

import type { Core } from "../core.js";
import type { RunSearch } from "./picker.js";

export function registerSearchCommands(deps: {
  core: Core;
  runSearch: RunSearch;
  searchHistory: ReturnType<typeof createSearchHistory>;
  selectionEditor: () => TextEditorLike | undefined;
}): void {
  const { window, log, register } = deps.core;
  const { runSearch, searchHistory, selectionEditor } = deps;

  register("nimbus.search", () => {
    runSearch(undefined, { mode: "search" });
  });

  // Recent searches only: saved ones are the user's deliberate keep.
  register("nimbus.clearSearchHistory", async () => {
    // Counted as the picker lists them: a recent search also saved shows
    // under Saved only.
    const savedKeys = new Set(searchHistory.saved().map((q) => q.toLowerCase()));
    const count = searchHistory.recent().filter((q) => !savedKeys.has(q.toLowerCase())).length;
    if (count === 0) {
      void window.showInformationMessage("Nimbus: there are no recent searches to clear.", {});
      return;
    }
    const choice = await window.showWarningMessage(
      `Clear ${count} recent search${count === 1 ? "" : "es"}? Saved searches are kept.`,
      { modal: true },
      "Clear",
    );
    if (choice !== "Clear") return;
    try {
      await searchHistory.clearRecent();
    } catch (e) {
      log.warn(`search history: could not clear: ${errMsg(e)}`);
    }
  });

  register("nimbus.searchSelection", () => {
    const editor = selectionEditor();
    if (editor === undefined) return;
    runSearch(editor.document.getText(editor.selection));
  });

  register("nimbus.findRelated", () => {
    const editor = window.activeTextEditor;
    const selection =
      editor !== undefined && !editor.selection.isEmpty
        ? editor.document.getText(editor.selection)
        : "";
    if (selection.trim().length === 0) {
      void window.showErrorMessage("Nimbus: select text to find related items.");
      return;
    }
    runSearch(selection, { placeholder: "Related to selection…", exclude: sameName(selection) });
  });

  register("nimbus.findRelatedFromIndex", (...args) => {
    // view/item/context command: args[0] is the tree NODE; the IndexItem rides
    // on node.payload (see itemToRow), mirroring nimbus.askAboutIndexItem.
    const item = parseIndexRow(nodePayload(args[0]));
    if (item === undefined) return;
    const byName = sameName(item.name);
    const exclude = (r: RankedResult): boolean =>
      (item.url !== undefined && r.url === item.url) || byName(r);
    runSearch(item.name, { placeholder: `Related to "${item.name}"…`, exclude });
  });
}
