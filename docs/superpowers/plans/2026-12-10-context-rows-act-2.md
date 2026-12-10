# More Context-Panel Rows That Act — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** History, Related and Sources rows in the ambient context panel act on click, through host-held actions the webview can only name by key.

**Architecture:** Collected `SignalRow`s carry a host-side `RowAction`; at the post boundary each section is stripped to a wire form carrying only `actionKey = "<sectionId>:<rowIndex>"`, and a per-generation action table resolves `{ type: "act", generation, key }` back to the action. The four existing row commands migrate onto the same path; `{ type: "run" }` is left to brief offers. Related gains file/url actions behind `resolveContained` (at build and at click); Sources reveals its connector via a `TreeView` created for the Connectors view.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), VS Code API 1.95, Vitest, Biome.

**Spec:** `docs/superpowers/specs/2026-12-10-context-rows-act-2-design.md`

## Global Constraints

- `vscode` is imported only by `src/extension.ts` and `src/*/real-*.ts`; new logic lives in pure modules with injected deps.
- No new VS Code commands: `url`, `file`, `connector` actions are dispatched in the view's own code.
- The webview never receives a URL, an absolute path or a repository root from an action.
- URLs: `safeExternalUrl` (`src/branch/safety.ts`) — http/https only — when built and again at the click.
- Files: `safeRepoPath` before join; `resolveContained` (`src/scm/contain-path.ts`) when built and again at the click; open the returned `target`.
- `rawMeta.excerptStartLine` is 1-based: a safe integer ≥ 1 → 0-based `n - 1`; anything else → line 0.
- No new Gateway calls and nothing reaching `agentInvoke`/`askStream`; `test/unit/egress-choke-point.test.ts` stays green.
- No `any`; Biome; LF line endings.

## Review Focus

1. **A stale index line past the end of the file** (the live index was stale on 2026-12-10) — opening must land on the last line, never throw. Pinned in Task 3 (`openFile` clamps to `lineCount - 1`).
2. **Windows paths**: `rawMeta.repoRoot` is `C:\\…` with backslashes, `rawMeta.file` uses `/`, and drive-letter case can differ from the git extension's `rootPath` — the same-repository check must compare with `sameFile` after `realpath`. Pinned in Task 5.
3. **A click on a button painted before the panel was paused, disabled or disposed** — rejected and logged, no command runs, no throw. Pinned in Task 3.
4. **A cached History/Related section reused in a later generation** — its row still acts. Pinned in Task 1.
5. **An item from a different repository in a multi-root window** (its `rawMeta.repoRoot` is another root) — dropped, not mapped onto this repository by joining paths. Pinned in Task 5.

---

### Task 1: Pure row actions and the action table

**Files:**
- Create: `src/context/row-actions.ts`
- Test: `test/unit/context-row-actions.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type RowAction =
    | { kind: "url"; url: string }
    | { kind: "file"; root: string; relPath: string; line: number } // line is 0-based
    | { kind: "connector"; serviceId: string }
    | { kind: "command"; id: string; args?: readonly unknown[] };
  export interface WireSignalRow { label: string; detail?: string; iconId?: string; actionKey?: string }
  export type WireSignalSection = Omit<SignalSection, "rows"> & { rows: readonly WireSignalRow[] };
  export function actionKey(sectionId: string, rowIndex: number): string; // `${sectionId}:${rowIndex}`
  export function toWireSection(section: SignalSection): WireSignalSection;
  export function urlAction(raw: string | null | undefined): RowAction | undefined; // via safeExternalUrl
  export function lineFromIndex(raw: unknown): number; // 1-based in, 0-based out, else 0
  export interface ActionTable {
    render(generation: number, sections: readonly SignalSection[]): void;
    section(generation: number, section: SignalSection): void;
    clear(): void;
    resolve(generation: number, key: string): RowAction | undefined;
  }
  export function createActionTable(): ActionTable;
  ```
