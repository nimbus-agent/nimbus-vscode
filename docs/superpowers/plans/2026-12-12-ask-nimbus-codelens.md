# Ask Nimbus CodeLens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An "Ask Nimbus" lens above each function, plus *Attach Enclosing Function to Ask*, both attaching the function's current text to Ask as a `selection` attachment.

**Architecture:** Pure `src/codelens/symbols.ts` (which functions, re-match at click, line slicing, arg parsing) and `src/codelens/commands.ts` (the two command flows over injected deps); one new adapter `src/codelens/real-code-lens.ts` (provider, symbol fetch + conversion, the setting toggle write); wiring in `src/extension.ts` sharing one attach helper with `nimbus.attachSelectionToAsk`.

**Tech Stack:** TypeScript (strict), VS Code extension API ≥ 1.95, Vitest with `vscode` aliased to `test/unit/vscode-stub.ts`.

**Spec:** `docs/superpowers/specs/2026-12-12-ask-nimbus-codelens-design.md`

## Global Constraints

- Strict TS, no `any`, `exactOptionalPropertyTypes` (absent key, never `undefined` value), `noUncheckedIndexedAccess`.
- `vscode` imported only by `src/extension.ts` and `real-*.ts` adapters — the new adapter makes ten files.
- No new outbound path; no `EgressKind`; nothing in `src/codelens/` calls `agentInvoke` / `askStream`.
- Lines are zero-based internally, **one-based** in the attachment (`startLine + 1`, `endLine + 1`).
- Provider selector `{ scheme: "file" }`.
- Lens title exactly `$(comment-discussion) Ask Nimbus`.
- Setting `nimbus.codeLens.enabled`, boolean, default `true`, description exactly: `Show an 'Ask Nimbus' link above each function, which attaches it to Ask. Needs a language extension that provides document symbols.`
- Messages exactly: `Nimbus: that file can no longer be read.` · `Nimbus: that function is no longer in this file.` · `Nimbus: that function is empty.` · `Nimbus: open a file first.` · `Nimbus: only files on disk can be attached this way.` · `Nimbus: the cursor is not inside a function.`
- Quick-menu labels exactly `$(eye-closed) Hide Ask Nimbus lenses` (on) / `$(eye) Show Ask Nimbus lenses` (off), both running `nimbus.toggleCodeLens`.
- Run tests with `bun run test` / `bunx vitest run <file>`, never `bun test`. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A stale lens clicked after an edit above it** — the function moved down N lines and the lens hasn't refreshed: the user expects that function, not whatever now sits at the old lines. Pinned by Task 1's `rematch` "moved out of range but unique" and Task 2's `attachFromLens` using the re-matched range.
2. **CRLF files** — the attached text must keep the file's own line endings and lose nothing at the last line. Pinned by Task 1's `wholeLines` CRLF and no-final-newline cases.
3. **A language with no symbol provider, or one that throws** — no lenses, no toast. Pinned by Task 3's throwing / `undefined` provider tests.
4. **A workspace that overrides `nimbus.codeLens.enabled`** — Hide from the quick menu must still hide. Pinned by Task 1's `pickWriteLevel` and Task 3's toggle test.
5. **Unsaved edits** — the click must attach the live buffer, not disk. Pinned by Task 2 (`readText` is the live-buffer read; wiring in Task 4 uses `workspace.openTextDocument`, which returns the open buffer).

---

### Task 1: Pure symbol logic — `src/codelens/symbols.ts`

