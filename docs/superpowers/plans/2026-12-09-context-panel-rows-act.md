# Context-panel rows that act, and a Your-branch row — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the ambient context panel's rows clickable (problem → lightbulb, branch → Your branch, uncommitted → Review Changes, failing source → Connectors), add a `PR #142 · 5 comments left · CI ✗` row, and pre-fill *Safe to deploy?* with the current branch.

**Architecture:** `SignalRow` gains an optional `command`. Every command the webview can ask for passes a per-command validator in `protocol.ts` that rebuilds the argument. Two new hidden commands (`nimbus.context.goToProblem`, `nimbus.context.reviewChanges`) do host-side work the webview must not describe. The branch row is a local signal fed a pre-digested `BranchRowInput` built from the branch watcher and handled marks.

**Tech Stack:** TypeScript strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), VS Code extension API, Vitest (`bun run test`, never `bun test`), Biome.

**Spec:** `docs/superpowers/specs/2026-12-09-context-panel-rows-act-design.md`. Read it before any task.

## Global Constraints

- `src/context/` stays pure except `real-context-view.ts`. New `vscode` calls go only there or in `extension.ts`.
- `src/context/` never reaches `agentInvoke` / `askStream` (`test/unit/egress-choke-point.test.ts`).
- No new Gateway call. The branch row adds no round trip, and `branchChanged()` invalidates no cache.
- Optional properties are absent keys, never `undefined` values. No `any`, no `!`, no `console`.
- New commands hidden from the palette with `"when": "false"`.
- Ref validator: string, trimmed length 1–255, no `[\x00-\x1f\x7f]`. Integers: `Number.isSafeInteger(n) && n >= 0`.
- Validators rebuild the argument as a fresh plain object with only the named keys, and reject unknown keys, arrays and non-plain objects.
- Commit messages: Conventional Commits, ending with the two attribution lines (`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01JmSjrFUSsWF5o4WGcjpSuE`).
- After every task: `bun run test`, `bun run typecheck` and `bun run lint` are green.

## Review Focus

1. **A webview message with a `__proto__` or `constructor` key, or a class instance as an argument.** Expected: refused, or rebuilt without the key. Test in Task 1.
2. **A branch name with `"`, `<`, `&` or a newline.** Expected: the offer's `data-args` round-trips exactly through escape → `JSON.parse`, and a newline means no prefill. Test in Task 4.
3. **A problem row clicked after the file was closed, or with no active editor.** Expected: nothing happens, and nothing throws. Test in Task 2.
4. **The active file is in no repository (multi-root, or a loose file).** Expected: `nimbus.context.reviewChanges` falls back to today's palette behaviour, and the branch row is absent. Tests in Tasks 2 and 5.
5. **The git extension is disabled, or the watcher is `idle`.** Expected: no branch row and no throw. The other Git rows render as today. Test in Task 5.

---

### Task 1: Per-command argument validators and the row allowlist

**Files:**
- Modify: `src/context/protocol.ts`
- Test: `test/unit/context-protocol.test.ts`

**Interfaces:**
- Produces (exported from `protocol.ts`):
  - `type ProblemTarget = { readonly ref: string; readonly line: number; readonly character: number }`
  - `type PreflightPrefill = { readonly ref: string }`
  - `parseProblemTarget(v: unknown): ProblemTarget | undefined`
  - `parsePreflightPrefill(v: unknown): PreflightPrefill | undefined`
  - `isValidRef(s: unknown): s is string` (the ref rule from Global Constraints)
  - `ROW_COMMAND_IDS = { goToProblem: "nimbus.context.goToProblem", reviewChanges: "nimbus.context.reviewChanges", branchView: "nimbus.branchView.focus", connectorsView: "nimbus.connectorsView.focus" } as const`
  - `allowedCommandIds()` = brief commands ∪ the `ROW_COMMAND_IDS` values.
  - `validateInbound` unchanged in signature. Its `run` result's `args` are the **rebuilt** values.

