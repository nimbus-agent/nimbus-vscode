import type { ReviewEntry } from "@nimbus-dev/client";

export interface ReviewThread {
  readonly key: string;
  readonly root: ReviewEntry;
  readonly replies: readonly ReviewEntry[];
  readonly path: string | null;
  readonly line: number | null;
  readonly lastActivityAt: number;
}

/** The id of the thread root for `start`; an entry whose chain loops is its own root. */
function rootIdOf(start: ReviewEntry, byId: ReadonlyMap<string, ReviewEntry>): string {
  const visited = new Set<string>([start.id]);
  let current = start;
  while (current.inReplyTo !== null) {
    const parent = byId.get(current.inReplyTo);
    if (parent === undefined) return current.id; // orphan: chain leaves the set
    if (visited.has(parent.id)) return start.id; // cycle
    visited.add(parent.id);
    current = parent;
  }
  return current.id;
}

function compareNullable<T extends string | number>(a: T | null, b: T | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

/**
 * A thread a bot started: GitHub names app accounts `<name>[bot]`. Its replies do not
 * matter — a person answering a bot is still answering the bot's thread.
 */
export function isBotThread(t: ReviewThread): boolean {
  return /\[bot\]$/i.test(t.root.authorName ?? "");
}

/**
 * Group review comments into threads, people's before bots', each ordered by path,
 * then line, then oldest first — so the walkthrough reaches the bots last.
 */
export function buildThreads(comments: readonly ReviewEntry[]): ReviewThread[] {
  const byId = new Map<string, ReviewEntry>();
  for (const c of comments) byId.set(c.id, c);

  const groups = new Map<string, ReviewEntry[]>();
  for (const c of byId.values()) {
    const rootId = rootIdOf(c, byId);
    const group = groups.get(rootId);
    if (group === undefined) groups.set(rootId, [c]);
    else group.push(c);
  }

  const threads: ReviewThread[] = [];
  for (const [rootId, members] of groups) {
    const root = byId.get(rootId);
    if (root === undefined) continue;
    const replies = members
      .filter((m) => m.id !== rootId)
      .sort((a, b) => a.modifiedAt - b.modifiedAt);
    const lastActivityAt = members.reduce((max, m) => Math.max(max, m.modifiedAt), root.modifiedAt);
    threads.push({ key: rootId, root, replies, path: root.path, line: root.line, lastActivityAt });
  }

  return threads.sort(
    (a, b) =>
      Number(isBotThread(a)) - Number(isBotThread(b)) ||
      compareNullable(a.path, b.path) ||
      compareNullable(a.line, b.line) ||
      a.root.modifiedAt - b.root.modifiedAt,
  );
}
