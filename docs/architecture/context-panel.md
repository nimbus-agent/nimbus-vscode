# The `src/context/` cadence

Part of [Architecture](../architecture.md).

The ambient context panel talks to the Gateway with no user action, so what it
collects, and when, is the design. The decisions below are what keeps an
always-on panel cheap and correct, and the alternatives that were weighed and
dropped:

- **Visibility is the master switch.** While the view is hidden nothing is
  collected; becoming visible collects once. Window focus is deliberately not a
  second pause condition: collection is driven by events, and an unfocused
  window fires no editor, selection or diagnostic events, so there is nothing to
  suppress.
- **Debounce per event source** (`debounce.ts`): selection 300 ms, active
  editor 150 ms (tab cycling), diagnostics 500 ms (a language server re-lints in
  bursts); git changes ride the editor tier, because the git extension fires on
  every working-tree update while the user types.
- **Cache keys follow what each RPC depends on.** Blame keys on `path:line`, so
  moving within a line, or scrolling (which fires no cursor event), costs
  nothing; Related keys on the path plus the selection, already clamped to the
  300-character index-query limit (`NORMALIZED_QUERY_MAX_CHARS`) rather than the
  50,000-character model-context one, since it is an index query. Local signals
  are never cached. The LRU holds 50 entries per signal — a starting figure,
  never measured.
- **Invalidation is by event, never by timer.** Save drops that path's entries;
  a git change drops everything, because a commit or a branch switch changes
  blame for lines already visited; any connection change clears everything and
  re-collects while visible, so losing the Gateway replaces stale answers
  instead of leaving them looking current. Deliberately **not** a trigger:
  `onDidChangeTextDocument`. Document `version` is in no cache key either —
  blame answers about committed content, so a per-keystroke refetch would cost
  an RPC at every cursor rest and return the same answer. A dirty file gets a
  banner saying its history may not line up instead, and blame is not
  suppressed for it, exactly as the hover behaves.
- **Gateway-backed sections post one by one** as they resolve (the local ones
  ride the first render), fenced by a generation counter so a slow reply about a
  line the cursor has left is dropped; a collector that throws renders an error
  row in its own section and nowhere else.
- **Related excludes the open file by an exact match** of the item's
  `rawMeta.file` against the file's repo-relative path (and its
  workspace-relative one), then de-duplicates. A suffix match was tried and
  rejected: it also drops a different file sharing a directory-aligned tail
  (`packages/service-b/src/index.ts` against an open `src/index.ts`). Other checkouts are
  dropped earlier, by the rule below.
- **Rows name a host-held action by key.** A `SignalRow` may carry an
  `action` (`src/context/row-actions.ts`): `url`, `file` (a repository root, a
  repo-relative path and a zero-based line), `connector` (a service id) or
  `command` (an id and arguments). The action never crosses into the webview:
  at the post boundary in `real-context-view.ts` each row is reduced to an
  `actionKey` of `<sectionId>:<rowIndex>`, rendered as a
  `<button class="row-action" data-key>`, and a click posts
  `{ type: "act", generation, key }`. The host keeps an action table per
  generation — a `render` replaces it, a `section` fills only that section's
  slots and only for the generation on screen, and pausing, hiding, disposing
  or turning the panel off clears it — so the webview can name only a slot
  the host itself filled, for what is painted now; an `act` while the view is
  hidden or off runs nothing. Keys are positional and deterministic, so the
  webview's identical-repaint skip still keeps focus. The `run` allowlist now
  covers brief offers only. This replaced rows carrying a command id plus
  arguments rebuilt by per-command rules: links and file paths would each have
  needed a validator in the webview's reach, where a key needs only a regex.
  At the click every action is re-checked, not trusted from the build: a URL
  passes `safeExternalUrl` again and is opened as the string checked (not
  `Uri.parse`, which mangles `&` and `+`); a file passes `safeRepoPath` and
  `resolveContained` again — a secret or a path that has left the repository
  warns and opens nothing — and opens the resolved target with its line
  clamped to the document, since the index's line can be stale. The targets: a
  problem row runs `nimbus.context.goToProblem` (focus the editor first, then
  the lightbulb — the click left focus in the webview); the uncommitted row
  runs `nimbus.context.reviewChanges` on the repository holding the active
  file; the branch and PR rows focus *Your branch*; History's PR and ticket
  rows open their links (http(s) only, else the row is plain); a Sources row
  reveals and selects **its** connector in the Connectors view, which is
  therefore created with `createTreeView` and given `getParent` (every
  `createDataView` now records the row each child loaded under) and stable
  `connector:<serviceId>` ids, focusing the view alone when the connector is
  not shown there. *Safe to deploy?* on a detached HEAD, or with a branch name
  the ref rule refuses, carries no argument, and prompts empty.