**Files:**
- Create: `src/codelens/symbols.ts`
- Test: `test/unit/codelens-symbols.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type FunctionKind = "function" | "method" | "constructor";
  export type SymbolKindName = FunctionKind | "other";
  export interface SymbolNode {
    readonly name: string; readonly kind: SymbolKindName; readonly container: string;
    readonly startLine: number; readonly endLine: number; // zero-based, inclusive
    readonly children: readonly SymbolNode[];
  }
  export interface FunctionCandidate {
    readonly name: string; readonly kind: FunctionKind; readonly container: string;
    readonly startLine: number; readonly endLine: number;
  }
  export interface LensArg extends FunctionCandidate { readonly path: string }
  export function collectCandidates(nodes: readonly SymbolNode[]): FunctionCandidate[];
  export function enclosingFunction(candidates: readonly FunctionCandidate[], line: number): FunctionCandidate | undefined;
  export function rematch(candidates: readonly FunctionCandidate[], recorded: FunctionCandidate): FunctionCandidate | undefined;
  export function wholeLines(text: string, startLine: number, endLine: number): string;
  export function parseLensArg(value: unknown): LensArg | undefined;
  export type WriteLevel = "workspaceFolder" | "workspace" | "global";
  // workspaceFolder only when the read was scoped to a resource: an unscoped inspect() never
  // populates workspaceFolderValue, and an unscoped WorkspaceFolder write throws.
  export function pickWriteLevel(inspected: { workspaceFolderValue?: unknown; workspaceValue?: unknown } | undefined, scoped: boolean): WriteLevel;
  ```

Helper for the tests: `n(name, kind, container, start, end, children = [])` builds a `SymbolNode`; `c(name, kind, container, start, end)` a `FunctionCandidate`.

- [ ] **Step 1: Write the failing tests**

`collectCandidates`:
- `[]` → `[]`.
- Tree `class A (0–20)` with children `method m (1–5)` [child `function inner (2–3)`] and `constructor A (6–8)`; top-level `function f (22–30)`; `other v (31–31)` → `[c("m","method","A",1,5), c("A","constructor","A",6,8), c("f","function","",22,30)]` (inner dropped, class and variable never candidates).
- Flat shape, same symbols as siblings with `children: []` (containers as given: m/A in "A", inner in "m", f in "") → the same three candidates.
- Identical ranges `function a (0–3)`, `function b (0–3)` → `[c("a","function","",0,3)]`.
- `function a (0–0)`, `function b (0–2)` → `[c("b","function","",0,2)]` (a contained in b).
- Shared boundary `a (0–4)`, `b (4–9)` → both, in that order.
- Output order is document order: input `f (22–30)` before `g (1–2)` → `[g, f]`.

(No lens-dedupe helper: after containment no two candidates can share a start line — the shorter is always contained in the longer — so one lens per candidate is already one per line.)

`enclosingFunction` over `[a(0–4), b(4–9)]`: line 2 → a; line 0 → a; line 4 → b; line 9 → b; line 10 → `undefined`; `[]`, line 0 → `undefined`.

`rematch`:
- `[c("init","method","A",10,15), c("init","method","B",900,905)]`, recorded `A.init 10–15` → `A.init (10–15)`.
- `[c("init","method","A",12,17)]`, recorded `A.init 40–45` → `A.init (12–17)` (no overlap, unique key).
- `[c("f","function","",0,3), c("f","function","",10,20)]`, recorded `f 2–12` → `(0–3)` (both overlap; |0−2|=2 < |10−2|=8).
- `[c("f","function","",3,6), c("f","function","",7,9)]`, recorded `f 5–8` → `(3–6)` (both overlap, distance 2 each, earlier wins).
- `[c("f","function","",0,3), c("f","function","",10,20)]`, recorded `f 50–55` → `undefined`.
- `[c("init","method","B",900,905)]`, recorded `A.init 10–15` → `undefined`.
- `[c("g","function","",10,15)]`, recorded `f 10–15` → `undefined`.
- `[c("f","method","",10,15)]`, recorded function `f 10–15` → `undefined`.

`wholeLines`: `("a\nb\nc",1,2)` → `"b\nc"`; `("a\r\nb\r\nc\r\n",0,1)` → `"a\r\nb\r\n"`; `("one",0,0)` → `"one"`; `("a\nb\n",1,1)` → `"b\n"`; `("a\nb",1,7)` → `"b"` (end clamps).

