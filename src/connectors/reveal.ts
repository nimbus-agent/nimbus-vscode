import type { SidebarItem } from "../sidebar/tree-view.js";

/**
 * Reveals a connector's row in the Connectors view: the context panel's
 * Sources row lands on the connector it names, not just on the view. A
 * connector the view does not show (unconfigured and hidden, or gone) leaves
 * the view focused, which is still where the user wanted to go.
 */
export function createConnectorRevealer(deps: {
  executeCommand: (id: string) => Promise<unknown>;
  rowFor: (serviceId: string) => Promise<SidebarItem | undefined>;
  reveal: (item: SidebarItem, options: { select: boolean; focus: boolean }) => Promise<void>;
}): (serviceId: string) => Promise<void> {
  return async (serviceId) => {
    await deps.executeCommand("nimbus.connectorsView.focus");
    const row = await deps.rowFor(serviceId);
    if (row !== undefined) await deps.reveal(row, { select: true, focus: true });
  };
}
