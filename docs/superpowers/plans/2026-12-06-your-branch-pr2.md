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

- [ ] **Step 1: Write the failing tests** — `handledState`: open / handled (`lastActivityAt === mark`) / reopened (`lastActivityAt = mark + 1`). Store: `mark` then `marks` round-trips; `unmark` removes only that key; two PR keys are independent; stored values `"x"`, `null`, `[]`, `{ a: "y", b: NaN, c: Infinity, d: 5 }` → `marks` yields only `d → 5` (the review-focus case: fail closed).
- [ ] **Step 2: Run** `bun run test test/unit/branch-handled.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement** `src/branch/handled.ts`. Read with `memento.get<unknown>`; accept only a non-array object, and only own entries whose value is a finite number. Write a fresh object (never mutate what was read).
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
- Test: `test/unit/branch-card.test.ts`

**Interfaces:**
- Consumes: `ReviewThread`, `HandledState`, `safeRepoPath`, `formatRelativeTime` (`src/sidebar/relative-time.ts`), `ForgeService`.
- Produces:
  - `type StepAnchor = { kind: "line"; absPath: string; line: number } | { kind: "file"; absPath: string } | { kind: "none"; reason: "conversation" | "refused-path" }` (`line` is 1-based, as the Gateway gives it).
  - `stepAnchor(repoRoot: string, t: ReviewThread): StepAnchor` — `path` null → `none/conversation`; `safeRepoPath` refuses → `none/refused-path`; `line` null → `file`; else `line`.
  - `forgeLabel(service: string): string` — `github`→`GitHub`, `gitlab`→`GitLab`, `bitbucket`→`Bitbucket`, else `the forge`.
  - `interface CardInput { thread: ReviewThread; position: number; count: number; state: HandledState; now: number; service: string; drift: boolean; hasUrl: boolean }`
  - `HOVER_COMMANDS: readonly string[]` = `["nimbus.branch.markHandled", "nimbus.branch.markUnhandled", "nimbus.branch.openOnForge", "nimbus.branch.previousComment", "nimbus.branch.nextComment"]`
  - `renderCard(c: CardInput): { text: string[]; actions: string }` — `text` lines are **plain text** for `appendText`, in order:
    1. `` `${author} · ${age} · ${path}${line ? ` L${line}` : ""} · comment ${position} of ${count}` `` (author `unknown reviewer` when null; age from `root.modifiedAt`)
    2. the root body (`(no text)` when null), unaltered
    3. one line per reply: `` `↳ ${author}: ${body}` `` (bodies' newlines kept)
    4. if `state === "reopened"`: `New reply since you handled it.`; if `"handled"`: `Handled (only on this machine).`
    5. if `drift`: `Line is from the PR's version; it may have moved.`
    `actions` is markdown built only from constants and the encoded key: `Mark handled` (or `Mark unhandled` when `handled`), `Open on ${forgeLabel}` only when `hasUrl`, `← Previous`, `Next →`, joined by ` · `; each `[label](command:<id>?<encodeURIComponent(JSON.stringify([thread.key]))>)` (Previous/Next take no argument).
  - `conversationDocument(c: CardInput): string` — the same `text` lines joined with blank lines, under a first line `` `# Review thread on ${forgeLabel}` `` (opened as read-only source, not rendered).

- [ ] **Step 1: Write the failing tests** — `stepAnchor` for each kind including `../x` and `/etc/x` (→ `refused-path`); `renderCard` header exact string for a known fixture (`bob · 3h ago · src/auth/login.ts L42 · comment 2 of 5`); a body `[x](command:workbench.action.terminal.new)` appears verbatim in `text` and **not** in `actions` (review focus 2); `actions` contains no thread body/author/path text and every `command:` id in it is in `HOVER_COMMANDS`; reopened / handled / drift lines; `Mark unhandled` swaps in when handled; no `Open on` link when `hasUrl` false; `forgeLabel` fallback.
- [ ] **Step 2: Run** `bun run test test/unit/branch-card.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/branch/card.ts`.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(branch): render a review thread's hover card as untrusted text`

### Task 4: Rows step to threads and count what is left

