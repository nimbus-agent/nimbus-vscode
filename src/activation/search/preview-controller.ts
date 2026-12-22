/**
 * The preview of the highlighted search row: whether it is on, when a row has
 * been highlighted long enough to show it, and the title-bar button's face.
 */
import { errMsg, type Logger } from "../../logging.js";
import type { ResultPick, SearchPick } from "../../search.js";
import { renderSearchPreview } from "../../search-preview.js";
import type { ExtensionContextLike } from "../../vscode-shim.js";
import type { SearchPreview } from "../deps.js";

// How long a row must stay highlighted before it is previewed: arrowing
// through the list should not open and repaint a tab per row passed over.
const SEARCH_PREVIEW_DEBOUNCE_MS = 150;
// globalState: the preview toggle follows the person, not the workspace.
const SEARCH_PREVIEW_KEY = "nimbus.search.preview";

export interface PreviewControllerDeps {
  readonly globalState: ExtensionContextLike["globalState"];
  readonly searchPreview: SearchPreview;
  readonly log: Logger;
  readonly themeIcon: (id: string) => unknown;
  /** The picker has gone: nothing more is shown. */
  readonly isDisposed: () => boolean;
  readonly highlighted: () => SearchPick | undefined;
}

export function createPreviewController(deps: PreviewControllerDeps) {
  const { globalState, searchPreview, log, themeIcon } = deps;
  // Anything stored other than `false` (absent, or corrupted) reads as on.
  let previewOn = globalState.get<unknown>(SEARCH_PREVIEW_KEY) !== false;
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (): void => {
    if (previewTimer !== undefined) clearTimeout(previewTimer);
    previewTimer = undefined;
  };
  const show = (row: ResultPick): void => {
    if (deps.isDisposed() || !previewOn) return;
    searchPreview
      .show(renderSearchPreview(row.result, Date.now()))
      .catch((e: unknown) => log.debug(`search preview: show failed: ${errMsg(e)}`));
  };
  const close = (): void => {
    searchPreview
      .close()
      .catch((e: unknown) => log.debug(`search preview: close failed: ${errMsg(e)}`));
  };

  return {
    cancel,
    close,
    button: (): { iconPath: unknown; tooltip: string } => ({
      iconPath: themeIcon(previewOn ? "eye" : "eye-closed"),
      tooltip: previewOn ? "Preview: on — click to turn off" : "Preview: off — click to turn on",
    }),
    /** A new row is highlighted: preview it once it has stayed there. */
    highlight: (row: SearchPick | undefined): void => {
      cancel();
      if (!previewOn || row?.pickKind !== "result") return;
      previewTimer = setTimeout(() => {
        previewTimer = undefined;
        show(row);
      }, SEARCH_PREVIEW_DEBOUNCE_MS);
    },
    /** Flip the toggle, then show or close to match; `redraw` repaints the button. */
    toggle: (redraw: () => void): void => {
      previewOn = !previewOn;
      Promise.resolve(globalState.update(SEARCH_PREVIEW_KEY, previewOn)).catch((e: unknown) =>
        log.warn(`search preview: could not store the toggle: ${errMsg(e)}`),
      );
      redraw();
      cancel();
      if (!previewOn) {
        close();
        return;
      }
      const row = deps.highlighted();
      if (row?.pickKind === "result") show(row);
    },
  };
}
