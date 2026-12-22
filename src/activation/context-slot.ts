/**
 * The context panel's repaint hooks. The panel is registered late in activation,
 * so the features that repaint it reach it through this slot.
 */

import type { DisposableLike } from "../vscode-shim.js";

export type ContextPanel = DisposableLike & { recollect: () => void; branchChanged: () => void };

export interface ContextSlot {
  set(view: ContextPanel): void;
  /** Nothing to do until the panel is registered. */
  recollect(): void;
  branchChanged(): void;
}

export function createContextSlot(): ContextSlot {
  let view: ContextPanel | undefined;
  return {
    set: (next) => {
      view = next;
    },
    recollect: () => view?.recollect(),
    branchChanged: () => view?.branchChanged(),
  };
}