- **Related lists only code in this repository.** An item with a file is kept
  only when its `rawMeta.repoRoot` realpaths to the active repository's root
  (an item naming no `repoRoot` is listed without an action — joining its path
  onto this repository would open whichever file here shares it); its path
  passes `safeRepoPath`; it resolves inside the root; and no directory between
  the root and the **resolved** target holds a `.git` — which drops the copies
  `.claude/worktrees/<name>/` checkouts leave in the index under this
  repository's root, a symlink into one included. A secret file is listed with
  no action and never falls back to its link; a file no longer on disk (a stale
  copy from a removed worktree, say) is dropped, since a row that does nothing
  on a click is noise — the F5 pass of 2026-12-15 found 40 of 50 related rows
  were such copies; an item with no file opens `canonicalUrl ?? url`.
  `excerptStartLine` is read as one-based, and it is where the index's excerpt
  **starts**, not the symbol: on a real 12.7.4 index (measured 2026-12-14), 370
  of 515 symbols in this repository sit exactly 6 lines below it, and those
  near a file's top fewer. So a code row carries its symbol's name too, and the
  click lands on the first whole-word occurrence of it within 12 lines below
  that start (`symbolLine`). A file edited since indexing can move it further:
  then the declaration of that name nearest the start, anywhere in the file
  (`function`, `class`, `const`, `type`, … followed by it — never a mere call
  or import), and failing that the start itself. When every hit was dropped,
  the empty text says the related items are in another checkout or repository,
  or no longer on disk, rather than that nothing is related — in a window
  opened on a worktree, whose items the index files under the main repository,
  that is the common case. The cache key carries the repository root, since two
  roots in a multi-root window can share a relative path. This reverses an
  older rule that showed one row per checkout: a row in another checkout would
  open a file this window is not editing.
- **The uncommitted row counts what Review Changes skips.** The count includes
  untracked files (they are not committed), but *Review Changes* reviews the
  git diff, where a brand-new file does not appear. With only untracked files
  the command says so — *1 untracked file isn't in the diff. Stage it to make it
  eligible for review* (a staged secret or binary file is still skipped, and
  says so) — rather than the "no local changes" it said before the row made that
  case one click away.
- **The Your-branch row reads, never fetches.** `PR #142 · 5 comments left ·
  CI ✗` is built by `src/branch/context-row.ts` from the watcher's state and the
  handled marks through `leftCount`, the view's own count, and rides the
  uncached git signal, so it costs no round trip. It is shown only when the
  watcher's `repoRoot` and `branch` match the ones the Git section is showing:
  the watcher's tick is async, and right after a checkout it still holds the
  old branch's answer. A watcher change or a handled mark calls
  `branchChanged()`, a recollect debounced at the editor tier that invalidates
  nothing. The panel receives a pre-digested `BranchRowInput`, not
  `BranchState`, so `src/context/` does not depend on the watcher's internals.
- **Rows that act: the real-editor pass** (2026-12-09, v0.29.0, Gateway 12.3.0)
  drove every row by mouse and keyboard: a problem row put the cursor on the
  diagnostic's column and opened Quick Fix with the Nimbus entries first; the
  branch, PR and Sources rows focused their views; the uncommitted row and *Safe
  to deploy?* (pre-filled with the branch) reached the gate's modal; the PR row
  read `PR #150 · 8 comments left · CI ✓` beside the view's *8 of 8 left*, and
  marking a thread handled or unhandled moved it to 7 and back with no editor
  change — the one trigger no unit test covers. It found the untracked-only
  message above. Not driven: a multi-root window. The second round of rows
  (History, Related, Sources) was driven on 2026-12-14 against Gateway 12.7.4:
  a Related code row opened its file at the symbol, once `symbolLine` above
  fixed it landing on the excerpt's start, and a Sources row revealed its own
  connector.
- **Height is VS Code's decision, not the manifest's.** `initialSize` and
  `visibility: "collapsed"` were added and measured inert on clean
  `--user-data-dir` profiles, then reverted: a webview view placed first in its
  container already opens at full height, and no manifest default can rewrite a
  layout a profile has already stored.
