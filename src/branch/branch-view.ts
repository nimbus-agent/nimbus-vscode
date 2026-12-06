import { createDataView, type SidebarConnection, type SidebarView } from "../sidebar/tree-view.js";
import { branchRows } from "./rows.js";
import type { BranchWatcher } from "./watcher.js";

/** The Your branch view: rows are rendered from the watcher's latest snapshot. */
export function createBranchView(deps: {
  connection: SidebarConnection;
  watcher: Pick<BranchWatcher, "current">;
  now?: () => number;
}): SidebarView {
  return createDataView({
    connection: deps.connection,
    loadData: () => branchRows(deps.watcher.current(), (deps.now ?? Date.now)()),
  });
}
