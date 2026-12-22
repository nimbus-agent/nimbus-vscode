/**
 * The search picker's title-bar buttons: Filter and Save in search mode, and the
 * preview toggle in every mode.
 */
import type { SearchPick } from "../../search.js";
import type { QuickPickLike } from "../../vscode-shim.js";
import type { createPreviewController } from "./preview-controller.js";

export function wireTitleButtons(deps: {
  qp: QuickPickLike<SearchPick>;
  mode: "search" | "plain";
  themeIcon: (id: string) => unknown;
  preview: ReturnType<typeof createPreviewController>;
  openFilter: () => void;
  save: () => void;
}): void {
  const { qp, mode, themeIcon, preview } = deps;
  // A click arrives as the very object put in `buttons`, so dispatch is by
  // identity — and a stale object (one replaced since) matches nothing. A
  // mode's own buttons go ahead of the preview one.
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
  qp.onDidTriggerButton((button) => {
    if (button === previewButton) preview.toggle(renderButtons);
    else if (mode === "search" && button === filterButton) deps.openFilter();
    else if (mode === "search" && button === saveButton) deps.save();
  });
}