`parseLensArg`: `{path:"/p/a.ts",name:"f",kind:"function",container:"",startLine:1,endLine:3}` → equal object; each of: missing `path`; `kind:"class"`; `startLine:"1"`; `endLine` < `startLine`; `startLine:-1`; `startLine:1.5`; `null`; `"x"` → `undefined`.

`pickWriteLevel`: (`{workspaceFolderValue:false, workspaceValue:true}`, scoped `true`) → `"workspaceFolder"`; same, scoped `false` → `"workspace"`; (`{workspaceValue:false}`, `true`) → `"workspace"`; (`{}`, `true`) → `"global"`; (`undefined`, `false`) → `"global"`.

- [ ] **Step 2: Run — expect FAIL (module not found)**

Run: `bunx vitest run test/unit/codelens-symbols.test.ts`

- [ ] **Step 3: Implement `src/codelens/symbols.ts`**

`collectCandidates`: flatten the tree depth-first (every node, any kind, gather function kinds), stable-sort by `startLine` asc then `endLine` desc, then keep a candidate only if no already-kept candidate has `kept.startLine <= c.startLine && c.endLine <= kept.endLine`. Overlap in `rematch` is `c.startLine <= rec.endLine && rec.startLine <= c.endLine`. `wholeLines` walks `\n` positions (each kept line ends just after its `\n`, so `\r\n` survives). `enclosingFunction` returns the containing candidate with the greatest `startLine`. No `vscode` import.

- [ ] **Step 4: Run — expect PASS**

- [ ] **Step 5: Commit** — `feat(codelens): pure function-symbol selection and re-match`

---

### Task 2: Command flows — `src/codelens/commands.ts`

**Files:**
- Create: `src/codelens/commands.ts`
- Test: `test/unit/codelens-commands.test.ts`

**Interfaces:**
- Consumes: Task 1's `FunctionCandidate`, `rematch`, `enclosingFunction`, `wholeLines`, `parseLensArg`.
- Produces:
  ```ts
  export interface FunctionAttachDeps {
    candidates(path: string): Promise<readonly FunctionCandidate[]>; // live symbols, already collected
    readText(path: string): Promise<string>;                          // live buffer; rejects if unreadable
    activeEditor(): { path: string; scheme: string; line: number; text: string } | undefined;
    attach(path: string, startLine: number, endLine: number, text: string): void; // zero-based lines
    showError(message: string): void;
  }
  export function createFunctionAttachCommands(deps: FunctionAttachDeps): {
    attachFromLens(arg: unknown): Promise<void>;
    attachEnclosing(): Promise<void>;
  };
  ```

- [ ] **Step 1: Write the failing tests** (fake deps recording `attach` and `showError` calls)

