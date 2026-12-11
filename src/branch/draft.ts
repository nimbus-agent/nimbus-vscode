import type { RefCandidate } from "@nimbus-dev/client";
import type { CiQueryLike } from "./ci.js";

// Whether the branch's pull request is a draft, read from the LOCAL index.
// `itemsResolveRef` returns no draft flag, so the PR's own item is found the
// way ci.ts finds a run's rawMeta: one page of `pr` items at exactly the PR's
// modified_at, matched on its primary key.
//
// Only the Gateway's GitHub connector stores `draft`. A missing or malformed
// flag is unknown — never "ready". This does not catch: a rejected read
// rejects, and the watcher, which holds the logger, decides what it means.
export async function readPrDraft(
  client: CiQueryLike,
  pr: RefCandidate,
): Promise<boolean | undefined> {
  const { items } = await client.queryItems({
    services: [pr.service],
    types: ["pr"],
    sinceMs: pr.modified_at,
    untilMs: pr.modified_at,
    limit: 50,
  });
  const draft: unknown = items.find((i) => i.indexPrimaryKey === pr.id)?.rawMeta?.["draft"];
  return typeof draft === "boolean" ? draft : undefined;
}