- [ ] **Step 1: Write failing tests** in `context-protocol.test.ts`:
  - `goToProblem` accepts `[{ref:"src/a.ts",line:3,character:0}]`, and the result's `args[0]` is a different object than the input that `toEqual`s it. It refuses `[]`, two args, `line:-1`, `line:1.5`, `line:NaN`, `character:Infinity`, a missing `character`, an extra key `x`, `[[...]]`, and `{ref:"",...}`.
  - The three no-arg row commands accept `[]` and refuse `[{}]`.
  - `nimbus.brief.preflight` accepts `[]` and `[{ref:"feat/x"}]`. It refuses `[{ref:""}]`, `[{ref:"  "}]`, `[{ref:"a\nb"}]`, a 256-char ref, `[{ref:5}]` and `[{ref:"x",line:1}]`.
  - An object parsed from `'{"__proto__":{"p":1},"ref":"x"}'` (via `JSON.parse`) is refused for preflight (unknown key).
  - `Object.create({ref:"x"})` (non-plain) is refused.
  - The existing test that sends `{ref,line}` to every brief and expects only `needsEditor` ones to accept must still pass unchanged.
  - The EditorTarget briefs now also refuse `line: NaN`.
  - The existing exact reason strings (`"nimbus.brief.why needs { ref: string, line: number }"`, `"… takes no arguments"`, `"… takes at most one argument"`) are unchanged. Keep that wording for the briefs. New row commands may word their own.
