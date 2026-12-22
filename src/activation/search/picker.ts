/**
 * The search Quick Pick: its title-bar buttons, history rows, preview, the
 * Filter round trip and what accepting or attaching a result does.
 */
import { errMsg } from "../../logging.js";
import {
  normalizeInline,
  type RankedResult,
  type ResultPick,
  type SearchPick,
} from "../../search.js";
import type { createSearchHistory } from "../../search-history.js";
import type { IndexItem } from "../../sidebar/index.js";
import type { QuickPickLike } from "../../vscode-shim.js";
import type { ChatAttachments } from "../chat-attachments.js";
import type { ChatSession } from "../chat-session.js";
import type { Core } from "../core.js";
import type { SearchPreview } from "../deps.js";
import type { Openers } from "../openers.js";
import type { ChooseFilter } from "./filters.js";
import { createHistoryRows } from "./history-rows.js";
import { createPreviewController } from "./preview-controller.js";
import { createQueryRunner } from "./run-query.js";

// Type-to-search debounce.
const SEARCH_DEBOUNCE_MS = 200;
const SELECTION_PREFILL_MAX = 150;

export interface SearchDeps {
  readonly core: Core;
  readonly session: ChatSession;
  readonly attachments: ChatAttachments;
  readonly openSource: Openers["openSource"];
  readonly searchPreview: SearchPreview;
  readonly searchHistory: ReturnType<typeof createSearchHistory>;
  readonly chooseFilter: ChooseFilter;
  readonly themeIcon: (id: string) => unknown;
  readonly debounceMs: number | undefined;
}

/**
 * `mode` decides what the box means. "search" is the Search command's own
 * picker, where the text is the user's query; "plain" is every surface that
 * seeds the box with text the user did not type as a query (a selection, an
 * index item's name, a diagnostic), so nothing in it is read as anything but
 * words. The preview belongs to both.
 *
 * `rawValue` seeds the box verbatim — no whitespace collapse, no truncation —
 * for a re-open that must hand back exactly what was there; `seen` carries
 * the services and types the previous picker's results showed.
 */
export interface SearchOptions {
  mode?: "search" | "plain";
  rawValue?: string;
  seen?: { services: string[]; types: string[] };
  placeholder?: string;
  emptyText?: string;
  exclude?: (r: RankedResult) => boolean;
}

export type RunSearch = (initialValue?: string, opts?: SearchOptions) => void;

interface OpenPicker {
  readonly qp: QuickPickLike<SearchPick>;
  readonly mode: "search" | "plain";
  isDisposed(): boolean;
}

