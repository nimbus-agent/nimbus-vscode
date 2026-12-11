# Quick Ask replies as a diff — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quick Ask's edit presets (*Fix*, *Docstring*, and any preset that sets
`"edit": true`) open their reply as a diff against the real file. Any other
reply that contains code offers *Show as diff*.

**Architecture:**

- A new pure module, `src/quick-ask-edit.ts`, does three things:
  - captures the context and the target (the lines a diff replaces);
  - splits a reply into its code and its prose;
  - plans the outcome: a diff, or text plus a note.
- `extension.ts` wires that module into `nimbus.quickAsk`.
- Presets gain `edit?: true`.
- Nothing applies an edit. Diffs open through the existing `openDiff`.

**Tech stack:** TypeScript (strict, `exactOptionalPropertyTypes`,
`noUncheckedIndexedAccess`), Vitest (`bunx vitest run`, never `bun test`),
Biome.

**Spec:** `docs/superpowers/specs/2026-12-12-quick-ask-diff-design.md`

## Global constraints

- **Egress.**
  - The model call stays under the gate kind `"quickAsk"`, through
    `gateRawAgentInvoke`.
  - `extension.ts` never names the agent-call member.
  - Never write a dotted `agents*` call with a paren in a `src/` comment.
- **`edit` is accepted only as the boolean `true`.** For anything else the
  resolved preset has no `edit` key.
- **The *Docstring* prompt becomes exactly:** `Add a docstring / doc comment to
  this code, keeping the code itself unchanged.`
- **The edit instruction wording** (one-based N–M):
  - Selection: `Reply with the replacement for the whole of lines N–M, as a
    single fenced code block, indented as it should appear in the file. Put any
    explanation after the block.`
  - Whole file: `Reply with the complete updated file as a single fenced code
    block. Put any explanation after the block.`
  - When N = M, the selection form reads `line N`.
