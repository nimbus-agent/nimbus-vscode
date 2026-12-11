# Your branch Phase 1 polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** *Your branch* shows a GitHub PR's draft state. Handled marks re-open
on any entry not seen at marking. The review actions' moved-line note also
covers unsaved edits.

**Architecture:** Three independent fixes inside `src/branch/`, each pure with
injected deps, wired in `src/extension.ts`:
- a draft read over `queryItems` with a single-entry cache in the watcher;
- id-set handled marks, written from the snapshot the clicked surface showed;
- a `fileDirty` dependency next to `fileChanged`.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`,
`noUncheckedIndexedAccess`), Vitest, `@nimbus-dev/client` 0.24.1.

**Spec:** `docs/superpowers/specs/2026-12-11-branch-phase-1-polish-design.md`

## Global Constraints

- No new Gateway method, no client bump, no model call; *Your branch* stays outside the pre-flight gate.
- `vscode` is imported only in `src/extension.ts` and `real-*.ts`; logic programs against `vscode-shim.ts` `*Like` types.
- No `any`, no `console`, no non-null assertions (Biome).
- An optional property is an absent key, never `undefined`. `BranchState` keeps its own convention of required `T | undefined` keys.
- Tests: `bunx vitest run <file>` (never `bun test`). The full gate is `bun run typecheck && bun run lint && bun run test`.
- Commit messages: Conventional Commits, ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A legacy numeric mark on thread A must survive marking thread B.** A whole-map rewrite must not re-serialise A in the new shape. Pinned in Task 4.
2. **A closed or merged GitHub PR that was a draft must not read `draft`.** Pinned in Task 3.
3. **A card link clicked after a branch switch must not mark a thread on the new PR from the old snapshot.** This is the stale guard. Pinned in Task 5.
4. **A dirty `git:` or diff-scheme document for the same path must not count as an unsaved edit.** Pinned in Task 6.
5. **A transient draft-read failure must not blank a known `draft`.** `onFailure` keeps it; a failed draft read alone yields `undefined` for that tick only. Pinned in Task 2.

---

### Task 1: `readPrDraft`

**Files:**
- Create: `src/branch/draft.ts`
- Test: `test/unit/branch-draft.test.ts`

**Interfaces:**
- Consumes: `CiQueryLike` from `src/branch/ci.ts`; `RefCandidate` and `IndexedItem` from `@nimbus-dev/client`.
- Produces: `readPrDraft(client: CiQueryLike, pr: RefCandidate): Promise<boolean | undefined>`.

- [ ] **Step 1: Write failing tests.** Use a fake `queryItems` that records its params and returns `IndexedItem`s.
  - `asks one page of pr items at exactly the PR's modified_at`: params equal `{ services: [pr.service], types: ["pr"], sinceMs: pr.modified_at, untilMs: pr.modified_at, limit: 50 }`.
  - `returns true / false from rawMeta.draft of the item whose indexPrimaryKey is pr.id`: the page also holds another item with `draft: true`, which is ignored.
  - `undefined when rawMeta has no draft, a non-boolean draft ("true"), no rawMeta, or no matching item`.
  - `rejects when queryItems rejects`: uses `await expect(...).rejects.toThrow()`.
- [ ] **Step 2:** Run `bunx vitest run test/unit/branch-draft.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `readPrDraft`** in `src/branch/draft.ts`. Add a header comment stating three things:
  - only GitHub's connector stores `draft`;
  - a missing flag is unknown, not ready;
  - the function does not catch.
- [ ] **Step 4:** Run the same file. Expected: PASS.
- [ ] **Step 5:** Commit `feat(branch): read a PR's draft flag from the index`.

### Task 2: Watcher carries `prDraft`

**Files:**
- Modify: `src/branch/state.ts` (the ready arm)
- Modify: `src/branch/watcher.ts`: `fetchBranch`, `runTick`, `onFailure`, `reset`
- Modify: every place that builds a ready `BranchState` (search `kind: "ready"` with the Grep tool across `src` and `test/unit`); tests and fixtures get `prDraft: undefined`.
- Test: `test/unit/branch-watcher.test.ts`

