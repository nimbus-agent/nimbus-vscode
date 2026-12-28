# Search, references and the Index view

Part of [Architecture](../architecture.md).

## Open Referenced Item

`nimbus.openReference` turns a link or pull-request reference in a comment, a
commit message or a TODO into the item the local index already holds, instead
of a trip to the browser. `src/references.ts` detects; `src/reference-commands.ts`
resolves and opens. The decisions:

- **An explicit command, not a link provider or hover.** A
  `DocumentLinkProvider` or hover is always on and would decorate every `#1` in
  every file; a command is predictable. A lens or hover can follow if the
  command gets used.
- **What counts as a reference.** An http(s) URL first, so a `#12` inside a URL
  belongs to the URL (trailing `.,;:` trimmed, and a `)` only when unbalanced).
  Then, by forge: `#n`, `GH-n` and `owner/repo#n` on GitHub; `!n` and
  `group/sub/repo!n` on GitLab, where `#n` is an issue this lookup cannot
  resolve. `#`, `!` and `GH-` need a non-word character or the line start before
  them, `#` must not follow `/` or `.`, the number is positive, below 10⁹ and
  has no leading zero (ruling out `#000000`), and a hex-colour-shaped number is
  refused in CSS, SCSS, Less, HTML and SVG. `!n` counts only on a comment line or
  in a commit message, Markdown or plain text, since in code it is negation. A
  single-line selection is parsed whole; a multi-line one is no reference.
- **The forge is the file's remote.** `service` and `repo` come from the active
  file's repository remote, parsed as *Your branch* parses it
  (`src/branch/remote.ts`, `nimbus.branch.forgeHosts` included), through the git
  API awaited at the call rather than *Your branch*'s cached handle. A numeric
  reference with no GitHub or GitLab remote says so. Right after startup that
  can read as *no remote* until the git extension finishes scanning.
- **Opening is `safeExternalUrl` + `openExternal`, never `openSource`.** An
  indexed item's URL is third-party data, and `openSource` accepts any scheme
  and opens local files. Anything not http(s) is refused with a warning.
- **Ambiguous** results are a Quick Pick; a truncated one says *more matches than
  shown*, and a truncated one with no candidates at all says *too many matches*.
- **Fetch It Now.** An unindexed URL the Gateway reports as fetchable offers
  `itemsFetch` under a *Fetching…* progress notification; the message says the
  Gateway asks the service for that one item and records it in the egress
  ledger. After `indexed` the URL is resolved again and opened; every other
  status gets one plain sentence, and an error — a forbidden-client refusal
  included — reads *couldn't fetch that item* with the Gateway's own message.
  Otherwise *Open in Browser* — for a number, the forge
  page built by `forgeItemUrl` in `src/scm/pr-url.ts` from the compare link's
  host and path rules (GitHub and GitLab only).
- **A found PR with no link opens the forge page.** Gateway 12.7.4 indexes
  placeholder PRs — title `PR #172`, `url` null — and *no link to open* was
  the answer for a PR in the user's own repository (found in the F5 round of
  2026-12-14). A number resolves only in a repository the remote or the
  reference itself names, so its `forgeItemUrl` page is opened instead, through
  the same `safeExternalUrl` check. A URL lookup that finds a linkless item
  still says so: there is no repository to build a page from.
- **Ungated.** Nothing reaches a model. `itemsFetch` leaves the machine, but
  only on the user's click and ledgered by the Gateway — the standing of *Sync
  Branch Now*.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) opened indexed
  references, ran *Fetch It Now* to an opened item, and opened a cross-repository
  reference's forge page through *Open in Browser*. It found the linkless-PR
  case above.

## Search: preview, filters and history

The decisions, in the order a query meets them (the design is
`git show 67f132c:docs/superpowers/specs/2026-12-13-search-preview-filters-design.md`). Two
read-only RPCs are called, `searchRanked` and, for the Service… facet,
`connectorListStatus`; nothing reaches a model.