- **The edit omission line:** `The reply is requested as a code edit of lines
  N–M.` When N = M it reads `…of line N.` For a whole file: `The reply is
  requested as a code edit of the whole file.` It contains no `/` or `\`.
- **The notes**, exactly. `<basename>` is `redactPath(target.path)`.
  - No target, not a file: `Nimbus: this document is not a file on disk, so
    the reply opened as text, not a diff.`
  - No target, blank: `Nimbus: there was no code to edit, so the reply opened
    as text, not a diff.`
  - No target, truncated: `Nimbus: the code was too large to send whole, so the
    reply opened as text, not a diff.`
  - No code block: `Nimbus: the reply had no code block, so there is no diff.`
  - Unchanged: `Nimbus: the reply's code matches the file — nothing to
    change.`
  - Stale or missing: `Nimbus: <basename> changed while Nimbus was answering,
    so the diff would be misleading. Ask again.`
- **Line-ending rulings** (the spec carries these too):
  - Trailing `\n`s are stripped from a code block.
  - A whole-file target's `end` excludes one trailing line terminator, so a
    splice keeps the file's final newline.
- **The diff title:** `<basename> ↔ Nimbus quick ask`. The prose tab is titled
  `Nimbus reply.md`.
- **The *Show as diff* message:**
  - The text is `Nimbus: this reply has code. Show it as a diff, assuming its
    first code block replaces the whole selection?`, or `…replaces the whole
    file?` for a whole-file target.
  - The button is `Show as diff`.
  - The message is never awaited.
  - The shim's signature is `showInformationMessage(message, opts,
    ...items)`, with `opts` second. Call it as
    `showInformationMessage(prompt, {}, SHOW_AS_DIFF)`.
  - A test that asserts on the outcome of the voided `.then` (the click) runs
    `await flush()` first, using the helper at the top of
    `extension.test.ts`.
- **`vscode` imports** stay in `extension.ts` and the `real-*.ts` adapters.
  `quick-ask-edit.ts` imports only shim types and pure helpers.
- **Gates:** `bun run typecheck`, `bun run lint`, `bun run test`.

## Review focus

The most likely ways this goes wrong that a task's tests must still pin:

1. **A reply that ends its code with a blank line before the closing fence.**
   - Trailing newlines are stripped from `code`, because the target excludes
     the line terminator; otherwise the diff gains a blank line.
   - Test: Task 2, `splitFirstFence`, "drops trailing blank lines".
2. **A whole-file target on a file that ends in a newline, with a reply that
   does not.**
   - The whole-file target's `end` excludes one trailing terminator, so the
     file keeps its final newline.
   - Test: Task 3, "a whole-file target keeps the file's final newline".
3. **Existing Quick Ask tests whose `selectionText` is not inside `text`.**
   - The code is now cut from the full text by line.
   - Task 4 updates those fixtures, keeping what each test asserts.
4. **A click on *Show as diff* after the document closed.**
   - This plans as stale: text plus a note.
   - Test: Task 5.
5. **An edit preset on an untitled buffer or a truncated selection.**
   - No instruction is sent; the reply opens as text, with a note.
   - Test: Task 5.

---

### Task 1: Edit presets

**Files:**

- Modify: `src/quick-ask-presets.ts` (`QuickAskPreset`,
  `DEFAULT_QUICK_ASK_PRESETS`, `resolvePresets`)
- Modify: `docs/settings.md`, the jsonc starter block under
  `nimbus.quickAsk.presets`: `"edit": true` on *Fix* and *Docstring*, plus the
  new *Docstring* prompt.
- Modify: `package.json`. In the `nimbus.quickAsk.presets` items schema, add
  `"edit": { "type": "boolean", "description": "Open the reply as a diff against the file (the reply's first code block replaces the selection or file)." }`.
  Add one sentence about `edit` to the setting's description, keeping the
  enumeration sentence.
- Test: `test/unit/quick-ask-presets.test.ts`

**Interfaces:**

- Produces: `QuickAskPreset { label: string; prompt: string; description?: string; edit?: true }`

- [ ] **Step 1: Write the failing tests.**
  - `"Fix and Docstring are the edit presets"`: the labels of
    `DEFAULT_QUICK_ASK_PRESETS.filter(p => p.edit === true)` equal
    `["Fix", "Docstring"]`.
  - `"Docstring keeps the code"`: the *Docstring* prompt equals the
    global-constraint string.
  - `"resolvePresets keeps edit only when it is true"`:
    - `resolvePresets([{label:"a",prompt:"p",edit:true}])[0]` equals
      `{label:"a",prompt:"p",edit:true}`;
    - `"edit" in` the resolved preset is `false` for each of `"true"`, `1`,
      `false`, `null` and a missing key.
  - Rewrite the starter-block test. The existing regex captures the **array**
    after `"nimbus.quickAsk.presets":`. Strip `//` line comments and any comma
    before `]`, then `JSON.parse` it as an array. Assert three things:
    - the labels with `edit === true` equal `["Fix", "Docstring"]`;
    - every default label is present;
    - the *Docstring* entry's prompt equals the new prompt.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `bunx vitest run test/unit/quick-ask-presets.test.ts`
  - Expected: the four new or rewritten tests FAIL.
- [ ] **Step 3: Implement the change**, in the preset type, the defaults,
  `resolvePresets` (`rec["edit"] === true`), the starter block and the
  `package.json` schema.
- [ ] **Step 4: Run them and watch them pass.**
  - Run: `bunx vitest run test/unit/quick-ask-presets.test.ts`, then
    `bun run typecheck`.
  - Expected: PASS, with 0 type errors.
- [ ] **Step 5: Commit.** `feat(quick-ask): edit presets`.

### Task 2: Reading a reply's code

**Files:**

- Create: `src/quick-ask-edit.ts`
- Test: `test/unit/quick-ask-edit.test.ts`

**Interfaces:**

- Produces: `splitFirstFence(reply: string): { code: string; prose: string } | undefined`