**Interfaces:**
- Consumes: `readPrDraft` (Task 1).
- Produces: `BranchState` ready arm gains `prDraft: boolean | undefined`.

- [ ] **Step 1: Write failing tests** in `branch-watcher.test.ts`. The fake client gains a `queryItems` answering `pr` queries from a settable `draft` value; count its `pr`-typed calls.
  - `publishes prDraft true for a GitHub PR whose indexed item is a draft`.
  - `reads the draft once per (pr.id, modified_at)`: two ticks give one `pr` query; a changed `modified_at` gives a second.
  - `a rejected draft read publishes ready with prDraft undefined and retries next tick`: still `kind: "ready"`, `pr` set, `error` undefined; the next tick queries again.
  - `onFailure keeps the previous prDraft`: tick 1 gives `true`; tick 2 has `itemsResolveRef` rejecting, and the state still has `prDraft: true` with `error` set.
  - `reset() clears the draft cache`: same key after `reset()` queries again.
  - `no draft query without a PR, or for a gitlab remote`.
  - `a draft converted to ready replaces the cached true`: `modified_at` changes and the item now says `draft: false`, so the state reads `prDraft: false`.
  - `onFailure after a branch switch does not carry the old branch's prDraft`: `prev` is scoped to the same root and branch.
- [ ] **Step 2:** Run `bunx vitest run test/unit/branch-watcher.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** The watcher closure holds `let draftCache: { id: string; modifiedAt: number; value: boolean | undefined } | undefined`.
  - Add `draftOf(client, pr, forge)`. It returns `undefined` when there is no PR or `forge.service !== "github"`.
  - On a cache hit it returns the cached value.
  - Otherwise it awaits `readPrDraft` inside its own try/catch. On success it fills the cache. On a rejection it logs `Branch: draft read failed: <errorText>` at debug and returns `undefined` without caching.
  - Call it in `fetchBranch` after `pr` is known, in parallel with run and reviews. The `Fetched` type gains `prDraft`.
  - `onFailure` publishes `prDraft: prev?.prDraft`, and `reset()` sets `draftCache = undefined`.
  - The tick's debug line appends ` draft=<true|false|->`.
- [ ] **Step 4:** Run `bun run typecheck && bunx vitest run test/unit/branch-watcher.test.ts`. Expected: PASS, no type errors (fixtures updated).
- [ ] **Step 5:** Commit `feat(branch): carry the PR's draft state on the branch snapshot`.

### Task 3: Show `draft`

**Files:**
- Modify: `src/branch/rows.ts` `prRows`, `src/branch/context-row.ts` `branchRowInput`, `src/context/signals.ts` (`BranchRowInput.pr`, `branchRowLabel`)
- Test: `test/unit/branch-rows.test.ts`, `test/unit/branch-context-row.test.ts`, `test/unit/context-signals.test.ts`

**Interfaces:**
- Consumes: `BranchState.prDraft` (Task 2).
- Produces:
  - `BranchRowInput.pr` gains `readonly draft?: true`.
  - A pure helper `showsDraft(prDraft: boolean | undefined, state: string | undefined): boolean` in `rows.ts`, exported. It returns `prDraft === true && state !== "closed" && state !== "merged"`.

- [ ] **Step 1: Write failing tests.**
  - Rows:
    - `draft · open · checked <age>` for `prDraft: true, state: "open"`;
    - `draft · checked <age>` for `prDraft: true` with no state;
    - unchanged descriptions for `closed` and `merged` with `prDraft: true`, and for `prDraft` false or undefined.
  - Context row: `pr.draft === true` only under the same rule; the key is absent otherwise (`expect(...).not.toHaveProperty("draft")`).
  - Signals: `branchRowLabel({ ..., pr: { number: 142, draft: true }, left: 5, total: 6, ci: "failure" })` equals `PR #142 · draft · 5 comments left · CI ✗`.
