# Context-panel rows that act, and a Your-branch row — design

**Date:** 2026-12-09 · **Roadmap:** Phase 1, *Context-panel rows that act* and
*The rest of Your branch → A context-panel row* (`docs/ROADMAP.md`).

## Intent

The ambient context panel (`nimbus.contextView`, `src/context/`) shows what is
true about the file you are in: its problems, its git state, the history of the
cursor line, related items and failing sources. Today all of that is read-only
text. Only the brief offers at the bottom ("Ask about this") do anything when
clicked. So the panel tells you something is wrong and leaves you to find the
surface that deals with it yourself.

This work makes the panel the jumping-off point it was meant to be. A row that
names a problem takes you to what handles it. It also adds the one signal the
panel lacks: where your branch stands (its pull request, unhandled review
comments, CI), read from state the extension already holds.

The owner picked the order (these two items first, then a drafted
pull-request description on its own) and handed the how to Claude. Everything
below marked **(Claude's call)** is open to correction.

## Goals

1. A row can carry a command. Clicking it, or pressing Enter/Space on it,
   runs that command. Rows without one stay plain text, as today.
2. These rows act:
   | Section | Row | Click does |
   |---|---|---|
   | Problems | `Line N: message` | moves the cursor to that diagnostic in the active editor and opens the lightbulb (`editor.action.quickFix`), where the Nimbus diagnostic actions sit beside everyone else's |
   | Git | branch name (also `Detached HEAD`, where the view explains itself) | focuses the *Your branch* view (`nimbus.branchView.focus`) |
   | Git | `N uncommitted files` | runs *Review Changes* on **the repository the row counted**, via `nimbus.context.reviewChanges` (below) **(Claude's call)** |
   | Git | the new branch row (goal 3) | focuses the *Your branch* view |
   | Sources | a failing connector | focuses the Connectors view (`nimbus.connectorsView.focus`) |
3. A new row in the Git section, shown only when the branch watcher's state is
   `ready`, **its `repoRoot` and `branch` match the repository and branch the
   Git section is rendering** (otherwise a checkout or an editor switch would
   pair the new branch name with the old branch's PR until the watcher's async
   tick lands), and at least one part below has something to say:
   `PR #142 · 5 comments left · CI ✗`. Parts with nothing to say are left out
   (no PR yet → `CI ✓` alone; no run → no CI part; no reviews read → no comment
   part; a PR with no number → `PR open`, using its state, as the view falls
   back to the title). A row with no parts is not shown. "Left" means the same as the view's `Comments (N of M left)`:
   `leftCount` over the same handled marks, so the two can never disagree.
4. The *Safe to deploy?* offer pre-fills the ref prompt with the current
   branch. The user still sees, edits and confirms it, and the namespace prompt
   is unchanged.

## Non-goals

- Blame rows (PR, ticket) and Related rows stay text. Opening a PR or an index
  item from here is a separate decision (it widens what a click can open) and
  is not on the roadmap item.
- The Sources row focuses the Connectors view. It does not reveal or select
  the failing connector there, which would need a reveal API on that view.
- No new Gateway call. The branch row reads `BranchWatcher.current()` and the
  handled marks; the panel makes exactly the two calls it makes today.
- No codicon font. Icons stay unrendered, as `render.ts` records.
- Not *GitLab and Bitbucket confirmed*, *Handled marks that never miss a
  reply*, the drift note, or the fast deploy check. They are the other
  remaining Your-branch items, each its own piece.

## Anti-goals (would make this a failure even if it works)

- **A click that sends something without a preview.** Every model-bound target
  here (Review Changes, Safe to deploy?, and the diagnostic actions reached
  through the lightbulb) already goes through the pre-flight gate's modal. No
  row may reach a gated surface by any other path, and no row may start a model
  call on its own.
- **Widening the webview trust boundary.** The webview is untrusted. A row's
  command must pass the same allowlist plus per-command argument check that
  offers pass today, and the allowlist must stay derived from data, never
  "whatever the host rendered".
- **The branch row costing a round trip, or showing a count the view does not.**

## Constraints

- `src/context/` stays pure except `real-context-view.ts`. The branch state and
  marks reach the signal through `SignalDeps`, as `connectorHealth` does today.
- `src/context/` must still reach neither `agentInvoke` nor `askStream`
  (`test/unit/egress-choke-point.test.ts`).
- Command Palette rule (CLAUDE.md): a new internal command that only works with
  the row's argument is hidden with `"when": "false"`.
- `exactOptionalPropertyTypes`: `command` is an absent key, never `undefined`.

## Approaches considered

1. **Rows carry `{ command, args }` and the allowlist grows by a fixed table of
   row commands (chosen).** One small `ROW_COMMANDS` table in `protocol.ts`
   (id → argument validator) sits beside the brief-derived set. The renderer
   emits a `<button class="row">` for a row with a command, carrying
   `data-command` and `data-args`, exactly the way offers work. *Trade-off:* a
   second, hand-kept table. It is small, and each entry has a validator, so a
   row added in `signals.ts` without one fails a test (see Testing) rather than
   silently doing nothing.
2. **Rows carry only an action *kind* (`"openProblem"`, `"openBranchView"`)
   and the host maps kind → command.** This keeps command ids out of the webview
   entirely. *Trade-off:* a second dispatch path next to the offers' `run`
   message, with its own validation, for no safety the allowlist does not
   already give. Rejected as more machinery for the same guarantee.
3. **Make whole sections clickable (click "Git" → Your branch) instead of
   rows.** Simplest, but a section has rows that want different targets
   (branch vs uncommitted), and it does not reach "this problem on this line".
   Rejected.

## Design

### Data

- `SignalRow` gains `readonly command?: RowCommand`, where
  `RowCommand = { readonly id: string; readonly args?: readonly unknown[] }`.
- `GitSummary` gains `readonly repoRoot: string | undefined` (the containing
  repository's root, already in hand in `collect()`), used only for the
  branch-row match. It is never rendered.
- `DiagnosticSummary` gains `readonly character: number` (zero-based start
  column), so the problem row can put the cursor on the diagnostic itself.
  `real-context-view.ts`'s `diagnosticsFor` fills it from `d.range.start.character`.
- `SignalDeps` gains `readonly branch: () => BranchRowInput | undefined`, where
  `BranchRowInput` is the narrow shape the row needs:
  `{ repoRoot: string; branch: string; pr?: { number?: number; state?: string }; left?: number; total?: number; ci?: CiConclusion }`
  (`RefCandidate.number` is `number | undefined` in the pinned client).
  `extension.ts` builds it from `branchWatcher.current()` and
  `handledStore.marks(...)` via `leftCount`, the same functions the view uses.
  It is undefined unless the state is `ready`. **(Claude's call:** the panel
  gets a pre-digested shape, not `BranchState` itself, so `src/context/` does
  not import `src/branch/`'s internals and the test fixtures stay small.)

### The new commands

`nimbus.context.goToProblem`, args `[{ ref: string; line: number; character: number }]`:
if the active editor's document has the `file` scheme (as `buildSnapshot`
requires; `toRelativeRef` falls back to a basename, so an untitled or virtual
document could otherwise match) and its workspace-relative path equals `ref`,
it **first focuses the editor** (`showTextDocument(editor.document, { viewColumn:
editor.viewColumn, preserveFocus: false })`, since the click left focus in the
webview and `editor.action.quickFix` acts on the focused editor, the same order
`real-branch.ts` uses before `showHover`), then sets the selection to the
clamped `(line, character)`, reveals it, and runs `editor.action.quickFix`. If the active editor has changed since the
panel rendered (a race), it does nothing and logs at debug. It is registered in
`real-context-view.ts` (the only file here touching `vscode`), declared in
`package.json`, and hidden from the palette. It reaches no Gateway and no model.

The line and character are the ones the row was rendered with. If the user
typed since, the cursor lands where the diagnostic *was*, and the lightbulb
opens on whatever is there. That drift is accepted, and the position is
clamped to the document's bounds so a stale line past the end cannot throw
**(Claude's call)**.

`nimbus.context.reviewChanges`, no args: runs Review Changes on the repository
containing the active editor (`repoContaining`, the same choice the row's count
used), never the multi-repo "Pick a repository" prompt the palette command
shows. If no repository contains the active file, it falls back to the palette
behaviour. Implemented by giving `ScmCommands.reviewChanges` an optional
host-side `repo` parameter. The **webview never sends a path**: the panel's
command carries no argument, and the host resolves the repository itself
**(Claude's call:** an absolute repo root from an untrusted webview would need
its own validator, and the host already knows the answer). Hidden from the
palette. Reaches the gate exactly as the palette command does.

The branch row needs no such care. `BranchWatcher` already follows the
repository containing the active file (`repoContaining` in `watcher.ts`), the
same one the Git section describes.

### Allowlist and argument checks (`protocol.ts`)

`allowedCommandIds()` becomes the brief commands ∪ the keys of `ROW_COMMANDS`.
Each command's validator is the whole check: the current early return for an
empty `args` (`protocol.ts:55`) becomes per-command, so `goToProblem` refuses
`[]`. A validator **rebuilds** the argument as a fresh plain object holding only
the named keys, and rejects unknown keys, arrays in place of objects, and
non-plain values, so nothing extra the webview attached reaches
`executeCommand`. Integers are `Number.isSafeInteger(n) && n >= 0`. A ref is a
string whose trimmed length is 1–255 with no control characters
(`[\x00-\x1f\x7f]`).

| Command | Args accepted |
|---|---|
| `nimbus.context.goToProblem` | exactly one `{ ref: string, line: int ≥ 0, character: int ≥ 0 }` |
| `nimbus.branchView.focus` | none |
| `nimbus.connectorsView.focus` | none |
| `nimbus.context.reviewChanges` | none |
| `nimbus.brief.preflight` | none, or exactly one `{ ref }` (only that key) |

The existing brief `EditorTarget` check keeps its meaning (it must still refuse
`{ ref, line }` for preflight, as `context-protocol.test.ts` asserts) and gains
the same rebuild and safe-integer rule.

**Defence in depth at registration.** Any extension or keybinding can call a
command, so each new or changed registration validates its own argument with
the same pure validator `protocol.ts` exports, as `briefArgs`, `openUrl` and
`openIndexItem` already do in `extension.ts`: `nimbus.brief.preflight` passes
a prefill only if it validates (otherwise it behaves as from the palette), and
`goToProblem` does nothing on an invalid argument. `nimbus.brief.preflight`
moves from "takes no arguments" to the row above.

### Safe to deploy? pre-fill

- `offers.ts`, `case "prompted"`: for the `preflight` brief, when
  `snapshot.git?.branch` is a non-empty string of at most 255 chars, the offer
  carries `args: [{ ref: branch }]`, decided by the same ref validator.
  Otherwise (detached HEAD, or a name the validator would refuse) the offer carries no args, so the button still works
  and simply prompts empty, rather than being refused and doing nothing
  **(Claude's call)**. Other prompted briefs are unchanged.
- **Offers and rows share one wire format (Claude's call):** `Offer.target` is
  replaced by `Offer.args?: readonly unknown[]` (`[target]` for the
  EditorTarget briefs, `[{ ref }]` for preflight), rendered as `data-args`, and
  `main.ts` has one click path for `button.offer, button.row-action` that posts
  `JSON.parse(data-args)` as `args`. The `run` message and `validateInbound`
  were already args-shaped, so the host side is unchanged.
- `briefCommands.preflight(prefill?: { ref: string })`: `askPreflight` passes
  `prefill.ref` as the ref prompt's `value`. The command registration forwards
  its first argument. From the palette, nothing changes.

### Rendering (`webview/render.ts`, `main.ts`)

- A row with `command` renders as
  `<li class="row"><button class="row-action" data-command="…" data-args="…">label<span class="detail">…</span></button></li>`,
  every value through `escapeHtml`, args as JSON in a data attribute (the CSP
  forbids inline handlers). It is a real `<button>`, so it is keyboard-reachable
  and announced as actionable.
- `main.ts`'s click handler matches `button.offer, button.row-action` and posts
  the same `run` message.
- `styles.css`: `.row-action` looks like the row it replaces (no button
  chrome), with the theme's hover and focus-ring colours, so the panel does not
  turn into a column of buttons.
- One issue: the `signals` mount is `aria-live` and repainted when anything
  changes, so a focused row button loses focus on repaint. `paint` already skips
  identical HTML. This design accepts the loss on a real change and records it
  (the offers moved to their own mount for the same reason, and rows cannot).

### The branch row (`signals.ts`)

`gitSection` appends, after the branch and uncommitted rows, the branch row from
`deps.branch()` when it has a PR or a CI conclusion. Labels: `PR #142`,
`5 comments left` / `1 comment left` (or `no comments left` when `total > 0` and `left === 0`; the
part is omitted when `total` is 0 or undefined), `CI ✓ / ✗ / running /
cancelled` (unknown → omitted). The command is `nimbus.branchView.focus`.
`gitSection` stays local (no cache), so the row is as fresh as the last
collection. Two new triggers refresh it, both through **one new debouncer at
the editor tier** in `real-context-view.ts`, exposed as
`contextView.branchChanged()` beside `recollect` **(Claude's call:** a burst
of watcher changes must cost one collection, as `onGit` already ensures for
git events):

- `branchWatcher.onChange`, in `extension.ts`.

`branchChanged()` only recollects. It invalidates no cache, so blame and
related answers already cached stay cached, and the branch row adds no round
trip.
- The one place a handled mark changes: the mark/unmark handler in
  `extension.ts` (around `handledStore.mark` / `unmark`). `HandledStore` has no
  change event, and this design does not add one. That handler is the only
  writer.

### Testing

- `protocol.test.ts`: each `ROW_COMMANDS` entry accepts its valid args and
  rejects extra, missing and wrong-typed ones. A non-allowlisted id is still
  refused. Preflight accepts `[]` and `[{ref}]` and refuses `[{ref:""}]` and
  `[{ref: 5}]`.
- A **drift guard**: every `command.id` any collector in `SIGNAL_CATALOG`
  emits is in `allowedCommandIds()`, and its args pass `validateInbound`. It
  runs against a purpose-built fixture (snapshot plus deps) that lights up
  every actionable row: an error and a warning, a branch with uncommitted
  files, a ready branch state with a PR and CI, and a degraded connector that
  has worked before. The test also asserts that each of those rows is present,
  so the guard cannot pass vacuously. The same guard covers every offer,
  including preflight with and without a branch **(Claude's call:** a
  fixture, not a type-level trick, matching how the offers are guarded today).
- `signals.test.ts`: problem rows carry `goToProblem` with ref, line and
  character. Git rows carry their commands. The branch row's label for each
  combination (PR only, CI only, both, all handled, unknown CI, not ready → no
  row). Sources rows carry `connectorsView.focus`.
- `offers.test.ts`: the preflight offer carries the branch, and has no args on a
  detached HEAD.
- `render.test.ts`: a row with a command renders a button with escaped
  data attributes. A hostile label or arg stays inert.
- `briefs/commands` test: `preflight({ ref })` pre-fills the prompt, and an
  empty or dismissed answer still cancels.
- `goToProblem` test (its decisions live in a pure helper, `src/context/go-to-problem.ts`, since the stub cannot drive the adapter's glue): it focuses the editor
  before running quickFix, clamps a line past the end and a character past the
  line's length, and does nothing on a path mismatch, a non-`file` scheme, or an
  invalid argument. `branchChanged()` coalesces a burst into one collection and
  invalidates no cache.
- `scm` commands test: `reviewChanges(repo)` reviews that repository with no
  Quick Pick in a multi-repo window and still goes through the gate, and
  `reviewChanges()` keeps today's behaviour.
- The branch row: a watcher state whose `repoRoot` or `branch` does not match
  the snapshot renders no row. A PR with no number, and a no-PR / unknown-CI
  state (no parts, no row), are covered.
- Manifest: a new test asserts both `nimbus.context.goToProblem` and
  `nimbus.context.reviewChanges` are declared and hidden with `"when": "false"`
  (`manifest-command-palette.test.ts` does not check hidden commands today).
- Existing tests that change on purpose: `context-protocol.test.ts` (preflight
  now takes `{ ref }`, still refuses `{ ref, line }`) and
  `context-offers.test.ts` (`target` → `args`; preflight carries the branch,
  and none on a detached HEAD or a name over 255 chars).
- A real-editor pass after merge (the F5 pass), driving each row once, the
  branch row against a branch with a PR, and the Safe to deploy? pre-fill
  through the gate.

### Docs

`CLAUDE.md`'s context-panel paragraph, `docs/architecture.md` (`src/context/`:
rows act, the second allowlist table, the accepted focus loss), and
`docs/ROADMAP.md` (remove *Context-panel rows that act* and the Your-branch
*context-panel row* sub-item). Delete this spec once shipped, as CLAUDE.md
requires.

## Left to the builder

- Exact CSS for `.row-action`.
- Whether `goToProblem` reveals with `InCenterIfOutsideViewport` or `InCenter`.
- Test file split (new files vs extending existing ones).
- PR shape: one PR is expected. If it grows, split rows-that-act from the
  branch row (the second depends on the first).