- [ ] **Step 1: Write the failing tests** (`describe("splitFirstFence")`).
  - **No fence:** `"just prose"` gives `undefined`.
  - **Unclosed:** `"```ts\nx"` gives `undefined`.
  - **A mid-line triple backtick is not an opener:** `` "use ```x``` here" ``
    gives `undefined`.
  - **Basic:** `"Here:\n```ts\nconst a = 1;\n```\nBecause."` gives
    `{ code: "const a = 1;", prose: "Here:\nBecause." }`.
    - Prose is the reply with the opener-through-closer lines removed, then
      trimmed.
  - **A longer fence holds a shorter one:** `"````md\n```js\nx\n```\n````"`
    gives code `"```js\nx\n```"`.
  - **CRLF in the code:** `"```\r\na\r\nb\r\n```"` gives code `"a\nb"`. Every
    `\r\n` and lone `\r` becomes `\n`.
  - **Drops trailing blank lines:** `"```\na\n\n\n```"` gives code `"a"`.
  - **Empty prose:** `"```\na\n```"` gives prose `""`.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `bunx vitest run test/unit/quick-ask-edit.test.ts`
  - Expected: FAIL, because the module does not exist.
- [ ] **Step 3: Implement `splitFirstFence`.**
  - Split on `\n` after normalising `\r\n` and lone `\r` to `\n`.
  - The opener is the first line matching `/^\s*(`{3,})/`.
  - The closer is the next line whose trim is `/^`+$/`, with a length at least
    the opener's run (the rule `fencedBlock` in
    `src/branch/review-context.ts` uses).
  - Strip trailing `\n`s from `code`.
- [ ] **Step 4: Run them and watch them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(quick-ask): read the reply's first code block`.

### Task 3: Capture, target, instruction, plan

**Files:**

- Modify: `src/quick-ask-edit.ts`
- Test: `test/unit/quick-ask-edit.test.ts`

**Interfaces:**

- Consumes: `splitFirstFence` (Task 2); `clampContext` (`src/quick-ask.ts`);
  `lineStartOffsets` (`src/diagnostics/context.ts`); `spliceSelection` and
  `isWholeFileRewrite` (`src/scm/generate.ts`); `sameFile`
  (`src/briefs/params.ts`); `TextDocumentLike` (`src/vscode-shim.ts`).
- Produces:

```ts
export interface QuickAskTarget {
  readonly path: string;
  readonly fullText: string;
  readonly start: number;
  readonly end: number;
  readonly eol: "\n" | "\r\n";
  readonly scope: "selection" | "file";
  /** One-based, inclusive. For scope "file", 1 and the last line. */
  readonly firstLine: number;
  readonly lastLine: number;
}
export type NoTarget = "not-file" | "blank" | "truncated";
interface CaptureBase {
  readonly code: string;        // what is sent as context (already clamped)
  readonly truncated: boolean;
  readonly scope: "selection" | "file";
  readonly note: string;        // egress file note: "lines N–M" | "line N" | "whole file"
}
export type QuickAskCapture =
  | (CaptureBase & { readonly target: QuickAskTarget })
  | (CaptureBase & { readonly target: undefined; readonly noTarget: NoTarget });
export interface SelectionPoint { readonly line: number; readonly character: number }
export function captureQuickAsk(input: {
  fullText: string; scheme: string; path: string;
  selection: { isEmpty: boolean; start: SelectionPoint; end: SelectionPoint };
  max: number;
}): QuickAskCapture;
export function editInstruction(t: QuickAskTarget): string;
export function editOmission(t: QuickAskTarget): string;
export function noTargetNote(reason: NoTarget): string;
export function showAsDiffPrompt(t: QuickAskTarget): string;
export const SHOW_AS_DIFF = "Show as diff";
export function liveTextOf(docs: readonly TextDocumentLike[], path: string): string | undefined;
export type EditPlan =
  | { kind: "text"; note: string }
  | { kind: "diff"; left: string; right: string; prose: string };
export function planEditReply(input: {
  reply: string; target: QuickAskTarget; live: string | undefined;
}): EditPlan;
```

