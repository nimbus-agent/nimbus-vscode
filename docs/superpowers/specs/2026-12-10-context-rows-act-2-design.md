# More context-panel rows that act — design

Status: approved by the owner 2026-12-10. Roadmap: `docs/ROADMAP.md` Phase 1,
*More context-panel rows that act*. Follows #159 (Problems, Git, Sources rows
act; see `docs/architecture.md`).

## Intent

The ambient context panel (`src/context/`) shows what is known about the line
and file you are in. Since #159 its Problems, Git and Sources rows act on click.
The History and Related rows are still plain text, and the Sources row only
focuses the Connectors view. A row that names a PR, a ticket or a related piece
of code should take you to it, so the panel is a place you go *from*, not only
a place you read.

## Goals

- **History**: the PR row and the ticket row open their link.
- **Related**: a code item (a `rawMeta.file` inside the open repository) opens
  in the editor at its line; any other item with a URL opens the URL; an item
  with neither stays plain text.
- **Sources**: a row reveals *its* connector's row in the Connectors view.
- Related rows whose file lies outside the open repository (another worktree's
  copy, e.g. `.claude/worktrees/…`) are no longer listed.

## Non-goals

- No new Gateway calls: every row acts on data the collectors already fetched.
  None of it reaches a model, so the pre-flight gate is untouched and
  `src/context/` still reaches neither `agentInvoke` nor `askStream`.
- No author or commit-subject action on History (no target worth opening yet).
- No context menu on rows (attach to Ask, find related) — a later item.

## Anti-goals

- **The webview choosing what opens.** The webview is untrusted input. It must
  never hand the host a URL or a path to open.
- **Opening outside the repository or a secret file** from a Related row.
- **Opening a non-http(s) URL** (`command:`, `file:`, `javascript:` …).

## Constraints

- `vscode` stays in `real-context-view.ts` and `extension.ts`; decisions live
  in pure modules with tests (the `go-to-problem.ts` pattern).