**Files:**
- Modify: `src/branch/rows.ts`, `src/branch/branch-view.ts`
- Test: `test/unit/branch-rows.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  - `interface CommentView { marks: HandledMarks; showHandled: boolean; activeKey: string | undefined }`
  - `branchRows(s: BranchState, now: number, view: CommentView): SidebarItem[]` (new third parameter).
  - `createBranchView({ connection, watcher, now?, commentView: () => CommentView })`.
  - Thread row: command `{ command: "nimbus.branch.goToComment", title: "Go to Comment", arguments: [t.key] }` for **every** thread (the step decides how to show it — no more `openComment`/`openUrl` per thread); `contextValue` `"nimbus.branch.thread"` or `"nimbus.branch.thread.handled"`; `payload: { key: t.key }`; description gains `handled` or `new reply since you handled it` (after the reply count, joined by ` · `); the active thread's icon is `arrow-right`. A refused path keeps its tooltip.
  - Comments group: label `` `Comments (${left} of ${total} left)` ``, `contextValue: "nimbus.branch.comments"`; hidden handled threads are omitted from the file groups; a file group left empty is dropped.

- [ ] **Step 1: Update/add tests** — the existing thread-row tests now expect `goToComment` with the key; group label `Comments (1 of 2 left)` with one handled; handled hidden unless `showHandled`; reopened row shows `new reply since you handled it`; `arrow-right` on `activeKey`; empty file group dropped; `contextValue`s and `payload`.
- [ ] **Step 2: Run** `bun run test test/unit/branch-rows.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS, then `bun run typecheck` (extension.ts's `createBranchView` call will fail until Task 6 passes `commentView`; pass `() => ({ marks: new Map(), showHandled: false, activeKey: undefined })` there for now so the tree stays green).
- [ ] **Step 5: Commit** `feat(branch): count threads left and step to them from the view`

### Task 5: Walkthrough controller

**Files:**
- Create: `src/branch/walk-controller.ts`
- Test: `test/unit/branch-walk-controller.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `BranchState`.
- Produces:
  - `interface StepPresenter { showLine(absPath: string, line: number): Promise<{ clamped: boolean } | { missing: true }>; showFile(absPath: string): Promise<{ missing: boolean }>; showDocument(title: string, content: string): Promise<void>; clear(): void }` (implemented by Task 6's adapter).
  - `interface WalkControllerDeps { state(): BranchState; marks(prKey: string): HandledMarks; showHandled(): boolean; fileChanged(repoRoot: string, path: string): boolean; presenter: StepPresenter; pickAction(items: readonly string[]): Promise<string | undefined>; onAction(action: "mark" | "unmark" | "open", key: string): Promise<void>; info(msg: string): void; now(): number }`
  - `interface WalkController { next(): Promise<void>; previous(): Promise<void>; goTo(key: string): Promise<void>; active(): { key: string; absPath: string; line0: number } | undefined; card(absPath: string, line0: number): { text: string[]; actions: string } | undefined; onStateChange(s: BranchState): void }`
  - `createWalkController(deps): WalkController`.
- Behaviour:
  - `next`/`previous` use `step` over `visibleThreads`; nothing visible → `info("Nimbus: no review comments left on this branch.")` (or `"Nimbus: no pull request with comments for this branch."` when the state has no PR/threads).
  - Presenting a thread by its `stepAnchor`: `line` → `presenter.showLine`; `clamped` sets drift. `file` → `showFile`, active line 0. `missing` (file not in checkout), `none/refused-path` or `none/conversation` → for the first two, `info` (`` `Nimbus: ${path} isn't in your checkout — showing the thread.` ``), then `showDocument(`Review thread.md`, conversationDocument(…))` and `pickAction` over `["Mark handled" | "Mark unhandled", "Open on <Forge>" (if url), "Next comment"]`. The picked label maps to `onAction("mark" | "unmark" | "open", key)`, except `Next comment`, which the controller handles itself as `next()`. Task 6 implements `onAction` with the same handlers the hover links reach.
  - `drift` = `clamped || deps.fileChanged(repoRoot, path)`. The PR's head SHA is not on `RefCandidate` (verified: client 0.24.0), so the HEAD comparison the spec allows "if the PR item exposes a head SHA" is omitted.
  - `card` answers only when `(absPath, line0)` equals `active()` and the thread is still in `state()`; otherwise `undefined` (review focus 1's "thread vanished").
  - `onStateChange`: when `walkTarget` differs from the one the active step was taken under → clear active and `presenter.clear()` (review focus 4).

- [ ] **Step 1: Write the failing tests** with a fake presenter: next from nothing presents thread 1's line; second next presents thread 2; marking (via `marks`) the active thread then next goes to the following one; clamped → card has the drift line; `fileChanged` true → drift line; missing file → info text exact + `showDocument` + `pickAction` offered; conversation thread → no `showLine`, `showDocument` called; `card` at a different line → `undefined`; state change to another branch → `active()` undefined and `clear` called; same target → active kept; nothing left → info text exact.
- [ ] **Step 2: Run** `bun run test test/unit/branch-walk-controller.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/branch/walk-controller.ts` (pure; no `vscode`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(branch): walk review threads across files`

### Task 6: The adapter, the blame yield, wiring and manifest

**Files:**
- Create: `src/branch/real-branch.ts`
- Modify: `src/briefs/peek-hover.ts`, `src/extension.ts`, `package.json`, `src/vscode-shim.ts` (only if a new `*Like` is needed), `test/unit/extension.test.ts`, `test/unit/manifest-branch.test.ts`, `test/unit/briefs-peek-hover.test.ts` (or the file holding `createPeekHover` tests)
- Docs: `CLAUDE.md`, `docs/architecture.md` (*Your branch* section), `README.md` (one line)

**Interfaces:**
- Consumes: Tasks 1–5.
- `real-branch.ts` exports:
  - `createStepPresenter(log: Logger): StepPresenter & { dispose(): void }` — one `TextEditorDecorationType` (`isWholeLine: true`, `backgroundColor: new ThemeColor("editor.rangeHighlightBackground")`, overview ruler `ThemeColor("editorOverviewRuler.infoForeground")`); `showLine` opens the file (`preview: true`), clamps to `[1, lineCount]` (reporting `clamped`), selects and reveals the line `InCenter`, sets the decoration, then `executeCommand("editor.action.showHover")`; `showFile` opens at the top; a failed open returns `missing`; `showDocument` reuses a read-only content provider of its own (same pattern as `createReadonlyJsonOpener`, title ending `.md`); `clear` removes the decoration; `onDidChangeVisibleTextEditors` clears it when its editor is gone.
  - `registerBranchHover(card: (absPath: string, line0: number) => { text: string[]; actions: string } | undefined): Disposable` — `{ scheme: "file" }`; returns `new Hover([untrusted, actions])` where `untrusted` is a `MarkdownString` with `isTrusted` false and each `text` line added by `appendText(line)` followed by `appendMarkdown("\n\n")`, and `actions = new MarkdownString(actions)` with `isTrusted = { enabledCommands: [...HOVER_COMMANDS] }`, `supportHtml = false`.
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

  - Every key is looked up in `branchWatcher.current()`'s threads; an unknown key or a non-string does nothing (logged at debug). No command trusts a path or URL from its arguments.
  - `markHandled` / `markUnhandled` with nothing to act on → `showInformationMessage("Nimbus: no review thread selected — step to one with Next Review Comment.", {})`.
  - `openOnForge` opens the thread root's `url`, else the PR's, through `safeExternalUrl`.
  - Show-handled is per workspace in `workspaceState` (`nimbus.branch.showHandled`), mirrored to the context key `nimbus.branch.showingHandled` via `setContext`; it is **not** a setting.
  - After any mark/unmark/toggle: `branchView.refresh()`; the walk controller's `onStateChange` subscribes to `branchWatcher.onChange`; `createPeekHover` gets `suppressed: (t) => { const a = walk.active(); return a !== undefined && a.absPath === t.ref && a.line0 === t.line; }`.
- Manifest: the commands above; `menus.commandPalette` hides `goToComment` and `openOnForge` (`"when": "false"`) and gates show/hide on `!nimbus.branch.showingHandled` / `nimbus.branch.showingHandled`; `view/title` adds `nextComment` (`$(arrow-down)`, `navigation@1`) and show/hide handled (`$(eye)` / `$(eye-closed)`) for `view == nimbus.branchView`; `view/item/context` adds `markHandled` inline (`$(check)`) on `viewItem == nimbus.branch.thread`, `markUnhandled` inline on `viewItem == nimbus.branch.thread.handled`, `openOnForge` (context) on both, and `nextComment` inline on `viewItem == nimbus.branch.comments`. No keybindings.

- [ ] **Step 1: Tests first** — `manifest-branch.test.ts`: the command table above, palette visibility, `openComment` gone, the menu entries. `extension.test.ts` wiring: `nextComment` with a ready state presents the first thread through the injected presenter (add `stepPresenter?: StepPresenter` to `ActivateDeps`); `markHandled` with the active step stores a mark and the view's Comments label becomes `(n-1 of n left)`; an unknown key does nothing; `showHandled` sets the context key; a branch switch clears the presenter; `peek-hover` suppressed test.
- [ ] **Step 2: Run** `bun run test test/unit/manifest-branch.test.ts test/unit/extension.test.ts test/unit/briefs-peek-hover.test.ts` — FAIL.
- [ ] **Step 3: Implement** `real-branch.ts`, the `peek-hover.ts` dep, the wiring and the manifest.
- [ ] **Step 4: Docs** — CLAUDE.md: the *Your branch* paragraph gains the walkthrough (Next/Previous, hover card as untrusted text, local handled marks re-opened by a reply, the blame hover yields on the active line); the `vscode`-importer count becomes **nine** files (`extension.ts` plus **eight** `real-*.ts`); Layout's `src/branch/` entry names `real-branch.ts` as its only `vscode` file. `docs/architecture.md`: the decisions — two-part hover (why), handled marks local + re-open rule, show-handled as workspace state not a setting, no keybindings, HEAD-SHA drift check omitted (`RefCandidate` has no head SHA), conversation threads as read-only source plus a Quick Pick. README: one line.
- [ ] **Step 5: Full gate** — `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` — all exit 0.
- [ ] **Step 6: Commit** `feat(branch): walk review comments from the editor with a hover card`

### Task 7: Real-editor pass

Run the `verify-extension` skill against a live Gateway on the Phase 8.5 build, on a repository whose open PR has line comments, a reply, and a conversation comment: Next/Previous across two files, wrap, hover content and links, a body containing markdown shown literally, Mark handled → count drops → a new reply re-opens it (or simulate by marking then syncing), Show handled toggle, a branch switch clearing the decoration, the blame hover absent on the active line and present on the next. Record results in the PR. If no Gateway or editor can be driven from the session, report this task **open** — never claimed.
