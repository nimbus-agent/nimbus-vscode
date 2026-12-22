/**
 * The recent and saved searches a search-mode picker lists while its box is
 * empty, their row buttons, and what records or saves a query.
 */
import { errMsg, type Logger } from "../../logging.js";
import type { HistoryPick, SearchPick } from "../../search.js";
import type { createSearchHistory } from "../../search-history.js";
import { describeFilters, parseSearchQuery } from "../../search-query.js";
import type { QuickPickLike, WindowApi } from "../../vscode-shim.js";

export interface HistoryRowsDeps {
  readonly qp: QuickPickLike<SearchPick>;
  readonly history: ReturnType<typeof createSearchHistory>;
  readonly window: WindowApi;
  readonly log: Logger;
  readonly themeIcon: (id: string) => unknown;
  readonly isDisposed: () => boolean;
}

const LIMIT_MESSAGE = "Nimbus: 50 saved searches is the limit — remove one first.";

export function createHistoryRows(deps: HistoryRowsDeps) {
  const { qp, history, window, log, themeIcon } = deps;
  // One object per button kind, shared by every row: a click arrives as the
  // object itself, so dispatch is by identity, and the row says which query.
  const unsaveButton = { iconPath: themeIcon("close"), tooltip: "Remove from saved" };
  const saveRowButton = { iconPath: themeIcon("star-empty"), tooltip: "Save" };
  const forgetButton = { iconPath: themeIcon("close"), tooltip: "Remove" };
  const historyPick = (query: string, saved: boolean): HistoryPick => ({
    pickKind: "history",
    label: `$(${saved ? "star-full" : "history"}) ${query}`,
    description: describeFilters(parseSearchQuery(query, Date.now())),
    query,
    saved,
    alwaysShow: true,
    buttons: saved ? [unsaveButton] : [saveRowButton, forgetButton],
  });
  const render = (): void => {
    const saved = history.saved();
    const savedKeys = new Set(saved.map((q) => q.toLowerCase()));
    const recent = history.recent().filter((q) => !savedKeys.has(q.toLowerCase()));
    const items: SearchPick[] = [];
    if (saved.length > 0) {
      items.push({ pickKind: "separator", label: "Saved", kind: -1 });
      for (const q of saved) items.push(historyPick(q, true));
    }
    if (recent.length > 0) {
      items.push({ pickKind: "separator", label: "Recent", kind: -1 });
      for (const q of recent) items.push(historyPick(q, false));
    }
    qp.items = items;
  };
  // The rows belong to the empty box only; a change that lands after the
  // user has typed (or the picker has gone) leaves the list alone.
  const rerender = (): void => {
    if (!deps.isDisposed() && qp.value.trim() === "") render();
  };
  const change = async (row: HistoryPick, button: unknown): Promise<void> => {
    try {
      if (row.saved && button === unsaveButton) await history.unsave(row.query);
      else if (!row.saved && button === forgetButton) await history.forget(row.query);
      else if (!row.saved && button === saveRowButton) {
        if ((await history.save(row.query)) === "limit") {
          void window.showInformationMessage(LIMIT_MESSAGE, {});
        }
      } else return;
    } catch (e) {
      log.warn(`search history: could not update "${row.query}": ${errMsg(e)}`);
    }
    rerender();
  };

  return {
    render,
    change,
    /** The title-bar star. An empty box answers with a message: buttons cannot be disabled. */
    saveTyped: async (): Promise<void> => {
      const q = qp.value.trim();
      if (q === "") {
        void window.showInformationMessage("Nimbus: type a search first, then save it.", {});
        return;
      }
      try {
        const result = await history.save(q);
        let message: string;
        if (result === "saved") message = `Nimbus: saved the search "${q}".`;
        else if (result === "already-saved") message = `Nimbus: "${q}" is already saved.`;
        else message = LIMIT_MESSAGE;
        void window.showInformationMessage(message, {});
      } catch (e) {
        log.warn(`search: could not save "${q}": ${errMsg(e)}`);
      }
    },
    /** A result was used: keep its query, if long enough to be worth offering again. */
    record: (): void => {
      const q = qp.value.trim();
      if (q.length < 2) return;
      history
        .record(q)
        .catch((e: unknown) => log.warn(`search history: could not record "${q}": ${errMsg(e)}`));
    },
  };
}