- [ ] **Step 2:** Run `bunx vitest run test/unit/context-protocol.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Write a private `plainRecord(v, keys)` that returns the record only if it is a plain object (`Object.getPrototypeOf(v) === Object.prototype`) whose own keys are a subset of `keys`. Replace `validateArgs`' early return with a per-command table: `id → (args) => { ok: true; args: unknown[] } | { ok: false; reason: string }`. The EditorTarget briefs rebuild `{ref,line}` with the safe-integer rule. Preflight takes 0 args or 1 `parsePreflightPrefill`. Every other brief and the no-arg row commands take 0.
- [ ] **Step 4:** Run the file again. Expected: PASS. Then run `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(context): per-command argument validators for panel commands`.

---

### Task 2: The two host commands and the preflight prefill

**Files:**
- Create: `src/context/go-to-problem.ts` (pure, over injected deps)
- Modify: `src/context/real-context-view.ts` (register `nimbus.context.goToProblem`), `src/scm/commands.ts` (`reviewChanges(repo?)`), `src/briefs/commands.ts` (`preflight(prefill?)`), `src/extension.ts` (register `nimbus.context.reviewChanges`, forward a validated preflight arg), `package.json` (two commands + `commandPalette` `"when": "false"`)
- Test: `test/unit/context-go-to-problem.test.ts` (new), `test/unit/scm-commands.test.ts`, `test/unit/briefs-commands.test.ts`, `test/unit/manifest-context.test.ts`, `test/unit/extension.test.ts`
- The real `goToProblem` glue in `real-context-view.ts` stays a thin wrapper and is driven in the F5 pass. All of its decisions (focus order, clamping, scheme and path checks, invalid argument) are in the pure helper and tested there. The stub's `registerCommand` and `showTextDocument` cannot exercise the glue without a stub rewrite, which is out of scope. This is a deliberate narrowing of the spec's "real-context-view test".

**Interfaces:**
- Consumes: `parseProblemTarget`, `parsePreflightPrefill` (Task 1).
- Produces:
  - `goToProblem(arg: unknown, deps: GoToProblemDeps): Promise<void>`, where
    `GoToProblemDeps = { activeEditor(): ProblemEditorLike | undefined; relativeRef(fileName: string): string; quickFix(): Thenable<unknown>; log: { debug(m: string): void } }` and
    `ProblemEditorLike = { scheme: string; fileName: string; lineCount: number; lineLength(line: number): number; focus(): Promise<void>; select(line: number, character: number): void }`.
    The real adapter wraps the active `vscode.TextEditor`. `focus` is `showTextDocument(editor.document, { preserveFocus: false, ...(editor.viewColumn === undefined ? {} : { viewColumn: editor.viewColumn }) })` (conditional spread for `exactOptionalPropertyTypes`). `select` sets `editor.selection` and calls `revealRange` (`InCenterIfOutsideViewport`).
  - `ScmCommands.reviewChanges(preferFile?: string): Promise<void>`. The repo is chosen **inside** the existing `contain` wrapper, so a failing git extension is still reported, not leaked as a rejection. `resolveRepo(preferFile?)` first runs `repoContaining(api.repositories(), preferFile)`. If that finds a repo, it is used with no Quick Pick. Otherwise today's cascade runs. `contain` is generalised to forward arguments: `<A extends unknown[]>(name, kind, fn: (...a: A) => Promise<void>) => (...a: A) => Promise<void>`.
  - `BriefCommands.preflight(prefill?: PreflightPrefill): Promise<void>`. `askPreflight` passes `prefill.ref` as the ref prompt's `value`.

- [ ] **Step 1: Write failing tests.**
  - `context-go-to-problem.test.ts`:
    - On a match, `focus` is called before `select`, and `select` before `quickFix` (record the call order).
    - `line: 99` on a 10-line document selects `(9, …)`. `character: 500` on a 12-char line selects `(…, 12)`.
    - Nothing is called for: no active editor (Review Focus 3), scheme `untitled`, a different `relativeRef`, or an invalid arg (`{}`).
    - The `debug` log names the reason on a mismatch.
  - `scm-commands.test.ts`:
    - With two repositories, `reviewChanges("<repoB root>/src/x.ts")` calls `showQuickPick` zero times and diffs `repoB`.
    - It still calls the gated client.
    - `reviewChanges("/elsewhere/loose.ts")` and `reviewChanges()` with two repositories still show the Quick Pick (Review Focus 4).
    - A git API that rejects is reported, as today, with no unhandled rejection.
  - `extension.test.ts`, using its `cmd(f, id)` helper:
    - `nimbus.context.reviewChanges` is registered and passes the active editor's `fileName` through.
    - `nimbus.brief.preflight` with `{ref:"feat/x"}` pre-fills, while `{ref:5}` and `"x"` prompt empty, as from the palette.
  - `briefs-commands.test.ts`:
    - `preflight({ref:"feat/x"})` opens the ref prompt with `value: "feat/x"`.
    - An empty or dismissed answer still sends nothing.
    - `preflight()` opens it with no `value`.
  - `manifest-context.test.ts`:
    - Both `nimbus.context.goToProblem` and `nimbus.context.reviewChanges` are in `contributes.commands`.
    - Both have a `commandPalette` entry with `when: "false"`.
- [ ] **Step 2:** Run the five files. Expected: FAIL.
- [ ] **Step 3: Implement** the signatures above.
  - `real-context-view.ts` registers `nimbus.context.goToProblem` over real deps and adds the disposable to its `Disposable.from`.
  - `extension.ts` registers `nimbus.context.reviewChanges` as `() => scm.reviewChanges(<active editor's document.fileName>)`, reading the editor through the same window seam the other SCM registrations use.
  - `nimbus.brief.preflight` becomes `(arg) => briefCommands.preflight(parsePreflightPrefill(arg))`.
- [ ] **Step 4:** Run the five files plus `bun run typecheck`, `bun run lint` and `bun run check-settings-docs`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): goToProblem and repo-scoped reviewChanges commands, preflight prefill`.

---

### Task 3: Rows carry commands

**Files:**
- Modify: `src/context/signals.ts`, `src/context/snapshot.ts`, `src/context/real-context-view.ts` (`diagnosticsFor`, `gitSummaryFor`)
- Test: `test/unit/context-signals.test.ts`, `test/unit/context-signals-connectors.test.ts`, `test/unit/context-snapshot.test.ts`, `test/unit/context-row-commands.test.ts` (new: the drift guard)

**Interfaces:**
- Consumes: `ROW_COMMAND_IDS`, `validateInbound` (Task 1).
- Produces:
  - `interface RowCommand { readonly id: string; readonly args?: readonly unknown[] }`
  - `SignalRow.command?: RowCommand`
  - `DiagnosticSummary.character: number`
  - `GitSummary.repoRoot: string | undefined` (filled from `repo.rootPath`, never rendered)

- [ ] **Step 1: Write failing tests.**
  - A problem row for `{line:4, character:2}` on path `src/a.ts` carries `{id: "nimbus.context.goToProblem", args: [{ref:"src/a.ts", line:4, character:2}]}`.
  - The branch row and `Detached HEAD` carry `{id: "nimbus.branchView.focus"}` with no `args` key.
  - The uncommitted row carries `{id: "nimbus.context.reviewChanges"}`.
  - Each Sources row carries `{id: "nimbus.connectorsView.focus"}`.
  - Blame and related rows have no `command` key (`expect("command" in row).toBe(false)`).
  - **Drift guard** (`context-row-commands.test.ts`):
    - Build a fixture snapshot and deps with an error, a warning, a branch with uncommitted files and a degraded connector. Collect every `SIGNAL_CATALOG` signal.
    - Assert each of those rows is present, so the guard cannot pass vacuously.
    - For every row with a `command`, assert `validateInbound({type:"run", command: id, args: args ?? []}).kind === "run"`.
    - Task 5 extends this fixture with the branch row.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.** Set the command fields in `problemsSection`, `gitSection` and `connectorsSection`, using `ROW_COMMAND_IDS`. Fill `character` from `d.range.start.character` and `repoRoot` from `repo.rootPath`. Update the existing fixtures that construct `DiagnosticSummary` / `GitSummary`.
- [ ] **Step 4:** Run `bun run test` and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): signal rows carry the command they open`.

