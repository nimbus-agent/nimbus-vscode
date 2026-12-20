# A Lens on Arrow-Function Consts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `const`/`let`/`var` whose initialiser is an arrow function or function expression gets the *Ask Nimbus* lens and is found by *Attach Enclosing Function to Ask*, exactly like a `function` declaration.

**Architecture:** A pure scanner (`src/codelens/arrow-const.ts`) judges a Variable/Constant symbol's exact text; the adapter (`real-code-lens.ts`) feeds it the document text for JS/TS-family documents and turns a passing symbol into a `"function"` node. `collectCandidates` already keeps one candidate per start line (two candidates on one line contain each other by line numbers, and the sort keeps the first), so it needs no change. Nothing downstream changes.

**Tech Stack:** TypeScript (strict), Vitest via `bun run test`, Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-arrow-function-lens-design.md`

## Global Constraints

- `src/codelens/symbols.ts` and the new `arrow-const.ts` import nothing from `vscode`; `real-code-lens.ts` stays the only file in `src/codelens/` that does.
- `SymbolKindName` stays `FunctionKind | "other"`; no new kind name.
- Only `languageId` `javascript`, `javascriptreact`, `typescript`, `typescriptreact` are checked; `jsx` is true for the two `react` ones.
- Scans are bounded at 2,000 characters.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`; Biome clean.

## Deviations from the spec (intentional)

- The scanner lives in its own `src/codelens/arrow-const.ts`, not `symbols.ts`, to keep `symbols.ts` about candidates.
- The adapter's text source is one `SourceText { text, jsx, offsetAt(line, character) }`, not `textOf(range)` / `textBefore(position)`; the slices are taken from it.
- The spec's *One lens per line* needs no code: `collectCandidates`' containment rule already gives it (review of this plan). Task 2 pins it with a test only.
- `insideBindingPattern` also stops at a `;` at depth 0 after the keyword, and the adapter skips it when the symbol's own text starts with `export`, `const`, `let` or `var` (a whole statement is never a binding element) — so a namespace or class-field body after an earlier declaration is not misread.

## Review Focus

1. A CRLF document — offsets computed from lines must not drift by one per line (test in Task 3).
2. A symbol whose range end character is past its line's length (providers clamp loosely) — slice must clamp, not throw (Task 3).
3. A very long single-line minified file — the 2,000-character caps must keep a lens refresh cheap; no scan runs to the end of the file (Task 1, a 100,000-character input returns promptly and false).
4. A JS file where the provider reports a symbol with no initialiser (`let f;`) — false, no lens (Task 1).
5. An unterminated string or comment in the scanned span (mid-edit text) — false, never a throw (Task 1).

---

### Task 1: The scanner

**Files:**
- Create: `src/codelens/arrow-const.ts`
- Test: `test/unit/codelens-arrow-const.test.ts`

**Interfaces:**
- Produces: `startsAsFunction(text: string, opts: { jsx: boolean }): boolean` — `text` is the symbol's exact range text. `insideBindingPattern(before: string): boolean` — `before` is up to 2,000 characters preceding the symbol's start. `SCAN_CAP = 2000`.

- [ ] **Step 1: Write the failing tests** — one `test.each` table for `startsAsFunction` with `{ jsx: false }` unless noted, asserting exactly:

True: `f = () => 1`, `f = x => x`, `f = async (x) => x`, `f = async x => x`, `f = async => async + 1`, `f = function (a) { return a; }`, `f = async function () {}`, `f = function* () {}`, `export const f = () => {}`, `const f = () => {}`, `let f = () => {}`, `var f = () => {}`, `f: Handler = (e) => e`, `f: (a: number) => void = (a) => {}`, `f: <T = string>(x: T) => void = (x) => {}`, ``f: `a=${string}` = () => {}``, `f = <T,>(x: T) => x`, `f = <T extends () => void>(x: T) => x`, `f = <T extends Array<string>>(x: T) => x`, `f = (cb = () => {}) => cb()`, `f = (a: number): (b: number) => number => (b) => a + b`, `f = (a): Promise<void> => go(a)`, `f = /* c */ () => 1`, `b = () => {}` (a later declarator's own range).

False: `f = functionName`, `total = (a + b) * c`, `w = (a as Foo).map(x => x + 1)`, `x = (cond) ? a : () => {}`, `y = (fn)(() => {})`, `x = (() => 1)()`, `f = ((x) => x) as Handler`, `f = useCallback(() => 1)`, `o = { f: () => 1 }`, `a = [() => 1]`, `n = 1`, `let f;` / `f` (no initialiser), `x: <T = () => void>(a: T) => void = getFn()`, `s = "=> () =>"`, `s = '(a) =>' + b`, an unterminated `f = "abc`, an unterminated `f = /* abc`, and `"f = " + "(".repeat(100000)` (returns false, under 50 ms).

Also true: `f = async <T,>(x: T) => x`. Also false: `f = (() => {}) satisfies Fn`, `f = (a): T; g = () => 1` (a `;` at depth 0 in the return-type scan), `f = (a): T, g => 1` (a `,`). Phase 1's exclusions: `f != g` and `f == () => 1` false (no initialiser `=`).

JSX (`{ jsx: true }`): `f = <T,>(x: T) => x` true; `f = <T extends X>(x: T) => x` true; `el = <Foo>(x) => 1</Foo>` false; `f = <T>(x: T) => x` false.

A second table for `insideBindingPattern`: `"const { "` true, `"const { x, "` true, `"const [a, "` true, `"export const { a: { "` true, `"const "` false, `"const a = 1, "` false, `"let x = { k: 1 }, "` false, `""` false, `"a.b; "` false (no keyword), `"const s = '{', "` false (a string), `"const /* { */ "` false (a comment), `"constant { "` false (word boundary), `"const x = 1; namespace N { "` false (a `;` at depth 0 ends the earlier declaration).

- [ ] **Step 2: Run to verify they fail**
Run: `bunx vitest run test/unit/codelens-arrow-const.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `arrow-const.ts`** — the two-phase scan exactly as the spec's *The test* section describes (depth over `()[]{}<>`, comments and `'`/`"`/template literals skipped, the `=` exclusions, the head rules, the TSX type-parameter rule). `insideBindingPattern`: find the last `const`/`let`/`var` at word boundaries in `before`, return true iff the text after it holds an unclosed `{` or `[` (strings and comments skipped), and false as soon as a `;` at depth 0 follows the keyword. Every loop bounded by `SCAN_CAP`; an unterminated string/comment returns false.

- [ ] **Step 4: Run to verify they pass**
Run: `bunx vitest run test/unit/codelens-arrow-const.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(codelens): recognise a declaration whose initialiser is a function`

### Task 2: Pin one lens per start line

**Files:**
- Test: `test/unit/codelens-symbols.test.ts`

**Interfaces:**
- Consumes/Produces: nothing; `collectCandidates` is unchanged.

- [ ] **Step 1: Add the test** `"two declarators on one line: one candidate, the first"` — top-level function nodes `a` (3–3) and `b` (3–3, later in input) and `c` (5–5) → `collectCandidates(...).map((c) => c.name)` equals `["a", "c"]`. It pins existing behaviour the new candidates rely on, so it passes on first run; that is expected here (no production change).

- [ ] **Step 2: Run** `bunx vitest run test/unit/codelens-symbols.test.ts` — Expected: PASS.

- [ ] **Step 3: Commit** — `test(codelens): pin one candidate per start line`

### Task 3: The adapter

**Files:**
- Modify: `src/codelens/real-code-lens.ts`, `test/unit/vscode-stub.ts`
- Test: `test/unit/codelens-real-code-lens.test.ts`

**Interfaces:**
- Consumes: `startsAsFunction`, `insideBindingPattern`, `SCAN_CAP` (Task 1).
- Produces: `toSymbolNodes(raw: unknown, parent?: string, source?: SourceText): SymbolNode[]` where `export interface SourceText { readonly text: string; readonly jsx: boolean; offsetAt(line: number, character: number): number }`; `export function sourceTextOf(text: string, languageId: string): SourceText | undefined` (undefined outside the four languages; `offsetAt` from precomputed line starts, `\r\n` and `\n` both line breaks, character clamped to the line's length).

- [ ] **Step 1: Stub** — `SymbolKind.Constant = 13` in `vscode-stub.ts`; `openTextDocument`'s return type becomes `Promise<{ uri: unknown; lineCount?: number; languageId?: string; getText?: () => string }>` (optional, so existing spies still type-check) and it still returns only `uri` and `lineCount` by default. Tests that need text spy on `openTextDocument` per test (`vi.restoreAllMocks()` already runs in `afterEach`); no new mutable defaults.

- [ ] **Step 2: Write the failing tests** in `codelens-real-code-lens.test.ts`:
  - `toSymbolNodes`: a Constant (13) `f` with range `{start:{line:0,character:13},end:{line:0,character:25}}` over text `export const f = () => 1;` → kind `"function"`, lines 0–0. Same with source text `export const n = 1;` → `"other"`. Without a source → `"other"`. Variable (12) `b` with range char 13–25 over `const a = 1, b = () => {};` → `"function"`, and `a` (char 6–11) → `"other"`. Constant `a` over `const { a = () => {} } = o;` (range char 8–20) → `"other"`.
  - `sourceTextOf`: `"python"` → undefined; `"javascript"` and `"typescript"` → `jsx: false`; `"javascriptreact"` and `"typescriptreact"` → `jsx: true`; over `"ab\r\ncd\nef"`, `offsetAt(1,0)` 4, `offsetAt(2,1)` 8, `offsetAt(0,99)` 2 (character clamped), `offsetAt(9,0)` 10 (line past the end → text length), `offsetAt(-1,0)` 0.
  - Flat and nested shapes: a flat `SymbolInformation` Constant (`location.range` with characters, no `children`) promotes the same way; a Constant nested as a child of a namespace node (kind 3) is promoted too, so `source` reaches the recursion.
  - Existing `toEqual` tests in this file still pass unchanged (nodes carry no character fields).
  - `registerFunctionCodeLens`: a document `{ uri, languageId: "typescript", getText: () => "const f = () => {\n  return 1;\n};\n" }` and a provider result of one Constant `f` with range `{ start: { line: 0, character: 0 }, end: { line: 2, character: 2 } }` → one lens at line 0 carrying `kind: "function"`. The same document with `languageId: "python"` → no lens.
  - `fetchFunctionCandidates`: with `openTextDocument` returning that text and `languageId`, → one candidate `f`, kind `"function"`; with `openTextDocument` rejecting → `[]` and one debug line.

- [ ] **Step 3: Run** `bunx vitest run test/unit/codelens-real-code-lens.test.ts` — Expected: FAIL (no `sourceTextOf`; kind `"other"`).

- [ ] **Step 4: Implement** — `rangeOf` also reads `character` (default 0), but `toNode` sets `startLine: range.startLine, endLine: range.endLine` explicitly (never `...range`, which would leak the characters onto the node); both branches of `toNode` (flat and tree) run the promotion, and the tree branch forwards `source` to its recursive `toSymbolNodes`; `offsetAt` clamps the line (below 0 → 0, past the last → `text.length`) and the character (to the line's length); in `toNode`, a Variable/Constant with a `source` becomes `"function"` iff `startsAsFunction(slice of its exact range, capped at SCAN_CAP, { jsx })` and — unless that slice starts with `export`, `const`, `let` or `var` at a word boundary — not `insideBindingPattern(up to SCAN_CAP chars before its start)`; `candidatesFor(uri, log, document?)` — `provideCodeLenses` passes its document, `fetchFunctionCandidates` opens it with `workspace.openTextDocument` inside the existing `try`. A document without `getText`/`languageId` (old callers, tests) means no source.

- [ ] **Step 5: Run** `bun run test && bun run typecheck && bun run lint` — Expected: all pass.

- [ ] **Step 6: Commit** — `feat(codelens): a lens on arrow-function consts`

### Task 4: Docs

**Files:**
- Modify: `CLAUDE.md`, `docs/architecture.md` (*The Ask Nimbus lens*), `docs/ROADMAP.md`, `docs/development.md`

- [ ] **Step 1:** `CLAUDE.md`: the lens description says functions, methods, constructors **and a `const`/`let`/`var` whose initialiser is a function, in JavaScript/TypeScript files**; layout line adds `arrow-const.ts`. `architecture.md`: a bullet with the exact-range rule, the two-phase scan, the destructuring check, one lens per line, and the rejected alternatives (asking TypeScript for the type; every multi-line variable), plus the accepted consequence (arrow consts inside a class-field arrow get a lens). `ROADMAP.md`: remove the item; under *Later (Part 1)* add *Class fields and object-literal arrows for the lens* as a possible follow-up. `development.md`: a real-editor check — lenses on `const`/`export const`/generic `.tsx` arrows, none on an object or a destructuring default, *Attach Enclosing Function* inside one, two declarators on a line giving one lens.

- [ ] **Step 2:** `bun run lint && bun run check-settings-docs` — Expected: pass.

- [ ] **Step 3: Commit** — `docs(codelens): the lens on arrow-function consts`
