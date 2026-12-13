# Search Preview, Filters, Saved Searches and History — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A preview of the highlighted Search hit, `service:`/`type:`/`since:`/`until:` filters with a Filter button, and recent/saved searches in `Nimbus: Search`.

**Architecture:** Three pure modules (`search-query.ts`, `search-history.ts`, `search-preview.ts`) hold parsing, storage and preview text; `src/search.ts` gains a discriminated `SearchPick`; `runSearch` in `src/extension.ts` gains a `mode` and wires preview, filters and history over the shim.

**Tech Stack:** TypeScript strict, Vitest, VS Code Quick Pick API via `src/vscode-shim.ts`.

**Spec:** `docs/superpowers/specs/2026-12-13-search-preview-filters-design.md` — read it; it holds the reasons and the grammar.

## Global Constraints

- `vscode` imported only by `src/extension.ts` and `src/**/real-*.ts`; the preview opener lives in `src/extension.ts`. New pure modules import nothing from `vscode`.
- No `any`, `console`, non-null assertions; optional properties are absent keys; index reads narrowed.
- Only RPCs: `searchRanked` and the existing connector list (`connectorOps.list()` or whatever the Connectors view uses). `test/unit/egress-choke-point.test.ts` untouched.
- Values: recent max **20**, saved max **50**, record only queries ≥ **2** chars trimmed; preview debounce **150 ms**; search debounce unchanged (200 ms); storage keys `nimbus.search.recent`, `nimbus.search.saved`, `nimbus.search.preview`; preview URI `nimbus-search-preview:/Search preview.txt` (scheme via `uniqueScheme`); command `nimbus.clearSearchHistory` titled `Nimbus: Clear Search History`.
- Exact copy: empty-under-filters `No matching index records — filters: <describeFilters>`; limit `Nimbus: 50 saved searches is the limit — remove one first.`; title `Nimbus Search` + ` — <filters>`.
- Run `bun run test` (never `bun test`), `bun run typecheck`, `bun run lint` before each commit. Commit trailers: `Co-Authored-By: <model> <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01JmSjrGz7bPEqMt7cKiXcCc`.
- Files must stay LF (Biome); never rewrite a whole existing file.

## Review Focus

1. **Typing `TODO: fix` or `http://x`** — an unknown `key:` is search text, not a filter (Task 1 table).
2. **Search Selection on code containing `type:string`** — no filter applied, nothing recorded (Task 4 `plain mode ignores tokens`).
3. **Enter right after typing over the history list** — runs the typed query, never a history row (Task 6 `typing removes history rows at once`).
4. **`workbench.editor.enablePreview: false`** — still one preview tab (single URI; Task 4 opener test asserts one URI regardless of item).
5. **A malicious item URL (`command:`/`javascript:`) or a newline-laden title** — not shown / collapsed (Task 3).

---

### Task 1: `search-query.ts` — tokens (pure)

**Files:** Create `src/search-query.ts`; Test `test/unit/search-query.test.ts`.

**Interfaces — Produces:** exactly the four exports and two types in spec §1 (`Since`, `ParsedQuery`, `parseSearchQuery`, `toSearchParams`, `describeFilters`, `withToken`).

- [ ] **Step 1: failing tests.** A `test.each` table with an injected `now = new Date(2026, 11, 13, 12, 0, 0).getTime()`: `"foo service:github bar"` → name `"foo bar"`, service `github`; `"S:GitHub"` → service `GitHub` (value case kept); `"t:pr"`; `"TODO: fix"` → name `"TODO: fix"`, no filters; `"http://x"` unchanged; `'service:"my svc" q'` → service `my svc`, name `q`; `'service:"my svc'` → service `my svc`; `"service:"` → no service, name `""`, no error; `"s:a service:b"` → `b`; `"since:7d"` → since duration, ms `now - 7*864e5`; `"since:24H"` ok; `"since:2m"` → 60 days; `"since:2026-12-01"` → local midnight; `"until:2026-12-10"` → local 23:59:59.999; `"since:2026-02-31"` → error, no since; `"since:7x"` → error; `"since:999999999999d"` → error; `"since:2026-12-10 until:2026-12-01"` → both dropped, one error. `toSearchParams` omits absent keys. `describeFilters`: none → `""`; `service github · type pr · last 7 days`; `since 2026-12-01 · until 2026-12-10`; `last 24 hours`. `withToken("a s:x b", "service", "y z")` → `'a b service:"y z"'`; `withToken("a t:pr", "type", undefined)` → `"a"`; `withToken("q until:2026-12-10", "since", "7d")` → `"q since:7d"`.
- [ ] **Step 2:** `bunx vitest run test/unit/search-query.test.ts` → FAIL.
- [ ] **Step 3:** implement.
- [ ] **Step 4:** PASS; typecheck, lint.
- [ ] **Step 5:** commit `feat(search): query filter tokens`.

