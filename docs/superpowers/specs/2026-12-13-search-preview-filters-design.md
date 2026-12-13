# Search: preview, filters, saved searches and history — design

Status: written 2026-12-13 under the owner's standing instruction to build Part 1
end to end and stop only for design questions or major issues; the calls below
are mine and are listed as such in the PR. Reviewed by Antigravity; this
revision folds in that review. Roadmap: Part 1, Phase 3 — *Find things faster*,
items *Search preview and filters* and *Saved searches and history*. (The Index
view's filters and paging, and Sessions, are separate specs.) Builds on the
branch of PR #174 (Search rows already carry an *Attach to Ask* item button).

## Intent

`Nimbus: Search` is a live Quick Pick over `searchRanked`. Three things send you
elsewhere today: you can't see a hit without opening it (its one-line snippet
is all you get), you can't narrow by where it came from or when, and every
search starts from an empty box. This adds a **preview** that follows the
highlighted row, **filters** for service, type and time, and **recent and saved
searches** offered when the box is empty.

## Goals

- Arrow through results and read each hit in a preview without the picker
  closing.
- Narrow a search by service, item type and modification window, by typing or
  from a button.
- Re-run a recent search, or one you saved, in two keystrokes.

## Non-goals

- Previewing a repository file's code at a line (the index item is previewed).
- Filters or history for the "plain" searches: *Search Selection*, both *Find
  related* commands and the diagnostic *Find prior occurrences* (their box text
  is code or an item name, where `type:string` is not a filter), nor for the
  attach picker, `@`-mentions, `@nimbus` or the `nimbus_search` LM tool.
- Syncing history or saved searches anywhere. They live in this editor's
  `globalState` only.
- Multiple values per facet (one service, one type — what `searchRanked` takes).

## Anti-goals

- **A picker that closes when you look at something.** The preview is shown
  with `preserveFocus`.
- **A window that re-lays itself out on every search.** The preview opens as a
  preview tab in the **active editor group** (as VS Code's own Quick Open
  preview does), never by splitting a new group, and is closed when the picker
  closes unless the user accepted a row or pinned the tab — so the editor the
  user was in comes back.
- **Tab litter.** One fixed preview document whose content changes; never one
  document per item, so `workbench.editor.enablePreview: false` cannot multiply
  tabs.
- **Third-party text that acts.** Item names, snippets and URLs are
  third-party content. The preview is **plain text** (`.txt`), so no Markdown or
  command links render; a URL is shown only when it is `http:`/`https:`
  (`safeExternalUrl`, `src/branch/safety.ts`).
- **Silent filtering.** Active filters are always in the picker's title; an
  empty result under filters says so.
- **A query sent somewhere new.** Filters go only to `searchRanked` (local
  index, no model); history never leaves `globalState`.

## Constraints

- `vscode` only in `src/extension.ts` and `real-*.ts`; the preview opener stays
  in `src/extension.ts` beside the other virtual-document openers (no new
  `vscode`-importing file). Pure logic in `src/search-query.ts`,
  `src/search-history.ts`, `src/search-preview.ts`; `src/search.ts` stays pure.
- `RankedSearchParams`: `service?`, `itemType?`, `sinceMs?`, `untilMs?` —
  non-negative integers, inclusive on modification time, `untilMs ≥ sinceMs`;
  the client drops hits outside the window or without `modifiedAt`.
- Strict TS, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`.
- `test/unit/egress-choke-point.test.ts` untouched; the only RPCs are
  `searchRanked` and (for service suggestions) the existing connector list.

## Approaches

**Preview.**
1. *A read-only plain-text tab for the highlighted item: one fixed virtual URI
   whose provider fires `onDidChange`, shown in the active group with
   `preview: true, preserveFocus: true`* — **chosen**. Works for every item,
   cannot litter, renders nothing active.
2. *A tab per item (URI per key)* — rejected: litters tabs when preview editors
   are disabled, and keys with `?`/`#` truncate in `Uri.parse` (the bug recorded
   at the brief opener).
3. *A webview side panel* — rejected: a second webview kept in sync with a
   Quick Pick, for plain text.
4. *Opening beside (a split)* — rejected: re-lays out the window every search.

