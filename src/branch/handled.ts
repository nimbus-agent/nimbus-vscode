import type { MementoLike } from "../vscode-shim.js";
import type { ReviewThread } from "./threads.js";

// Which review threads the user marked "handled", per workspace. Local only:
// this is the user's own bookkeeping, never sent anywhere, and never claims the
// forge's resolved state. A mark stores the thread's lastActivityAt as of the
// snapshot current when the command runs, so an entry with a newer timestamp
// re-opens the thread — even one the index picks up late. An entry indexed late
// with an OLDER timestamp does not; see docs/architecture.md, "Handled is local".

const PREFIX = "nimbus.branch.handled:";

export type HandledState = "open" | "handled" | "reopened";

/** Thread key to its lastActivityAt (ms) when it was marked handled. */
export type HandledMarks = ReadonlyMap<string, number>;

export interface HandledStore {
  marks(prKey: string): HandledMarks;
  mark(prKey: string, threadKey: string, at: number): Promise<void>;
  unmark(prKey: string, threadKey: string): Promise<void>;
}

export function prKeyOf(service: string, prId: string): string {
  return `${service}:${prId}`;
}

export function handledState(t: ReviewThread, marks: HandledMarks): HandledState {
  const mark = marks.get(t.key);
  if (mark === undefined) return "open";
  return t.lastActivityAt > mark ? "reopened" : "handled";
}

export function createHandledStore(memento: MementoLike): HandledStore {
  // Stored state is external data: accept only a plain object, and only own
  // entries holding a finite number, so corruption fails closed.
  const read = (prKey: string): Map<string, number> => {
    const value = memento.get<unknown>(`${PREFIX}${prKey}`);
    const out = new Map<string, number>();
    if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === "number" && Number.isFinite(v)) out.set(k, v);
    }
    return out;
  };
  // Object.fromEntries defines own properties, so a key like "__proto__" stays
  // an ordinary key instead of setting a prototype.
  const write = (prKey: string, marks: Map<string, number>): Promise<void> =>
    Promise.resolve(memento.update(`${PREFIX}${prKey}`, Object.fromEntries(marks)));

  return {
    marks: read,
    mark: async (prKey, threadKey, at) => {
      const marks = read(prKey);
      marks.set(threadKey, at);
      await write(prKey, marks);
    },
    unmark: async (prKey, threadKey) => {
      const marks = read(prKey);
      if (!marks.delete(threadKey)) return;
      await write(prKey, marks);
    },
  };
}