### Task 2: `search-history.ts` (pure)

**Files:** Create `src/search-history.ts`; Test `test/unit/search-history.test.ts`.

**Interfaces — Consumes:** `MementoLike` (`src/vscode-shim.ts`). **Produces:** `SaveResult`, `SearchHistory`, `createSearchHistory(memento)` per spec §4.

- [ ] **Step 1: failing tests** with an in-memory memento: record 25 → 20 newest-first; record `"Foo "` then `"foo"` → one entry `"foo"` at top; save to 50 then `save` → `"limit"`; save twice → `"already-saved"`; `forget`/`unsave`/`clearRecent`; a value written to the memento by "another window" between calls is seen; stored `["a", 3, null]` reads as `["a"]`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5:** commit `feat(search): recent and saved search store`.

### Task 3: `search.ts` pick union + `search-preview.ts`

**Files:** Modify `src/search.ts` (`RankedResult`, `parseRankedItem`, `SearchPick`, `rankedResultToPick`, `buildPicks`, `statusPick`); Create `src/search-preview.ts`; Tests `test/unit/search.test.ts`, `test/unit/search-preview.test.ts`.

**Interfaces — Produces:**
- `RankedResult.modifiedAt?: number`, `RankedResult.duplicates?: readonly string[]` (raw service names, de-duplicated, non-empty).
- `SearchPick` = `ResultPick | StatusPick | HistoryPick | SeparatorPick`, each with `pickKind: "result" | "status" | "history" | "separator"`. `ResultPick` keeps today's fields and always has `result: RankedResult`; `canAttach?: true` only with an id. `StatusPick` = today's status row. `HistoryPick { pickKind: "history"; label; description; query: string; saved: boolean; alwaysShow: true }`. `SeparatorPick { pickKind: "separator"; label; kind: -1 }` (`QuickPickItemKind.Separator`). Keep `isStatus` only if existing callers still need it; otherwise migrate them to `pickKind`.
- `renderSearchPreview(r: RankedResult, now: number): string` per spec §5, importing `safeExternalUrl` from `src/branch/safety.ts` (verify it is pure; if it imports `vscode`, copy nothing — report NEEDS_CONTEXT).

- [ ] **Step 1: failing tests:** `parseRankedItem` keeps `modifiedAt` and de-duplicated `duplicates`; a pick without id still has `result`, has no `canAttach`; preview: `https://x/y` shown as `Source: https://x/y`; `command:foo`, `javascript:alert(1)`, `file:///etc/passwd` → no `Source:` line; name `"a\nb"` → first line `a b`; `\u0007` stripped; no snippet → no blank snippet block; `Also in: github, gitlab` de-duplicated.
- [ ] **Step 2–4:** FAIL → implement (update `extension.ts` call sites only as far as needed to compile — `pickKind` checks in `onDidAccept` / item-button handler) → PASS; full suite, typecheck, lint.
- [ ] **Step 5:** commit `feat(search): pick kinds and preview text`.

### Task 4: Modes, shim, and the preview opener

**Files:** Modify `src/vscode-shim.ts`, `test/unit/vscode-stub.ts`, `src/extension.ts` (`runSearch` and its five callers; a new `createSearchPreview()` opener near the other openers; `ActivateDeps.searchPreview?`, `ActivateDeps` / `ExtensionContextLike.globalState`), `test/unit/extension.test.ts` (fake ctx gets an in-memory `globalState`; fake QuickPick gains the new members and helpers to fire `onDidChangeActive` / `onDidTriggerButton`).

**Interfaces — Produces:**
- Shim: `QuickPickLike.title?: string`, `buttons: readonly unknown[]`, `onDidTriggerButton(cb: (b: unknown) => void): DisposableLike`, `activeItems: readonly T[]`, `onDidChangeActive(cb: (items: readonly T[]) => void): DisposableLike`, `ignoreFocusOut: boolean`; `QuickPickItemLike.kind?: number`; `ExtensionContextLike.globalState: MementoLike`.
- `runSearch(initialValue?, opts?: { mode?: "search" | "plain"; rawValue?: string; seen?: { services: string[]; types: string[] }; placeholder?; emptyText?; exclude? })`. Callers: `nimbus.search` → `"search"`; Search Selection, both Find related, diagnostics → `"plain"` (default).
- `ActivateDeps.searchPreview?: { show(text: string): Promise<void>; close(): Promise<void> }`; default `createSearchPreview(ctx)` per spec §5 (single URI, `EventEmitter`, `preview: true, preserveFocus: true` in the active group, close via `tabGroups` only if `isPreview && !isPinned`, try/catch).
- Preview wiring in `runSearch` (both modes), the Preview title button (both modes), persisted toggle `nimbus.search.preview` (default on).

