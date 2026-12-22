import type { QueryItemsCursor } from "@nimbus-dev/client";
import { errMsg } from "../logging.js";
import { describeFilters, parseSearchQuery } from "../search-query.js";
import {
  buildIndexRows,
  groupByService,
  type IndexItem,
  type IndexQuery,
  isFiltered,
  toIndexQuery,
} from "./index.js";
import {
  createDataView,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "./tree-view.js";

// One page of queryItems, already parsed. `rawCount` is the Gateway's row count
// before parsing dropped anything — what the older-Gateway note compares to the
// limit. `hasMore` / `nextCursor` are absent from a Gateway that doesn't page.
export type IndexPage = {
  items: IndexItem[];
  rawCount: number;
  hasMore: boolean | undefined;
  nextCursor: QueryItemsCursor | undefined;
};

export type IndexPageQuery = IndexQuery & { cursor?: QueryItemsCursor };

export interface IndexView extends SidebarView {
  /** No-op when the filter describes the same as the current one. */
  setFilter(tokens: string): void;
  filter(): string;
  loadMore(): Promise<void>;
  /** Every service and type loaded this window, under any filter. */
  seen(): { services: string[]; types: string[] };
}

// Everything one reset owns. A page that lands for a generation that is no
// longer current is dropped, and each generation carries its own loadMore
// guard, so an old completion can never clear a newer one's.
interface Generation {
  readonly tokens: string;
  readonly now: number;
  // Parsed once, so `since:7d` asks for the same window on every page.
  readonly query: IndexQuery;
  readonly items: IndexItem[];
  readonly ids: Set<string>;
  pageOne: Promise<void> | undefined;
  loaded: boolean;
  error: string | undefined;
  cursor: QueryItemsCursor | undefined;
  hasMore: boolean;
  truncated: boolean;
  loadingMore: Promise<void> | undefined;
  moreError: string | undefined;
}

function sameCursor(a: QueryItemsCursor, b: QueryItemsCursor): boolean {
  return a.modifiedAt === b.modifiedAt && a.indexPrimaryKey === b.indexPrimaryKey;
}

/** Every service and type a page has brought, whatever the filter was. */
interface Seen {
  services: Set<string>;
  types: Set<string>;
}

function newGeneration(tokens: string, now: number): Generation {
  return {
    tokens,
    now,
    query: toIndexQuery(tokens, now),
    items: [],
    ids: new Set(),
    pageOne: undefined,
    loaded: false,
    error: undefined,
    cursor: undefined,
    hasMore: false,
    truncated: false,
    loadingMore: undefined,
    moreError: undefined,
  };
}

// Folds a page into its generation: first-seen copy wins, and paging stops
// when the page brings nothing new or hands back the cursor it was sent.
function accept(
  g: Generation,
  page: IndexPage,
  sent: QueryItemsCursor | undefined,
  seen: Seen,
): void {
  let added = 0;
  for (const item of page.items) {
    if (item.service.length > 0) seen.services.add(item.service);
    if (item.itemType !== undefined) seen.types.add(item.itemType);
    if (g.ids.has(item.id)) continue;
    g.ids.add(item.id);
    g.items.push(item);
    added += 1;
  }
  const next = page.nextCursor;
  const stuck = added === 0 || (sent !== undefined && next !== undefined && sameCursor(next, sent));
  g.cursor = next;
  g.hasMore = page.hasMore === true && next !== undefined && !stuck;
}

function rows(g: Generation, limit: number): SidebarItem[] {
  let more: "none" | "more" | "loading" | { error: string } = "none";
  if (g.loadingMore !== undefined) more = "loading";
  else if (g.moreError !== undefined) more = { error: g.moreError };
  else if (g.hasMore) more = "more";
  return buildIndexRows({
    tokens: g.tokens,
    now: g.now,
    groups: groupByService(g.items),
    loadedCount: g.items.length,
    more,
    truncatedOldGateway: g.truncated ? { limit } : undefined,
    error: g.error,
  });
}

// Index browser (design surface #5): indexed items grouped by service, filtered
// by service/type/date and paged by the Gateway's keyset cursor. `loadPage` is
// injected so the queryItems call lives in the composition root and this view
// stays pure.
export function createIndexView(deps: {
  connection: SidebarConnection;
  loadPage: (q: IndexPageQuery) => Promise<IndexPage>;
  limit: number;
  now: () => number;
  onState?: (s: { filtered: boolean; hasMore: boolean }) => void;
}): IndexView {
  // All state is declared before createDataView: the connection reports its
  // state on subscribe, so `reset` can run during construction and must touch
  // nothing declared after this block.
  let tokens = "";
  const seen: Seen = { services: new Set(), types: new Set() };
  let gen = newGeneration(tokens, deps.now());

  const report = (): void => {
    const g = gen;
    deps.onState?.({ filtered: isFiltered(g.tokens, g.now), hasMore: g.hasMore });
  };
  const reset = (): void => {
    gen = newGeneration(tokens, deps.now());
    report();
  };
  // Async so a loadPage that throws synchronously still rejects after an await,
  // never inside the caller's synchronous setup.
  const fetchPage = async (q: IndexPageQuery): Promise<IndexPage> => await deps.loadPage(q);

  const loadPageOne = async (g: Generation): Promise<void> => {
    try {
      const page = await fetchPage({ ...g.query });
      if (g !== gen) return;
      accept(g, page, undefined, seen);
      g.truncated = page.rawCount >= deps.limit && page.hasMore === undefined;
    } catch (e) {
      if (g !== gen) return;
      g.error = errMsg(e);
    } finally {
      if (g === gen) {
        g.loaded = true;
        report();
      }
    }
  };

  const loadData = async (): Promise<SidebarItem[]> => {
    const g = gen;
    if (!g.loaded) {
      g.pageOne ??= loadPageOne(g);
      await g.pageOne;
      // Reset while page one was in flight: render the current generation.
      if (g !== gen) return await loadData();
    }
    return rows(g, deps.limit);
  };

  const base = createDataView({
    connection: deps.connection,
    loadData,
    onConnectionChange: reset,
  });

  const loadNext = async (g: Generation, cursor: QueryItemsCursor): Promise<void> => {
    try {
      const page = await fetchPage({ ...g.query, cursor });
      if (g !== gen) return;
      accept(g, page, cursor, seen);
    } catch (e) {
      if (g !== gen) return;
      g.moreError = errMsg(e);
    } finally {
      g.loadingMore = undefined;
      if (g === gen) {
        report();
        base.refresh();
      }
    }
  };

  return {
    ...base,
    refresh: () => {
      reset();
      base.refresh();
    },
    setFilter: (next) => {
      const now = deps.now();
      const same =
        describeFilters(parseSearchQuery(next, now)) ===
        describeFilters(parseSearchQuery(tokens, now));
      if (same) return;
      tokens = next;
      reset();
      base.refresh();
    },
    filter: () => tokens,
    loadMore: async () => {
      const g = gen;
      if (g.loadingMore !== undefined) return await g.loadingMore;
      if (!g.loaded || !g.hasMore || g.cursor === undefined) return;
      g.moreError = undefined;
      g.loadingMore = loadNext(g, g.cursor);
      base.refresh();
      await g.loadingMore;
    },
    seen: () => ({
      services: [...seen.services].sort((a, b) => a.localeCompare(b)),
      types: [...seen.types].sort((a, b) => a.localeCompare(b)),
    }),
  };
}