- [ ] **Step 1: Write the failing tests.**

  **`describe("captureQuickAsk")`.** Positions are zero-based in, one-based in
  `firstLine` and `lastLine`.
  - **Mid-line to mid-line:** with text `"a1\nb2\nc3\n"`, selection (0,1)–(1,1)
    gives `start` 0, `end` 5, code `"a1\nb2"`, note `"lines 1–2"`, `firstLine`
    1, `lastLine` 2.
  - **Ends at character 0 of a later line:** (0,0)–(2,0) on the same text gives
    `end` 5 and `lastLine` 2.
  - **Single line:** (1,0)–(1,2) gives note `"line 2"` and code `"b2"`.
  - **Last line with no trailing newline:** in `"a\nb"`, (1,0)–(1,1) gives
    `end` 3.
  - **CRLF:** in `"a\r\nb\r\n"`, (0,0)–(0,1) gives `end` 1 (it excludes
    `\r`), and `eol` is `"\r\n"`.
  - **A character past the end of the line clamps to the line's end:** (0,0)–(0,999).
  - **Whole file:** an empty selection on `"x\ny\n"` gives `scope` `"file"`,
    `start` 0, `end` 3 (one trailing terminator excluded), note
    `"whole file"`, and code equal to the full text.
  - **A whitespace-only raw selection** acts as no selection: `scope` is
    `"file"`.
  - **No target:**
    - scheme `"untitled"` gives `noTarget` `"not-file"`, and `target` is
      `undefined`;
    - blank text gives `"blank"`;
    - with `max` 3 and a selection longer than 3 characters, `truncated` is
      true and `noTarget` is `"truncated"`; the same holds for a whole file.

  **`describe("editInstruction / editOmission")`.**
  - The selection and single-line wording match the global constraints
    exactly, as do the whole-file wording and the omission strings.

  **`describe("planEditReply")`.** Base: `fullText` is `"a\nOLD\nc\n"`, the
  target covers line 2 (`start` 2, `end` 5), and `live` equals `fullText`.
  - **No fence:** gives `{kind:"text"}`, with a note containing `"no code
    block"`.
  - **Unchanged:** a reply of `` "```\nOLD\n```" `` gives `text`, with a note
    containing `"nothing to change"`.
  - **Stale:** `live` of `"a\nNEW\nc\n"` gives `text`, with a note containing
    `"changed while Nimbus was answering"`.
  - **Missing:** `live` of `undefined` gives `text`, with the same note.
  - **Spliced:** `` "```\nNEW\n```\nWhy." `` gives `{kind:"diff", left:
    fullText, right:"a\nNEW\nc\n", prose:"Why."}`.
  - **A whole-file rewrite on a selection:** a reply repeating a long outside
    line (use a 12+ character line in `fullText`) gives `right` equal to the
    code, unspliced.
  - **A whole-file target keeps the file's final newline:** `fullText` is
    `"x\n"`, the target is the whole file (`end` 1), and the reply is
    `` "```\ny\n```" ``. `right` is `"y\n"`.
  - **CRLF:** `fullText` is `"a\r\nOLD\r\nc\r\n"` with the target on line 2 and
    a reply whose code is `"N1\nN2"`. `right` is `"a\r\nN1\r\nN2\r\nc\r\n"` and
    contains no `\r\r`.

  **`describe("liveTextOf")`.**
  - A `file` document with the same path (`sameFile`) returns its text.
  - An `untitled` document with the same `fsPath` returns `undefined`.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `bunx vitest run test/unit/quick-ask-edit.test.ts`
  - Expected: the new describes FAIL.