---

### Task 4: Render clickable rows; offers and rows share `data-args`; preflight offer prefill

**Files:**
- Modify: `src/context/offers.ts`, `src/context/webview/render.ts`, `src/context/webview/main.ts`, `src/context/webview/styles.css`
- Test: `test/unit/context-render.test.ts` (its `Offer` fixture near L108 uses `target:`), `test/unit/context-offers.test.ts`, `test/unit/context-webview-listener.test.ts` (`WITH_OFFER` near L45 and the `dataset["target"]` read near L272 move to `args` / `data-args`), `test/unit/context-row-commands.test.ts`

**Interfaces:**
- Consumes: `SignalRow.command` (Task 3), `isValidRef` (Task 1).
- Produces: `Offer.args?: readonly unknown[]` replaces `Offer.target`. EditorTarget briefs carry `[target]`. Preflight carries `[{ref: branch}]` when `isValidRef(branch)`, and no `args` key otherwise.

- [ ] **Step 1: Write failing tests.**
  - `context-render.test.ts`:
    - A row with a command renders `<button class="row-action" data-command="…" data-args="…">` inside `<li class="row">`, with the detail span inside the button.
    - A row without one renders exactly as before (snapshot the old string).
    - For a label `<img onerror=x>` and args containing `"><script>`, the output contains no unescaped `<img` or `<script`, and `JSON.parse(unescape(data-args))` equals the original args.
  - `context-offers.test.ts`:
    - Replace `target` reads with `args`.
    - Preflight has `args: [{ref:"feat/x"}]` on branch `feat/x`.
    - It has no `args` key on a detached HEAD, on a 256-char branch, and on a branch containing `\n`.
    - A branch `a"b<c&d` round-trips (Review Focus 2).
  - `context-webview-listener.test.ts`:
    - Clicking a `button.row-action` posts `{type:"run", command, args}` with the parsed args.
    - Clicking an offer still posts its args.
    - A click on a plain `li.row` posts nothing.
  - `context-row-commands.test.ts`: the drift guard gains offers. Every offer from `offersFor` passes `validateInbound`, over a snapshot with a branch and one with a detached HEAD (so preflight is checked with and without `args`).
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `renderRow(row: SignalRow)` emits the button when `row.command` is set, escaping every attribute with `escapeHtml`, args as `JSON.stringify(row.command.args ?? [])`.
  - `renderOffers` emits `data-args` instead of `data-target`.
  - `main.ts`' click handler matches `button.offer, button.row-action` and posts `JSON.parse(dataset.args ?? "[]")`.
  - Add `.row-action` CSS: no button chrome, full width, left-aligned, `cursor: pointer`, hover `var(--vscode-list-hoverBackground)`, `:focus-visible` outline `var(--vscode-focusBorder)`.
  - Update the comment in `offers.ts` that says the branch prefill "did not ship".
- [ ] **Step 4:** Run `bun run test`, `bun run typecheck`, `bun run lint` and `bun run build`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): clickable rows, shared data-args, Safe to deploy? branch prefill`.

---

### Task 5: The Your-branch row

**Files:**
- Create: `src/branch/context-row.ts` (pure: state + marks → `BranchRowInput`)
- Modify: `src/context/signals.ts` (`BranchRowInput`, `SignalDeps.branch`, `gitSection`), `src/context/real-context-view.ts` (deps, `branchChanged()` debouncer), `src/extension.ts` (wire the deps, call `branchChanged()` from `branchWatcher.onChange` and after `handledStore.mark` / `unmark` in `setThreadHandled`)
- Test: `test/unit/branch-context-row.test.ts` (new), `test/unit/context-signals.test.ts`, `test/unit/context-row-commands.test.ts`, `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: `leftCount` (`src/branch/walkthrough.ts`), `prKeyOf` (`src/branch/handled.ts`), `ROW_COMMAND_IDS.branchView`.
- Produces:
  - In `signals.ts`: `interface BranchRowInput { readonly repoRoot: string; readonly branch: string; readonly pr?: { readonly number?: number; readonly state?: string }; readonly left?: number; readonly total?: number; readonly ci?: CiConclusion }` (import `CiConclusion` as a type only) and an **optional** `SignalDeps.branch?: () => BranchRowInput | undefined`. It is optional so the ~14 existing `signalDeps` literals in `context-controller.test.ts`, `context-signals-blame.test.ts` and `context-signals-related.test.ts` need no edit. Absent means no row.
  - In `context-row.ts`: `branchRowInput(s: BranchState, marks: (prKey: string) => HandledMarks): BranchRowInput | undefined`. Undefined unless `s.kind === "ready"`. `left` and `total` are present only when `s.reviews` is defined.
  - In `signals.ts`: `branchRowLabel(b: BranchRowInput): string | undefined`.
  - The returned view object gains `branchChanged(): void`. Update the `contextView` annotation in `extension.ts` (near L320, `vscode.Disposable & { recollect: () => void }`) to include it.

