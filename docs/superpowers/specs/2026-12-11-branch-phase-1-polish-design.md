# Your branch: Phase 1 polish — design

Status: approved by the owner 2026-12-11. Roadmap: `docs/ROADMAP.md` Phase 1,
*The rest of Your branch*: the PR's draft or ready state, *Handled marks that
never miss a reply*, and *An unsaved edit in the review actions' drift note*.
One PR. A small change: three independent fixes to `src/branch/`, plus one
word in the context panel's branch row.

## Intent

*Your branch* (`src/branch/`) shows the current branch's pull request, its
review threads and its build, all read from the local index. Three gaps are
left on it, none large enough to stand alone:

1. It never says whether the pull request is still a **draft**. A draft PR and a
   PR waiting for review need different things from you.
2. A thread marked **handled** can hide a new reply in two cases, so a reviewer's
   answer can go unseen. That breaks the one promise the mark makes.
3. The review actions (*Suggest a fix*, *Draft reply*) tell the model "the line
   may have moved" for git changes and a clamped line, but **not for unsaved
   edits**. The walkthrough card already says it for unsaved edits. The payload
   should match it.

## Goals

- The *Your branch* PR row and the context panel's branch row say `draft` when
  the indexed pull request is a draft.
- A handled thread re-opens whenever it gains an entry that was not in it when
  it was marked, whatever that entry's timestamp says and whenever it is
  indexed.
- The review actions' payload carries the moved-line note whenever the
  commented file has unsaved edits in an open buffer.

## Non-goals

- **Draft state for GitLab and Bitbucket.** Their connectors do not index it.
  The Gateway's GitHub connector is the only one that stores `draft`
  (`packages/gateway/src/connectors/github-sync.ts`). Asking for the others
  would be a Gateway ask, and it is not worth one.
- **Marking a PR ready, or as draft.** That is a write to the forge, and the
  editor writes nothing until N19.
- No new Gateway method and no client release.

## Anti-goals

- **Saying `ready` when the extension does not know.** A missing `draft` flag
  (a non-GitHub forge, an item indexed before the flag existed, or a failed
  read) shows nothing. It never shows `ready`, and it never shows "not a draft".
- **Losing marks people already made.** A mark stored before this change keeps
  working under today's rule. It is not dropped and it does not re-open every
  thread.
- **A read per tick for an unchanged PR.** The watcher already polls on a timer,
  so the draft read must not add a Gateway call to every tick.

## Constraints

- Reads go only through the typed `@nimbus-dev/client` 0.24.1. `RefCandidate`
  (what `itemsResolveRef` returns) has no `draft` field. `queryItems` items
  carry `rawMeta`, and `rawMeta.draft` is where the GitHub connector puts it.
- Everything in this change reaches no model. *Your branch* stays ungated, and
  the egress choke-point test is unaffected.
- Handled marks live in `workspaceState` (`MementoLike`) and are external data.
  A corrupt value fails closed (no mark), as it does today.
- The conventions in `CLAUDE.md`: strict TypeScript, `exactOptionalPropertyTypes`,
  `vscode` only in `real-*.ts` adapters and `extension.ts`, tests first.

## Approaches

**Draft state:**

- **A. Chosen — read `rawMeta.draft` through `queryItems`.** Use the same
  technique `ci.ts` already uses to read a CI run's `rawMeta`: query `pr` items
  of the PR's service with `sinceMs = untilMs = pr.modified_at`, and match on
  `indexPrimaryKey === pr.id`. Needs nothing new upstream.
- **B. Rejected — ask for `draft` on `RefCandidate`.** It is cleaner, but it
  waits on a client release for one word.

**Handled marks:**

- **A. Chosen — store the set of entry ids seen at marking.** It handles a late
  reply with an older timestamp exactly. Paired with marking from the snapshot
  that was *shown*, it also handles a reply that lands between render and click.
- **B. Rejected — tighten the timestamp rule** (for example, compare against the
  index time rather than the entry time). The client exposes no per-entry index
  time, and no timestamp can close the render-to-click race.

**Drift note:** there is one sensible way. Feed the same `isDirty` the walkthrough
already uses into `ReviewContext.drift`.

## Design

### 1. Draft or ready

