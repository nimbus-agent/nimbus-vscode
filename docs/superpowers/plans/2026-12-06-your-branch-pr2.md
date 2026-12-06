# Your branch PR 2 — comment walkthrough Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Step through the current branch's PR review threads from the editor — *Next* / *Previous*, a line decoration, a hover card with the thread, and local *handled* marks that a newer reply re-opens.

**Architecture:** Three new pure modules in `src/branch/` (`handled.ts`, `walkthrough.ts`, `card.ts`) decide everything; one new adapter, `src/branch/real-branch.ts`, owns the `vscode` surface (decoration, hover provider, show-hover); `src/extension.ts` wires commands over the PR 1 watcher. Rows change to step to a thread instead of opening it.

**Tech Stack:** TypeScript strict, VS Code API ≥ 1.95, `@nimbus-dev/client` 0.24.0 (`ReviewEntry`, `RefCandidate`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-your-branch-design.md` — §2 (view), §3 (walkthrough step), §4 (*Mark handled*, *Open on GitHub* only — the model actions are PR 3), and *Revisions from the design review* (Hover, Walkthrough state, Where actions live off a code line, Thread data).

## Global Constraints

- No `any`; `exactOptionalPropertyTypes`; `noUncheckedIndexedAccess`; `bun run test`, never `bun test`; Biome clean.
- Only `src/extension.ts` and `real-*.ts` import `vscode`. This PR adds `src/branch/real-branch.ts`, making **nine**; CLAUDE.md's "eight files … seven `real-*.ts` adapters" becomes "nine … eight".
- No model call, no new `EgressKind`, no `agentInvoke`/`askStream` in `src/branch/` (PR 3 adds the `"review"` kind). No `querySql(`.
- Reviewer data is untrusted (spec, *Security*): every author name, path, body and reply reaches the hover only through `MarkdownString.appendText()` in a hover part whose `isTrusted` is false; the actions part holds only static links, `isTrusted: { enabledCommands: [...] }`, `supportHtml` off. Command links carry only the thread key.
- Paths open only through `safeRepoPath` (`src/branch/safety.ts`); URLs only through `safeExternalUrl`.
- *Handled* marks: `workspaceState`, keyed by service + PR id + thread-root id, storing **when** marked; never sent anywhere; a thread entry with `modifiedAt` later than the mark re-opens it, shown as `new reply since you handled it`.
- The active step survives focus changes; the decoration clears on the next step, when its editor closes, and on a branch/PR change. The blame hover yields on the active step's exact line.
- Never imply the forge's resolved state: the word is *handled* (local), never *resolved*.
- Conventional-Commit subjects; never hand-edit `CHANGELOG.md`; commit trailer per session reminder.

## Review Focus

1. **The active thread disappears** (a sync dropped it, or it was just marked handled) → *Next* moves to the thread that followed it, never back to the first. Test in Task 2.
2. **Reviewer text containing markdown or a `command:` link** (`[x](command:workbench.action.terminal.new)`) → shown literally; it lands in the untrusted text part, never the actions part. Test in Task 3.
3. **A corrupted or hand-edited handled-marks value** (`"x"`, `{a:"y"}`, `NaN`) → treated as no mark, never throws. Test in Task 1.
4. **Branch or PR switch mid-walkthrough** → active step and decoration cleared; *Next* starts at the new branch's first thread. Test in Task 5.
5. **A comment line past the file's end, or a path not in the checkout** → line clamped with the drift note; a missing/refused file says so and still shows the thread. Tests in Tasks 3 and 5.

---

### Task 1: Handled marks

**Files:**
- Create: `src/branch/handled.ts`
- Test: `test/unit/branch-handled.test.ts`

**Interfaces:**
- Consumes: `ReviewThread` (`src/branch/threads.ts`), `MementoLike` (`src/vscode-shim.ts`).
- Produces:
  - `type HandledState = "open" | "handled" | "reopened"`
  - `type HandledMarks = ReadonlyMap<string, number>` (thread key → marked-at ms)
  - `handledState(t: ReviewThread, marks: HandledMarks): HandledState` — no mark → `open`; `t.lastActivityAt > mark` → `reopened`; else `handled`.
  - `interface HandledStore { marks(prKey: string): HandledMarks; mark(prKey: string, threadKey: string, at: number): Promise<void>; unmark(prKey: string, threadKey: string): Promise<void>; }`
  - `createHandledStore(memento: MementoLike): HandledStore` — memento key `nimbus.branch.handled:${prKey}`, value a plain object `{ [threadKey]: number }`.
  - `prKeyOf(service: string, prId: string): string` → `` `${service}:${prId}` ``.

- [ ] **Step 1: Write the failing tests** — `handledState`: open / handled (`lastActivityAt === mark`) / reopened (`lastActivityAt = mark + 1`). Store: `mark` then `marks` round-trips; `unmark` removes only that key; two PR keys are independent; stored values `"x"`, `null`, `[]`, `{ a: "y", b: NaN, c: Infinity, d: 5 }` → `marks` yields only `d → 5` (the review-focus case: fail closed); thread keys `__proto__`, `constructor`, `toString` round-trip as ordinary keys.
- [ ] **Step 2: Run** `bun run test test/unit/branch-handled.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** `src/branch/handled.ts`. Read with `memento.get<unknown>`; accept only a non-array object, and only own entries whose value is a finite number. Read with `Object.entries`, write with `Object.fromEntries` (so a key like `__proto__` is an ordinary own key), always a fresh object.
- [ ] **Step 4: Run** the same command — PASS.
- [ ] **Step 5: Commit** `feat(branch): remember handled review threads locally`

### Task 2: Walkthrough order and stepping

**Files:**
- Create: `src/branch/walkthrough.ts`
- Test: `test/unit/branch-walkthrough.test.ts`

**Interfaces:**
- Consumes: `ReviewThread`, `HandledMarks`, `handledState` (Task 1), `BranchState` (`src/branch/state.ts`).
- Produces:
  - `visibleThreads(threads: readonly ReviewThread[], marks: HandledMarks, showHandled: boolean): ReviewThread[]` — `buildThreads` order kept; `handled` threads dropped unless `showHandled`; `reopened` always kept.
  - `step(all: readonly ReviewThread[], visible: readonly ReviewThread[], current: string | undefined, dir: 1 | -1): ReviewThread | undefined` — empty `visible` → `undefined`; `current` undefined → first (dir 1) or last (dir −1); `current` in `visible` → neighbour, wrapping; `current` not in `visible` but in `all` → the first visible thread after it in `all` order (dir 1) or before it (dir −1), wrapping; `current` in neither → as if undefined.
  - `walkTarget(s: BranchState): string | undefined` — `undefined` when idle or no PR; else `` `${s.repoRoot}\u0000${s.branch}\u0000${s.forge.service}:${s.pr.id}` ``. A change means "reset the walkthrough".
  - `leftCount(threads, marks): { left: number; total: number }` — left = open + reopened.

- [ ] **Step 1: Write the failing tests** over four threads `a,b,c,d`: forward/back with wrap; `current = "b"` with `b` handled and hidden → next is `c`, previous is `a` (review focus 1); `current = "zz"` → first; all handled, `showHandled` false → `undefined`; `showHandled` true → handled threads included; `walkTarget` differs on branch, PR id and repoRoot changes and is `undefined` for idle / no-PR; `leftCount` counts reopened as left.
- [ ] **Step 2: Run** `bun run test test/unit/branch-walkthrough.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/branch/walkthrough.ts`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(branch): step through review threads in order`

### Task 3: The card — anchor, hover content, conversation document

**Files:**
- Create: `src/branch/card.ts`
- Modify: `src/briefs/params.ts` (export `sameFile`)
- Test: `test/unit/branch-card.test.ts`, `test/unit/briefs-params.test.ts` (or the file holding `rootFor` tests)

**Interfaces:**
- Consumes: `ReviewThread`, `HandledState`, `safeRepoPath`, `formatRelativeTime` (`src/sidebar/relative-time.ts`).
- Produces:
  - `sameFile(a: string, b: string): boolean` in `src/briefs/params.ts` — `comparisonPath(normalise(a)) === comparisonPath(normalise(b))`, the same rule `rootFor` uses (drive-letter/UNC case-insensitive, POSIX case-sensitive). Every editor-path-vs-thread-path comparison in this PR uses it: VS Code's `fsPath` lowercases the drive letter, `safeRepoPath` keeps the repo root's casing.
  - `type StepAnchor = { kind: "line"; absPath: string; line: number } | { kind: "file"; absPath: string } | { kind: "none"; reason: "conversation" | "refused-path" }` (`line` 1-based, as the Gateway gives it).
  - `stepAnchor(repoRoot: string, t: ReviewThread): StepAnchor` — `path` null → `none/conversation`; `safeRepoPath` refuses → `none/refused-path`; `line` null → `file`; else `line`.
  - `forgeLabel(service: string): string` — `github`→`GitHub`, `gitlab`→`GitLab`, `bitbucket`→`Bitbucket`, else `the forge`.
  - `interface CardInput { thread: ReviewThread; position: number; count: number; state: HandledState; now: number; service: string; drift: boolean; hasUrl: boolean }`
  - `HOVER_COMMANDS: readonly string[]` = `["nimbus.branch.markHandled", "nimbus.branch.markUnhandled", "nimbus.branch.openOnForge", "nimbus.branch.previousComment", "nimbus.branch.nextComment"]`
  - `commandArg(key: string): string` — `encodeURIComponent(JSON.stringify([key]))` with `(` → `%28`, `)` → `%29` also replaced (`encodeURIComponent` leaves them, and a `)` would close the markdown link inside the **trusted** part).
  - `renderCard(c: CardInput): { text: string[]; actions: string }` — `text` lines are **plain text** for `appendText`, in order:
    1. header, parts joined by ` · `: author (`unknown reviewer` when null), age of `root.modifiedAt`, then — only when `path !== null` — `path` plus `` ` L${line}` `` when `line !== null`, then `` `comment ${position} of ${count}` ``
    2. the root body (`(no text)` when null), unaltered
    3. one line per reply: `` `↳ ${author}: ${body}` `` (same null fallbacks; newlines kept)
    4. `state === "reopened"` → `New reply since you handled it.`; `"handled"` → `Handled (only on this machine).`
    5. `drift` → `Line is from the PR's version; it may have moved.`
    `actions` is markdown from constants plus `commandArg(thread.key)` only: `Mark handled` (`Mark unhandled` when `handled`), `Open on ${forgeLabel}` only when `hasUrl`, `← Previous`, `Next →`, joined by ` · `; each `[label](command:<id>?<commandArg(key)>)` (Previous/Next carry no argument).
  - `conversationDocument(c: CardInput): string` — first line `` `# Review thread on ${forgeLabel(c.service)}` ``, then the `text` lines separated by blank lines. Opened as read-only **source**, never rendered (deliberate: the spec says "Markdown preview", but rendering reviewer markdown would reopen the trust question the hover closes — Task 6 records this in `docs/architecture.md`).

- [ ] **Step 1: Write the failing tests** — `sameFile("C:\\r\\a.ts", "c:\\r\\a.ts")` true, `sameFile("/r/A.ts", "/r/a.ts")` false; `stepAnchor` for each kind including `../x` and `/etc/x` (→ `refused-path`); header exact for a fixture (`bob · 3h ago · src/auth/login.ts L42 · comment 2 of 5`), for a conversation thread (`bob · 3h ago · comment 1 of 5`), for a file-level thread (no ` L`); null author/body on root and a reply; a body `[x](command:workbench.action.terminal.new)` appears verbatim in `text` and **not** in `actions` (review focus 2); a key `a)](command:workbench.action.terminal.new)` yields actions whose every `command:` id is in `HOVER_COMMANDS` and which contain no raw `)` from the key; reopened / handled / drift lines; `Mark unhandled` when handled; no `Open on` without a URL; `forgeLabel` fallback.
- [ ] **Step 2: Run** `bun run test test/unit/branch-card.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/branch/card.ts` and export `sameFile`.
- [ ] **Step 4: Run** both test files — PASS.
- [ ] **Step 5: Commit** `feat(branch): render a review thread's hover card as untrusted text`

### Task 4: Rows step to threads and count what is left

**Files:**
- Modify: `src/branch/rows.ts`, `src/branch/branch-view.ts`
- Test: `test/unit/branch-rows.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `interface CommentView { marks: HandledMarks; showHandled: boolean; activeKey: string | undefined }`
  - `NO_COMMENT_VIEW: CommentView` = `{ marks: new Map(), showHandled: false, activeKey: undefined }`.
  - `branchRows(s: BranchState, now: number, view: CommentView = NO_COMMENT_VIEW): SidebarItem[]` — optional, so PR 1's tests and `extension.ts` keep compiling untouched.
  - `createBranchView({ connection, watcher, now?, commentView?: () => CommentView })`.
  - Thread row: command `{ command: "nimbus.branch.goToComment", title: "Go to Comment", arguments: [t.key] }` for **every** thread (the step decides how to show it — no more `openComment`/`openUrl` per thread); `contextValue` `"nimbus.branch.thread"` or `"nimbus.branch.thread.handled"`; `payload: { key: t.key }`; description gains `handled` or `new reply since you handled it` (after the reply count, joined by ` · `); the active thread's icon is `arrow-right`. A refused path keeps its tooltip.
  - Comments group: label `` `Comments (${left} of ${total} left)` ``, `contextValue: "nimbus.branch.comments"`; hidden handled threads are omitted from the file groups; a file group left empty is dropped.

- [ ] **Step 1: Update/add tests** — the existing thread-row tests now expect `goToComment` with the key (the command is registered in Task 6; nothing ships between tasks); group label `Comments (1 of 2 left)` with one handled; handled hidden unless `showHandled`; reopened row shows `new reply since you handled it`; `arrow-right` on `activeKey`; empty file group dropped; all handled with `showHandled` false → `Comments (0 of 2 left)` and no thread rows; `showHandled` true → `handled` description and `nimbus.branch.thread.handled`; a reopened thread with 2 replies → `2 replies · new reply since you handled it`; `contextValue`s and `payload`.
- [ ] **Step 2: Run** `bun run test test/unit/branch-rows.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS, then `bun run typecheck` — clean.
- [ ] **Step 5: Commit** `feat(branch): count threads left and step to them from the view`

### Task 5: Walkthrough controller

**Files:**
- Create: `src/branch/walk-controller.ts`
- Test: `test/unit/branch-walk-controller.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `BranchState`.
- Produces:
  - `interface StepPresenter { reveal(absPath: string, line: number): Promise<{ line0: number; clamped: boolean; dirty: boolean } | { missing: true }>; showHover(): Promise<void>; showDocument(title: string, content: string): Promise<void>; clear(): void }` — `reveal` opens the file, clamps the 1-based `line` into the document, selects and decorates that line, and reports the 0-based line it actually used, whether it clamped, and whether the document has unsaved edits. `showHover` is separate so the controller can commit the new active step **before** VS Code asks the hover provider (implemented by Task 6's adapter).
  - `interface WalkControllerDeps { state(): BranchState; marks(prKey: string): HandledMarks; showHandled(): boolean; fileChanged(repoRoot: string, path: string): boolean; presenter: StepPresenter; pickAction(items: readonly string[]): Promise<string | undefined>; onAction(action: "mark" | "unmark" | "open", key: string): Promise<void>; onActiveChange(): void; info(msg: string): void; now(): number }`
  - `interface ActiveStep { key: string; anchor?: { absPath: string; line0: number }; drift: boolean }`
  - `interface WalkController { next(): Promise<void>; previous(): Promise<void>; goTo(key: string): Promise<void>; active(): ActiveStep | undefined; card(absPath: string, line0: number): { text: string[]; actions: string } | undefined; onStateChange(s: BranchState): void }`
  - `createWalkController(deps): WalkController`.
- Behaviour:
  - `next`/`previous` use `step` over `visibleThreads`; nothing visible → `info("Nimbus: no review comments left on this branch.")`, or `"Nimbus: no pull request with comments for this branch."` when the state has no PR or no threads.
  - Presenting by `stepAnchor`: `line` → `reveal(absPath, line)`; `file` → `reveal(absPath, 1)` (top of the file, no drift from clamping). On a revealed result: set `active = { key, anchor: { absPath, line0 }, drift: clamped || dirty || fileChanged(repoRoot, path) }`, call `onActiveChange()`, **then** `presenter.showHover()`.
  - `missing`, `none/refused-path`, `none/conversation` → `presenter.clear()`, `active = { key, drift: false }` (no anchor), `onActiveChange()`; for `missing` `info` `` `Nimbus: ${shortPath} isn't in your checkout — showing the thread.` `` where `shortPath` is the path's first line clamped to 80 chars; for `refused-path` the fixed `Nimbus: this comment's file path was refused — showing the thread.`; then `showDocument("Review thread.md", conversationDocument(…))` and `pickAction` over `["Mark handled" | "Mark unhandled", "Open on <Forge>" (if url), "Previous comment", "Next comment"]`. `Next comment` / `Previous comment` → `next()` / `previous()`; the others → `onAction("mark" | "unmark" | "open", key)`; dismissed (`undefined`) → nothing.
  - The PR's head SHA is not on `RefCandidate` (client 0.24.0), so the spec's optional HEAD comparison is omitted; drift is clamping, unsaved edits, or a changed/staged file.
  - `card(absPath, line0)` answers only when `active().anchor` matches by `sameFile` and `line0`, and the thread is still in `state()`; else `undefined`.
  - `onStateChange(s)`: if `walkTarget(s)` differs from the target the active step was taken under, **or** the active key is no longer among `s`'s threads → clear `active`, `presenter.clear()`, `onActiveChange()` (review focus 1 and 4).

- [ ] **Step 1: Write the failing tests** with a fake presenter recording call order: next from nothing reveals thread 1, sets active, calls `onActiveChange`, and only then `showHover` (assert order); second next reveals thread 2; marking the active thread (via `marks`) then next → the following thread; a reveal returning `{ line0: 9, clamped: true }` for line 42 → `card(abs, 9)` answers with the drift line and `card(abs, 41)` is `undefined`; `card` with the drive letter in other case still answers; `dirty` or `fileChanged` → drift line; missing file → info exact, `clear`, `showDocument`, pick offered, `active()` has the key and no anchor, and next() from there goes to the following thread; refused path → fixed info; conversation thread → no `reveal`; pick `undefined` → nothing; pick `Next comment` → next thread revealed; pick `Mark handled` → `onAction("mark", key)`; state change to another branch → active cleared and `clear` called; same target with the active key gone → cleared; same target with it present → kept; nothing left → info exact.
- [ ] **Step 2: Run** `bun run test test/unit/branch-walk-controller.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/branch/walk-controller.ts` (pure; no `vscode`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(branch): walk review threads across files`

### Task 6: The adapter, the blame yield, wiring and manifest

**Files:**
- Create: `src/branch/real-branch.ts`
- Modify: `src/briefs/peek-hover.ts`, `src/extension.ts`, `package.json`, `src/vscode-shim.ts` (only if a new `*Like` is needed), `test/unit/vscode-stub.ts`, `test/unit/extension.test.ts`, `test/unit/manifest-branch.test.ts`, `test/unit/briefs-peek-hover.test.ts`
- Create: `test/unit/branch-real-branch.test.ts` (as `briefs-real-hover.test.ts` does for its adapter)
- Docs: `CLAUDE.md`, `docs/architecture.md` (*Your branch* section), `README.md` (one line)

**Interfaces:**
- Consumes: Tasks 1–5.
- `real-branch.ts` exports:
  - `createStepPresenter(log: Logger): StepPresenter & { dispose(): void }` — one `TextEditorDecorationType` (`isWholeLine: true`, `backgroundColor: new ThemeColor("editor.rangeHighlightBackground")`, `overviewRulerColor: new ThemeColor("editorOverviewRuler.infoForeground")`). `reveal` opens the file (`preview: true`), first removes the decoration from the editor that last held it, clamps the line to `[1, lineCount]`, selects and reveals it `InCenter`, decorates it, and returns `{ line0, clamped, dirty: doc.isDirty }`; a failed open returns `{ missing: true }`. `showHover` runs `editor.action.showHover`. `showDocument` uses its **own** read-only content provider built like `createReadonlyJsonOpener`: a `uniqueScheme("nimbus-review")` scheme, docs keyed by sequence number (never the title), at most 10 kept, the registration disposed in `dispose()`. `clear` removes the decoration. `onDidChangeVisibleTextEditors` clears it when its editor is no longer visible. `dispose` disposes the decoration type, the listener and the provider.
  - `registerBranchHover(card: (absPath: string, line0: number) => { text: string[]; actions: string } | undefined): Disposable` — selector `{ scheme: "file" }`; returns `new Hover([untrusted, actions])`: `untrusted` is a `MarkdownString` with `isTrusted` false, each `text` line added by `appendText(line)` then `appendMarkdown("\n\n")`; `actions = new MarkdownString(actions)` with `isTrusted = { enabledCommands: [...HOVER_COMMANDS] }`, `supportHtml = false`.
  - `test/unit/branch-real-branch.test.ts` pins: the untrusted part's `isTrusted` is falsy and holds a body's `[x](command:…)` escaped (via the stub's `appendText`); the actions part's `isTrusted` equals `{ enabledCommands: HOVER_COMMANDS }` and `supportHtml` is false; `reveal` clamps line 500 on a 10-line doc to `line0 9, clamped true`; the decoration moves off the previous editor; `showDocument` survives a title with `?` and `#`.
  - `test/unit/vscode-stub.ts` gains what this needs: `window.createTextEditorDecorationType`, `window.onDidChangeVisibleTextEditors`, `ThemeColor`, `MarkdownString.appendText` (escaping as VS Code does) / `appendMarkdown` / `supportHtml`, and a `languages.hoverProviders` list next to `lastHoverProvider`, so the three existing blame-hover tests keep finding theirs (they must still pass unchanged or be pointed at the list).
- `peek-hover.ts`: add optional `PeekHoverDeps.suppressed?(target: EditorTarget): boolean`, checked on the **raw** target before relativising; `true` → `undefined`, no RPC. Test: suppressed → no `peek` call.
- Commands (all `register(...)` in `extension.ts`; `openComment` is **removed** with its manifest entry and tests):

| id | title | palette | argument |
|---|---|---|---|
| `nimbus.branch.nextComment` | Next Review Comment | visible | none |
| `nimbus.branch.previousComment` | Previous Review Comment | visible | none |
| `nimbus.branch.goToComment` | Go to Review Comment | hidden | thread key (string) |
| `nimbus.branch.markHandled` | Mark Review Thread Handled | visible | key, or a row node's `payload.key`, else the active step |
| `nimbus.branch.markUnhandled` | Mark Review Thread Unhandled | visible | same |
| `nimbus.branch.openOnForge` | Open Review Comment on Forge | hidden | key or row node |
| `nimbus.branch.showHandled` / `nimbus.branch.hideHandled` | Show Handled Threads / Hide Handled Threads | visible | none |

  - Every key is looked up in `branchWatcher.current()`'s threads. Argument handling for `markHandled` / `markUnhandled` / `openOnForge`: **no argument** (`undefined`) → the active step; a string → that key; an object with a string `payload.key` → that key; anything else, or a key not in the state → nothing (logged at debug) — an invalid argument never falls back to the active step. No command trusts a path or URL from its arguments.
  - `markHandled` / `markUnhandled` with nothing to act on → `showInformationMessage("Nimbus: no review thread selected — step to one with Next Review Comment.", {})`.
  - `openOnForge` opens `safeExternalUrl(root.url) ?? safeExternalUrl(pr.url)`; when a URL was present but refused, the existing `refused to open a link that isn't http(s)` warning.
  - Show-handled is per workspace in `workspaceState` (`nimbus.branch.showHandled`), mirrored to the context key `nimbus.branch.showingHandled` via `setContext` **at activation** and on every toggle; it is **not** a setting.
  - `fileChanged(repoRoot, path)`: the repository whose `rootPath` is `repoRoot` (by `sameFile`) has `path` in `changedPathsNow() ∪ stagedPathsNow()` (both repo-relative, compared with `/` separators).
  - `onActiveChange` → `branchView.refresh()` (the `arrow-right` row follows the step); `commentView` returns the active key, the current PR's marks and the show-handled flag.
  - `nimbus.branch.openComment`, `ActivateDeps.openAtLine` and `createLineOpener` are removed (rows no longer use them); `ActivateDeps` gains `stepPresenter?: StepPresenter` and `registerBranchHover?`, and only the real presenter is pushed to `ctx.subscriptions`.
  - After any mark/unmark/toggle: `branchView.refresh()`; the walk controller's `onStateChange` subscribes to `branchWatcher.onChange`; `createPeekHover` gets `suppressed: (t) => { const a = walk.active()?.anchor; return a !== undefined && sameFile(a.absPath, t.ref) && a.line0 === t.line; }`.
- Manifest: the commands above, with icons `nextComment` `$(arrow-down)`, `previousComment` `$(arrow-up)`, `markHandled` `$(check)`, `markUnhandled` `$(discard)`, `showHandled` `$(eye)`, `hideHandled` `$(eye-closed)`. `menus.commandPalette` hides `goToComment` and `openOnForge` (`"when": "false"`) and shows `showHandled` only when `!nimbus.branch.showingHandled`, `hideHandled` only when `nimbus.branch.showingHandled`. `view/title` for `view == nimbus.branchView`: `nextComment` at `navigation@0`, `showHandled` at `navigation@3` with `&& !nimbus.branch.showingHandled`, `hideHandled` at `navigation@3` with `&& nimbus.branch.showingHandled`. `view/item/context`: `markHandled` `inline` on `viewItem == nimbus.branch.thread`, `markUnhandled` `inline` on `viewItem == nimbus.branch.thread.handled`, `openOnForge` in group `navigation` on `viewItem =~ /^nimbus\\.branch\\.thread/`, `nextComment` `inline` on `viewItem == nimbus.branch.comments`. No keybindings.

- [ ] **Step 1: Tests first** — `manifest-branch.test.ts`: the command table, icons, palette visibility, `openComment` gone, every menu entry and its `when`/`group`. `extension.test.ts` wiring: `nextComment` with a ready state reveals the first thread through the injected presenter and refreshes the view; `markHandled` with no argument marks the active step and the Comments label becomes `(n-1 of n left)`; `markHandled` with a row node `{ payload: { key } }` marks that thread; with no active step → the info message; with an unknown key or a number → nothing marked; `openOnForge` uses the root URL, falls back to the PR's, and warns on a `javascript:` root URL with no PR URL; a persisted show-handled `true` sets `nimbus.branch.showingHandled` at activation; a branch switch clears the presenter; `fileChanged` sees a staged-only change; the blame hover is suppressed on the active line and answers on the next line and after a branch switch. `briefs-peek-hover.test.ts`: `suppressed` → no `peek` call.
- [ ] **Step 2: Run** `bun run test test/unit/manifest-branch.test.ts test/unit/extension.test.ts test/unit/briefs-peek-hover.test.ts` — FAIL.
- [ ] **Step 3: Implement** `real-branch.ts`, the `peek-hover.ts` dep, the wiring and the manifest.
- [ ] **Step 4: Docs** — CLAUDE.md: the *Your branch* paragraph gains the walkthrough (Next/Previous, hover card as untrusted text, local handled marks re-opened by a reply, the blame hover yields on the active line); the `vscode`-importer count becomes **nine** files (`extension.ts` plus **eight** `real-*.ts`); Layout's `src/branch/` entry names `real-branch.ts` as its only `vscode` file. `docs/architecture.md`: the decisions — two-part hover (why), handled marks local + re-open rule, show-handled as workspace state not a setting, no keybindings, HEAD-SHA drift check omitted (`RefCandidate` has no head SHA), conversation threads as read-only source (not a rendered preview — a deliberate departure from the spec's wording, for the same trust reason as the hover) plus a Quick Pick. README: one line.
- [ ] **Step 5: Full gate** — `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` — all exit 0.
- [ ] **Step 6: Commit** `feat(branch): walk review comments from the editor with a hover card`

### Task 7: Real-editor pass

Run the `verify-extension` skill against a live Gateway on the Phase 8.5 build, on a repository whose open PR has line comments, a reply, and a conversation comment: Next/Previous across two files, wrap, hover content and links, a body containing markdown shown literally, Mark handled → count drops → a new reply re-opens it (or simulate by marking then syncing), Show handled toggle, a branch switch clearing the decoration, the blame hover absent on the active line and present on the next. Record results in the PR. If no Gateway or editor can be driven from the session, report this task **open** — never claimed.
