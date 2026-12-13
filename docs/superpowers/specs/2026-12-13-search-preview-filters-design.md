# Search: preview, filters, saved searches and history — design

Status: written 2026-12-13 under the owner's standing instruction to build Part 1
end to end and stop only for design questions or major issues; the calls below
are mine and are listed as such in the PR. Roadmap: Part 1, Phase 3 — *Find
things faster*, items *Search preview and filters* and *Saved searches and
history*. (The Index view's filters and paging, and Sessions, are separate
specs.)

## Intent

`Nimbus: Search` is a live Quick Pick over `searchRanked`. Three things send you
elsewhere today: you can't see a hit without opening it (its one-line snippet
is all you get), you can't narrow by where it came from or when, and every
search starts from an empty box. This adds a **preview tab** that follows the
highlighted row, **filters** for service, type and time, and **recent and saved
searches** offered when the box is empty.

## Goals

- Arrow through results and read each hit in a preview beside the picker
  without the picker closing.
- Narrow a search by service, item type and modification window, by typing or
  from a button.
- Re-run a recent search, or one you saved, in two keystrokes.

## Non-goals

- Previewing a file's code at a line (the index item is previewed, not the
  repository file it may describe).
- Filters or history for *Find related* (it is a pivot from an item, not a
  query you'd re-run), the attach picker, `@`-mentions, the `@nimbus`
  participant or the `nimbus_search` LM tool.
- Syncing history or saved searches anywhere. They live in this editor's
  `globalState` only.
- Multiple values per facet (one service, one type — what `searchRanked` takes).

## Anti-goals

- **A picker that closes when you look at something.** The preview opens with
  `preserveFocus` so the Quick Pick keeps focus and stays open.
- **Tab litter.** One preview tab, reused (preview mode), and closed when the
  picker closes unless the user accepted a row or pinned the tab.
- **Silent filtering.** Whatever filters are active are always visible in the
  picker's title; an empty result under filters says so ("No results — filters:
  service github, last 7 days").
- **A query sent somewhere new.** Filters go only to `searchRanked` (local
  index, no model); history never leaves `globalState`.

## Constraints

- `vscode` only in `src/extension.ts` and `real-*.ts`. Pure logic in
  `src/search-query.ts` (token parsing), `src/search-history.ts` (the store,
  over a `MementoLike`), `src/search-preview.ts` (the preview document's
  Markdown). `src/search.ts` stays pure.
- `RankedSearchParams` takes `service?`, `itemType?`, `sinceMs?`, `untilMs?`
  (inclusive, on modification time; `untilMs ≥ sinceMs`; the client drops hits
  outside the window or without `modifiedAt`).
- Strict TS, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`.
- `test/unit/egress-choke-point.test.ts` untouched; no new RPC kinds beyond
  `searchRanked` and (for service suggestions) `connectorListStatus`.

## Approaches

**Preview.**
1. *A read-only Markdown tab for the highlighted item, reused, opened on
   `onDidChangeActive` with `preserveFocus`* — **chosen**. Works for every item
   kind, no new UI surface, the same virtual-document pattern Quick Ask and the
   briefs use.
2. *A webview side panel* — rejected: a second webview to keep in sync with a
   Quick Pick, for content that is just text.
3. *Richer `detail` lines in the picker* — rejected: still one line; the
   roadmap asks for a peek.

**Filters.**
1. *Typed tokens in the query (`service:github type:pr since:7d`) plus a
   title-bar Filter button that builds those tokens for you* — **chosen**:
   keyboard-fast, visible, survives into history and saved searches as plain
   text, and the button covers people who don't know the syntax.
2. *Only a Filter button with nested pickers* — rejected: a nested picker hides
   the search picker, and the filters would need separate storage.
3. *Settings-based default filters* — rejected: filters are per-search.

**History.** Stored as the full query text (tokens included) — one string per
entry, so a saved search restores its filters for free.

## Design

### 1. Query tokens — `src/search-query.ts` (pure)

`parseSearchQuery(text: string, now: number): ParsedQuery` where

```ts
type ParsedQuery = {
  name: string;                       // the free text left after tokens, whitespace-collapsed
  service?: string; itemType?: string; sinceMs?: number; untilMs?: number;
  errors: string[];                   // human-readable, e.g. 'since: "7x" is not a duration or date'
};
```

Tokens are whitespace-separated words of the form `key:value`, case-insensitive
keys: `service:` (alias `s:`), `type:` (alias `t:`), `since:`, `until:`.
`since:` takes a duration `<n>h|d|w|m` (hours, days, weeks, 30-day months)
counted back from `now`, or a date `YYYY-MM-DD` (local midnight); `until:`
takes a date (local end of day, 23:59:59.999). A later token of the same key
wins. An unknown key (`foo:bar`) is **not** a token — it stays in the name
(people search for `http:` and `TODO:`). A known key with an unparseable value
is dropped from the params and reported in `errors`. `until` earlier than
`since` → both dropped, one error. A value may be double-quoted to include
spaces (`service:"my svc"`).

`describeFilters(p: ParsedQuery): string` → `""` when none, else e.g.
`service github · type pr · last 7 days` / `since 2026-12-01 · until 2026-12-10`.

`withToken(text: string, key: "service"|"type"|"since"|"until", value: string | undefined): string`
→ the query with that key's tokens removed and, when `value` is given, one
appended (quoted if it contains whitespace). Used by the Filter button.

### 2. Search picker changes — `runSearch` in `src/extension.ts`

`runSearch` gains an options field `mode: "search" | "related"`. `"search"` (the
`nimbus.search` and `nimbus.searchSelection` commands) gets everything below;
`"related"` (both *Find related* commands) is unchanged except that it now shares
the preview.

- Each query is parsed; `searchRanked({ name, limit, service?, itemType?,
  sinceMs?, untilMs? })` (absent keys omitted). A query that is **only**
  filters (empty `name`) still runs — `searchRanked` returns top-ranked items
  for an empty name, now scoped. A completely empty box runs nothing and shows
  the history rows (§4).
- `qp.title`: `"Nimbus Search"` plus ` — <describeFilters>` when any. Parse
  `errors` show as a first inert row (`$(warning) since: "7x" is not a duration
  or date`) above the results.
- Empty results under filters: the status row reads
  `No matching index records — filters: <describeFilters>`.
- **Title-bar buttons** (`qp.buttons`): *Filter…* (`$(filter)`), *Save this
  search* (`$(star-empty)`; disabled-looking no-op with an info message when
  the box is empty), and *Preview on/off* (`$(eye)` / `$(eye-closed)`).

### 3. Filter button

Clicking *Filter…* shows a small Quick Pick of facets — *Service…*, *Type…*,
*Modified…*, *Clear filters* — which hides the search picker. After a choice the
search picker is **re-opened** (a fresh `runSearch` with the new value and the
same mode) with `withToken` applied, so nothing typed is lost:

- *Service…*: `connectorListStatus()` rows whose `healthState !== "not_configured"`,
  plus any service seen in the last result set, de-duplicated, sorted; plus
  *Any service* (removes the token). If the call fails, only the seen services
  and *Any service* are offered.
- *Type…*: item types seen in the last result set plus *Other…* (an input box)
  and *Any type*.
- *Modified…*: *Last 24 hours* (`since:24h`), *Last 7 days* (`since:7d`), *Last
  30 days* (`since:30d`), *Any time* (removes `since:`/`until:`).
- Esc on the facet picker or a value picker re-opens the search picker
  unchanged.

### 4. Recent and saved searches — `src/search-history.ts`

```ts
interface SearchHistory {
  recent(): readonly string[];        // newest first, max 20, de-duplicated case-insensitively on trimmed text
  saved(): readonly string[];         // in save order, max 50
  record(query: string): Promise<void>;
  save(query: string): Promise<void>; // no-op if already saved; over 50 → info message, not saved
  unsave(query: string): Promise<void>;
  forget(query: string): Promise<void>;   // remove from recent
  clearRecent(): Promise<void>;
}
export function createSearchHistory(memento: MementoLike): SearchHistory;
```

Backed by `ctx.globalState` (index and queries are the user's, not the
workspace's) under keys `nimbus.search.recent` / `nimbus.search.saved`; stored
values are validated on read (non-string entries dropped). A query is
**recorded** when, in `"search"` mode, the user accepts a result row or uses its
*Attach to Ask* button, and the trimmed query is at least 2 characters. Nothing
is recorded from *Find related*.

When the box is empty in `"search"` mode, the picker shows a `Saved` separator
and saved rows (`$(star-full) <query>`), then `Recent` and recent rows
(`$(history) <query>`), each with the filter description as `description`.
Selecting one sets `qp.value` to it (which runs it). Item buttons: a saved row
has *Remove from saved* (`$(close)`); a recent row has *Save*
(`$(star-empty)`) and *Remove* (`$(close)`). Empty history → no rows (the
current empty picker). A new command, `Nimbus: Clear Search History`
(`nimbus.clearSearchHistory`, palette-visible), clears recent (saved stays) after
a modal confirmation.

`nimbus.searchSelection` pre-fills the box as today, so the history rows only
appear if the user clears it.

### 5. Preview — `src/search-preview.ts` + an opener in `extension.ts`

`renderSearchPreview(r: RankedResult, now: number): string` → Markdown:
`# <name>`, a line `service · itemType · modified <relative and absolute
date>` (when known), the full (un-collapsed) snippet in a quoted block (when
present), `Source: <url>` (when present, as a link), and `Also in: <services>`
when there are duplicates. All interpolated text is escaped for Markdown (no
raw HTML; `[`, `]`, `*`, `_`, backticks, `<` escaped), since titles and
snippets come from third-party content. `RankedResult` gains `modifiedAt?:
number` (from the item's `modifiedAt`) and `duplicates?: string[]` for this.

The opener is a `nimbus-search-preview:` virtual-document scheme
(`uniqueScheme`-registered, like the other read-only openers), one document per
preview **content key**, shown with `{ preview: true, preserveFocus: true,
viewColumn: Beside }` so it replaces itself as the highlight moves.

Wiring: `qp.onDidChangeActive` → if preview is on and the active row is a
result (not a status, separator or history row), debounce **150 ms** then open
its preview. Preview is **on by default** and its state persists in
`globalState` (`nimbus.search.preview`) via the title button. On picker hide,
the preview tab is closed via `window.tabGroups` **unless** the user accepted a
row or the tab is no longer a preview tab (the user pinned or edited it) — the
close lives in the opener adapter, behind a `closePreview()` dep so tests can
observe it. If the `tabGroups` API is unavailable, nothing is closed.

### Shim additions

`QuickPickLike` gains `title?`, `buttons`, `onDidTriggerButton`,
`activeItems`, `onDidChangeActive`; `QuickPickItemLike` gains `kind?` (for
separators: `QuickPickItemKind.Separator` = -1). `ActivateDeps` gains
`openSearchPreview?(key: string, markdown: string): Promise<void>` and
`closeSearchPreview?(): Promise<void>` (defaults in `extension.ts`), and
`globalState?: MementoLike` (defaulting to `ctx.globalState`).

## Testing

- `search-query.ts`: token table (each key and alias, case, quoting, unknown
  keys left in name, later token wins, bad values → errors, until < since,
  durations h/d/w/m, dates at local midnight/end of day with an injected `now`),
  `describeFilters`, `withToken` (replace, remove, quote).
- `search-history.ts`: cap 20 / 50, dedup case-insensitive, newest-first,
  forget/unsave/clear, corrupt stored values ignored.
- `search-preview.ts`: Markdown escaping (an item named `[x](command:evil)` and
  a snippet with `<img>` render inert), optional lines omitted.
- `extension.test.ts`: filters reach `searchRanked` (and absent ones are
  absent), filter-only query runs, title shows filters, parse error row, empty
  box shows saved then recent with separators, selecting a history row sets the
  value, item buttons save/unsave/forget, accept records (search mode only, not
  related, not < 2 chars), Filter button flow re-opens with the token (service
  list from `connectorListStatus` minus `not_configured`, fallback on throw),
  preview opens on active change after the debounce with the right Markdown,
  not for status/history rows, toggle persists, close on hide unless accepted.

## Docs

CLAUDE.md (Search surface sentence and Layout), `docs/architecture.md` (token
grammar and why tokens over UI, preview lifecycle, history storage),
README, ROADMAP (remove the two items), `docs/development.md` real-editor checks
(preview keeps the picker open; tab closes on hide; Filter round-trip keeps the
typed text; `tabGroups` close on VS Code and Antigravity), `docs/settings.md`
is unaffected (no new setting). Spec and plan are deleted after the F5 pass.

## Left to the builder

- Exact Markdown layout of the preview and date formatting.
- Whether the facet picker and value pickers are one step or two.