**Filters.**
1. *Typed tokens (`service:github type:pr since:7d`) plus a title-bar Filter
   button that writes those tokens* — **chosen**: keyboard-fast, visible,
   stored in history as plain text.
2. *Only a Filter button with nested pickers* — rejected: filters would need
   separate state that a nested picker (which hides the search picker) must
   carry anyway.
3. *Default filters in settings* — rejected: filters are per search.

**History.** One string per entry, the full query text, so a saved search
restores its filters for free.

## Design

### 1. Query tokens — `src/search-query.ts` (pure)

```ts
type Since = { kind: "duration"; amount: number; unit: "h" | "d" | "w" | "m"; ms: number } | { kind: "date"; text: string; ms: number };
type ParsedQuery = {
  name: string;                 // free text left after tokens, whitespace-collapsed
  service?: string;
  itemType?: string;
  since?: Since;
  until?: { text: string; ms: number };
  errors: string[];             // e.g. 'since: "7x" is not a duration or date'
};
export function parseSearchQuery(text: string, now: number): ParsedQuery;
export function toSearchParams(p: ParsedQuery): { name?: string; service?: string; itemType?: string; sinceMs?: number; untilMs?: number };
export function describeFilters(p: ParsedQuery): string;
export function withToken(text: string, key: "service" | "type" | "since" | "until", value: string | undefined): string;
```

Grammar:
- Tokens are whitespace-separated `key:value` words. Keys are case-insensitive:
  `service` (alias `s`), `type` (alias `t`), `since`, `until`. Any other
  `word:rest` (`http:`, `TODO:`) is not a token and stays in `name`.
- A value may be double-quoted to include spaces (`service:"my svc"`); an
  unclosed quote runs to the end of the text (the user is still typing).
- A known key with an **empty** value (`service:` mid-typing) is ignored
  silently — neither a filter, an error, nor name text.
- A later token of the same key (alias or not) wins.
- `since:` takes a duration `<n><unit>`, unit `h|d|w|m` case-insensitive (a
  month is 30 days), `n` a positive integer, counted back from `now`; or a
  date `YYYY-MM-DD` at local midnight. `until:` takes a date at local
  23:59:59.999. A date is validated by round-trip (`2026-02-31` is an error).
  A result that is negative, non-finite or not a safe integer is an error.
  Unparseable → dropped, with an error. `until` before `since` → both
  dropped, one error.
- `toSearchParams` omits absent keys and rounds to integers.
- `describeFilters`: `""` when none; else parts joined with ` · `:
  `service github`, `type pr`, `last 7 days` / `last 24 hours` / `since
  2026-12-01`, `until 2026-12-10`.
- `withToken` removes every token of that key **and its alias**, then appends
  `key:value` (quoted if it contains whitespace or a quote is needed) when
  `value` is given. It never touches another key; the *Modified…* preset
  removes `until` with a second call.

### 2. Search modes — `runSearch` in `src/extension.ts`

`runSearch` gains `mode: "search" | "plain"` (default `"plain"`). Callers:
`nimbus.search` → `"search"`; `nimbus.searchSelection`,
`nimbus.findRelatedFromSelection`, `nimbus.findRelatedFromIndex` and the
diagnostic *Find prior occurrences* (`diagnosticCommands`) → `"plain"`. The
preview (§5) applies to both modes; tokens, filters, title buttons other than
Preview, and history apply only to `"search"`.

A re-open for the filter round-trip passes the query through a new
`rawValue` option that bypasses `normalizeInline`/`SELECTION_PREFILL_MAX` (which
would truncate and collapse quoted values), and carries forward the last result
set's seen services and types.

In `"search"` mode:
- Each query is parsed; `searchRanked({ ...toSearchParams(p), limit })` with
  `name` omitted when empty. A filter-only query runs (top-ranked items, scoped).
  An empty box runs nothing and shows history rows (§4).
- `qp.title`: `Nimbus Search`, plus ` — <describeFilters>` when any.
- Parse errors render as a first inert row (`$(warning) …`).
- Empty results under filters: `No matching index records — filters: <describeFilters>`.
- Title-bar buttons (`qp.buttons`, `iconPath: new vscode.ThemeIcon(...)`):
  *Filter…* (`filter`), *Save this search* (`star-empty`; with an empty box it
  shows an info message — Quick Input buttons have no disabled state), and
  *Preview on/off* (`eye` / `eye-closed`). In `"plain"` mode only the Preview
  button. `onDidTriggerButton` dispatches by button identity.

