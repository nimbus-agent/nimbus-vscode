import type { ServiceView } from "@nimbus-dev/client";
import type { DeployCheck } from "../services/deploy-check.js";
import {
  createDataView,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "../sidebar/tree-view.js";
import {
  branchRows,
  type CommentView,
  DEPLOY_FAILED_ROW,
  DEPLOY_GROUP_ID,
  deployCheckRow,
} from "./rows.js";
import { type ShownThread, threadToMark } from "./shown.js";
import type { BranchState } from "./state.js";
import type { BranchWatcher } from "./watcher.js";

/** At most this many services are checked when the group opens. */
const MAX_DEPLOY_SERVICES = 3;

/** Where the Deploy check group gets its services and its verdicts. */
export interface DeployCheckSource {
  /**
   * Synchronous: undefined means unknown yet (cold catalog), [] means none.
   * Only declared services are ever returned.
   */
  declaredServices(state: BranchState): readonly ServiceView[] | undefined;
  check(service: ServiceView, branch: string): Promise<DeployCheck>;
}

/** The Your branch view: rows are rendered from the watcher's latest snapshot. */
export function createBranchView(deps: {
  connection: SidebarConnection;
  watcher: Pick<BranchWatcher, "current">;
  now?: () => number;
  commentView?: () => CommentView;
  deployCheck?: DeployCheckSource;
}): SidebarView & { shown(key: string): ShownThread | undefined } {
  // The state the rows on screen were built from, for Mark handled (shown.ts).
  let rendered: BranchState | undefined;
  const declaredFor = (s: BranchState): readonly ServiceView[] => {
    if (s.kind !== "ready") return [];
    return (deps.deployCheck?.declaredServices(s) ?? []).filter((x) => x.declared);
  };
  const view = createDataView({
    connection: deps.connection,
    loadData: () => {
      const s = deps.watcher.current();
      rendered = s;
      return branchRows(
        s,
        (deps.now ?? Date.now)(),
        deps.commentView?.(),
        declaredFor(s).length > 0,
      );
    },
    // createDataView routes every non-root expansion through here, so every
    // element but the Deploy check group gets its eager children back.
    loadChildren: async (element): Promise<SidebarItem[]> => {
      if (element.id !== DEPLOY_GROUP_ID) return element.children ?? [];
      const source = deps.deployCheck;
      const s = rendered;
      if (source === undefined || s === undefined || s.kind !== "ready") return [];
      const services = declaredFor(s).slice(0, MAX_DEPLOY_SERVICES);
      try {
        const checks = await Promise.all(services.map((x) => source.check(x, s.branch)));
        return services.map((x, i) => deployCheckRow(x.id, s.branch, checks[i] as DeployCheck));
      } catch {
        return [DEPLOY_FAILED_ROW];
      }
    },
  });
  // Added to the view itself rather than spread into a copy, so the methods
  // keep whatever object they close over.
  return Object.assign(view, {
    shown: (key: string): ShownThread | undefined =>
      rendered === undefined ? undefined : threadToMark(undefined, rendered, key),
  });
}