- [ ] **Step 2:** Run the three files. Expected: FAIL.
- [ ] **Step 3: Implement.** `prRows` prefixes `draft · ` to the description when `showsDraft`. `branchRowInput` spreads `{ draft: true }` under the same rule. `branchRowLabel` inserts `draft` right after the PR label.
- [ ] **Step 4:** Run the three files plus `bun run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(branch): say when the branch's pull request is a draft`.

### Task 4: Id-set handled marks

**Files:**
- Modify: `src/branch/handled.ts`
- Modify: callers of `HandledStore.mark` (`src/extension.ts` ~1130) and of `HandledMarks` values (search `HandledMarks` and `.mark(` with the Grep tool).
- Test: `test/unit/branch-handled.test.ts`; update the fixtures in the `branch-rows`, `branch-walkthrough`, `branch-walk-controller` and `branch-context-row` tests (the last at ~line 69) that build `HandledMarks` from numbers.

**Interfaces:**
- Produces:
  - `export interface HandledMark { readonly at: number; readonly ids?: readonly string[] }`
  - `export type HandledMarks = ReadonlyMap<string, HandledMark>`
  - `export function markOf(t: ReviewThread): HandledMark`, which returns `{ at: t.lastActivityAt, ids: [t.root.id, ...t.replies.map(r => r.id)] }`.
  - `HandledStore.mark(prKey: string, threadKey: string, mark: HandledMark): Promise<void>`
  - `handledState(t, marks)`, unchanged signature, new rule.
  - `export const MAX_MARK_IDS = 1000`.

- [ ] **Step 1: Write failing tests** in `branch-handled.test.ts`.
  - `a new entry id re-opens even when its timestamp is older than the mark`.
  - `a removed entry id does not re-open`.
  - `same ids → handled regardless of lastActivityAt`.
  - `a legacy numeric mark reads as { at } with no ids key and uses lastActivityAt > at`.
  - `marking thread B leaves thread A's legacy mark stored as a bare number`: assert on the raw memento value.
  - `unmarking B leaves A's legacy number intact`.
  - `stores a new mark as { at, ids }`.
  - `drops malformed entries` (fail closed): `{at:1, ids:[]}`, `{at:1, ids:[1]}`, `{at:1, ids: Array(1001).fill("x")}`, `{at: NaN, ids:["a"]}`, `{ids:["a"]}`, `[1]`, `"5"`.
  - `__proto__ stays an ordinary key` (keep the existing test).
- [ ] **Step 2:** Run `bunx vitest run test/unit/branch-handled.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `read` returns `Map<string, HandledMark>`: a number becomes `{ at }`; a valid object becomes `{ at, ids }`.
  - `write` serialises each entry as `m.ids === undefined ? m.at : { at: m.at, ids: [...m.ids] }`.
  - `handledState` applies the spec's rule: with ids, `reopened` if any of root plus replies is missing from the set; without ids, the timestamp rule.
  - Update the file's header comment.
  - In `extension.ts` `setThreadHandled`, call `handledStore.mark(found.prKey, key, markOf(found.thread))`; Task 5 changes where `found` comes from.
  - Update the test fixtures from `new Map([["k", 5]])` to `new Map([["k", { at: 5 }]])`.
- [ ] **Step 4:** Run `bun run typecheck && bunx vitest run test/unit/branch-*.test.ts test/unit/extension.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `fix(branch): a handled thread re-opens on any reply it was not marked with`.

### Task 5: Mark from the snapshot the surface showed

**Files:**
- Modify: `src/branch/walk-controller.ts`: record a snapshot in `card()` and `fallback()`, clear it in `onStateChange`, expose `shown`.
- Modify: `src/branch/branch-view.ts`: record the state `loadData` rendered and expose `shown`.
- Create: `src/branch/shown.ts`, a pure resolver.
- Modify: `src/extension.ts`: `setThreadHandled` and the `threadCommand` dispatch, `onAction`.
- Test: `test/unit/branch-shown.test.ts`, `test/unit/branch-walk-controller.test.ts`, `test/unit/branch-view.test.ts`. Create the last one if absent, in the style of `branch-rows.test.ts`.

