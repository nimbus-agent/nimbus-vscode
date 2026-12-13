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
   row* — **chosen**. One click, always visible, no new UI kind.
2. *`TreeView.description` / a `message`* — rejected for now: the Index view is
   registered with `registerTreeDataProvider`, and moving it to
   `createTreeView` for a label is churn; the row also carries a click.
3. *A `when`-context-keyed Clear button* — kept as a secondary: the row already
   clears.

**Filter state.** Stored as a **token string in the Search grammar**
(`service:github type:pr since:7d`), parsed with `parseSearchQuery` and shown
with `describeFilters`, so the Filter picker from Search (`chooseFilter`) is
reused unchanged and the two surfaces describe filters identically. Free text
in the string is ignored.

**Paging.**
1. *Accumulate pages in the view, re-group all loaded items, append a
   `Load more` row while `hasMore`* — **chosen**.
2. *One page at a time with Next/Previous* — rejected: a tree view is for
   scanning, not pagination controls.

## Design

### 1. View state — `src/sidebar/index-view.ts`

`createIndexView(deps)` gains state and two operations:

```ts
type IndexPage = { items: IndexItem[]; hasMore: boolean | undefined; nextCursor: QueryItemsCursor | undefined };
deps.loadPage: (q: { services?: string[]; types?: string[]; sinceMs?: number; untilMs?: number; cursor?: QueryItemsCursor }) => Promise<IndexPage>;
view.setFilter(tokens: string): void;   // resets pages, refreshes
view.filter(): string;                  // current token string ("" = none)
view.loadMore(): Promise<void>;         // appends the next page, refreshes
view.seen(): { services: string[]; types: string[] }; // from loaded items, for the picker
```

- `refresh()` (the existing title button) and `setFilter` reset to the first
  page. A load in flight when a reset happens is discarded (generation token),
  as is a `loadMore` whose generation is stale.
- `loadData` renders from state: on first render (or after reset) fetches page
  one. Errors keep today's `Failed to load index` row.
- `loadMore` is a no-op unless the last page said `hasMore === true` with a
  cursor; concurrent calls coalesce (one in flight).
- Items are de-duplicated by `id` (`indexPrimaryKey`) across pages.

### 2. Rows — `src/sidebar/index.ts`

Top to bottom:
1. **Filter row**, only when the filter is non-empty:
   `$(filter) Filtered: <describeFilters>`, description `click to change`,
   command `nimbus.filterIndex`; tooltip names *Clear Index Filter*.
2. Service groups as today (`indexToTree`), each now with a stable id
   `index:svc:<service>` so expansion survives a refresh or *Load more*;
   description is the loaded count.
3. **Load more** row when `hasMore === true`: `$(more) Load more`, description
   `<n> loaded`, command `nimbus.indexLoadMore`.
4. **Older-Gateway note** when `hasMore` is absent (not `false`) on the first
   page **and** that page was full (`items.length === limit`):
   `$(info) Showing the first <limit> items`, tooltip `This Gateway doesn't page
   index results; Nimbus 12.3.0 or later does.` No row when the page wasn't
   full (everything is shown).
5. Empty states: no filter → `No indexed items yet` (today); filter active →
   the filter row plus `No indexed items match this filter`.

### 3. Commands — `src/extension.ts`, `package.json`

- `nimbus.filterIndex` — *Filter Index…*, `$(filter)`, in the Index view title
  bar (`navigation`, before Refresh) and the palette. Runs the existing
  `chooseFilter(view.filter(), view.seen())` with Index-worded placeholders
  (`chooseFilter` gains an optional `{ noun: "search" | "index" }` for its
  placeholder text only), then `view.setFilter(result)`.
- `nimbus.clearIndexFilter` — *Clear Index Filter*, `$(clear-all)`, in the title
  bar when `nimbus.indexFiltered` (a context key set on every `setFilter`) and
  the palette. Sets the filter to `""`.
- `nimbus.indexLoadMore` — *Load More Index Items*; palette-visible (it works
  without its row: it loads the next page of the view) but only enabled when
  there is more (`enablement: nimbus.indexHasMore`, a context key the view
  maintains).
- `loadPage` in the composition root maps tokens via `toSearchParams` →
  `services: [service]`, `types: [itemType]`, `sinceMs`, `untilMs`, plus
  `limit: INDEX_LIMIT` (100) and `cursor`; logs a failed call at warn and
  rethrows (today's behaviour).

### 4. Shim

Context keys go through the existing `executeCommand("setContext", …)` path.
Nothing new in `vscode-shim.ts` beyond what `chooseFilter` already uses.

## Testing

- `index.ts`: filter row present only with a filter; stable group ids;
  Load-more row only with `hasMore === true`; older-Gateway note only when
  `hasMore` absent and page full; empty-with-filter wording.
- `index-view.ts`: first page fetched with mapped params; `loadMore` passes the
  cursor and appends (dedup by id); no-op without `hasMore`; coalesces;
  `setFilter`/`refresh` reset; a stale page (reset mid-load) is dropped; errors
  render the error row; `seen()` collects services/types.
- `extension.test.ts`: Filter Index runs the picker with the view's filter and
  seen sets and applies the result; tokens map to `services`/`types` arrays
  with absent keys absent; Clear resets; context keys set; Load More command
  calls the view.

## Docs

CLAUDE.md (Index view mention), `docs/architecture.md` (why tokens, the
older-Gateway note rule, generation tokens), README, ROADMAP (remove the item),
`docs/development.md` real-editor checks (expansion kept on Load more; the note
on a pre-12.3.0 Gateway). Spec and plan deleted after the F5 pass.

## Left to the builder

- Exact row wording beyond what is quoted above.