- [ ] **Step 1: Write failing tests.**
  - `branchRowLabel`, with these exact strings:
    - `{pr:{number:142}, left:5, total:7, ci:"failure"}` → `PR #142 · 5 comments left · CI ✗`
    - `left:1` → `1 comment left`
    - `left:0, total:3` → `no comments left`
    - `total:0` → no comment part
    - `{pr:{state:"open"}}` with no number → `PR open`
    - `{ci:"success"}` → `CI ✓`
    - `running` → `CI running`, `cancelled` → `CI cancelled`
    - `unknown` → no CI part
    - nothing to say → `undefined`
  - `gitSection`:
    - The row is appended after the branch and uncommitted rows with `{id:"nimbus.branchView.focus"}`.
    - There is no row when `deps.branch` is absent, when `deps.branch()` is undefined (an idle watcher or no git, Review Focus 5), when `repoRoot` differs from `snapshot.git.repoRoot`, when `branch` differs from `snapshot.git.branch`, or when the label is undefined.
  - `branchRowInput`:
    - `idle` → undefined.
    - `ready` with a PR and reviews computes `left`/`total` through the supplied marks (one thread marked → `left` one less).
    - `ready` with no reviews has no `left` key.
  - The drift guard fixture gains a branch row, and the guard still passes.
  - `extension.test.ts`: the deps handed to `registerContextView` include a `branch` accessor returning the watcher's row input. After a `branchWatcher` change and after `nimbus.branch.markHandled`, `branchChanged` is called. Spy on the returned view's `branchChanged`, or check the extension's existing context-view seam. If neither is reachable through the fixture, assert the wiring through `branchRowInput`'s call and say so in the commit.
  - Not unit-tested: the `branchChanged` debouncer's coalescing. The stub discards the webview provider, so `collect()` never runs in a unit test. The debouncer is the existing `createDebouncer` (covered by `context-debounce.test.ts`), and `branchChanged` must call only that debouncer's `trigger()`, never `controller.invalidate*`. Check it in review and in the F5 pass.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement** to the signatures.
  - The CI glyphs are `✓` for success and `✗` for failure.
  - `extension.ts` passes `branch: () => branchRowInput(branchWatcher.current(), (k) => handledStore.marks(k))`. `branchWatcher` and `handledStore` are already created before `registerContextView`.
  - `branchChanged` uses a new `createDebouncer(DEBOUNCE_MS.editor, recollect)`, disposed with the others.
- [ ] **Step 4:** Run `bun run test`, `bun run typecheck` and `bun run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): Your-branch row — PR, comments left, CI`.

---

### Task 6: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (context-panel paragraph: rows act, the two new commands; the `src/branch/` file list gains `context-row.ts`), `docs/architecture.md` (`src/context/`: the row allowlist table, the rebuild-and-reject validators, the accepted focus loss on repaint, the branch-row repo/branch match), `docs/ROADMAP.md` (remove *Context-panel rows that act* and the Your-branch *A context-panel row* sub-item)

- [ ] **Step 1:** Make the doc edits. The spec and this plan stay until the work ships, then are deleted per CLAUDE.md.
- [ ] **Step 2:** Run the full gate with the `verify-extension` skill: `bun run test`, `typecheck`, `lint`, `check-settings-docs`, `build`, `check-bundle`, `check-vsix-contents`. Expected: all green.
- [ ] **Step 3: Commit** `docs: context-panel rows that act`.
- [ ] **Step 4:** Note for the PR description: the real-editor F5 pass is still owed. It should drive each row once, the branch row against a branch with a PR, and the preflight prefill through the gate.