- **Read.** Add `readPrDraft(client, pr)` in a new pure module,
  `src/branch/draft.ts`. It runs one
  `queryItems({ services: [pr.service], types: ["pr"], sinceMs: pr.modified_at,
  untilMs: pr.modified_at, limit: 50 })`, finds the item whose
  `indexPrimaryKey === pr.id`, and returns `true` or `false` when
  `rawMeta.draft` is a boolean. Otherwise (missing, not a boolean, or the item
  not found) it returns `undefined`. It does **not** catch: a rejected call
  rejects, so the watcher, which holds the logger, decides what a failure means.
- **Cache.** The watcher keeps a **single-entry** cache: the last
  `(pr.id, pr.modified_at)` read and its value. A tick with the same key reuses
  the value and makes no call. A changed `modified_at` (converting a draft to
  ready updates the PR) reads again. `reset()` (on reconnect or disconnect)
  clears it. One entry is enough, because there is one current PR at a time.
- **Failure.** The watcher catches a rejection of this read on its own, outside
  `fetchBranch`'s failure path. It never fails the tick and never latches the
  watcher idle. It is logged at debug, the value is `undefined` for that tick,
  and nothing is cached, so the next tick retries.
- **When to read.** Only when there is a PR and the forge is GitHub
  (`ForgeRepo.service === "github"`, confirmed in `remote.ts`'s
  `ForgeService`). Every other forge has no flag to find. With no PR, no call is
  made.
- **State.** `BranchState`'s ready arm gains `prDraft: boolean | undefined`. It
  is a required key holding `undefined` when unknown, following that type's
  existing convention for `pr`, `run` and `reviews` (`state.ts`). `onFailure`
  carries `prev?.prDraft` forward with the rest of the last result.
- **When `draft` shows.** Only when `prDraft === true` **and** the PR is not
  closed or merged: GitHub keeps `draft: true` on a closed draft, and saying
  `draft` about a closed PR would mislead. The Gateway normalises PR state to
  `open`, `closed` or `merged` (`connectors/pr-meta.ts`
  `normalizeGithubPrState`). An absent `state` counts as not closed.
- **Your branch PR row** (`rows.ts` `prRows`). The description is
  `draft · open · checked 3m ago`, or `draft · checked 3m ago` when `state` is
  absent. Otherwise it is unchanged. `prDraft === false` adds nothing: an open,
  ready PR is the unremarkable case.
- **Context panel** (`context-row.ts`, then `signals.ts`). `BranchRowInput.pr`
  gains an optional `draft: true`, an absent key when not a draft, following
  that file's spread convention. The row reads
  `PR #142 · draft · 5 comments left · CI ✗`.

### 2. Handled marks that never miss a reply

- **In memory.** A mark is `{ at: number; ids?: readonly string[] }`. `at` is
  `lastActivityAt` as today. `ids`, when present, holds the thread's entry ids
  (the root and every reply) as marked. A legacy mark has **no `ids` key**; it
  is never `ids: undefined` (`exactOptionalPropertyTypes`).
- **On disk.** A new mark is stored as `{ at, ids }`. A legacy mark is written
  back **as the bare number it was**. `mark` and `unmark` read the whole PR's
  map and write it back, so if they re-serialised a legacy entry in the new
  shape without `ids`, the next read would drop it. Marking thread B must leave
  thread A's legacy mark exactly as it was.
- **Validation (fail-closed).** An entry is accepted when it is either:
  - a finite number (legacy); or
  - an object with a finite `at` and an `ids` that is a **non-empty** array of
    strings, at most 1,000 long.

  Anything else is dropped, so that thread reads as unmarked. An empty `ids`
  is malformed, since every thread has at least its root, and it is dropped
  rather than reading as `reopened`.
- **State rule** (`handledState`):
  - `ids` present: `reopened` if any current entry id (the root or a reply) is
    not in `ids`, else `handled`. Timestamps are not consulted.
  - `ids` absent (a legacy mark): today's rule, `lastActivityAt > at`.
  - An entry that disappears (deleted on the forge) does not re-open the thread.
