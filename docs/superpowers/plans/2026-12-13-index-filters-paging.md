# Index View Filters and Paging — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Filter the Index view by service/type/time and page it with a *Load more* row on `queryItems`' cursor.

**Architecture:** Pure helpers and rows in `src/sidebar/index.ts`, a stateful pure view in `src/sidebar/index-view.ts` (generations, paging, seen sets), a small `onConnectionChange` hook in `createDataView`, and commands + `loadPage` + context keys in `src/extension.ts` reusing Search's `chooseFilter`.

**Tech Stack:** TypeScript strict, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-index-filters-paging-design.md` — read it; it holds the reasons.

## Global Constraints

- `vscode` only in `src/extension.ts` / `real-*.ts`; `src/sidebar/*` stays pure.
- No `any`, `console`, non-null assertions; absent optional keys; narrowed index reads.
- Only RPCs: `queryItems` and the existing connector list (via `chooseFilter`). Egress choke-point test untouched.
- Values: page `limit` = `INDEX_LIMIT` (100); context keys `nimbus.indexFiltered`, `nimbus.indexHasMore`; commands `nimbus.filterIndex` (*Filter Index…*, `$(filter)`), `nimbus.clearIndexFilter` (*Clear Index Filter*, `$(clear-all)`), `nimbus.indexLoadMore` (*Load More Index Items*), category `Nimbus`; title order Filter `navigation@1`, Clear `navigation@2`, Refresh `navigation@3`; row ids `index:svc:<service>`, `index:item:<id>`; icons via `iconId` (`filter`, `ellipsis`, `info`), never `$(…)` in labels.
- Exact copy: `Filtered: <describeFilters>` (description `change…`, tooltip `Change the filter, or clear it from the view's title bar`); `Load more` (description `<n> loaded`); `Loading more…`; `Couldn't load more — click to retry` (iconId `warning`, tooltip = the error); `Showing the first <limit> items` (tooltip `This Gateway doesn't page index results; Nimbus 12.3.0 or later does.`); `No indexed items yet`; `No indexed items match this filter`; `Failed to load index`.
- `bun run test` (never `bun test`), `bun run typecheck`, `bun run lint` before each commit. Trailers: `Co-Authored-By: <model> <noreply@anthropic.com>`, `Claude-Session: https://claude.ai/code/session_01JmSjrGz7bPEqMt7cKiXcCc`. LF; never rewrite a whole existing file.

## Review Focus

1. **Esc in the Filter picker after loading 5 pages** — nothing is lost (Task 2 `setFilter unchanged → no reset`; Task 3 command test).
2. **Disconnect and reconnect mid-paging** — page one again, no stale *Load more* (Task 2 connection-change test).
3. **A pre-12.3.0 Gateway with a full first page** — note row, no *Load more*, even if a row failed to parse (Task 2 raw-count test).
4. **`since:7d` across pages** — same `sinceMs` on page two (Task 2).
5. **A Gateway returning `hasMore: true` with the same cursor or no new items** — *Load more* disappears (Task 2).

---

### Task 1: Pure helpers and rows — `src/sidebar/index.ts`

**Files:** Modify `src/sidebar/index.ts`; Test `test/unit/index.test.ts`.

**Interfaces — Produces:**
- `type IndexQuery = { services?: string[]; types?: string[]; sinceMs?: number; untilMs?: number }`.
- `toIndexQuery(tokens: string, now: number): IndexQuery` via `parseSearchQuery` + `toSearchParams` (`src/search-query.ts`); free text ignored.
- `isFiltered(tokens: string, now: number): boolean` ⇔ `describeFilters(parseSearchQuery(tokens, now)) !== ""`.
- `indexToTree(groups)` gains stable ids (`index:svc:<service>`, leaves `index:item:<id>`); existing callers unaffected.
- `buildIndexRows(s: { tokens: string; now: number; groups: ServiceGroup[]; loadedCount: number; more: "none" | "more" | "loading" | { error: string }; truncatedOldGateway: { limit: number } | undefined; error: string | undefined }): SidebarItem[]` (both keys required, so callers pass `undefined` explicitly under exactOptionalPropertyTypes) producing the spec §2 row order and the exact copy (Global Constraints). `error` set = page-one failure (filter row if filtered, then `errorRow("Failed to load index", …)`-equivalent with the error as tooltip).

- [ ] **Step 1: failing tests:** `toIndexQuery("service:github type:pr since:7d foo", now)` → `{ services: ["github"], types: ["pr"], sinceMs: now - 7*864e5 }` with no `untilMs` key; `toIndexQuery("foo", now)` → `{}`; `isFiltered("foo since:7x", now)` → false; group/leaf ids; rows: filter row only when filtered (label, description, iconId `filter`, command `nimbus.filterIndex`); `more: "more"` → `Load more` / `<n> loaded` / `ellipsis` / `nimbus.indexLoadMore`; `"loading"` → `Loading more…`; `{error}` → retry label with tooltip, same command; `truncatedOldGateway` → note row with tooltip; empty unfiltered/filtered wording; page-one error with filter → filter row then error row; no label contains `$(`.
- [ ] **Step 2–4:** FAIL → implement → PASS; full suite, typecheck, lint.
- [ ] **Step 5:** commit `feat(index): filter rows, paging rows and the query mapping`.

### Task 2: Stateful view and the connection hook

**Files:** Modify `src/sidebar/tree-view.ts` (`createDataView` optional `onConnectionChange?: () => void`, called before the refresh fires on a state change), `src/sidebar/index-view.ts`, `src/extension.ts` (replace `loadIndex` with an exported, testable factory `createIndexPageLoader(deps: { client: () => NimbusClientLike-ish | undefined; limit: number; log; noteTransportFailure: (e: unknown) => void }): (q) => Promise<IndexPage>` and wire `createIndexView({ connection, loadPage, limit: INDEX_LIMIT, now: Date.now })` — no commands yet); Tests in `test/unit/sidebar-views.test.ts` (update the three existing `createIndexView({ connection, loadIndex })` tests to the new deps; add the new ones there), plus loader tests in `test/unit/extension.test.ts`.

**Lifecycle (decided):** the view wraps `createDataView` and overrides `refresh()` to start a new generation then fire the base refresh; `loadMore` repaints via the base refresh only; `loadData` returns the current generation's rows from memory once page one is in, fetching page one only when the generation has none. **The real `ConnectionManager.onState` calls its listener synchronously on subscribe** (`src/connection/connection-manager.ts`), so `onConnectionChange` runs during `createDataView(...)` construction: the reset it calls must not reference `base` or any binding declared after it (declare state first; a reset before construction finishes just clears state). Add a test with a connection fake that fires on subscribe.

**Loader (decided):** throws `Error("not connected")` when `client()` is undefined; calls `queryItems({ ...q, limit, ...(cursor ? { cursor } : {}) })` (never `cursor: undefined`); returns `items` via `parseAll(…, parseIndexRow)` de-duplicated by id, `rawCount: res.items.length`, `hasMore: res.hasMore`, `nextCursor: res.nextCursor ?? undefined`; on rejection logs warn, calls `noteTransportFailure(e)`, rethrows. Loader tests must dispose the fixture (a dead-transport error schedules a reconnect timer).

**Interfaces — Consumes:** Task 1. **Produces:** `IndexPage`, `createIndexView(deps: { connection; loadPage; limit; now; onState? }): IndexView` with `setFilter`, `filter`, `loadMore`, `seen` exactly as spec §1. `seen()` returns sorted, de-duplicated arrays. Cursor equality is structural (`modifiedAt` and `indexPrimaryKey`), never `===`. Page one is de-duplicated by id too.

- [ ] **Step 1: failing tests** — loader: throws without a client; `IndexQuery` + `limit: 100` + cursor reach `queryItems` with absent keys absent; `nextCursor: null` → `undefined`; `rawCount` raw; rejection → `noteTransportFailure` + rethrow. View (fake `loadPage` with deferreds; fake connection whose `onState` you can fire): first render calls `loadPage` once with `toIndexQuery(filter, now)` and no cursor; `loadMore` sends `nextCursor`, appends, dedups first-seen; has-more requires `hasMore === true && nextCursor`; `loadMore` no-op otherwise; two concurrent `loadMore` → one call; `refresh()` mid-`loadMore` → stale page dropped, new generation's `loadMore` not coalesced onto the old, old completion doesn't clear the new guard; `setFilter` with an equivalent filter (same `describeFilters`) → no `loadPage`, pages kept; `setFilter` changed → reset; `since:7d` with `now` advancing between pages → identical `sinceMs`; page adding 0 new items or echoing the sent cursor → no more; connection change → reset, `onState({hasMore:false,…})` before the tree refresh, next render refetches page one; page-one rejection → error rows (filter row kept); `loadMore` rejection → pages kept, retry row, a later `loadMore` retries; `seen()` accumulates across filters; `onState` fires with `filtered`/`hasMore` on each change; older-Gateway truncation computed from page one's `rawCount >= limit && hasMore === undefined`; `Loading more…` shown while in flight. Tree-view: `onConnectionChange` invoked before listeners of `onDidChangeTreeData` see the event.
- [ ] **Step 2–4:** FAIL → implement → PASS; full suite, typecheck, lint.
- [ ] **Step 5:** commit `feat(index): paged, filterable index view`.

### Task 3: Commands, loadPage, manifest, docs

**Files:** Modify `src/extension.ts` (`chooseFilter` gains `opts?: { noun?: "search" | "index" }` affecting placeholder, input-box prompt and log wording only — Search's text unchanged, the three commands, context keys initialised `false`), `package.json` (commands, `view/title` entries with `@` order, `menus.commandPalette` `when`s), `test/unit/extension.test.ts`, docs: `CLAUDE.md` (Index view mention, surgical), `docs/architecture.md` (why tokens, older-Gateway rule, generations, connection reset), `README.md`, `docs/ROADMAP.md` (remove *Index browsing filters and paging*), `docs/development.md` (real-editor checks: expansion kept on Load more; note on a pre-12.3.0 Gateway; Esc keeps pages).

**Interfaces — Consumes:** Tasks 1–2; existing `chooseFilter`, `connectorOps`, `connection.noteTransportFailure`, `executeCommand("setContext", …)`.

- [ ] **Step 1: failing tests:** `nimbus.filterIndex` disconnected → `showErrorMessage("Nimbus: not connected to Gateway.")` (Search's wording), no picker; connected → `chooseFilter` gets the view's filter and seen sets, result applied; Esc → no `queryItems` call. `nimbus.clearIndexFilter` → filter `""`. `setContext` called for both keys (false at activation, then per `onState`). `nimbus.indexLoadMore` → `view.loadMore()`. Manifest: three commands declared; view/title `navigation@1/2/3`, with Clear's `when` = `view == nimbus.indexView && nimbus.indexFiltered`; palette `when`s (`nimbus.connected`, `nimbus.indexFiltered`, `nimbus.indexHasMore`). Search's `chooseFilter` placeholders unchanged for Search.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** docs (surgical, LF).
- [ ] **Step 6:** full gate: `bun run test && bun run typecheck && bun run lint && bun run check-settings-docs && bun run build && bun run check-bundle && bun run check-vsix-contents`.
- [ ] **Step 7:** commit `feat(index): filter and load-more commands` (docs may be a separate `docs: index view filters and paging` commit).
