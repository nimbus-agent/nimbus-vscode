import { createDataView, type SidebarConnection, type SidebarView } from "../sidebar/tree-view.js";
import { branchRows, type CommentView } from "./rows.js";
import { type ShownThread, threadToMark } from "./shown.js";
import type { BranchState } from "./state.js";
import type { BranchWatcher } from "./watcher.js";

/** The Your branch view: rows are rendered from the watcher's latest snapshot. */
export function createBranchView(deps: {
  connection: SidebarConnection;
  watcher: Pick<BranchWatcher, "current">;
  now?: () => number;
  commentView?: () => CommentView;
}): SidebarView & { shown(key: string): ShownThread | undefined } {
  // The state the rows on screen were built from, for Mark handled (shown.ts).
  let rendered: BranchState | undefined;
  const view = createDataView({
    connection: deps.connection,
    loadData: () => {
      const s = deps.watcher.current();
      rendered = s;
      return branchRows(s, (deps.now ?? Date.now)(), deps.commentView?.());
    },
  });
  // Added to the view itself rather than spread into a copy, so the methods
  // keep whatever object they close over.
  return Object.assign(view, {
    shown: (key: string): ShownThread | undefined =>
      rendered === undefined ? undefined : threadToMark(undefined, rendered, key),
  });
}