- [ ] **Step 3: Implement the functions.**
  - **Offsets:** an offset is
    `starts[line] + min(character, lineContentLength)`.
  - **Widening:**
    - When `end.character === 0 && end.line > start.line`, the last line is
      `end.line - 1`.
    - `end` is the end of the last line's content: the next line's start,
      minus the `\n`, minus a preceding `\r`. At end of file it is
      `fullText.length` minus one trailing terminator, if present.
  - **Order:**
    1. Blank and scheme checks first.
    2. Then `clampContext(code, max)`.
    3. Then the target. The `NoTarget` priority is `not-file` > `blank` >
       `truncated`.
  - **`planEditReply` order:**
    1. No fence gives `text`.
    2. `live !== fullText`, which includes `undefined`, gives the stale
       `text`.
    3. Convert the code to `eol`.
    4. Decide splice or rewrite: it is a rewrite when the scope is
       `"selection"` and `isWholeFileRewrite(code, fullText, start, end)`.
       - On a rewrite, `right` is the code, plus `eol` when `fullText` ends
         with `eol` and the code does not.
       - Otherwise, `right` is `spliceSelection(fullText, start, end, code)`.
    5. `right === fullText` gives the unchanged `text`. Anything else gives
       `diff`.
  - **Notes:** the exact strings in Global Constraints.
- [ ] **Step 4: Run them and watch them pass.**
  - Run: `bunx vitest run test/unit/quick-ask-edit.test.ts`, then
    `bun run typecheck`.
  - Expected: PASS, with 0 errors.
- [ ] **Step 5: Commit.** `feat(quick-ask): capture the edit target and plan the reply`.

### Task 4: Capture after the input box, and the edit prompt

**Files:**

- Modify: `src/vscode-shim.ts`.
  - In `TextEditorLike.selection`, `start` and `end` become
    `{ line: number; character: number }`.
  - Update the comment.
- Modify: `src/extension.ts`, in the `nimbus.quickAsk` handler.
- Modify: `test/unit/extension.test.ts`.
  - `activeEditor` gains `startCharacter?` (default 0) and `endCharacter?`
    (default 1_000_000; it clamps to the line end).
  - The fixture's `selection.start` and `.end` carry `character`.
  - The `preset` type in `quickPickAnswers` gains `edit?: true`.
- Modify: any other test fixtures `bun run typecheck` flags for the missing
  `character`. Add `character: 0`.

**Interfaces:**

- Consumes: `captureQuickAsk`, `editInstruction`, `editOmission` (Task 3),
  `QuickAskPreset.edit` (Task 1).

- [ ] **Step 1: Write the failing tests** (`extension.test.ts`, next to the
  existing Quick Ask tests).
  - `"an edit preset sends the edit instruction for the selected lines"`.
    - Text `"a\nb\nc\n"`, with the selection on line 2 (`startLine` 1,
      `endLine` 1).
    - The *Fix* preset is picked (`quickPickAnswers` is the *Fix* item as the
      picker shows it), and the input box answers `"fix it"`.
    - The payload contains `"fix it\n\nReply with the replacement for the
      whole of line 2"`, and the instruction comes before the fenced code.
  - `"an edit preset's preview says it asks for an edit"`.
    - Find the modal preview call in
      `vi.mocked(f.deps.window.showWarningMessage).mock.calls`: the one
      whose second argument's `detail` contains `"Quick Ask"`. This is the
      pattern of the existing test that asserts `"a.ts — whole file"`.
    - That `detail` contains `"The reply is requested as a code edit of line
      2."`, `"a.ts — line 2"` and `REDACTION_NOTE` (from
      `src/egress/preflight.ts`).
  - `"the context is captured after the input box"`.
    - The input box answer function mutates `opts.activeEditor.text` before
      returning. Turn `inputBoxAnswers` into an option that accepts a
      function, or push a hook.
    - The payload contains the mutated text.
  - `"a plain preset sends no edit instruction"`: *Explain* gives a payload
    with no `"Reply with the replacement"`.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `bunx vitest run test/unit/extension.test.ts -t "quick ask|edit preset|captured after"`
  - Expected: the new tests FAIL.