`SearchPick` becomes a discriminated union so separators, status, history and
result rows are told apart (a `pickKind: "result" | "status" | "history" | "separator"` discriminator — not `kind`, which `QuickPickItem` already uses — with separators also carrying `kind: QuickPickItemKind.Separator`);
`onDidAccept`, `onDidChangeActive` and item-button handlers act only on the
kinds they handle. `rankedResultToPick` always sets `result` (preview needs it
even without an id); `canAttach` stays gated on `id`.

### 3. Filter button

*Filter…* shows a facet Quick Pick — *Service…*, *Type…*, *Modified…*, *Clear
filters* — which hides the search picker (VS Code shows one quick input at a
time). The hide is a **round-trip**: a flag on the search session stops
`onDidHide` from recording, cancelling, or closing the preview. After a choice
the search is re-opened via `runSearch` with `rawValue: withToken(...)` and the
carried seen-sets; Esc anywhere re-opens it with the value unchanged.

- *Service…*: the connector list the Connectors view already uses, filtered
  with its `isUnconfigured` (`src/connectors/rows.ts`), ∪ services seen in the
  last results; de-duplicated, sorted; plus *Any service*. On a throw: seen
  services and *Any service* only.
- *Type…*: types seen in the last results, *Other…* (an input box), *Any type*.
- *Modified…*: *Last 24 hours* (`since:24h`), *Last 7 days*, *Last 30 days*,
  *Any time* (removes `since`/`until`).

### 4. Recent and saved searches — `src/search-history.ts` (pure)

```ts
type SaveResult = "saved" | "already-saved" | "limit";
interface SearchHistory {
  recent(): readonly string[];   // newest first, max 20
  saved(): readonly string[];    // save order, max 50
  record(query: string): Promise<void>;
  save(query: string): Promise<SaveResult>;
  unsave(query: string): Promise<void>;
  forget(query: string): Promise<void>;
  clearRecent(): Promise<void>;
}
export function createSearchHistory(memento: MementoLike): SearchHistory;
```

- Entries are trimmed; equality is case-insensitive on the trimmed text, for
  both lists. Every operation reads through `memento.get` (another window may
  have written) and validates (non-string entries dropped). `update`
  rejections propagate; callers log at warn and carry on.
- Backed by `globalState` (`ExtensionContextLike` gains `globalState:
  MementoLike`; test contexts get an in-memory one) under
  `nimbus.search.recent` / `nimbus.search.saved`.
- **Recorded** in `"search"` mode when the user accepts a result row or uses its
  *Attach to Ask* button, and the trimmed query is ≥ 2 characters.
- Empty box in `"search"` mode: a `Saved` separator and saved rows
  (`$(star-full) <query>`), then `Recent` and recent rows not also saved
  (`$(history) <query>`), each with `describeFilters` as description.
  Accepting a history row sets `qp.value` **and** calls the query runner
  directly (setting `value` may not echo `onDidChangeValue`), keeping the
  picker open. As soon as the box becomes non-empty, history rows are removed
  immediately — not after the debounce — so Enter can't pick a stale row.
- Item buttons: saved row → *Remove from saved* (`close`); recent row → *Save*
  (`star-empty`) and *Remove* (`close`); dispatched by button identity; the
  empty-box rows re-render after each change. `save` returning `limit` →
  info message `Nimbus: 50 saved searches is the limit — remove one first.`
- `Nimbus: Clear Search History` (`nimbus.clearSearchHistory`, in
  `contributes.commands`, palette-visible): with no recent entries, an info
  message; else a modal confirmation, then `clearRecent()` (saved stay).

### 5. Preview — `src/search-preview.ts` + an opener in `extension.ts`