export function createSearchRunner(deps: SearchDeps): RunSearch {
  const { core, searchPreview, searchHistory, chooseFilter, themeIcon } = deps;
  const { ctx, window, settings, log, nimbus } = core;

  const runSearch: RunSearch = (initialValue, opts) => {
    const client = nimbus();
    if (client === undefined) {
      void window.showErrorMessage("Nimbus: not connected to Gateway.");
      return;
    }
    const mode = opts?.mode ?? "plain";
    const qp = window.createQuickPick<SearchPick>();
    qp.placeholder = opts?.placeholder ?? "Search the local Nimbus index";
    if (mode === "search") qp.title = "Nimbus Search";
    // Services and types this session's results have shown (plus any carried
    // over a filter round-trip) — what the Filter button offers.
    const seenServices = new Set(opts?.seen?.services ?? []);
    const seenTypes = new Set(opts?.seen?.types ?? []);
    // Set while the picker hides for the Filter flow, which re-opens it: that
    // hide is not the user leaving, so it closes nothing.
    let roundTrip = false;
    // alwaysShow on every result makes these largely moot (VS Code can't filter
    // out our rows), but set both for parity with the intended UX.
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const picker: OpenPicker = { qp, mode, isDisposed: () => disposed };

    const preview = createPreviewController({
      globalState: ctx.globalState,
      searchPreview,
      log,
      themeIcon,
      isDisposed: picker.isDisposed,
      highlighted: () => qp.activeItems[0],
    });
    const openFilter = (): void => {
      const value = qp.value;
      const seen = {
        services: [...seenServices].sort((a, b) => a.localeCompare(b)),
        types: [...seenTypes].sort((a, b) => a.localeCompare(b)),
      };
      roundTrip = true;
      qp.hide();
      void chooseFilter(value, seen)
        .catch((e: unknown) => {
          log.warn(`search filter failed: ${errMsg(e)}`);
          return value;
        })
        .then((next) => {
          // runSearch refuses without a Gateway, and the preview this picker
          // kept for the re-open would then have no picker left to close it.
          if (nimbus() === undefined) preview.close();
          runSearch(undefined, { mode: "search", rawValue: next, seen });
        });
    };

    // Title-bar buttons. A click arrives as the very object put in `buttons`,
    // so dispatch is by identity — and a stale object (one replaced since)
    // matches nothing. Preview is the one button every mode carries; a mode's
    // own buttons go ahead of it.
    let previewButton = preview.button();
    const filterButton = { iconPath: themeIcon("filter"), tooltip: "Filter…" };
    const saveButton = { iconPath: themeIcon("star-empty"), tooltip: "Save this search" };
    const renderButtons = (): void => {
      previewButton = preview.button();
      const buttons: unknown[] = [];
      if (mode === "search") buttons.push(filterButton, saveButton);
      buttons.push(previewButton);
      qp.buttons = buttons;
    };
    renderButtons();

    const history = createHistoryRows({
      qp,
      history: searchHistory,
      window,
      log,
      themeIcon,
      isDisposed: picker.isDisposed,
    });

    qp.onDidTriggerButton((button) => {
      if (button === previewButton) preview.toggle(renderButtons);
      else if (mode === "search" && button === filterButton) openFilter();
      else if (mode === "search" && button === saveButton) void history.saveTyped();
    });
    // VS Code highlights the first row of every new result set, so this also
    // previews the top hit once results land.
    qp.onDidChangeActive((items) => preview.highlight(items[0]));

    const runQuery = createQueryRunner({
      qp,
      client,
      window,
      log,
      themeIcon,
      limit: () => settings.searchLimit(),
      mode,
      emptyText: opts?.emptyText,
      exclude: opts?.exclude,
      isDisposed: picker.isDisposed,
      renderHistory: history.render,
      seenServices,
      seenTypes,
    });

    qp.onDidChangeValue((value) => {
      // History rows go the moment the box holds text, not after the debounce,
      // so Enter in between can't pick a stale row.
      if (value.trim() !== "" && qp.items.some((i) => i.pickKind === "history")) qp.items = [];
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void runQuery(value), deps.debounceMs ?? SEARCH_DEBOUNCE_MS);
    });

    // Recorded on use of a result — accept or Attach to Ask — in search mode only.
    const recordQuery = (): void => {
      if (mode === "search") history.record();
    };
    // Accepting a history row runs it in place; the picker stays open.
    const acceptHistory = (query: string): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      // Text in the box wins: a history row still selected after typing is
      // stale, and Enter runs what was typed.
      if (qp.value.trim() !== "") {
        void runQuery(qp.value);
        return;
      }
      // Setting value may not echo onDidChangeValue, so query directly. The
      // rows go first, so a second Enter before the results land picks nothing.
      qp.items = [];
      qp.value = query;
      void runQuery(query);
    };
    qp.onDidAccept(() => {
      const pick = qp.selectedItems[0];
      if (pick?.pickKind === "history") {
        acceptHistory(pick.query);
        return;
      }
      if (pick?.pickKind !== "result") return;
      recordQuery();
      openResult(deps, pick);
      qp.hide();
    });

    // The row's button attaches it to Ask and leaves the pick open, so several
    // results can be attached in one go; the panel opens without taking focus.
    qp.onDidTriggerItemButton((e) => {
      if (e.item.pickKind === "history") {
        void history.change(e.item, e.button);
        return;
      }
      if (e.item.pickKind === "result") attachResult(deps, e.item, recordQuery);
    });

    qp.onDidHide(() => {
      disposed = true; // guard an in-flight query from writing to a disposed pick
      if (timer !== undefined) clearTimeout(timer);
      preview.cancel();
      // The Filter round-trip re-opens the search at once: the preview stays.
      // Every other hide — Esc, focus loss, an accepted row — closes it.
      if (!roundTrip) preview.close();
      qp.dispose();
    });

    seedPicker(picker, initialValue, opts?.rawValue, runQuery, history.render);
    qp.show();
  };

  return runSearch;
}

function openResult(deps: SearchDeps, pick: ResultPick): void {
  const { window } = deps.core;
  if (pick.canOpen && pick.url !== undefined) {
    const url = pick.url;
    void deps.openSource({ url }).catch((e) => {
      void window.showWarningMessage(`Couldn't open "${pick.label}": ${errMsg(e)}`);
    });
  } else {
    void window.showInformationMessage(`No source to open for "${pick.label}".`, {});
  }
}

function attachResult(deps: SearchDeps, pick: ResultPick, recordQuery: () => void): void {
  const r = pick.result;
  if (pick.canAttach !== true || r.id === undefined) return;
  recordQuery();
  const ctl = deps.session.ensure({ preserveFocus: true });
  if (ctl === undefined) return;
  const item: IndexItem = { id: r.id, name: r.name, service: r.service };
  if (r.itemType !== undefined) item.itemType = r.itemType;
  if (r.url !== undefined) item.url = r.url;
  void deps.attachments.attachIndexItem(ctl, item, r.rawSnippet ?? "", { preserveFocus: true });
}

/** Fill the box before the picker shows: with the seed, else with the history. */
function seedPicker(
  picker: OpenPicker,
  initialValue: string | undefined,
  rawValue: string | undefined,
  runQuery: (value: string) => Promise<void>,
  renderHistory: () => void,
): void {
  const seed =
    rawValue ??
    (initialValue === undefined ? undefined : normalizeInline(initialValue, SELECTION_PREFILL_MAX));
  if (seed !== undefined) {
    picker.qp.value = seed;
    // Query directly rather than relying on onDidChangeValue: in real VS Code,
    // setting .value may or may not fire an onDidChangeValue echo, so we can't
    // depend on it to kick off the search. If it does fire, the resulting
    // duplicate query is harmless — the latest-wins guard dedupes it.
    void runQuery(seed);
  } else if (picker.mode === "search") renderHistory();
}
