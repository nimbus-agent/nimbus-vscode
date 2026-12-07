import type { IndexedItem, RefCandidate } from "@nimbus-dev/client";

export type CiConclusion = "success" | "failure" | "cancelled" | "running" | "unknown";

const RECOGNISED: readonly CiConclusion[] = ["success", "failure", "cancelled", "running"];

// FIXTURE: a line for a review comment to anchor on (test PR, will be closed).
export function isFinal(c: CiConclusion): boolean {
  return c === "success" || c === "failure" || c === "cancelled";
}

/** Structural: the real `NimbusClient` satisfies it (`QueryItemsParams` is not exported). */
export interface CiQueryLike {
  queryItems(p: {
    services?: string[];
    types?: string[];
    sinceMs?: number;
    untilMs?: number;
    limit?: number;
  }): Promise<{ items: IndexedItem[] }>;
}

export async function readConclusion(
  client: CiQueryLike,
  run: RefCandidate,
): Promise<CiConclusion> {
  const { items } = await client.queryItems({
    services: [run.service],
    types: ["ci_run"],
    sinceMs: run.modified_at,
    untilMs: run.modified_at,
    limit: 50,
  });
  const hit = items.find((i) => i.indexPrimaryKey === run.id);
  const raw: unknown = hit?.rawMeta?.conclusion;
  return RECOGNISED.find((c) => c === raw) ?? "unknown";
}