- [ ] **Step 1: failing tests:** `plain mode ignores tokens` (Search Selection with `type:string foo` sends `name: "type:string foo"` and no `itemType`; same for diagnostics' prior-occurrences); preview `show` called once 150 ms after `onDidChangeActive` on a result row, with `renderSearchPreview` text; not for a status row; a pending timer is cancelled by a status-row activation and by hide; `close` on hide, not after accept; Preview button toggles and persists, off → `close`, on → immediate `show` of the active row; the default opener uses the same URI for two different items (test the opener's URI builder or assert via the stub).
- [ ] **Step 2–4:** FAIL → implement → PASS; full suite, typecheck, lint.
- [ ] **Step 5:** commit `feat(search): preview the highlighted hit`.

### Task 5: Filters in search mode

**Files:** Modify `src/extension.ts` (`runSearch` search-mode branch, Filter flow), `test/unit/extension.test.ts`.

**Interfaces — Consumes:** Task 1 (`parseSearchQuery`, `toSearchParams`, `describeFilters`, `withToken`), Task 4 (`mode`, `rawValue`, `seen`, buttons). Connector list + `isUnconfigured` from `src/connectors/rows.ts`.

- [ ] **Step 1: failing tests:** filters reach `searchRanked` (`service`, `itemType`, `sinceMs`, `untilMs`) and absent ones are absent; `name` omitted for a filter-only query, which still runs; title shows `Nimbus Search — service github · last 7 days`; a parse error renders a first inert `$(warning)` row; empty under filters shows the exact copy; Filter button → facet pick → *Service…* lists configured connectors ∪ seen services (unconfigured excluded; on throw only seen + *Any service*) → re-opens with `withToken` applied via `rawValue` (a 200-char quoted query survives intact) and `seen` carried; *Modified… → Last 7 days* removes `until:`; Esc re-opens unchanged; the round-trip hide neither records nor closes the preview; Save button with empty box → info, otherwise `history.save` (statuses → messages).
- [ ] **Step 2–4:** FAIL → implement → PASS; full suite, typecheck, lint.
- [ ] **Step 5:** commit `feat(search): filters and the Filter button`.

### Task 6: Recent and saved rows, recording, Clear command

**Files:** Modify `src/extension.ts`, `package.json` (`contributes.commands` entry for `nimbus.clearSearchHistory`, title `Clear Search History`, category `Nimbus`, matching the manifest's existing style), `test/unit/extension.test.ts`; check `test/unit/manifest-*.test.ts` for command-list guards and update them.

**Interfaces — Consumes:** Task 2 (`createSearchHistory(ctx.globalState)`), Task 3 (`HistoryPick`, `SeparatorPick`), Task 5.

- [ ] **Step 1: failing tests:** empty box in search mode → `Saved` separator + saved rows, `Recent` separator + recent rows not also saved, descriptions = `describeFilters`; empty history → no rows; `typing removes history rows at once` (before the debounce fires, `qp.items` holds no history row); accepting a history row sets `qp.value` and calls `searchRanked` directly without hiding; item buttons dispatched by identity (save / remove / remove-from-saved) and rows re-render; accept of a result records (search mode only; not plain; not < 2 chars); Attach-to-Ask button on a result records; `nimbus.clearSearchHistory` → empty → info; else modal confirm → cleared (saved kept).
- [ ] **Step 2–4:** FAIL → implement → PASS; full suite, typecheck, lint, `bun run check-settings-docs`.
- [ ] **Step 5:** commit `feat(search): recent and saved searches`.

### Task 7: Docs and the full gate

**Files:** `CLAUDE.md` (Search surface sentence + Layout entries for the three new modules), `docs/architecture.md` (token grammar and why tokens; single-URI preview in the active group and why; plain mode; history storage), `README.md`, `docs/ROADMAP.md` (remove *Search preview and filters* and *Saved searches and history*), `docs/development.md` (*Real-editor checks still open*: preview keeps the picker open on first open, closes on hide, `enablePreview: false`, Filter round-trip, VS Code and Antigravity). No CHANGELOG edit; spec/plan stay.

- [ ] **Step 1:** edit docs (surgical; LF).
- [ ] **Step 2:** full gate: `bun run test && bun run typecheck && bun run lint && bun run check-settings-docs && bun run build && bun run check-bundle && bun run check-vsix-contents`.
- [ ] **Step 3:** commit `docs: search preview, filters and history`.
