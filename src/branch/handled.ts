import type { MementoLike } from "../vscode-shim.js";
import type { ReviewThread } from "./threads.js";

// Which review threads the user marked "handled", per workspace. Local only:
// this is the user's own bookkeeping, never sent anywhere, and never claims the
// forge's resolved state. A mark stores the set of entry ids (root and replies)
// the thread had as the clicked surface showed it, so any entry not in that set
// re-opens it — however late it is indexed and whatever its timestamp says.
// Marks stored before the id set existed hold only the thread's lastActivityAt
// and keep the timestamp rule; see docs/architecture/your-branch.md, "Handled is local".

const PREFIX = "nimbus.branch.handled:";

/** A stored id list longer than this is corruption, not a review thread. */
export const MAX_MARK_IDS = 1000;

export type HandledState = "open" | "handled" | "reopened";

/** `ids` is absent (never undefined) on a mark stored before the id set existed. */
export interface HandledMark {
  readonly at: number;
  readonly ids?: readonly string[];
}

/** Thread key to its mark. */
export type HandledMarks = ReadonlyMap<string, HandledMark>;

export interface HandledStore {
  marks(prKey: string): HandledMarks;
  mark(prKey: string, threadKey: string, mark: HandledMark): Promise<void>;
  unmark(prKey: string, threadKey: string): Promise<void>;
}

export function prKeyOf(service: string, prId: string): string {
  return `${service}:${prId}`;
}

export function markOf(t: ReviewThread): HandledMark {
  return { at: t.lastActivityAt, ids: [t.root.id, ...t.replies.map((r) => r.id)] };
}

export function handledState(t: ReviewThread, marks: HandledMarks): HandledState {
  const mark = marks.get(t.key);
  if (mark === undefined) return "open";
  if (mark.ids === undefined) return t.lastActivityAt > mark.at ? "reopened" : "handled";
  const seen = new Set(mark.ids);
  const unseen = [t.root, ...t.replies].some((e) => !seen.has(e.id));
  return unseen ? "reopened" : "handled";
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** One stored entry, or undefined when it is malformed (fail closed). */
function parseMark(v: unknown): HandledMark | undefined {
  if (isFiniteNumber(v)) return { at: v };
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const { at, ids } = v as { at?: unknown; ids?: unknown };
  if (!isFiniteNumber(at) || !Array.isArray(ids)) return undefined;
  // Every thread has at least its root, so an empty list is corruption too.
  if (ids.length === 0 || ids.length > MAX_MARK_IDS) return undefined;
  if (!ids.every((id): id is string => typeof id === "string")) return undefined;
  return { at, ids: [...ids] };
}

// A legacy mark is written back as the bare number it was: mark and unmark
// rewrite the whole PR's map, and a legacy entry re-serialised without ids
// would fail validation on the next read.
function serialise(m: HandledMark): unknown {
  return m.ids === undefined ? m.at : { at: m.at, ids: [...m.ids] };
}

export function createHandledStore(memento: MementoLike): HandledStore {
  // Stored state is external data: accept only a plain object, and only own
  // entries that parse, so corruption fails closed.
  const read = (prKey: string): Map<string, HandledMark> => {
    const value = memento.get<unknown>(`${PREFIX}${prKey}`);
    const out = new Map<string, HandledMark>();
    if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
    for (const [k, v] of Object.entries(value)) {
      const mark = parseMark(v);
      if (mark !== undefined) out.set(k, mark);
    }
    return out;
  };
  // Object.fromEntries defines own properties, so a key like "__proto__" stays
  // an ordinary key instead of setting a prototype.
  const write = (prKey: string, marks: Map<string, HandledMark>): Promise<void> =>
    Promise.resolve(
      memento.update(
        `${PREFIX}${prKey}`,
        Object.fromEntries([...marks].map(([k, m]) => [k, serialise(m)])),
      ),
    );

  return {
    marks: read,
    mark: async (prKey, threadKey, mark) => {
      const marks = read(prKey);
      marks.set(threadKey, mark);
      await write(prKey, marks);
    },
    unmark: async (prKey, threadKey) => {
      const marks = read(prKey);
      if (!marks.delete(threadKey)) return;
      await write(prKey, marks);
    },
  };
}