- [ ] **Step 3: Implement the change.**
  - Keep `editor.document` (as `doc`) and the ops-preset head read before the
    picker.
  - After validation, call `captureQuickAsk({ fullText: doc.getText(),
    scheme: doc.uri.scheme, path: doc.fileName, selection:
    editor.selection, max: QUICK_ASK_MAX_CONTEXT_CHARS })`.
  - The picker placeholder and input prompt still say "selected code" or
    "active file", from `editor.selection.isEmpty` read up front.
  - `question` gets `\n\n${editInstruction(target)}` only when
    `pick.preset?.edit === true` and `target` is defined.
  - Meta:
    - `files[0].note` is `capture.note`;
    - `omissions` holds the truncation line if truncated, plus
      `editOmission(target)` for an edit preset with a target.
  - Leave reply handling as it is (Task 5).
  - Update any existing Quick Ask test whose `selectionText` is not inside
    `text`, so that `text` holds the selection on `startLine..endLine`. Keep
    each test's assertion.
  - Add `character` to the fixtures typecheck flags.
- [ ] **Step 4: Run the tests.**
  - Run: `bunx vitest run test/unit/extension.test.ts test/unit/quick-ask-edit.test.ts`,
    then `bun run typecheck`.
  - Expected: PASS, with 0 errors.
- [ ] **Step 5: Commit.** `feat(quick-ask): capture after the question and ask edit presets for an edit`.

### Task 5: Reply as a diff, and *Show as diff*

**Files:**

- Modify: `src/extension.ts`, the `nimbus.quickAsk` reply handling.
- Test: `test/unit/extension.test.ts`

**Interfaces:**

- Consumes: `splitFirstFence`, `planEditReply`, `liveTextOf`, `noTargetNote`,
  `showAsDiffPrompt`, `SHOW_AS_DIFF` (Tasks 2–3); `deps.openDiff`.

- [ ] **Step 1: Write the failing tests.** Each injects `f.deps.openDiff`
  capturing `{title, left, right}`, and sets `f.deps.workspace.textDocuments`
  to a `file` document at the editor's `fileName`, returning the same text.
  This is the pattern in the diagnostic test *"a fix re-reads the open
  document by its path and diffs against it"*.
  - `"an edit preset's reply opens the prose, then the diff"`.
    - The reply is `` "```\nB\n```\nWhy." `` on `"a\nb\nc\n"`, line 2.
    - The opened docs end with `{title:"Nimbus reply.md", content:"Why."}`.
    - The diff is `{title:"a.ts ↔ Nimbus quick ask", left:"a\nb\nc\n",
      right:"a\nB\nc\n"}`.
    - The prose opens before the diff: record the order in one array.
  - `"an edit reply with no prose opens only the diff"`.
  - `"an edit reply with no code block opens text and says why"`.
    - `openedDocs` ends with the reply.
    - `warnMessages` contains `"no code block"`.
    - No diff opens.
  - `"an edit preset on an untitled buffer opens text and says why"`.
    - The scheme is `"untitled"`.
    - `warnMessages` has `noTargetNote("not-file")`.
    - The payload has no `"Reply with the replacement"`.
  - `"an edit preset on a truncated selection sends no instruction"`.
    - The selection is longer than `QUICK_ASK_MAX_CONTEXT_CHARS`.
    - `warnMessages` has `noTargetNote("truncated")`.
  - `"an edit reply refuses the diff when the file changed while answering"`.
    - `textDocuments` returns different text.
    - The result is text, plus the stale note. No diff.
  - `"a plain reply with code offers Show as diff and a click opens it"`.
    - *Explain*, with `infoMessageClicks: ["Show as diff"]`.
    - `infoMessages` contains `showAsDiffPrompt` text.
    - The diff opens, and no extra prose tab: the opened docs hold the reply
      only once.
  - `"Show as diff never blocks the command"`.
    - Override `f.deps.window.showInformationMessage` with a fake that
      returns `new Promise(() => {})`.
    - `await cmd(f,"nimbus.quickAsk")()` resolves.
  - `"Show as diff re-checks the file at the click"`.
    - The info fake resolves `"Show as diff"` only after the test changes
      `textDocuments` text: hold it on a deferred.
    - Then the stale note is shown and no diff opens.
  - `"a plain reply with no code makes no offer"`: `infoMessages` is empty.
  - `"an untitled document never offers Show as diff"`.
    - *Explain*, with scheme `"untitled"` and a reply with code.
    - `infoMessages` is empty.
  - `"an edit made while the input box is open does not trip staleness"`.
    - An edit preset. The input-box hook mutates the editor text, and
      `textDocuments` returns the mutated text.
    - The diff opens, and its `left` is the mutated text.
