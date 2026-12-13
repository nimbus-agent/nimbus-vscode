import type { AuditSummary } from "@nimbus-dev/client";

import { type AuditEntry, auditEntryToItem, auditSummaryItem, parseAuditEntry } from "./audit.js";
import { asRecord, parseAll } from "./parse-helpers.js";
import {
  createDataView,
  errorRow,
  NOT_CONNECTED_ROW,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "./tree-view.js";

// The Gateway client capability this view needs. The real NimbusClient
// satisfies it; tests pass a fake (or MockClient).
export interface AuditClientLike {
  auditList(limit?: number): Promise<unknown[]>;
  // Optional: an older client (or a test fake) without it simply gets no
  // summary row.
  auditGetSummary?(): Promise<AuditSummary>;
}

function isCountMap(value: unknown): value is Record<string, number> {
  const rec = asRecord(value);
  return rec !== undefined && Object.values(rec).every((n) => typeof n === "number");
}

function parseSummary(raw: unknown): AuditSummary | undefined {
  const rec = asRecord(raw);
  if (rec === undefined) return undefined;
  const { total, byOutcome, byService } = rec;
  if (typeof total !== "number" || !isCountMap(byOutcome) || !isCountMap(byService)) {
    return undefined;
  }
  return { total, byOutcome, byService };
}

// Audit / egress viewer (design surface #1). Lists recent audit entries from
// client.auditList(), one row per entry (actionType + relative time, icon by
// HITL status). Clicking a row opens its detail via nimbus.openAuditEntry.
export function createAuditView(deps: {
  connection: SidebarConnection;
  getClient: () => AuditClientLike | undefined;
  limit?: number;
  now?: () => number;
  log?: { debug(message: string): void };
}): SidebarView {
  // A failed summary read only omits the row; the list still shows.
  const loadSummaryRow = async (client: AuditClientLike): Promise<SidebarItem | undefined> => {
    if (client.auditGetSummary === undefined) return undefined;
    try {
      const summary = parseSummary(await client.auditGetSummary());
      return summary === undefined ? undefined : auditSummaryItem(summary);
    } catch (err) {
      deps.log?.debug(
        `audit view: auditGetSummary failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  };
  return createDataView({
    connection: deps.connection,
    loadData: async () => {
      const client = deps.getClient();
      if (client === undefined) return [NOT_CONNECTED_ROW];
      const summaryRow = loadSummaryRow(client);
      try {
        const [rawEntries, summary] = await Promise.all([
          client.auditList(deps.limit ?? 100),
          summaryRow,
        ]);
        const entries: AuditEntry[] = parseAll(rawEntries, parseAuditEntry);
        const now = (deps.now ?? Date.now)();
        const rows: SidebarItem[] =
          entries.length === 0
            ? [{ label: "No audit entries yet" }]
            : entries.map((entry) => auditEntryToItem(entry, now));
        return summary === undefined ? rows : [summary, ...rows];
      } catch (err) {
        return [errorRow("Failed to load the audit log", err)];
      }
    },
  });
}
