import {
  createDataView,
  errorRow,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "../sidebar/tree-view.js";
import type { ConnectorOps } from "./connector-client.js";
import {
  connectorPayloadOf,
  connectorRowId,
  connectorRows,
  healthEntryToItem,
  telemetryToItem,
} from "./rows.js";

export interface ConnectorsView extends SidebarView {
  /**
   * The row VS Code holds for this connector, so it can be revealed. Loads the
   * rows once if the view never has; undefined while disconnected, or when
   * the view does not show that connector.
   */
  rowFor(serviceId: string): Promise<SidebarItem | undefined>;
}

const ADD_MCP_ROW: SidebarItem = {
  label: "Add an MCP connector…",
  iconId: "add",
  command: { command: "nimbus.addMcpConnector", title: "Add MCP Connector" },
};

/**
 * The Connectors view: one row per registered connector, its recent syncs and
 * health transitions underneath. Detail loads on expand — eager children would
 * cost two round trips per connector on every open, for rows nobody looked at.
 *
 * Every call here is read-only and reaches no model.
 */
export function createConnectorsView(deps: {
  connection: SidebarConnection;
  ops: ConnectorOps;
  now?: () => number;
  /** `nimbus.connectors.showUnconfigured`, read each time the view loads its rows. */
  showUnconfigured?: () => boolean;
}): ConnectorsView {
  const now = (): number => (deps.now ?? Date.now)();
  // The root rows last handed to VS Code: reveal needs those very objects.
  // Dropped on refresh and on any connection change, so a stale row is never
  // revealed in a tree that has moved on.
  let roots: SidebarItem[] | undefined;
  const view = createDataView({
    connection: deps.connection,
    loadData: async () => {
      try {
        const statuses = await deps.ops.list();
        if (statuses.length === 0) {
          return [{ label: "No connectors registered", iconId: "info" }, ADD_MCP_ROW];
        }
        const rows = connectorRows(statuses, now(), {
          showUnconfigured: deps.showUnconfigured?.() ?? false,
        });
        roots = rows;
        // Every row was an unconfigured service. Saying so beats an empty view,
        // which would read as "the Gateway returned nothing".
        if (rows.length === 0) {
          return [
            { label: "No connectors configured", iconId: "info" },
            {
              label: `${statuses.length} available — set nimbus.connectors.showUnconfigured to see them`,
              iconId: "circle-outline",
              command: {
                command: "workbench.action.openSettings",
                title: "Open Settings",
                arguments: ["nimbus.connectors.showUnconfigured"],
              },
            },
            ADD_MCP_ROW,
          ];
        }
        return rows;
      } catch (err) {
        return [errorRow("Failed to load connectors", err)];
      }
    },
    loadChildren: async (item) => {
      const payload = connectorPayloadOf(item);
      // A group row, or a row we did not build, has no connector to fetch for.
      if (payload === undefined) return item.children ?? [];
      try {
        const at = now();
        const [detail, history] = await Promise.all([
          deps.ops.detail(payload.serviceId),
          deps.ops.history(payload.serviceId),
        ]);
        const syncs = (detail.telemetry ?? []).map((t) => telemetryToItem(t, at));
        const groups: SidebarItem[] = [
          {
            label: "Recent syncs",
            iconId: "history",
            children: syncs.length > 0 ? syncs : [{ label: "Never synced", iconId: "info" }],
          },
        ];
        // Omitted rather than empty for an mcp_* id: ops.history skips the call
        // the Gateway would reject, and a "no history" row would misreport why.
        if (history.length > 0) {
          groups.push({
            label: "Health history",
            iconId: "pulse",
            children: history.map((h) => healthEntryToItem(h, at)),
          });
        }
        return groups;
      } catch (err) {
        // Scoped to this connector: one unreadable detail must not blank the view.
        return [errorRow("Failed to load connector detail", err)];
      }
    },
  });
  const sub = deps.connection.onState(() => {
    roots = undefined;
  });
  return {
    ...view,
    refresh: () => {
      roots = undefined;
      view.refresh();
    },
    dispose: () => {
      sub.dispose();
      view.dispose();
    },
    rowFor: async (serviceId) => {
      if (deps.connection.current().kind !== "connected") return undefined;
      const rows = roots ?? (await view.getChildren());
      return rows.find((r) => r.id === connectorRowId(serviceId));
    },
  };
}
