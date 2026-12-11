import { prKeyOf } from "./handled.js";
import type { BranchState } from "./state.js";
import type { ReviewThread } from "./threads.js";

// Which version of a thread a "Mark handled" click records: the one the
// clicked surface last SHOWED, not whatever the watcher holds at click time —
// a reply that landed between the render and the click must stay unseen, so
// it re-opens the thread. Looked up on the host by key: a card link carries
// only the key, never ids, since a forged partial id list would hide a reply.

export interface ShownThread {
  readonly prKey: string;
  readonly thread: ReviewThread;
}

/**
 * The snapshot, while its PR is still the current one; the current state's
 * thread when there is no snapshot; undefined when the branch or PR moved on,
 * or nothing has that key.
 */
export function threadToMark(
  snapshot: ShownThread | undefined,
  current: BranchState,
  key: string,
): ShownThread | undefined {
  if (current.kind !== "ready" || current.pr === undefined) return undefined;
  const prKey = prKeyOf(current.forge.service, current.pr.id);
  if (snapshot !== undefined) return snapshot.prKey === prKey ? snapshot : undefined;
  const thread = current.reviews?.threads.find((t) => t.key === key);
  return thread === undefined ? undefined : { prKey, thread };
}

/** A tree row passes its SidebarItem; a card link, the palette and the walk's Quick Pick do not. */
export function markSource(raw: unknown): "walk" | "view" {
  return typeof raw === "object" && raw !== null ? "view" : "walk";
}