- `attachFromLens` with a malformed arg (`{}`) → no `attach`, no `showError`, `candidates` never called.
- Text `"\n\n\nfunction f() {\n  return 1;\n}\n"`, candidates `[c("f","function","",3,5)]`, arg `{path:"/p/a.ts",name:"f",kind:"function",container:"",startLine:1,endLine:3}` → `attach("/p/a.ts", 3, 5, "function f() {\n  return 1;\n}\n")` (unique key, moved).
- `readText` rejects → `showError("Nimbus: that file can no longer be read.")`, no attach.
- No re-match (candidates `[]`) → `showError("Nimbus: that function is no longer in this file.")`.
- Matched lines are whitespace only (text `"\n   \n\n"`, candidate `f 0–1`, arg `f 0–1`) → `showError("Nimbus: that function is empty.")`.
- `attachEnclosing` on a whitespace-only function (editor text `"\n   \n\n"`, line 1, candidate `f 0–1`) → `"Nimbus: that function is empty."`.
- `attachFromLens` for a deleted file: `readText` rejects **and** `candidates` resolves `[]` → `"Nimbus: that file can no longer be read."` (not "no longer in this file") — pins the check order.
- `attachEnclosing` with `activeEditor()` undefined → `"Nimbus: open a file first."`; scheme `"untitled"` → `"Nimbus: only files on disk can be attached this way."`; line outside every candidate → `"Nimbus: the cursor is not inside a function."`; line 4 inside `f 3–5` with the text above → `attach("/p/a.ts", 3, 5, "function f() {\n  return 1;\n}\n")`, and `readText` not called (the editor's own text is used).

- [ ] **Step 2: Run — expect FAIL**

Run: `bunx vitest run test/unit/codelens-commands.test.ts`

- [ ] **Step 3: Implement** — `attachFromLens`: `parseLensArg` → `readText` (rejection → *can no longer be read*, stop) → `candidates` → `rematch` → `wholeLines` → empty check → `attach`. The read **must** come first: a deleted file also yields no symbols, and must report the read failure. `attachEnclosing`: editor → scheme → `candidates(editor.path)` → `enclosingFunction` → `wholeLines(editor.text, …)` → empty check → `attach`.

- [ ] **Step 4: Run — expect PASS**

- [ ] **Step 5: Commit** — `feat(codelens): attach-from-lens and attach-enclosing flows`

---

### Task 3: Adapter — `src/codelens/real-code-lens.ts`

**Files:**
- Create: `src/codelens/real-code-lens.ts`
- Modify: `test/unit/vscode-stub.ts` (add only what is missing — `Uri.file` already exists; `Range` takes two `Position`s only, so the adapter builds `new vscode.Range(new vscode.Position(l, 0), new vscode.Position(l, 0))`; `workspace.onDidChangeConfiguration` currently drops its handler and must record it (e.g. `workspace.configListeners`) so a test can fire it; `CodeLens` class `{ range, command }`; `SymbolKind` enum with real numeric values — `File=0, Module=1, Namespace=2, Package=3, Class=4, Method=5, Property=6, Field=7, Constructor=8, Enum=9, Interface=10, Function=11`, rest optional; `EventEmitter` `{ event, fire, dispose }`; `ConfigurationTarget { Global=1, Workspace=2, WorkspaceFolder=3 }`; `languages.registerCodeLensProvider` recording `lastCodeLensSelector` / `lastCodeLensProvider`; a settable `commands.executeCommand` result; `workspace.getConfiguration` returning `inspect` / `update` that tests can override)
- Test: `test/unit/codelens-real-code-lens.test.ts`

**Interfaces:**
- Consumes: Task 1's `SymbolNode`, `collectCandidates`, `pickWriteLevel`, `FunctionCandidate`.
- Produces:
  ```ts
  export function toSymbolNodes(raw: unknown): SymbolNode[]; // DocumentSymbol[] | SymbolInformation[] | undefined → nodes
  export function fetchFunctionCandidates(path: string, log: Logger): Promise<FunctionCandidate[]>;
  export function registerFunctionCodeLens(opts: { enabled: () => boolean; log: Logger }): { dispose(): void };
  export function toggleCodeLensSetting(resourcePath: string | undefined): Promise<void>; // the active file, scoping the read and write
  ```

- [ ] **Step 1: Write the failing tests**

- Registers with selector `{ scheme: "file" }`.
- `enabled: () => false` → `provideCodeLenses` returns `[]` and does not call `executeCommand`.
- Symbols `[DocumentSymbol-shaped {name:"f",kind:11,range:{start:{line:2},end:{line:6}},children:[]}]` for document fsPath `/p/a.ts` → one lens, range start line 2, `command.title === "$(comment-discussion) Ask Nimbus"`, `command.command === "nimbus.attachFunctionToAsk"`, `command.arguments` `[{path:"/p/a.ts",name:"f",kind:"function",container:"",startLine:2,endLine:6}]`.
- `toSymbolNodes` on a class (kind 4) `"A"` with a method (kind 5) child `"m"` → node m has `container: "A"`; on SymbolInformation-shaped `{name:"m",kind:5,containerName:"A",location:{range:{start:{line:1},end:{line:5}}}}` → `container: "A"`, `children: []`; on `undefined` → `[]`.
- `executeCommand` throws → `[]` and exactly one `log.debug` call; resolves `undefined` → `[]`.
- `onDidChangeCodeLenses` fires once for an event whose `affectsConfiguration("nimbus.codeLens.enabled")` is true and not for one where it is false (drive the stub's `onDidChangeConfiguration` handler).
- `toggleCodeLensSetting(undefined)` with `inspect` → `{workspaceValue: false}` and effective `get` false → `update("codeLens.enabled", true, ConfigurationTarget.Workspace)`; `toggleCodeLensSetting(undefined)` with `inspect` → `{}` and `get` true → `update("codeLens.enabled", false, ConfigurationTarget.Global)`; `toggleCodeLensSetting("/p/a.ts")` with `inspect` → `{workspaceFolderValue: false}`, `get` false → `getConfiguration` called with a resource and `update(…, true, ConfigurationTarget.WorkspaceFolder)`.

- [ ] **Step 2: Run — expect FAIL**

Run: `bunx vitest run test/unit/codelens-real-code-lens.test.ts`

- [ ] **Step 3: Implement** — fetch via `vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", vscode.Uri.file(path))`; detect a SymbolInformation by a `location` key. Map `SymbolKind.Function/Method/Constructor` to the names, everything else `"other"`. Lenses from `collectCandidates(nodes)`, one per candidate, at a zero-width range on `startLine` built from two `Position`s. The emitter listens to `vscode.workspace.onDidChangeConfiguration` and is disposed with the registration. The toggle reads `getConfiguration("nimbus", resource)` (resource = `Uri.file(resourcePath)` when given), writes `!get("codeLens.enabled", true)` at `pickWriteLevel(inspect("codeLens.enabled"), resourcePath !== undefined)`.

- [ ] **Step 4: Run — expect PASS**, then `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(codelens): lens provider adapter and setting toggle`

---

### Task 4: Wiring, quick menu, setting, manifest

**Files:**
- Modify: `src/extension.ts` (attach block near the `nimbus.attachSelectionToAsk` registration, ~line 1996; quick actions ~line 1640; provider registration beside `registerDiagnosticCodeActions` ~line 2072)
- Modify: `src/settings.ts` (`codeLensEnabled: () => cfg().get<boolean>("codeLens.enabled", true)`)
- Modify: `src/sidebar/quick-actions.ts` (deps gain `codeLensEnabled: () => boolean`; the toggle entry is appended after Logs)
- Modify: `package.json` (commands, menus, configuration), `README.md` settings table, `docs/settings.md`
- Test: `test/unit/quick-actions.test.ts`, `test/unit/settings.test.ts`, `test/unit/manifest-attachments.test.ts`, `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces: commands `nimbus.attachFunctionToAsk` (hidden), `nimbus.attachEnclosingFunctionToAsk` (*Attach Enclosing Function to Ask*), `nimbus.toggleCodeLens` (*Toggle Ask Nimbus Lenses*), all category `Nimbus`.

- [ ] **Step 1: Write the failing tests**

- `quick-actions.test.ts`: update the existing "four actions" test to five; with `codeLensEnabled: () => true` the fifth label is `$(eye-closed) Hide Ask Nimbus lenses`, with `false` it is `$(eye) Show Ask Nimbus lenses`, both `command === "nimbus.toggleCodeLens"`.
- `settings.test.ts`: `codeLensEnabled()` defaults to `true`, follows a configured `false`.
- `manifest-attachments.test.ts`: the three commands are declared with category `Nimbus`; `nimbus.attachFunctionToAsk` is `when: "false"` in the command palette; `nimbus.attachEnclosingFunctionToAsk` is in the palette with `when: "editorIsOpen"` and in `editor/context` with `when: "editorTextFocus && resourceScheme == file"`, group `nimbus@11`; `nimbus.toggleCodeLens` is not hidden; `nimbus.codeLens.enabled` is a boolean defaulting to `true` with the exact description.
- `extension.test.ts`: `nimbus.attachSelectionToAsk`'s existing tests still pass (the shared helper); `nimbus.attachEnclosingFunctionToAsk` with an untitled-scheme active editor shows `Nimbus: only files on disk can be attached this way.` (add a `scheme` option to `makeFixture`'s `activeEditor` if it has none); and the one-based end-to-end check — workspace `/home/dev/proj`, active editor `/home/dev/proj/src/a.ts` with text `"\n\n\nfunction f() {\n  return 1;\n}\n"`, cursor line 4, the stub's `executeCommand` returning `[{name:"f",kind:11,range:{start:{line:3},end:{line:5}},children:[]}]` → `nimbus.attachEnclosingFunctionToAsk` posts a chip labelled `src/a.ts` whose detail contains `lines 4-6` — the same shape the existing *attachSelectionToAsk* test asserts for a selection.

- [ ] **Step 2: Run — expect FAIL**

Run: `bunx vitest run test/unit/quick-actions.test.ts test/unit/settings.test.ts test/unit/manifest-attachments.test.ts test/unit/extension.test.ts`

- [ ] **Step 3: Implement**

In `extension.ts`: pass `codeLensEnabled: settings.codeLensEnabled` to `createQuickActions` (~line 1640); register `nimbus.toggleCodeLens` → `toggleCodeLensSetting(activeFilePath)` where `activeFilePath` is the active editor's `fileName` when its scheme is `file`; extract `attachSnapshot(fsPath, startLine0, endLine0, text)` from `attachSelectionToAsk` (`ensureChatController` → `ctl.attach({ kind: "selection", path: toRepoRelative(workspaceRoot(), fsPath), startLine: startLine0 + 1, endLine: endLine0 + 1, text })` → `chatPanelFactory.current()?.reveal()`) and use it from both. Build `createFunctionAttachCommands` with `candidates: (p) => fetchFunctionCandidates(p, log)`, `readText: async (p) => (await deps.workspace.openTextDocument(p)).getText()`, `activeEditor` from `deps.window.activeTextEditor` (`document.fileName`, `document.uri.scheme`, `selection.active.line`, `document.getText()`), `attach: attachSnapshot`, `showError` → `deps.window.showErrorMessage`. Register the three commands; push `registerFunctionCodeLens({ enabled: settings.codeLensEnabled, log })` into `ctx.subscriptions`. `TextEditorLike.document.uri` already carries `scheme`; extend `fileName` usage only.

`package.json` configuration gets the setting with the Global Constraints description; `README.md` gets a settings-table row `| \`nimbus.codeLens.enabled\` | … |` and `docs/settings.md` a `### \`nimbus.codeLens.enabled\`` section, the two shapes `check-settings-docs` looks for.

- [ ] **Step 4: Run — expect PASS**, then the gate: `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run check-vsix-contents`

- [ ] **Step 5: Commit** — `feat(codelens): wire the lens, enclosing-function command and quick-menu toggle`

---

### Task 5: Docs

**Files:**
- Modify: `CLAUDE.md` (Ask surface paragraph: the lens and the enclosing command; Layout: `src/codelens/`; the conventions line "imported by exactly **nine** files … the eight `real-*.ts` adapters" → ten / nine)
- Modify: `docs/architecture.md` (a short "Ask Nimbus CodeLens" block: geometric nesting, re-resolve at click keyed on container, lenses ignore connection state, the toggle's write level)
- Modify: `docs/ROADMAP.md` (remove the CodeLens bullet from Phase 2)
- Modify: `.claude/skills/nimbus-vscode-seams` skill file if it lists the nine `vscode` importers (grep for it)

- [ ] **Step 1:** Make the edits; `grep -rn "nine" CLAUDE.md .claude/` shows no stale count.
- [ ] **Step 2:** `bun run lint && bun run check-settings-docs`
- [ ] **Step 3: Commit** — `docs(codelens): Ask Nimbus CodeLens in CLAUDE.md, architecture and roadmap`
