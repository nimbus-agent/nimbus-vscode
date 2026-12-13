# Faster attaching — design

Status: approved in conversation 2026-12-13. Roadmap: Part 1, Phase 2 — *Answers
become edits*, item *Faster attaching* (the CodeLens, #173, came before it).

## Intent

Getting context into an Ask turn today means leaving the composer: the
**Attach…** button opens a Quick Pick of up to 200 workspace files blended with
index hits. That is slow for the most common cases — "the file I was just in",
"that file whose name I know", "the search hit I'm looking at". This item adds
four faster ways in, all producing the **same** `file` / `index` attachments the
picker produces today, so nothing about what is sent, how it is budgeted, or how
it is shown changes.

The four:

1. **`@`-mentions in the composer** — an inline dropdown (the owner chose this
   over "`@` opens the existing picker", 2026-12-13: the point is speed, and the
   picker is not faster).
2. **A suggested chip for the active file** — one click.
3. **Attach to Ask on a Search result.**
4. **Dropping files from the Explorer onto the composer.**

## Goals

- Type `@` + a few characters, pick with the keyboard, keep typing the question —
  never leaving the textarea.
- The file you were last editing is one click away whenever the composer is open.
- Any search result can become an attachment without retyping it.
- Files dragged from the Explorer attach.

## Non-goals

- A staleness note on `from index` chips. The roadmap leaves that open "until
  real use answers it"; it stays open.
- Attaching folders, globs, symbols (the CodeLens covers functions), or
  non-`file:` URIs from a drop.
- Mentions that stay in the question text as live tokens. Picking a mention
  turns it into a chip; the question text holds no `@` reference afterwards.
- `@` mentions anywhere but the Ask panel composer (not the `@nimbus` chat
  participant, not Quick Ask).

## Anti-goals

- **A second attachment path.** Every entry point ends in the same host-side
  `ctl.attach({kind:"file"|"index", …})` the picker calls, with the same
  `cacheFile` priming and the same `attachIndexItem` secret refusal and snippet
  fill. If a new entry point needs a rule, it goes in a function the picker shares.
- **The webview holding something it can act on.** The webview never receives a
  path, item id or URL it later sends back as an instruction. Mention candidates
  carry an opaque key; the host resolves the key against the candidate set *it*
  produced for that query (the context panel's `<section>:<index>` pattern,
  `src/context/row-actions.ts`). A stale or forged key attaches nothing.
- **Triggering where nobody meant a mention.** `me@example.com` and `a@b` must
  not open a dropdown.
- **Flooding the Gateway.** No `searchRanked` per keystroke; debounced, latest
  wins, nothing while the dropdown is closed.
- **A secret file read because it was offered.** Mention candidates are listed by
  path; a secret-shaped path is never `cacheFile`d — exactly the picker's rule —
  and its chip says `possible secret · not sent`.
- **A symlink read as if it were the file it is named.** A path inside the
  workspace can be a symlink leading out of it, or to a secret under an innocent
  name. `attachFilePath` realpaths both root and target before reading, as every
  other surface that reads an untrusted path already does.
- **Duplicate chips.** Attaching a `file` already attached (same path) or an
  `index` item already attached (same `itemId`) is a no-op, from every entry
  point including the existing picker. Selections are never deduplicated (two
  snapshots of the same range can differ).

## Constraints

- `vscode` is imported only by `src/extension.ts` and the `real-*.ts` adapters.
  Pure logic (trigger detection, candidate ranking, key resolution, drop-URI
  parsing) goes in new pure modules under `src/chat/`.
- Webview ↔ host messages are typed in `src/chat/chat-protocol.ts`. The host
  validates every inbound field (as `handleWebviewMessage` already does with
  `m_str`); the webview checks the `vscode-webview://` origin (already does).
- The webview bundle is a browser IIFE (`src/chat/webview/main.ts`); its CSP
  (`renderWebviewDocument`) allows no inline script. Styles go in
  `src/chat/webview/styles.css` using VS Code theme variables.
- Strict TS, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`.
- **Single root.** Attachments are workspace-folder-0-relative today
  (`workspaceRoot()`, `attachment-paths.ts`); a file outside folder 0 resolves as
  `unreadable · not sent`. This item keeps that scope rather than widening it:
  mention file candidates come from folder 0 only, the suggestion is offered only
  for a file inside folder 0, and a drop outside folder 0 is skipped with a
  message. With **no folder open**, the file sources offer nothing (index mentions
  still work) — not the "any path passes" behaviour `isWithinRoot(undefined, …)`
  would give. Multi-root attaching is a separate, later change.
- New `vscode` surface (`QuickPickItem.buttons`, `onDidTriggerItemButton`,
  `RelativePattern`, `createFileSystemWatcher`, `onDidCloseTextDocument`,
  `ThemeIcon`) is added to the `*Like` interfaces in `vscode-shim.ts` and to
  `test/unit/vscode-stub.ts`, and constructed only in `src/extension.ts` or an
  adapter.
- `searchRanked` reaches no model, so mention lookups sit outside the pre-flight
  gate, like *Find related* and the picker; `test/unit/egress-choke-point.test.ts`
  must keep passing untouched.

## Approaches

For the `@` mention (the one real choice):

1. **Inline dropdown in the webview, candidates fetched from the host per
   query** — *chosen*. Fast, never steals focus, works for files and index
   items. Costs a query/results message pair, keyboard handling and ARIA in the
   webview.
2. **`@` opens the existing Quick Pick** — rejected by the owner: a keyboard
   shortcut for the button, steals focus mid-sentence.
3. **Inline dropdown, but the host ships the whole file list to the webview once
   and the webview filters locally** — rejected: the list goes stale as files
   are created, can't include index hits without a round trip anyway, and puts
   every workspace path into the webview for no gain.

For the drop: **receive the HTML5 `drop` event in the webview** (the only
option — VS Code has no host-side drop API for webview panels). See *Drop* for
the Shift caveat and the spike that decides whether this piece ships.

## Design

### 1. `@` mentions

**Trigger (pure, `src/chat/mention.ts`).** `findMentionQuery(text, caret)`
returns `{ start, query }` when the text immediately before the caret matches
`@` preceded by start-of-text or whitespace, followed by zero or more
non-whitespace characters up to the caret; otherwise `undefined`. So `@`,
`fix @src/ch` trigger; `me@example.com`, `@foo bar` (caret after `bar`) do not.
The webview runs this on every `input` and `selectionchange`/caret move inside
the textarea.

**Query → host.** When a trigger is active, the webview posts
`{ type: "mentionQuery", seq, query }` (seq: monotonically increasing number),
debounced ~120 ms. An empty `query` (bare `@`) is valid. When the trigger goes
away (caret moved off, space typed, Esc), the webview closes the dropdown and
posts nothing.

**Host → candidates.** The host handles `mentionQuery` by building two lists:

- **Files:** `workspace.findFiles` with the picker's exclude glob, filtered and
  ranked by a pure `rankFileCandidates(paths, query, limit)` in `mention.ts`:
  basename-prefix matches first, then basename-substring, then
  path-substring, case-insensitive, ties by shorter path; at most 8. An empty
  query ranks by nothing — it shows the **active file** first (if any), then the
  first 7 in walk order. The list comes from one `findFiles` over
  `RelativePattern(folder0, "**/*")` with the picker's exclude glob and a cap of
  **5,000** (the picker's 200 would hide most of a medium repository), turned
  into repo-relative paths and cached for the panel's life; it is refreshed when
  a `FileSystemWatcher` create/delete fires (debounced) or after 30 s, so typing
  doesn't re-walk the disk. Hitting the cap is logged once at info.
- **Index:** only when the query is ≥ 2 characters and the Gateway is
  connected: `searchRanked({ name: query, limit: 5 })`. Disconnected → one
  `unavailable` marker instead of items. A throw → the same marker, logged at
  warn.

It posts `{ type: "mentionResults", seq, items, indexState }` where each item is
`{ key, kind: "file"|"index", label, description }` and
`indexState: "ok"|"unavailable"|"skipped"`. `description` is always a string
(`""` for a file). `key` is `"m<seq>:<n>"`. The host keeps **only the latest**
result set in memory and guards it **latest-wins on its side too**: it records
the highest `seq` received, and a lookup that finishes for an older `seq` neither
replaces the stored set nor posts. The set is cleared on panel dispose and on
New Conversation / resume. The webview additionally drops a response older than
the one it last rendered.

Labels are display text only: a file's repo-relative path (absolute paths
outside the workspace are reduced by `redactPath`, as chips already are), an
index item's name; description is `service · itemType` (the picker's
`describeIndexItem`).

**Dropdown (webview).** Rendered under the composer's textarea (above it if
there's no room), max 8 file rows + a `from index` separator + up to 5 index
rows, each with an inline Unicode glyph (the webview doesn't load the codicon
font; `render.ts` already uses inline glyphs). Keyboard: ↑/↓ move, Enter or Tab
accept the highlighted row; when only inert rows are showing (or nothing is
highlighted), Enter and Tab do what they normally do in the textarea. Esc closes
the dropdown and dismisses it **for that `@` token** — it re-opens only on a new
`@`. Cmd/Ctrl+Enter still sends the question (the dropdown closes first, nothing
is accepted). While a newer query is in flight the previous rows stay. Mouse
click accepts; rows handle `mousedown` with `preventDefault()` so the textarea
never blurs (a blur would otherwise close the dropdown before the click
lands). The dropdown also closes on textarea blur. ARIA: the textarea gets
`aria-autocomplete="list"`, `aria-expanded`, `aria-controls` and
`aria-activedescendant`; the list is `role="listbox"`, rows `role="option"`.
Empty result → a single inert "No matches" row; `indexState: "unavailable"` → an
inert "Index unavailable" row in the index section. The dropdown and the
suggestion chip are rendered by new pure functions in `render.ts`, which escape
every label with `escapeHtml` **and** pass the result through
`DOMPurify.sanitize` — exactly as `renderChips` does, since CodeQL flags an
`innerHTML` sink carrying repository-controlled paths otherwise.

**Accept.** The webview removes `@query` (from `start` to caret) from the
textarea, puts the caret there, and posts `{ type: "mentionPick", key }`. The
host resolves the key against its latest result set:

- file → the picker's file path: skip `cacheFile` if `isSecretPath`, else
  `await cacheFile(path)`; then `ctl.attach({ kind: "file", path })`.
- index → `attachIndexItem(ctl, item, snippet)` (secret-name refusal + snippet
  fill, unchanged).
- unknown/stale key → nothing, logged at debug.

The picker's file and index branches are extracted into two shared functions
(`attachFilePath`, the existing `attachIndexItem`) that the picker, mentions,
the suggested chip, search and drop all call. `attachFilePath(abs)`:

1. Requires a folder 0; else returns `"no-folder"`.
2. Realpaths both folder 0 and the file. The *real* relative path must stay
   inside the real root, else not attached (`outside` / `unresolved`); the root
   itself or a directory is `folder`.
3. If the real target is secret-shaped but the name the user picked is not (a
   link with an innocent name to a secret), it is not attached and a warning
   says so. (`resolveContained` can't make that distinction — it reports
   `secret` for a plain `.env` too — so `attachFilePath` does its own two
   realpaths, the same principle.)
4. The repo-relative path is the real one (forward slashes), so case and
   symlinks are already resolved and Windows drive-letter case can't make a
   real file look outside. Already attached as a `file` with that path → no-op.
5. `isSecretPath(rel)` → attach **without** `cacheFile` (refused chip, never
   read), else `await cacheFile(rel)`; then `ctl.attach({kind:"file", path: rel})`.

The existing picker gains steps 2–4 too, which is strictly safer than today.
Dedup for index items (same `itemId`) lives in `attachIndexItem`.

### 2. Suggested chip — the active file

The host tracks the **last text editor whose document is a `file:` URI inside
folder 0**: seeded from `window.activeTextEditor` at activation (the change
event doesn't fire for an editor already open), then updated on
`onDidChangeActiveTextEditor`, ignoring `undefined` (what VS Code reports while
the chat webview itself has focus). It is cleared when
`onDidCloseTextDocument` fires for that document, so a closed file isn't
suggested. It posts `{ type: "suggestion", gen, chip?: { label } }` (`gen`
monotonic) whenever that changes, when the attachment set changes, and on
`ready`. The chip is omitted when there is no such editor or that path is
already attached as a `file`. The attachment set's changes reach the host
through a new optional `onAttachmentsChanged()` callback in
`ChatControllerDeps`, fired from `attach`, `detach`, New Conversation and
`resume`.

The webview renders it in its **own mount**, `#suggest-mount`, placed before
`#attach-mount` in `CHAT_ROOT` (`#attach-mount` is wholly replaced on every
`attachments` message), styled as a dashed / dimmed chip with a `+`
(`+ src/foo.ts`, title "Attach this file"). Clicking posts
`{ type: "acceptSuggestion", gen }` — no path travels back. The host attaches
its tracked file only if `gen` is still current; a stale `gen` (the editor
changed as the user clicked) attaches nothing and re-posts the current
suggestion, so what is attached is always what was shown. The
suggestion carries the same secret rule: a secret-shaped active file is still
suggested, attaches as a refused chip, never read.

### 3. Attach to Ask on a Search result

`runSearch` (`src/extension.ts`) gives every result row an item button
(`QuickPickItem.buttons` with `iconPath: new vscode.ThemeIcon("add")` —
`QuickInputButton.iconPath` takes a `ThemeIcon`, not a `$(…)` string — and
tooltip "Attach to Ask"). `search.ts` stays pure: `SearchPick` carries a
`canAttach` flag and the extension adds the button object. `onDidTriggerItemButton`
attaches the row via `attachIndexItem` and keeps the picker open, so several
results can be attached. The feedback is the chip appearing in the panel, which
is revealed **without taking focus** so the picker isn't hidden (its
`onDidHide` disposes it). Today neither seam can: `ChatPanelFactory.createOrReveal`
and `ChatPanel.reveal` take no options and `createWebviewPanel` is called with a
bare `ViewColumn.Beside`. Both gain an optional `{ preserveFocus: boolean }`,
passed through as `createWebviewPanel(…, { viewColumn: Beside, preserveFocus })`
and `panel.reveal(undefined, preserveFocus)`; `attachIndexItem` gains the same
option and the search button passes `true`. Whether a first-time panel creation
beside a live Quick Pick still hides it is a real-editor check; if it does, the
fallback is to hide the pick after the first attach (documented), not to set
`ignoreFocusOut`. Accepting a row (Enter) still opens its source, unchanged.

