/**
 * Recent and saved search queries, kept in a memento (the extension passes
 * `globalState`). Pure: no `vscode`. Every read goes through the memento so a
 * write from another window is seen; `update` rejections propagate.
 */
import type { MementoLike } from "./vscode-shim.js";

export type SaveResult = "saved" | "already-saved" | "limit";

export interface SearchHistory {
  recent(): readonly string[];
  saved(): readonly string[];
  record(query: string): Promise<void>;
  save(query: string): Promise<SaveResult>;
  unsave(query: string): Promise<void>;
  forget(query: string): Promise<void>;
  clearRecent(): Promise<void>;
}

const RECENT_KEY = "nimbus.search.recent";
const SAVED_KEY = "nimbus.search.saved";
const RECENT_MAX = 20;
const SAVED_MAX = 50;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function createSearchHistory(memento: MementoLike): SearchHistory {
  const read = (key: string): string[] => {
    const raw: unknown = memento.get<unknown>(key);
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const entry of raw as unknown[]) {
      if (typeof entry !== "string") continue;
      const t = entry.trim();
      if (t !== "") out.push(t);
    }
    return out;
  };
  const without = (list: readonly string[], q: string): string[] => list.filter((e) => !same(e, q));

  return {
    recent: () => read(RECENT_KEY),
    saved: () => read(SAVED_KEY),
    async record(query) {
      const q = query.trim();
      if (q === "") return;
      await memento.update(RECENT_KEY, [q, ...without(read(RECENT_KEY), q)].slice(0, RECENT_MAX));
    },
    async save(query) {
      const q = query.trim();
      if (q === "") return "already-saved";
      const list = read(SAVED_KEY);
      if (list.some((e) => same(e, q))) return "already-saved";
      if (list.length >= SAVED_MAX) return "limit";
      await memento.update(SAVED_KEY, [...list, q]);
      return "saved";
    },
    async unsave(query) {
      await memento.update(SAVED_KEY, without(read(SAVED_KEY), query.trim()));
    },
    async forget(query) {
      await memento.update(RECENT_KEY, without(read(RECENT_KEY), query.trim()));
    },
    async clearRecent() {
      await memento.update(RECENT_KEY, []);
    },
  };
}