- `SignalRow` (in `signals.ts`) gains `readonly action?: RowAction` in Task 2; until then the test builds sections by casting a literal through `SignalSection` with an `action` field — Task 2 removes `command`.

- [ ] **Step 1: Write the failing tests**

  - `toWireSection` maps `action` → `actionKey: "related:1"` for row 1, drops `action`, keeps `label`/`detail`/`iconId`, and `JSON.stringify(toWireSection(s))` contains neither the url `https://example.test/x`, nor `/repo`, nor `src/a.ts` from a `file` action.
  - Identical sections → `JSON.stringify` equal across two calls (deterministic keys).
  - `urlAction("javascript:alert(1)")`, `urlAction("command:x")`, `urlAction("file:///etc/passwd")`, `urlAction("")`, `urlAction(null)` → `undefined`; `urlAction("https://github.com/o/r/pull/1")` → `{ kind: "url", url: "https://github.com/o/r/pull/1" }`.
  - `lineFromIndex(184)` → `183`; `lineFromIndex(1)` → `0`; `lineFromIndex(0)`, `(-3)`, `(1.5)`, `("7")`, `(undefined)`, `(Number.MAX_SAFE_INTEGER + 2)` → `0`.
  - Table: after `render(5, [problems(with action), related(with action)])`, `resolve(5, "related:0")` returns the action and `resolve(4, "related:0")` → `undefined`; `section(5, blame)` adds `blame:0` and keeps `problems:0`; `section(4, blame)` (stale) changes nothing; a later `render(6, …)` drops gen-5 keys; `clear()` → every `resolve` undefined; a row without an action has no key (`resolve(5, "problems:1")` undefined).
  - **Review Focus 4:** the same section object passed to `render(5, …)` and then `render(6, …)` resolves `"related:0"` at generation 6.

- [ ] **Step 2: Run** `bunx vitest run test/unit/context-row-actions.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement `src/context/row-actions.ts`** with the interfaces above. The table holds `{ generation, map: Map<string, RowAction> }`; `section` deletes that section id's previous keys before adding.
- [ ] **Step 4: Run the test** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): host-held row actions and the per-generation action table`

---

### Task 2: Protocol, signals, render and webview move onto `act`

**Files:**
- Modify: `src/context/protocol.ts`, `src/context/signals.ts` (rows at :164-224 and :387), `src/context/webview/render.ts` (:32-46), `src/context/webview/main.ts` (onClick), `src/context/controller.ts` (only the `post` message types)
- Test: `test/unit/context-protocol.test.ts`, `test/unit/context-row-commands.test.ts`, `test/unit/context-render.test.ts`, `test/unit/context-webview-listener.test.ts`, signal tests that assert `command`

**Interfaces:**
- Consumes: Task 1's `RowAction`, `WireSignalSection`, `toWireSection`.
- Produces:
  - `SignalRow.command` is replaced by `SignalRow.action?: RowAction`; the four existing rows use `{ kind: "command", id: ROW_COMMAND_IDS.x, args? }` (goToProblem keeps its `ProblemTarget` arg).
  - `ExtensionToContextView` render/section carry `WireSignalSection`.
  - `ContextViewToExtension` gains `{ type: "act"; generation: number; key: string }`.
  - `InboundResult` gains `{ kind: "act"; generation: number; key: string }`.
  - `allowedCommandIds()` returns brief commands only; `ROW_COMMAND_IDS` stays exported (signals uses it), but `checkArgs` no longer handles row commands.
  - `render.ts` writes `<button class="row-action" data-key="<escaped key>">` for a row with `actionKey`.