- **Mark from what was shown.** `setThreadHandled` (`extension.ts`) today takes
  the thread from `branchWatcher.current()` at click time, so a reply that
  arrived after the card rendered is swept into the mark. Instead, the mark
  records the thread **as the clicked surface last showed it**, through a
  **host-side lookup by key**. Ids never travel in command arguments: card
  links are untrusted input, and a forged partial id list would hide a reply.
  - **Walk controller.** Today it keeps no snapshot: `card()` recomputes from
    `deps.state()`. It gains one: when `card()` or `fallback()` renders thread
    T, it records `{ prKey, thread: T }` as the shown snapshot for T's key. The
    snapshot is cleared on `onStateChange` when the PR or branch changes.
  - **Your branch view.** When it builds thread rows, it records
    `{ prKey, thread }` per key from the state it rendered.
  - **Which snapshot each entry point uses** (all in `extension.ts`'s
    `threadCommand` dispatch):

    | Argument | Comes from | Snapshot used |
    | --- | --- | --- |
    | A string | the card's link | the walk's |
    | A `SidebarItem` | a tree row | the view's |
    | `undefined` | the palette, acting on the active step | the walk's |
    | — | the fallback Quick Pick, shown by the walk | the walk's |

  - **Stale guard.** A snapshot is used only if its `prKey` equals the current
    state's `prKeyOf(forge.service, pr.id)`. Otherwise the branch or PR has
    moved on, and the command behaves as it does today when the thread is not
    found. With no snapshot for that key, it falls back to the current state,
    which is today's behaviour.
  - *Unmark* needs no snapshot; it deletes the key.

### 3. Unsaved edits in the review actions' drift note

- `review-commands.ts` `baseContext` sets
  `drift: path !== null && (deps.fileChanged(repoRoot, path) || deps.fileDirty(repoRoot, path))`.
  Both *Suggest a fix* and *Draft reply* go through `baseContext`.
- **`fileDirty(repoRoot, path)`** is a new dependency of `ReviewCommandsDeps`.
  It takes the same arguments as `fileChanged`: the repo root and a
  repo-relative path.
  - It resolves the absolute path with the repository's existing containment
    helper (`safety.ts`).
  - It returns `true` when an open text document with `uri.scheme === "file"`
    matches that path under `sameFile` (case- and separator-safe) and has
    `isDirty`.
  - Virtual documents (`git:`, the diff schemes) never count.
  - It reads `workspace.textDocuments`, never the disk. It is wired in
    `extension.ts` beside `branchFileChanged`.
- **Shim change.** `OpenTextDocumentLike` (`vscode-shim.ts`) gains
  `isDirty: boolean` and `uri.scheme`. The builder updates its test stubs to
  match.
- The note text is unchanged (`MOVED` in `review-context.ts`). Its condition now
  matches the card's, except for `clamped`, which the excerpt already reports
  for itself.

## Testing

- **`draft.ts`:**
  - Returns `true`, `false`, or `undefined` for a missing `rawMeta.draft`, a
    non-boolean value, or the item not found.
  - A rejected call rejects.
- **Watcher:**
  - Cache hit: no second `queryItems` for the same `(id, modified_at)`.
  - A changed `modified_at` reads again.
  - A failure publishes ready with `prDraft: undefined`, is not cached, and the
    next tick calls again.
  - `onFailure` keeps the previous `prDraft`.
  - `reset()` clears the cache.
  - No call with no PR, or for a non-GitHub forge.
- **Rows, context row and signals:**
  - `draft` is shown for `prDraft === true` on an open PR, and on a PR with no
    `state`.
  - It is not shown on a closed or merged PR, or for `false` or `undefined`.
- **Handled:**
  - A new id re-opens the thread even with an older timestamp.
  - A removed id does not re-open it.
  - A legacy numeric mark uses the timestamp rule.
  - Marking or unmarking thread B leaves thread A's legacy mark readable and
    numeric.
  - Malformed entries fail closed: `ids: []`, non-string elements, more than
    1,000 ids, a non-finite `at`, and an array value.
  - `__proto__` stays an ordinary key.
- **Mark from snapshot:**
  - A reply in the current state but absent from the walk's snapshot leaves the
    thread `reopened` after marking from a card link.
  - The same holds for a tree row with the view's snapshot.
  - With no snapshot, the current state is used.
  - A snapshot from another PR is not used.
- **Drift:**
  - For both actions, a dirty buffer with an unchanged git file puts the note
    in the payload.
  - A clean, unchanged file does not.
  - A dirty `git:` document for the same path does not.
  - A path differing only in case or separator matches on Windows.

## Left to the builder

- The cache's exact home in the watcher.
- The snapshot registry's exact shape, held in the walk controller and the
  branch view or in one host-side store, as long as the dispatch table and the
  stale guard above hold.

## Real-editor check (after merge)

- Against a GitHub PR that is a draft, then converted to ready: the row shows
  `draft`, then shows nothing after the next sync.
- Mark a thread handled, then add a reply on GitHub and sync: the thread re-opens.
- An unsaved edit in the commented file, then *Suggest a fix*: *Show Last
  Outbound Payload* shows the moved-line note.