- [ ] **Step 2: Run them and watch them fail.**
  - Run: `bunx vitest run test/unit/extension.test.ts -t "Show as diff|edit preset|edit reply|plain reply"`
  - Expected: the new tests FAIL.
- [ ] **Step 3: Implement it**, after `replyOrNotify`:
  - **An edit preset with a target:**
    1. Run `planEditReply({ reply, target, live: liveTextOf(deps.workspace.textDocuments, target.path) })`.
    2. On `text`, open the reply tab and `showWarningMessage(note)`.
    3. On `diff`, if `prose` is non-empty, `await openReadonlyJson("Nimbus reply.md", prose)`.
       Then `await openDiff({ title, left, right, fileName: redactPath(target.path) })`.
  - **Otherwise:**
    1. Open the reply tab as today.
    2. If it is an edit preset with no target, `showWarningMessage(noTargetNote(capture.noTarget))`.
    3. Else, if `target` and `splitFirstFence(reply)` are defined, run
       `void deps.window.showInformationMessage(showAsDiffPrompt(target), {}, SHOW_AS_DIFF).then(...)`.
       - On `SHOW_AS_DIFF`, re-run `planEditReply` with
         `liveTextOf(...)` read now.
       - On `text`, warn only.
       - On `diff`, call `openDiff` only.
       - Catch and log a rejection at `log.error`.
- [ ] **Step 4: Run the tests.**
  - Run: `bunx vitest run test/unit/extension.test.ts`, then
    `bun run typecheck` and `bun run lint`.
  - Expected: PASS, with 0 errors.
- [ ] **Step 5: Commit.** `feat(quick-ask): open edit replies as a diff and offer Show as diff`.

### Task 6: Docs and the full gate

**Files:**

- Modify: `docs/settings.md`. The `nimbus.quickAsk.presets` prose gets one
  paragraph on `edit`: what it does, and that only `true` counts.
- Modify: `README.md` (the Quick Ask mention) and
  `resources/walkthrough/quick-ask.md`. Each gets one sentence: *Fix* and
  *Docstring* open as a diff you apply, and other replies with code offer
  *Show as diff*. Keep the pinned enumeration sentences intact.
- Modify: `docs/architecture.md`. Add a *Quick Ask as a diff* decisions block,
  covering the spec's Docs list:
  - A + B;
  - capture after the input box;
  - the whole-line target, with the terminator excluded and a whole file
    keeping its final newline;
  - no target on truncation, a non-file document or blank code;
  - CRLF;
  - the fence rule;
  - no "no prose";
  - the *Docstring* prompt.
- Modify: `docs/ROADMAP.md`. Remove the Phase 2 *Quick Ask replies as a diff*
  item, and any coverage-table row text that names it as pending.
- Modify: `CLAUDE.md`. The Quick Ask clause, "reply in a read-only tab", gains
  "edit presets (*Fix*, *Docstring*, `"edit": true`) reply as a diff against
  the file, never an applied edit; other replies with code offer *Show as
  diff*".

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Run the full gate.**
  - Run: `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs`,
    then `bun run check-vsix-contents`.
  - Expected: all OK, with the same 18 `.vsix` files.
- [ ] **Step 3: Commit.** `docs(quick-ask): edit presets reply as a diff`.