- [ ] **Step 1: Write the failing tests**
  - Protocol: `validateInbound({ type: "act", generation: 3, key: "related:0" })` → `{ kind: "act", generation: 3, key: "related:0" }`; rejected: `key: 5`, `key: ""`, key over 64 chars, `generation: "3"`, `generation: -1`, `generation: 1.5`, an extra `url` field (ignored and not copied — the result has exactly three keys), and `{ type: "run", command: "nimbus.context.goToProblem", args: [...] }` → rejected `command not allowlisted`.
  - Row commands test: rewrite `test/unit/context-row-commands.test.ts`'s "every clickable row" describe to assert every actionable row in the fixture yields a `command` action whose `id` is one of `ROW_COMMAND_IDS` and whose `goToProblem` arg passes `parseProblemTarget`; keep the vacuity guard (`>= 6` actionable rows).
  - Render: a wire row with `actionKey: "git:0"` renders `data-key="git:0"` and no `data-command`/`data-args`; a key containing `"` is escaped.
  - Webview listener: clicking a `button.row-action[data-key]` posts `{ type: "act", generation: <current render generation>, key }`; an offer button still posts `{ type: "run", command, args }`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/context-protocol.test.ts test/unit/context-row-commands.test.ts test/unit/context-render.test.ts test/unit/context-webview-listener.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the changes above. The controller keeps posting internal `SignalSection`s through `deps.post`; `ExtensionToContextView` gets an internal twin `HostToContextView` (same shape with `SignalSection`) for the controller's `post`, and the wire type uses `WireSignalSection` — the conversion happens in Task 3.
- [ ] **Step 4: Run** the four tests plus `bunx vitest run test/unit/context-signals*.test.ts test/unit/context-controller.test.ts` and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `refactor(context): rows name a host-held action by key, not a command`

---

### Task 3: The view resolves and runs actions

**Files:**
- Modify: `src/context/row-actions.ts` (executor), `src/context/real-context-view.ts` (post boundary, message handling, paused/dispose)
- Test: `test/unit/context-row-actions.test.ts` (executor), `test/unit/context-real-view.test.ts` (new: `registerContextView` against the aliased `vscode` stub — no test drives it today, `extension.test.ts` only wires it)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces:
  ```ts
  export interface RowActionDeps {
    executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
    openExternal(url: string): Promise<boolean>;
    realpath(p: string): Promise<string | undefined>;
    openFile(absPath: string, line: number): Promise<void>; // clamps line to the document
    revealConnector(serviceId: string): Promise<void>;
    warn(message: string): void;
  }
  export async function runRowAction(action: RowAction, deps: RowActionDeps): Promise<void>;
  ```
  - `url`: re-check `safeExternalUrl`; `openExternal` false → `warn("Nimbus: the browser could not be opened.")`.
  - `file`: `safeRepoPath(root, relPath)`, then `resolveContained(realpath, root, abs)`; only `ok` opens `target`; `secret` → `warn("Nimbus: that file looks like a secret — not opened.")`; `outside`/`unresolved`/unsafe → `warn("Nimbus: that file is no longer inside this repository.")`.
  - `connector`: `revealConnector(serviceId)`.
  - `command`: `executeCommand(id, ...(args ?? []))`.
- `real-context-view.ts`: one `createActionTable()`; the controller's `post` callback records `render`/`section` into the table and posts `toWireSection` versions; the `paused` post and `onDidDispose` call `table.clear()`; an `act` message resolves through the table — `undefined` → `log.warn("context panel: no action for <key> at generation <n>")`; otherwise `runRowAction`, errors logged. `openFile` is `vscode.open` on `Uri.file(target)` with `selection` at `min(line, doc.lineCount - 1)`; `revealConnector` is injected from `extension.ts` (Task 6), defaulting to focusing `nimbus.connectorsView`.