- Rows render as text nodes; no anchors in the webview.
- `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, Biome, no `any`.
- No new commands: row actions are dispatched in the view's own code.

## Approaches

1. **Opaque row actions (chosen).** When the host renders, each acting row
   gets an action decided by the host (`openUrl`, `openFile`, `revealConnector`,
   or an existing command) stored host-side under a key; the webview posts
   only `{ type: "act", key }`. The host looks the key up in the table for the
   current generation and runs it; an unknown or stale key is rejected. The
   webview can only trigger what the host already decided.
2. **Arguments validated host-side.** The row carries `{ url }` or
   `{ path, line }` as command arguments, re-validated on the way back (http(s)
   only; containment and secret check). Matches `goToProblem`, but a misbehaving
   webview could open any https URL it likes. Rejected for URLs and paths.
3. **Reuse `nimbus.openIndexItem`.** Opens only `item.url`; the live index's
   code symbols and dependencies carry no `url` (they carry `rawMeta.file`,
   `repoRoot`, `excerptStartLine`), so most Related rows would do nothing.
   Rejected.

## Design

Revised after an Antigravity review (2026-12-10); its findings are marked
**(review)**.

### Row actions (`src/context/`)

- A pure `row-actions.ts`: the action union
  (`{ kind: "url"; url }`, `{ kind: "file"; root; relPath; line }`,
  `{ kind: "connector"; serviceId }`, `{ kind: "command"; id; args }`).
- **Actions live on the host only (review).** A collected `SignalRow` carries
  `action?: RowAction`; the controller caches sections with their actions as
  today. At the post boundary the host strips `action` into a wire row that
  carries only `actionKey?: string`. No URL, path or root ever reaches the
  webview, and a test serialises every outbound message to prove it.
- **Deterministic keys (review).** The key is the row's slot,
  `${section.id}:${rowIndex}`, so identical sections render byte-identical
  HTML and `webview/main.ts`'s `paint()` dedupe keeps focus and does not
  re-announce rows. The webview posts `{ type: "act", generation, key }`.
- **The table's lifecycle (review).** The host keeps one table for the current
  generation: a `render` replaces it; a `section` post replaces only that
  section's slots, and only for the current generation; `paused` and view
  disposal clear it. An `act` whose generation is not current, whose key is
  not in the table, or that is not shaped `{ generation: number, key: string }`
  is rejected and logged.
- **One validation story (review).** The existing row commands (`goToProblem`,
  `reviewChanges`, the two view focuses) move onto `act` in this change, as
  `command` actions. `{ type: "run" }` stays for brief offers only, so
  `ROW_COMMAND_IDS` leaves the run allowlist; `test/unit/context-row-commands.test.ts`
  is updated to match.
- **No new VS Code commands (review).** `url`, `file` and `connector` actions
  are dispatched directly in `real-context-view.ts` (through injected deps),
  never registered as commands, so no other extension or `command:` link can
  reach them. `nimbus.context.goToProblem` and `nimbus.context.reviewChanges`
  stay registered as they are.

### Opening

- **URL:** `safeExternalUrl` (http/https only) when the action is built and
  again at the click; `openExternal` resolving `false` gives a warning, as
  `createSourceOpener` does.
- **File:** resolved with `resolveContained(realpath, root, join(root, relPath))`
  both when the row is built and **again at the click (review)**, opening the
  `target` it returns, never the joined path. `relPath` must first pass
  `safeRepoPath` (no absolute path, no `..`) **(review)**. Anything but `ok` —
  `outside`, `secret`, `unresolved` — at the click gives a warning and opens
  nothing.
- **Line (review):** `rawMeta.excerptStartLine` is taken as **1-based**, like
  every other Gateway line here (`whyParams`, review comments): a safe integer
  ≥ 1 becomes the 0-based line `n - 1`; anything else opens at the top. The
  index on this machine was too stale to confirm the base on 2026-12-10, so
  the real-editor pass checks it against a freshly indexed symbol.

### History

`blameSection` already has `fields.pr.url` and `fields.ticket.url`; a row whose
URL passes `safeExternalUrl` gets a `url` action.

### Related

Needs the snapshot's repository root; with none (`snapshot.git` undefined),
items carrying `rawMeta.file` are listed without an action **(review)**.

For an item with `rawMeta.file`:

- **Dropped** when its `rawMeta.repoRoot` is not the same directory as the
  snapshot's repository root (compared after `realpath`, case-insensitively
  where the platform is) — an item from another root in a multi-root window
  must not be mapped onto this one by joining paths.
- **Dropped** when the file lies in a nested git checkout — some directory
  between the repository root and the file holds a `.git` — which is how
  `.claude/worktrees/<name>/…` copies arrive (the live index gives them the
  main repository's `repoRoot` and a `file` under `.claude/worktrees/`, so a
  `repoRoot` comparison would not catch them). Also dropped when
  `resolveContained` says `outside`.
- **No action, never a fallback to its URL (review)** when the file is
  `secret` or `unresolved`.
- Otherwise a `file` action.

An item without `rawMeta.file` gets a `url` action from
`canonicalUrl ?? url` **(review)**, if safe; else no action.

The `related` cache key gains the repository root, so two roots in a
multi-root window cannot share an entry **(review)**. `SignalDeps` gains
`realpath` and a `hasGitDir(dir)` probe, both injected.

### Sources

- `TreeDataProviderLike` gains an optional `getParent`, and `applyThemeIcons`
  forwards it **(review)**. `createDataView` records each child's parent as
  it loads children (all three Connectors levels: connector → group → leaf).
- Connector rows get a stable `id` (`connector:<serviceId>`) **(review)**.
- `WindowApi` and the test stub gain `createTreeView`; `nimbus.connectorsView`
  leaves the `registerTreeDataProvider` loop and is created with it, keeping
  the `TreeView` (disposed with the extension).
- The `connector` action focuses the view, then reveals and selects the row
  whose id is `connector:<serviceId>`, from the view's last loaded root rows
  (loading them once if the view has never been opened). A row not in the
  view — hidden as unconfigured, or gone — leaves the view focused only.

### Webview

Clicking an acting row posts `{ type: "act", generation, key }`. Rows keep
keyboard focus and Enter, as in #159.

## Testing

- Pure: action building for each row kind — refusing `javascript:`,
  `command:` and `file:` URLs; a `relPath` that is absolute or has `..`; a
  path escaping by symlink; a secret path (no URL fallback); an invalid or
  `0` `excerptStartLine`.
- Protocol: `act` with an unknown key, a stale generation, a non-string key,
  extra fields — rejected; `run` with a former row command — rejected.
- Lifecycle: a cached section reused in a new generation still acts; a
  `section` post keeps the `render`'s other actions; after `paused` or
  dispose every key is rejected; identical sections render identical HTML;
  no outbound message contains a URL, path or root from an action.
- Click time: a file that passed at render but now resolves outside or to a
  secret is refused; `openExternal` → `false` warns.
- Related: an item under `.claude/worktrees/<name>/` is dropped; the no-repo
  case lists without actions; `canonicalUrl` is preferred.
- Connectors: `applyThemeIcons` forwards `getParent`; parents at all three
  levels; reveal by `serviceId`; the fallback when the row is absent.
- Real-editor pass after merge: every row kind against the live Gateway,
  including the line a Related code row lands on.

## Left to the builder

- Exact names of the new modules, types and deps.
- Whether the table lives in `real-context-view.ts` or a pure helper it owns.