- **Tokens, not widgets.** `service:`, `type:` (aliases `s:` and `t:`), `since:`
  and `until:` are read out of the box by `search-query.ts`: a value is a bare
  word or a double-quoted phrase, a key is matched case-insensitively against an
  own-property table (so `constructor:` is just a word). `since:` takes a
  duration (`7d`, `2w`, `3m`, `12h`) or a local `YYYY-MM-DD`; `until:` a date,
  through end of day, local time. A malformed token is dropped and reported in a
  warning row rather than sent; `until:` before `since:` drops both. An empty
  value (`service:`) is ignored. Tokens keep Search one text box that history
  can store as a plain string and the Filter button can edit with `withToken`.
- **Plain mode.** Only `nimbus.search` is in `search` mode. Search Selection,
  Find related and the diagnostic *Find prior occurrences* run in `plain` mode,
  where the box is words whatever it holds: a selection containing `since:7d`
  must not turn into a filter. Plain mode has no Filter or Save button and
  records no history, but does preview.
- **A query holding only a malformed token** (`since:soon`) shows the warning
  row and runs no search: with the token dropped there is nothing to search by,
  and an unfiltered query would be a different question. Deliberate.
- **Filter button.** Hides the picker, asks for service, type and time through
  further Quick Picks (offering the services and types the session's results
  have shown, carried across the round trip), writes the answer back into the
  box via `withToken`, and re-opens. The hide is flagged so it does not close
  the preview — unless the Gateway has gone by the time it re-opens, when the
  re-open is refused and the preview is closed with it. Service… waits at most
  3 s for `connectorListStatus` (no quick input is on screen meanwhile), then
  offers only the services seen.