`renderSearchPreview(r: RankedResult, now: number): string` → **plain text**:
the name on the first line, then `service · type · modified <date> (<relative>)`
(parts present only), a blank line, the full snippet (un-collapsed;
`rawSnippet`), then `Source: <url>` only if `safeExternalUrl` accepts it, and
`Also in: <services>` (de-duplicated) when there are duplicates. Control
characters other than `\n`/`\t` are stripped; single-line fields have newlines
collapsed. `RankedResult` gains `modifiedAt?: number` and `duplicates?:
readonly string[]`.

Opener (in `extension.ts`, injectable as `ActivateDeps.searchPreview?:
{ show(text: string): Promise<void>; close(): Promise<void> }`):
- One fixed URI, `nimbus-search-preview:/Search preview.txt` (scheme via
  `uniqueScheme`), a provider holding the current text and an
  `EventEmitter<Uri>` fired on change.
- `show`: set text, fire `onDidChange`; if the document isn't visible, open it
  with `{ preview: true, preserveFocus: true }` in the active group.
- `close`: find the tab in `window.tabGroups.all` whose input is a
  `TabInputText` with that URI, and close it only if `isPreview && !isPinned`;
  wrapped in try/catch (logged at debug). No `tabGroups` → no-op.

Wiring:
- `qp.onDidChangeActive` → a **150 ms** debounce; when it fires, if the
  session is live, preview is on, and the active row is a `result`, `show` it.
  A non-result active row cancels the pending timer.
- `onDidHide` (not a filter round-trip): cancel the timer; `close` unless a row
  was accepted.
- Preview is **on by default**; the toggle persists in `globalState`
  (`nimbus.search.preview`). Toggling off cancels the timer and calls `close`;
  toggling on previews the current active row immediately.
- Whether `preserveFocus` keeps the Quick Pick open when the document first
  opens is a real-editor check; if it doesn't, the fallback is
  `qp.ignoreFocusOut = true` while preview is on (recorded, not guessed now).

### Shim and stub additions

`QuickPickLike`: `title`, `buttons`, `onDidTriggerButton`, `activeItems`,
`onDidChangeActive`, `ignoreFocusOut`. `QuickPickItemLike`: `kind?`.
`ExtensionContextLike`: `globalState`. Stub: `QuickPickItemKind`, the new
QuickPick members, `EventEmitter` if missing.

## Testing

- `search-query.ts`: token table (keys, aliases, case, quotes incl. unclosed,
  empty values ignored, unknown keys left in name, later wins incl. alias,
  duration units incl. upper case, dates incl. `2026-02-31`, negative/huge →
  error, until < since), `toSearchParams` omits absent keys, `describeFilters`,
  `withToken` (replace, remove incl. alias, quote, `since` preset clears `until`).
- `search-history.ts`: caps, case-insensitive dedup, reads through the memento,
  corrupt values ignored, `save` statuses, forget/unsave/clearRecent.
- `search-preview.ts`: a `command:` / `javascript:` / `file:` URL omitted, an
  `https:` URL shown, control characters stripped, newline in a name
  collapsed, optional lines omitted, duplicates de-duplicated.
- `extension.test.ts`: filters reach `searchRanked` with absent keys absent;
  plain mode ignores `type:string` (Search Selection, Find related,
  diagnostics); filter-only query runs; title; error row; empty box shows saved
  then recent-not-saved with separators; typing removes history rows at once;
  accepting a history row runs it and keeps the picker open; item buttons
  dispatch by identity; record on accept/attach only in search mode and ≥ 2
  chars; Filter round-trip re-opens with the token, doesn't record/close
  preview on the round-trip hide, carries seen types, uses the connector list
  minus unconfigured with a throw fallback; `rawValue` keeps a long quoted
  query intact; preview shows after the debounce for result rows only, timer
  cancelled on hide, closed on hide unless accepted, toggle persists and
  off/on behave; Clear Search History (empty → info; else confirm).

## Docs

CLAUDE.md (Search surface and Layout), `docs/architecture.md` (token grammar
and why tokens; the single-URI preview in the active group and why; plain mode;
history storage), README, ROADMAP (remove both items), `docs/development.md`
real-editor checks (preview keeps the picker open on first open; closes on
hide; `enablePreview: false`; Filter round-trip; VS Code and Antigravity).
Spec and plan are deleted after the F5 pass.

## Left to the builder

- Exact preview text layout and date formatting.
- Whether facet and value pickers are one step or two.