- [ ] **Step 1: Write the failing tests**
  - Executor: `javascript:` url action (forged past the builder) → no `openExternal`, warns; `file` where `realpath` maps the path to `/outside/x` → no `openFile`, warns "no longer inside"; to `/repo/.env` → warns "secret"; `relPath: "../x"` and `"/etc/passwd"` → no `realpath` call at all; `ok` → `openFile("/repo/src/a.ts", 183)`; `openExternal` → `false` warns.
  - **Review Focus 1:** the real `openFile` given line 10,000 on a 3-line document selects line 2 (stub document `lineCount: 3`).
  - **Review Focus 3:** after the view posts `paused`, an `act` for a key that was valid before → no `executeCommand`, one `warn` log; after `onDidDispose`, same.
  - Every message the view posts to the webview, serialised, contains no `"kind":"file"`, `"kind":"url"` or the repository root.
- [ ] **Step 2: Run** the two test files — Expected: FAIL.
- [ ] **Step 3: Implement** the executor and the wiring.
- [ ] **Step 4: Run** the tests and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): the view resolves row keys and runs their actions`

---

### Task 4: History rows open the PR and the ticket

**Files:**
- Modify: `src/context/signals.ts` (`blameSection`, ~:268-271)
- Test: `test/unit/context-signals-blame.test.ts`

**Interfaces:** Consumes Task 1's `urlAction`.

- [ ] **Step 1: Write the failing test** — a peek with `pr: { label: "PR #42", url: "https://github.com/o/r/pull/42" }` and `ticket: { label: "ABC-1", url: "https://jira.example/browse/ABC-1" }` gives those rows `action: { kind: "url", url: … }`; a `javascript:` ticket url gives the ticket row no action; author and commit rows have none.
- [ ] **Step 2: Run** `bunx vitest run test/unit/context-signals-blame.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** with `urlAction(fields.pr.url)`, spread only when defined.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): History rows open their PR and ticket`

---

### Task 5: Related rows open the code or the item

**Files:**
- Modify: `src/context/signals.ts` (`SignalDeps`, `relatedSection`, the `related` `cacheKey`), `src/context/real-context-view.ts` (inject the new deps)
- Test: `test/unit/context-signals-related.test.ts`

**Interfaces:**
- Consumes: Task 1's `urlAction`, `lineFromIndex`; `resolveContained`, `safeRepoPath`, `sameFile` (`src/briefs/params.ts`).
- Produces: `SignalDeps.files?: { realpath(p: string): Promise<string | undefined>; hasGitDir(dir: string): Promise<boolean> }` — absent means items with `rawMeta.file` are listed without an action. Real: `fs.promises.realpath` (undefined on error) and `stat(join(dir, ".git"))` succeeding (file or directory — a worktree's `.git` is a file).

Rules, applied to an item with a string `rawMeta.file` when `snapshot.git.repoRoot` and `files` are present:
1. If `rawMeta.repoRoot` is a string and `sameFile(realpath(it), realpath(snapshot root))` is false → **drop**.
2. If `safeRepoPath(root, file)` is undefined → **drop**.
3. If any directory strictly between the root and the file has `hasGitDir` true → **drop** (nested checkout).
4. `resolveContained`: `outside` → **drop**; `secret` or `unresolved` → **keep, no action** (no URL fallback); `ok` → `{ kind: "file", root, relPath: file, line: lineFromIndex(rawMeta.excerptStartLine) }`.

An item without `rawMeta.file`: `urlAction(i.canonicalUrl ?? i.url)`. Self-exclusion and the `(name, file|service)` dedupe stay as they are. The `related` cache key becomes `` `${s.git?.repoRoot ?? ""}\u0000${s.path}:${s.selection ?? ""}` ``.

- [ ] **Step 1: Write the failing tests** (fake `files` over an in-memory map; root `/repo`)
  - An item `file: ".claude/worktrees/wt/src/a.ts"` where `hasGitDir("/repo/.claude/worktrees/wt")` is true → not listed.
  - **Review Focus 5:** an item with `repoRoot: "/other"` → not listed.
  - **Review Focus 2:** `repoRoot: "C:\\Repo"` against a snapshot root `c:\\repo` whose realpaths differ only in case → listed (use `sameFile`).
  - `file: "src/a.ts"`, `excerptStartLine: 12` → `action: { kind: "file", root: "/repo", relPath: "src/a.ts", line: 11 }`.
  - A symlink resolving outside → not listed; to `.env` → listed with no action, even with a `url` present.
  - No `rawMeta.file`, `canonicalUrl: "https://github.com/o/r/pull/3"` and `url: "https://x"` → url action uses `canonicalUrl`; `javascript:` both → no action.
  - `files` absent → the file item listed with no action.
  - Two snapshots, same path and selection, different `git.repoRoot` → different `cacheKey`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/context-signals-related.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the rules and inject `files` from `real-context-view.ts`.
- [ ] **Step 4: Run** the test and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): Related rows open the code in this repository, or the item's link`