**Interfaces:**
- Produces:
  - `export interface ShownThread { readonly prKey: string; readonly thread: ReviewThread }`
  - `WalkController.shown(key: string): ShownThread | undefined`: set when `card()` renders, or `fallback()` shows, thread `key`. Cleared when `onStateChange` sees a different `prKey` or branch.
  - `createBranchView(...)` returns `SidebarView & { shown(key: string): ShownThread | undefined }`, resolved against the last state `loadData` rendered.
  - In `src/branch/shown.ts`: `threadToMark(snapshot: ShownThread | undefined, current: BranchState, key: string): ShownThread | undefined`.
    - It returns the snapshot when its `prKey` equals the current ready state's `prKeyOf(forge.service, pr.id)`.
    - With no snapshot, it returns the current state's thread for `key`.
    - Otherwise, a stale snapshot or no thread, it returns `undefined`.

- [ ] **Step 1: Write failing tests.**
  - `shown.ts`:
    - snapshot with a matching prKey → the snapshot, even though current has an extra reply;
    - snapshot with another prKey → `undefined`;
    - no snapshot → current's thread;
    - no thread anywhere → `undefined`.
  - Walk controller:
    - after `card()` renders thread K, `shown("K")` returns that render's thread;
    - after `onStateChange` with a different PR id, it returns `undefined`.
  - Walk controller, further cases:
    - `fallback()` (a file-less thread) also records the snapshot;
    - `onStateChange` to idle, to a state with no PR, or to another PR clears it, including when `active` is already `undefined`. The clear must sit before any early return in `onStateChange`.
  - Branch view: after `loadData`, `shown(key)` returns the rendered thread.
  - `extension.test.ts`, the dispatch:
    - `markHandled` with a string argument, and with `undefined`, consults the walk's snapshot;
    - with a `SidebarItem` it consults the view's;
    - `markUnhandled` works with no snapshot at all.
    - If driving the real commands through `activate()` is too heavy, extract the dispatch into a pure `markSource(raw: unknown): "walk" | "view"` in `shown.ts` and test that.
  - The end-to-end assertion lives in `shown.ts` plus `handled.ts`: `handledState(currentThread, new Map([[K, markOf(threadToMark(snapshot, current, K).thread)]]))` is `"reopened"` when current has a reply absent from the snapshot.
- [ ] **Step 2:** Run the three files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `setThreadHandled(key, handled, reshow, source: "walk" | "view")`. Marking uses `threadToMark(source === "walk" ? walk.shown(key) : branchView.shown(key), branchWatcher.current(), key)`.
  - When that returns `undefined`, keep today's not-found behaviour.
  - Unmarking still uses the current state's `prKey`.
  - Dispatch:
    - a string argument → `"walk"`;
    - a `SidebarItem` → `"view"`;
    - `undefined` (the palette) → `"walk"`;
    - `onAction` from the walk's fallback Quick Pick → `"walk"`.