`RankedResult` / `parseRankedItem` (`src/search.ts`) gain the fields needed to
build an `IndexItem`: `id` from `indexPrimaryKey`, and the raw (un-normalized)
`semanticSnippet` for the attachment body. `RankedResult.itemType` is a plain
`string`, `IndexItem.itemType` is `NimbusItem["itemType"]`: the conversion goes
through the same narrowing the Index view's parser uses (`src/sidebar/index.ts`),
not a cast. A row lacking `indexPrimaryKey` gets
no button. Status rows get no button. The same applies to *Find related*
(it reuses `runSearch`).

### 4. Drop from the Explorer

The composer (`#footer`) handles `dragover` (preventDefault when the drag
carries `text/uri-list` or `application/vnd.code.uri-list`) and `drop`, both with
`preventDefault()` on the whole footer **including the textarea** (else the
browser pastes the URI text into it). Hover state uses a drag-depth counter
(`dragenter` +1 / `dragleave` −1), since `dragleave` fires on every child
element. On drop, the webview reads the URI list (pure parser
`parseDroppedUris` in `src/chat/drop.ts`: split lines, drop `#` comments and
blanks, keep only `file:` URIs), keeps the first 20, and posts
`{ type: "dropFiles", uris: string[] }`.

**This is the one place the webview sends something path-like.** The host
treats it as untrusted input, in this order, touching the disk only at the last
step: an array of more than 20 entries is truncated to 20 (logged); each entry
is parsed with `vscode.Uri.parse(s, true)` (strict); it must have scheme `file`
and an **empty authority** (a `file://host/share` UNC URI is rejected before any
filesystem call, so a drop can't make Windows reach out over SMB); it must lie
lexically inside folder 0; then `attachFilePath` does the realpath containment
and secret checks; a target that `stat`s as a directory is skipped. Secret paths
are never read (the shared rule).
Ignored entries are counted and, if any, one information message says how many
were skipped and why (folder / outside workspace / not a file).

While a drag hovers, the composer shows an outline and the hint "Drop to attach".
A permanent hint "Hold Shift to drop files here" sits in the attach row's
tooltip / empty-chip-row placeholder **only if** the spike confirms Shift is
required.

**Decided in the real-editor round, not up front.** Web sources (2026-12-13)
don't settle whether an Explorer drag reaches a webview *panel* with or without
Shift — community reports say a webview receives it once it handles `dragover`
with `preventDefault()`, and that `text/uri-list` carries `\r\n`-separated URIs.
The owner chose to run every manual check in one round after Part 1 is built,
so the drop code is built now (it is small and isolated) and the F5 round
decides:

- Reaches the panel without Shift → hint "Drop files here".
- Only with Shift → hint "Hold Shift to drop files here".
- Never → the drop handlers and `dropFiles` message are removed in a follow-up,
  the finding is recorded in `docs/architecture.md`, and a ROADMAP note is left
  under *Faster attaching*. The other three pieces ship regardless.

Until then the hover hint reads "Drop to attach" and no permanent hint is shown.

## Protocol summary (`src/chat/chat-protocol.ts`)

WebviewToExtension adds:
`mentionQuery {seq:number, query:string}`, `mentionPick {key:string}`,
`acceptSuggestion {gen:number}`, `dropFiles {uris:string[]}`.

ExtensionToWebview adds:
`mentionResults {seq, items: Array<{key, kind, label, description}>, indexState}`,
`suggestion {gen:number, chip?: {label:string}}`.

Host validation: `seq` finite integer ≥ 0; `query` string ≤ 200 chars (else
ignored); `key` matches `/^m\d+:\d+$/`; `uris` an array of ≤ 20 strings each
≤ 2,048 chars.

## Testing

- Shared attach: symlink out of folder 0 refused, symlink to a secret refused,
  duplicate file / index item is a no-op, picker now dedups too, no folder open
  attaches nothing.
- Pure: `mention.ts` (trigger table incl. emails, mid-word, multi-line, caret
  not at end; ranking incl. empty query + active file first, case, ties),
  `drop.ts` (uri-list parsing, comments, non-file schemes, CRLF).
- Host: mention query → results (files + index, disconnected, throw, < 2 chars
  skips index, latest-seq only), pick resolves only keys from the latest set,
  secret file never `cacheFile`d, index pick goes through the secret-name
  refusal; suggestion tracks file editors and ignores `undefined`/non-file,
  hidden when already attached; search item button attaches and keeps the pick
  open, absent on status rows and rows with no id; drop validation (non-file
  scheme, outside workspace, folder, > 20, secret).
- Webview: render functions for the dropdown and suggestion chip are pure
  (`render.ts`) and unit-tested for escaping (labels are HTML-escaped, as chips
  already are).
- A test that every attach entry point reaches the shared `attachFilePath` /
  `attachIndexItem` (no second path).
- UI suite: if time allows, one ExTester spec typing `@` in the Ask panel;
  otherwise listed in `docs/development.md` *Real-editor checks still open*.

## Docs

CLAUDE.md's Ask paragraph, `docs/architecture.md` (the mention key pattern, the
drop trust boundary, the spike's finding), README feature list, ROADMAP (remove
the item, keep the staleness question as its own line), `docs/development.md`
*Real-editor checks still open* (what the F5 pass must check), CHANGELOG via
Release Please only. This spec and its plan are deleted after the F5 pass, per
CLAUDE.md, not in the feature PR.

## Left to the builder

- Exact debounce values, dropdown max height, glyphs and CSS.
- Whether the file-list cache refresh uses a watcher or just a TTL.
- Whether `reveal` can preserve focus through the existing `ChatPanel` seam or
  needs a small addition to it.
