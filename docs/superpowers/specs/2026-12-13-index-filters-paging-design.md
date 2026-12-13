# Index view: filters and paging — design

Status: written 2026-12-13 under the owner's standing instruction to build Part 1
end to end and stop only for design questions or major issues; the calls below
are mine and are listed as such in the PR. Roadmap: Part 1, Phase 3 — *Index
browsing filters and paging*. Builds on PR #175 (Search filters), whose token
grammar and Filter picker this reuses.

## Intent

The Index view shows the newest 100 indexed items grouped by service, and
nothing else: no way to narrow it, no way to see item 101. On a real index
(thousands of items across a dozen services) that makes it a "what synced
lately" glance rather than a browser. This adds a **filter** (service, type,
modification window) and **paging** (a *Load more* row on `queryItems`'
cursor), and says plainly when an older Gateway can't page.

## Goals

- Narrow the Index view to one service, one type and/or a time window.
- Reach older items by loading further pages in place.
- Never imply completeness the view doesn't have.

## Non-goals

- Free-text search in the view (that is `Nimbus: Search`).
- Multiple services/types at once (the Filter picker sets one of each; the RPC
  takes arrays, so this can grow later).
- Persisting the filter across reloads (it lives for the window; a filtered view
  forgotten on reload is less surprising than one that silently stays narrowed).
- Infinite scroll or auto-loading; *Load more* is a click.

## Anti-goals

- **A silently narrowed view.** When a filter is active the first row says so
  and offers to change or clear it.
- **A silently truncated view.** A full first page from a Gateway that doesn't
  page gets a note row; a paging Gateway gets *Load more* while `hasMore`.
- **Lost place.** Loading more, or a refresh, keeps which service groups are
  expanded (stable row ids).

## Constraints

- `queryItems({ services?, types?, sinceMs?, untilMs?, limit?, cursor? })` →
  `{ items, meta, hasMore?, nextCursor? }`. `hasMore`/`nextCursor` come only from
  Nimbus 12.3.0+; from an older Gateway both are absent and `cursor` is ignored.
- Reaches no model; stays outside the egress gate. No new RPC beyond the
  connector list the Search Filter picker already reads.
- `vscode` only in `extension.ts` / `real-*.ts`; the view stays pure
  (`src/sidebar/index-view.ts`, `src/sidebar/index.ts`).
- Strict TS, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`.

## Approaches

**Where the filter lives.**
1. *A view-level filter set from a title-bar Filter button, shown as a first
   row* — **chosen**. One click to change it, always visible.
2. *`TreeView.description`* — workable (`createTreeView` is already in the shim
   and used by Connectors), but a description can't be clicked; the row can.
3. Title-bar *Clear* button keyed on a context — added alongside the row.

**Filter state.** A **token string in the Search grammar**
(`service:github type:pr since:7d`), so Search's Filter picker (`chooseFilter`)
is reused and both surfaces describe filters identically. Free text and invalid
tokens in it are ignored; "filtered" means `describeFilters(parsed) !== ""`.

**Paging.**
1. *Accumulate pages, re-group all loaded items, a `Load more` row while there
   is more* — **chosen**.
2. *Next/Previous pages* — rejected: a tree is for scanning.

## Design

### 1. View state — `src/sidebar/index-view.ts` (pure)

```ts
type IndexQuery = { services?: string[]; types?: string[]; sinceMs?: number; untilMs?: number };
type IndexPage = { items: IndexItem[]; rawCount: number; hasMore: boolean | undefined; nextCursor: QueryItemsCursor | undefined };
createIndexView(deps: {
  connection: SidebarConnection;
  loadPage: (q: IndexQuery & { cursor?: QueryItemsCursor }) => Promise<IndexPage>;
  limit: number;                       // INDEX_LIMIT, 100
  now: () => number;
  onState?: (s: { filtered: boolean; hasMore: boolean }) => void;  // drives context keys
}): IndexView;
interface IndexView extends SidebarView {
  setFilter(tokens: string): void;     // no-op when describeFilters is unchanged
  filter(): string;
  loadMore(): Promise<void>;
  seen(): { services: string[]; types: string[] };
}
```

- **Generations.** Each reset (first render, `refresh()`, a changed
  `setFilter`, any connection-state change) starts a new generation: pages,
  cursor and the in-flight `loadMore` are dropped, and the filter is parsed
  **once** into a frozen `IndexQuery` (so `since:7d` doesn't drift between
  pages). A page that resolves for an old generation is discarded; a `loadMore`
  coalesces only with one of the same generation, and an old one's completion
  never clears a newer guard.
- **Connection changes.** `createDataView` gains an optional
  `onConnectionChange` hook it calls **before** firing its refresh, so the Index
  view resets (and reports `hasMore: false`) before re-rendering. A disconnected
  view therefore never keeps a stale cursor or a stale context key, and a
  reconnect to a different (e.g. older) Gateway starts from page one.
- **Has more** means `hasMore === true && nextCursor !== undefined`. Paging also
  stops when a page adds no new items or returns the same cursor it was sent
  (a stuck Gateway can't leave *Load more* spinning forever).
- **Dedup** by `id` (`indexPrimaryKey`) across pages, keeping the first-seen
  copy (it's already on screen; an item re-modified mid-paging shows once).
  Keyset paging may skip an item modified to a newer time between pages; the
  view doesn't promise a snapshot — *Refresh* re-reads.
- **Seen** services and types accumulate across every load of the window (not
  just the current filter's), so a filter doesn't narrow the picker's offer.
- **Loading feedback.** While `loadMore` runs, the *Load more* row reads
  `Loading more…` (refresh before and after).
- **Errors.** Page one failing → the filter row (if filtered) above
  `Failed to load index` (today's row). A `loadMore` failure keeps loaded pages
  and turns the row into `Couldn't load more — click to retry` (tooltip: the
  error), still bound to `nimbus.indexLoadMore`.