- [ ] **Step 4:** Run `bun run typecheck && bunx vitest run test/unit/branch-*.test.ts test/unit/extension.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `fix(branch): mark a thread handled as the clicked surface showed it`.

### Task 6: Unsaved edits in the review actions' drift note

**Files:**
- Modify: `src/vscode-shim.ts`
- Modify: `src/branch/review-commands.ts` (`ReviewCommandDeps`, `baseContext`)
- Create: `src/branch/dirty.ts`
- Modify: `src/extension.ts`: wire `fileDirty` only where `createReviewCommands`' deps are built (~1411). The ~1164 site is `createWalkController`, which already gets `dirty` from `reveal()`.
- Test: `test/unit/branch-dirty.test.ts`, `test/unit/branch-review-commands.test.ts`

**Interfaces:**
- Produces:
  - `export interface TextDocumentLike extends OpenTextDocumentLike { readonly isDirty: boolean; readonly uri: { fsPath: string; scheme: string } }` in `vscode-shim.ts`. Only `WorkspaceApi.textDocuments` widens to `readonly TextDocumentLike[]`; `openTextDocument` keeps `OpenTextDocumentLike`, so existing stubs are untouched. This deviates from the spec, which put the fields on `OpenTextDocumentLike`. Same effect, smaller blast radius.
  - `isFileDirty(docs: readonly TextDocumentLike[], repoRoot: string, path: string): boolean` in `dirty.ts`.
    - It returns `false` when `safeRepoPath(repoRoot, path)` is `undefined`.
    - Otherwise it returns `true` if any document has `uri.scheme === "file"`, `sameFile(uri.fsPath, abs)` and `isDirty`.
    - `abs` is built the same way `stepAnchor` (`src/branch/card.ts`) builds it, through `safeRepoPath`.
  - `ReviewCommandDeps.fileDirty(repoRoot: string, path: string): boolean`.

- [ ] **Step 1: Write failing tests.**
  - `dirty.ts`:
    - a dirty `file` doc at the path → true;
    - clean → false;
    - dirty `git:` scheme at the same fsPath → false;
    - path differing only in case or separator → true (use `sameFile`'s platform behaviour; mirror how `walk-controller` tests handle Windows paths);
    - `../escape` → false.
  - `review-commands`, for both *Suggest a fix* and *Draft reply*, using the existing harness at line ~76:
    - `fileChanged: () => false, fileDirty: () => true` → the sent prompt contains `The line number is from the pull request's version of the file; the code may have moved.`;
    - both false → it does not;
    - *Draft reply* on a conversation thread (`path === null`) never calls `fileDirty` and carries no note.
  - If `test/unit/vscode-stub.ts`'s `workspace.textDocuments` type no longer satisfies `TextDocumentLike`, widen the stub.
- [ ] **Step 2:** Run the two files. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `baseContext` computes `drift: path !== null && (deps.fileChanged(...) || deps.fileDirty(...))`.
  - Add `fileDirty: () => false` to the existing harness defaults.
  - Wire `fileDirty: (root, p) => isFileDirty(deps.workspace.textDocuments, root, p)` in `extension.ts`. The real `vscode.workspace.textDocuments` already satisfies `TextDocumentLike`.
- [ ] **Step 4:** Run `bun run typecheck && bunx vitest run test/unit/branch-dirty.test.ts test/unit/branch-review-commands.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `fix(branch): an unsaved edit adds the moved-line note to review actions`.

### Task 7: Docs and full gate

**Files:**
- Modify: `docs/architecture.md`, in the *Handled is local* bullet (~line 599). Replace the "Two cases stay hidden … not done in this release" sentences with:
  - the id-set rule;
  - the mark-from-shown-snapshot rule and its stale guard;
  - legacy numeric marks keeping the timestamp rule.

  Add a short *Draft state* note next to the CI-conclusion decisions: GitHub only, read by `queryItems` at `modified_at`, single-entry cache, not shown on closed or merged.
- Modify: `docs/ROADMAP.md`, Phase 1. Remove *Handled marks that never miss a reply* and *An unsaved edit in the review actions' drift note*.
  - The draft item depends on PR #169. Once #169 is merged, rebase onto `main` and remove its sub-bullet *The PR's draft or ready state*. Also drop "the draft/ready state in Phase 1" from the coverage-map row *The current branch's pull request and latest build*, and add "draft state" to its ✅ text.
  - If #169 is not merged yet, remove only "and the PR's **draft or ready** state" from the combined deploy-check bullet, and the same words from that coverage-map row.
- Modify: `CLAUDE.md`, only if a sentence there now misstates the behaviour (search `handled` and `draft`).

- [ ] **Step 1:** Make the doc edits.
- [ ] **Step 2:** Run `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs`. Expected: all pass.
- [ ] **Step 3:** Commit `docs: record draft state and id-set handled marks`.