- **History.** `search-history.ts` over `globalState` (`nimbus.search.recent`,
  max 20; `nimbus.search.saved`, max 50), case-insensitive de-duplication,
  re-read from the memento on every call so another window's write is seen. A
  query is recorded only on use of a result (accept, or *Attach to Ask*), in
  search mode, at 2 or more trimmed characters. The empty box lists Saved then
  Recent; accepting a row runs it in place, unless the box already holds typed
  text, when Enter runs that instead (a still-selected history row is stale).
  Saving past 50 says
  `Nimbus: 50 saved searches is the limit — remove one first.`; `Nimbus: Clear
  Search History` clears recent only (saved is the user's deliberate keep), after
  a modal confirmation whose count is the Recent rows the picker lists (recent
  searches not also saved).
- **Preview is one URI, in the active group.** A single
  `nimbus-search-preview:/Search preview.txt` document (scheme via
  `uniqueScheme`), opened as a preview tab with `preserveFocus` so the Quick Pick
  keeps the keyboard, and repainted by firing `onDidChange` for each highlight,
  so browsing hits never accumulates tabs. Debounced 150 ms after the highlight.
  `.txt` plain text: the content is index data and is never rendered as Markdown
  or HTML, and `renderSearchPreview` strips control characters and shows a URL
  only if `safeExternalUrl` accepts it. The preview toggle is `globalState`
  `nimbus.search.preview`. Rejected: a tab per item (it litters tabs when
  preview editors are off, and a key holding `?` or `#` truncates in
  `Uri.parse`), a second webview kept in step with the Quick Pick for plain
  text, and opening beside, which re-lays out the window on every search.
- **Closing.** The tab closes whenever the picker hides — Esc, focus loss, or
  an accepted hit — except for the Filter round trip. Leaving it for VS Code's
  preview-tab rule to replace was rejected: a hit with an https URL or no source
  opens no editor, so nothing would replace it. `close` touches only an unpinned
  tab that is still a preview, or any unpinned tab of its URI when
  `workbench.editor.enablePreview` is `false` (VS Code then ignores
  `preview: true`, so the tab is never a preview): a tab the user pinned or
  promoted is still repainted by the next highlight (same URI) but never closed
  by the picker. The opener waits for an in-flight
  open before closing, so closing the search right after highlighting still
  closes the tab.
- **`pickKind`.** The picker's rows are a union discriminated by `pickKind`
  (`result`, `history`, `separator`, status). The name is deliberate:
  `QuickPickItem.kind` is numeric (separators), so the discriminator could not
  be `kind`. The Attach Context picker's discriminator was renamed to `pickKind`
  in the same change for the same reason.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove the filter tokens
  and button, the preview following the highlight with the picker still open,
  a saved search and *Attach to Ask*.

## Index view: filters and paging

`src/sidebar/index-view.ts` (state) and `src/sidebar/index.ts` (rows and the
query mapping), both pure; the `queryItems` call is `createIndexPageLoader` in
`src/activation/index-page-loader.ts`. One RPC, `queryItems`, plus the connector list the Filter
picker already reads; nothing reaches a model, so the view sits outside the
egress gate.

- **The filter is a token string in Search's grammar** (`service:github type:pr
  since:7d`), not a set of fields. That lets *Filter Index…* reuse Search's
  facet picker (`chooseFilter`, with `{ noun: "index" }` changing only its
  wording) and lets both surfaces describe a filter identically
  (`describeFilters`). Free text and malformed tokens in it are ignored; the
  view is "filtered" exactly when `describeFilters` is non-empty, and
  `toIndexQuery` maps `service`/`itemType` to one-element `services`/`types`
  arrays, absent keys absent. A filter that describes the same as the current
  one is a no-op — so Esc anywhere in the picker keeps the loaded pages. It
  lives for the window; a filter forgotten on reload is less surprising than a
  view that silently stays narrowed, and a first row always says it is on.
- **Generations.** Every reset — first render, *Refresh*, a changed filter, any
  connection-state change — starts a generation: pages, cursor and any
  in-flight *Load more* are dropped, and the filter is parsed **once** into a
  frozen query, so `since:7d` sends the same `sinceMs` on page five as on page
  one. A page resolving for an old generation is discarded, a *Load more*
  coalesces only within its own generation, and an old one finishing never
  clears a newer one's guard.
- **Connection reset.** `createDataView` takes an optional `onConnectionChange`
  hook, run **before** it fires its refresh, so the view resets (and reports
  `hasMore: false`) before re-rendering. A disconnected view never keeps a
  stale cursor or a stale `nimbus.indexHasMore`, and a reconnect — possibly to
  an older Gateway — starts from page one. A reconnect can briefly show the
  *Failed to load index* row while the new client comes up.
- **Stop rules.** "Has more" is `hasMore === true` *and* a `nextCursor`.
  Paging also stops when a page adds no new item or hands back the cursor it
  was sent, so a misbehaving Gateway cannot leave *Load more* forever. Items
  are de-duplicated by id, first-seen copy kept (it is already on screen);
  keyset paging can skip an item re-modified between pages, and the view
  promises no snapshot — *Refresh* re-reads.
- **The older-Gateway note** (`Showing the first 100 items`) is decided on
  page one only, by the **raw** row count the Gateway returned — not the count
  after parsing and de-duplication, which a few malformed rows would push under
  the limit — and only when `hasMore` is absent, which is how a pre-12.3.0
  Gateway answers (it ignores `cursor` too). (Defensive: the pinned client
  rejects a malformed page outright, so today `rawCount` equals the parsed
  count.)
- **Context keys.** `nimbus.indexFiltered` and `nimbus.indexHasMore` start
  `false` at activation and follow the view's `onState`, changed only when the
  value changes. They gate the *Clear Index Filter* title button and the
  palette entries for Clear and *Load More Index Items*. Service-group and leaf
  rows carry stable ids (`index:svc:<service>`, `index:item:<id>`), so a *Load
  more* keeps expansion and focus.
- **Rejected:** the filter shown only as `TreeView.description`, which cannot
  be clicked where a first row can; and Next/Previous pages, since a tree is
  for scanning.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove *Load more* and
  *Filter Index…*.