- No cap on accumulation beyond the user's clicks (each is one page of 100).

### 2. Rows — `src/sidebar/index.ts`

Icons are `iconId`s (codicons via `applyThemeIcons`), never `$(…)` in labels.
Top to bottom:
1. **Filter row** when filtered: label `Filtered: <describeFilters>`,
   description `change…`, `iconId: "filter"`, command `nimbus.filterIndex`,
   tooltip `Change the filter, or clear it from the view's title bar`.
2. Service groups (`indexToTree`) with stable ids `index:svc:<service>`;
   leaves get `index:item:<id>` so focus doesn't jump on *Load more*.
3. **Load more** row when has-more: label `Load more`, description
   `<n> loaded`, `iconId: "ellipsis"`, command `nimbus.indexLoadMore`.
4. **Older-Gateway note** when page one had `hasMore === undefined` and was
   full by the **raw** row count (`rawCount >= limit`): label
   `Showing the first <limit> items`, `iconId: "info"`, tooltip `This Gateway
   doesn't page index results; Nimbus 12.3.0 or later does.`
5. Empty: unfiltered → `No indexed items yet`; filtered → filter row plus
   `No indexed items match this filter`.

### 3. Commands — `src/extension.ts`, `package.json`

- `nimbus.filterIndex` — *Filter Index…*, icon `$(filter)`, view title
  `navigation@1`; palette when `nimbus.connected`. Disconnected → the usual
  not-connected message. Runs `chooseFilter(view.filter(), view.seen(),
  { noun: "index" })` — the option only changes placeholder and log wording —
  then `view.setFilter(result)` (unchanged → no reset, so Esc loses nothing).
- `nimbus.clearIndexFilter` — *Clear Index Filter*, `$(clear-all)`, view title
  `navigation@2` when `nimbus.indexFiltered`; palette when `nimbus.indexFiltered`.
- `nimbus.refreshIndex` moves to `navigation@3`.
- `nimbus.indexLoadMore` — *Load More Index Items*; palette when
  `nimbus.indexHasMore` (a `menus.commandPalette` `when`, the manifest's
  pattern; no `enablement`).
- Context keys `nimbus.indexFiltered` / `nimbus.indexHasMore` are set from
  `onState` via `setContext`, initialised `false` at activation.
- `loadPage` (composition root): throws when there's no client (never returns
  empty, which would read as "no more"); calls
  `queryItems({ ...q, limit, cursor })`; returns `parseAll(items)`,
  `rawCount: res.items.length`, `hasMore: res.hasMore`,
  `nextCursor: res.nextCursor ?? undefined`; on error logs warn,
  `connection.noteTransportFailure(e)` (as other loaders do) and rethrows.
- The query mapping (tokens → `IndexQuery`) is a pure helper in
  `src/sidebar/index.ts`: `toIndexQuery(tokens, now)` using
  `parseSearchQuery`/`toSearchParams`, `service` → `services: [service]`,
  `itemType` → `types: [itemType]`, absent keys absent.

## Testing

- `index.ts`: `toIndexQuery` mapping (absent keys absent; free text ignored);
  filter row only when `describeFilters` non-empty; stable group and leaf ids;
  Load-more / Loading / retry rows; older-Gateway note by raw count; empty
  wordings; icons via `iconId`.
- `index-view.ts`: page one with the frozen query; `loadMore` passes the cursor,
  appends, dedups first-seen; no-op without has-more; coalesces within a
  generation; reset mid-load drops the stale page and an old `loadMore` can't
  clear a new guard; `setFilter` unchanged → no reset; `since:7d` sends the same
  `sinceMs` on page two; stops on an empty page or repeated cursor; connection
  change resets and reports `hasMore: false`; page-one error keeps the filter
  row; `loadMore` error keeps pages and shows retry; `seen()` accumulates across
  filters; `onState` reported on every change.
- `tree-view.ts`: `onConnectionChange` runs before the refresh fires.
- `extension.test.ts`: Filter Index runs the picker with the view's filter and
  seen sets and applies the result; tokens map to `services`/`types` arrays
  with absent keys absent; Clear resets; context keys set (initialised false); Load More command
  calls the view; `loadPage` throws without a client, normalises a `null`
  cursor, reports transport failures; manifest `when`s and title order.

## Docs

CLAUDE.md (Index view mention), `docs/architecture.md` (why tokens, the
older-Gateway note rule, generation tokens), README, ROADMAP (remove the item),
`docs/development.md` real-editor checks (expansion kept on Load more; the note
on a pre-12.3.0 Gateway). Spec and plan deleted after the F5 pass.

## Left to the builder

- Exact row wording beyond what is quoted above.
