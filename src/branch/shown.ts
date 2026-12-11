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

/**
 * A tree row passes its SidebarItem and a card link its key string. The
 * palette passes nothing: it names no surface, so the thread is marked as
 * whichever surface showed it last (newerShown) — else a reply already read in
 * the tree would re-open the thread the moment it was marked.
 */
export function markSource(raw: unknown): "walk" | "view" | "either" {
  if (raw === undefined) return "either";
  return typeof raw === "object" && raw !== null ? "view" : "walk";
}

const entries = (s: ShownThread): number => 1 + s.thread.replies.length;

/**
 * The snapshot with the later last activity; on a tie, the one that showed
 * more entries — a reply indexed late with an older timestamp leaves the
 * activity unchanged but is still one the user saw. Either one when only one
 * exists.
 */
export function newerShown(
  a: ShownThread | undefined,
  b: ShownThread | undefined,
): ShownThread | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (b.thread.lastActivityAt !== a.thread.lastActivityAt) {
    return b.thread.lastActivityAt > a.thread.lastActivityAt ? b : a;
  }
  return entries(b) > entries(a) ? b : a;
}