---

### Task 6: Sources rows reveal their connector

**Files:**
- Modify: `src/vscode-shim.ts` (`TreeDataProviderLike.getParent?`, `TreeViewLike`, `WindowApi.createTreeView`), `test/unit/vscode-stub.ts`, `src/sidebar/tree-view.ts` (`createDataView` parent map, `applyThemeIcons` forwards `getParent`), `src/connectors/rows.ts` (`id: "connector:<serviceId>"`), `src/connectors/connectors-view.ts` (keep last root rows; `rowFor(serviceId)`), `src/context/signals.ts` (`connectorsSection` action), `src/extension.ts` (create the Connectors view with `createTreeView`, out of the `sidebarViews` loop; pass `revealConnector` to `registerContextView`)
- Test: `test/unit/sidebar-views.test.ts`, `test/unit/connectors-view.test.ts`, `test/unit/context-signals-connectors.test.ts`, `test/unit/extension.test.ts`

**Interfaces:**
- Produces: `SidebarView.getParent?(item: SidebarItem): SidebarItem | undefined`; `ConnectorsView.rowFor(serviceId: string): Promise<SidebarItem | undefined>` (loads the root once if never loaded); `revealConnector(serviceId)` in `extension.ts`: `executeCommand("nimbus.connectorsView.focus")`, then `treeView.reveal(row, { select: true, focus: true })` when `rowFor` finds one.
- `connectorsSection` rows: `action: { kind: "connector", serviceId: name }`.

- [ ] **Step 1: Write the failing tests**
  - `createDataView` with `loadChildren`: after loading root → connector → group, `getParent(group) === connector`, `getParent(leaf) === group`, `getParent(connector) === undefined`; `applyThemeIcons(view).getParent` is the same function.
  - `connectorToItem` gives `id: "connector:github"`.
  - `rowFor("github")` returns the row with that id; `rowFor("absent")` → undefined; called before any `getChildren`, it loads the root once.
  - `connectorsSection` with `names: ["github"]` → row action `{ kind: "connector", serviceId: "github" }`.
  - Extension: `revealConnector("github")` focuses the view and calls the stub `TreeView.reveal` with the `connector:github` row; for an absent id it focuses only.
- [ ] **Step 2: Run** the four test files — Expected: FAIL.
- [ ] **Step 3: Implement.** The stub's `createTreeView` returns `{ reveal: vi.fn(), dispose }`-shaped object recorded for assertions.
- [ ] **Step 4: Run** them and `bun run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(context): Sources rows reveal their connector in the Connectors view`

---

### Task 7: Docs and the full gate

**Files:**
- Modify: `docs/architecture.md` (the `src/context/` section: row actions, the key scheme, the table lifecycle, Related's repository rules), `CLAUDE.md` (the context panel's "Rows act" sentence: History, Related, Sources reveal; the webview names a key), `docs/ROADMAP.md` (remove the *More context-panel rows that act* entry)

- [ ] **Step 1: Edit the three docs** as above. The spec and plan stay until the real-editor pass, as before.
- [ ] **Step 2: Run the full gate** `bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` — Expected: all pass.
- [ ] **Step 3: Commit** `docs: context-panel rows that act — History, Related, Sources`
