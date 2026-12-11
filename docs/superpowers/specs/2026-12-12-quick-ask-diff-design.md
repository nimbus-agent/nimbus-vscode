# Quick Ask replies as a diff — design

Status: approved by the owner on 2026-12-12; revised after Antigravity's review
the same day.

Roadmap: `docs/ROADMAP.md`, Phase 2, *Quick Ask replies as a diff*. One PR.

## Intent

Quick Ask (`nimbus.quickAsk` in `src/extension.ts`, helpers in `src/quick-ask.ts`)
works like this today:

- It sends a question about the selection, or about the whole file when nothing
  is selected.
- The reply opens in a read-only Markdown tab.
- When the reply holds a fix, the user copies it out of that tab by hand.

The roadmap's direction is *answers become edits*. A reply that changes code
should arrive as a **diff against the real file**, and the user applies it.
Two surfaces already work this way: the diagnostic *Suggest a fix*, and
*Generate Docstrings*.

The owner asked for both of these:

- **A, edit presets.** Some presets ask the model for an edit, and their reply
  opens as a diff.
- **B, *Show as diff*.** Any other reply that contains code offers *Show as
  diff*.

## Goals

- *Fix* and *Docstring* (built-in defaults) are **edit presets**. A user preset
  in `nimbus.quickAsk.presets` opts in with `"edit": true`.
- An edit preset's reply opens as a diff:
  - the left side is the real file;
  - the right side is the file with the reply's code spliced over the target
    lines.
- Any prose the reply carries outside its code also opens, in the usual
  Markdown tab.
- A non-edit reply opens as today. If it has a code block, it also offers
  *Show as diff*, which runs the same splice.

## Non-goals

- **Applying an edit.**
  - Both diff sides stay read-only virtual documents (`createDiffOpener`), and
    the user copies what they want.
  - The extension never builds a `WorkspaceEdit`. This is a roadmap non-goal.
- **Streaming or cancellable Quick Ask.** That is a separate *Later* item.
- **More than one code block.** Only the first fenced block is used.
- ***Write tests* and the ops presets.** *Generate Tests* already owns tests,
  and the ops presets stay prose.
- **Untitled, virtual and non-`file:` documents.** They keep today's behaviour,
  with no target (see *The target*).

## Anti-goals

- **A misleading diff.** None of these may ever produce one:
  - a file that changed after the context was captured;
  - a whole-file reply spliced into a selection;
  - a diff over context that was truncated;
  - a CRLF file shown with every line changed;
  - a diff with no change in it.
- **Losing the explanation.** An edit preset's prose does not vanish because
  its code went to a diff.
- **A silent no-op.** Every case that refuses a diff says why.
- **Blocking the command.** *Show as diff* is never awaited by the command.

## Constraints

- **Egress.**
  - Every model call goes through the pre-flight gate, under the existing
    `"quickAsk"` kind (`gateRawAgentInvoke`). No new `EgressKind`.
  - `extension.ts` keeps not naming the agent-call member
    (`test/unit/egress-choke-point.test.ts`).
- **Untrusted settings.** `nimbus.quickAsk.presets` is untrusted setting data,
  and `edit` is accepted only as the boolean `true`.
- **The default preset list is pinned.**
  - `test/unit/quick-ask-presets.test.ts` pins it at five sites:
    `package.json`, `README.md`, `docs/settings.md`, `docs/architecture.md`
    and `resources/walkthrough/quick-ask.md`.
  - It also pins the jsonc starter block in `docs/settings.md`.
  - Labels do not change.
  - The starter block must carry `"edit": true` on *Fix* and *Docstring*.
    Without it, copying the block silently loses edit mode, because
    `resolvePresets` replaces the list rather than merging it.
- **`CLAUDE.md` conventions.**
  - Strict TypeScript, with `exactOptionalPropertyTypes`.
  - `vscode` only in `extension.ts` and the `real-*.ts` adapters.
  - Tests first.

## Approaches

The owner picked **both** (A + B). These were weighed and not taken:

- **Edit presets only.** Reliable, but a free-form question never gets a diff.
- ***Show as diff* only.** Covers everything, but a fragment or an example
  snippet makes a misleading diff. B states that assumption in its message.

How it is built: one pure module, **`src/quick-ask-edit.ts`**, wired from
`extension.ts`.

- It reuses from `src/scm/generate.ts`: `spliceSelection` and
  `isWholeFileRewrite`.
- It reuses from `src/diagnostics/context.ts`: `lineStartOffsets`.
- No new `real-*.ts` adapter is needed. The new `vscode` calls are an
  `openDiff` that already exists and a non-modal `showInformationMessage`, both
  already in `extension.ts`.

## Design

### Capture: once, when the question is final

Today the command reads the selection and the text **before** the preset picker
and the input box. During those prompts the file can change, or focus can move.

In the new flow:

- **Before the prompts:** the command keeps only the `document` object of the
  active editor. The ops-preset classification still reads that document's head
  then, as it does today.
- **After the input box returns:** the command captures from that same
  `document`, all at once:
  - the full text;
  - the selection (it re-reads `editor.selection`);
  - the code sent as context;
  - the target.

The staleness check compares against **this** capture.

### The target: what a diff replaces

- **Selection.** The selection, **widened to whole lines**:
  - `start` is the offset at which the first selected line starts.
  - `end` is the offset at which the last selected line's content ends:
    - before its line terminator, both `\n` and `\r\n`;
    - so the terminator is never inside `[start, end)`.
  - A selection that ends at **character 0** of a later line does not count
    that line. Its last line is the one before.
  - The code sent as context, for **every** preset, is `fullText.slice(start,
    end)`. This sends the whole lines, not the raw selection, so B's diff and
    the prompt cover the same lines.
  - The egress preview's file note names the range: `lines N–M`, one-based. It
    no longer says "selected code", because the widening can send text the user
    did not select.
- **No selection.** The whole document: `start` is 0 and `end` is
  `fullText.length` less one trailing line terminator, if there is one. The
  splice then keeps the file's final newline.
- **There is no target** when any of these holds:
  - the document's `uri.scheme` is not `file`;
  - the code is blank (whitespace only);
  - `clampContext` truncated the code, whether it was a selection or the whole
    file. A clamped selection would otherwise splice a partial reply over the
    un-sent tail.
- **When there is no target:**
  - A and B both fall back to today's Markdown tab.
  - An edit preset says why in a notification: the file is not on disk; there
    is nothing to edit; or the context was too large to send whole.
  - B simply makes no offer.

The target is `{ path, fullText, start, end, eol }`:

- `path` is `document.fileName`, which is the file system path for a `file:`
  document;
- `eol` is `"\r\n"` when `fullText` contains `\r\n`, else `"\n"`.

Shim changes needed:

- `TextEditorLike.selection.start` and `.end` gain `character: number`.
- Test fixtures are updated to match.
- The path comes from `document.fileName`. No `fsPath` is added to
  `TextEditorLike`.

### Reading the reply's code

A new pure function, `splitFirstFence(reply): { code, prose } | undefined`, in
`quick-ask-edit.ts`:

- **The opening fence:** the first line that matches `/^\s*(`{3,})/`.
- **The closing fence:** the next line whose trimmed text is a run of backticks
  at least as long as the opener's run. This is the same rule as `fencedBlock`
  in `src/branch/review-context.ts`, so a shorter fence inside the code does
  not end it.
- **`code`:** the lines strictly between the two fences, joined with `\n`.
  - Every `\r\n` and lone `\r` in it is normalised to `\n`.
  - Trailing `\n`s are stripped. The target excludes the line terminator, so a
    trailing newline in the code would add a blank line to the diff.
- **`prose`:** the reply with the opener line through the closer line removed,
  trimmed.
- It returns `undefined` when there is no opener or the block never closes.

`extractCode` is **not** used. With no fence, it returns the whole reply.

### A. Edit presets

**Data.**

- `QuickAskPreset` gains `edit?: true`. An absent key means *not an edit
  preset*. It is never set to `edit: undefined`.
- The defaults:
  - *Fix* gets `edit: true`.
  - *Docstring* gets `edit: true`, and its prompt becomes "Add a docstring /
    doc comment to this code, keeping the code itself unchanged." A comment
    alone would otherwise be spliced over the function and delete it.
- `resolvePresets` carries the key only when `rec["edit"] === true`.

**Prompt.**

- When the picked preset is an edit preset **and** there is a target, a pure
  `editInstruction(target, scope)` is appended to the user's question,
  separated by a blank line.
- The result goes to `buildQuickAskPrompt` as `question`, so the instruction
  sits **before** the fenced code, as `buildDocstringsPrompt` does.
- The wording, with N–M one-based:
  - *Selection:* "Reply with the replacement for the whole of lines N–M, as a
    single fenced code block, indented as it should appear in the file. Put any
    explanation after the block."
  - *Whole file:* "Reply with the complete updated file as a single fenced code
    block. Put any explanation after the block."
- The wording does **not** say "no prose", because the prose has a home here.
- The input box still shows only the preset's prompt, and the user edits that.
- The instruction is fixed, and the payload preview shows it. Edit mode is
  decided by the preset picked, not by what the question says.
- An edit preset with **no target** sends no instruction, so it behaves like a
  plain preset, plus the notification above.

**Egress preview.**

- `action` stays `"Quick Ask"`.
- An edit preset's meta adds one `omissions` line: "The reply is requested as a
  code edit of lines N–M" (or "…of the whole file").
- It contains no path separators, so `footerLines` keeps its redaction note.

**Reply handling.** A pure `planEditReply(input)` returns one of four plans,
which `extension.ts` executes:

1. **`text`, with a note.** The reply opens in the Markdown tab, plus a
   warning notification. This happens when:
   - there is no fenced block: "the reply had no code block, so there is no
     diff";
   - the code equals the target's current text: "the reply's code matches the
     file — nothing to change";
   - the live text differs from the capture, or the document can no longer be
     read: "<file> changed while Nimbus was answering, so the diff would be
     misleading".
2. **`diff`.**
   - `left` is the captured full text.
   - `right` is built in this order:
     1. The code's line endings are converted to `target.eol`.
     2. On a selection, when `isWholeFileRewrite(code, fullText, start, end)`
        holds, `right` is the code unspliced, the same rule as *Suggest a fix*.
     3. Otherwise, `right` is `spliceSelection(fullText, start, end, code)`.
   - The title is `<basename> ↔ Nimbus quick ask`.
   - `prose`, which may be empty, opens in the Markdown tab **first**, then the
     diff, so that the diff is the tab left in focus.

**The staleness read.**

- It looks the path up in `workspace.textDocuments`: the document whose
  `uri.scheme` is `file` and whose `uri.fsPath` is `sameFile` to `target.path`.
- It runs **after** the reply arrives. For B it runs again at the click.
- A missing document counts as changed.

### B. *Show as diff* on any other reply

This covers a non-edit preset, or a custom question.

- The Markdown tab opens as today.
- When `splitFirstFence(reply)` is defined **and** there is a target, the
  command calls `showInformationMessage` with an action button and **does not
  await it**: the promise's `then` is voided.
- The message is non-modal, so `detail` would not render. The assumption goes
  in the message itself: "Nimbus: this reply has code. Show it as a diff,
  assuming its first code block replaces the whole selection?"
  - On a whole-file target, the end reads "…replaces the whole file?"
  - The button is *Show as diff*.
- A click runs `planEditReply` with the capture and the same reply. The
  staleness read is taken **at the click**.
  - A `text` plan shows only its notification, because the Markdown tab is
    already open.
  - A `diff` plan opens only the diff.
- Ignoring the message does nothing. While the message is pending, the closure
  holds the capture and the reply, which is no more than the open tab already
  holds.

### Unchanged

These work as they do today:

- the preset picker, and the ops presets on infra files;
- the input box and its validation;
- the truncation warning;
- `redactPath` for the name sent;
- `oneShotInvokeOptions`;
- cancelling at the preview, which stays silent.

## Docs

- `docs/settings.md`:
  - The `nimbus.quickAsk.presets` section documents `edit`.
  - The jsonc starter block gains `"edit": true` on *Fix* and *Docstring*, and
    the new *Docstring* prompt.
- `package.json`:
  - The setting's item schema gains `edit` (a boolean).
  - The description says what `edit` does.
  - It keeps the default enumeration sentence.
- `README.md` and `resources/walkthrough/quick-ask.md` (which ships in the
  .vsix): one line saying *Fix* and *Docstring* open as a diff you apply, and
  that other replies with code offer *Show as diff*.
- `docs/architecture.md`: a *Quick Ask as a diff* block with these decisions:
  - A + B;
  - capture after the input box;
  - the whole-line target, and the terminator excluded from it;
  - no target on truncation, a non-file document or blank code;
  - CRLF;
  - the line-anchored fence rule;
  - why there is no "no prose" instruction;
  - the Docstring prompt change.
- `docs/ROADMAP.md`: remove the Phase 2 item.
- `CLAUDE.md`: the Quick Ask clause says edit presets reply as a diff, and
  other code replies offer *Show as diff*.

## Testing

### `quick-ask-presets`

- The defaults carry `edit: true` on *Fix* and *Docstring* only.
- `resolvePresets`:
  - keeps `edit: true`;
  - for `"true"`, `1`, `false`, `null` and a missing key, the resolved preset
    has **no** `edit` key.
- The starter-block test parses the jsonc entries and asserts that `edit: true`
  is on *Fix* and *Docstring* and on no other entry.

### `quick-ask-edit`

- **Target widening:**
  - a mid-line start and a mid-line end;
  - an end at character 0 of a later line;
  - a single line;
  - the last line with no trailing newline;
  - a CRLF document, where `end` excludes `\r`;
  - a whole document;
  - no target for a non-`file` scheme, blank code or truncation (selection and
    whole file).
- **`splitFirstFence`:**
  - no fence;
  - an unclosed fence;
  - a four-backtick fence holding a three-backtick line;
  - a mid-line triple backtick, which is not an opener;
  - prose before and after;
  - CRLF inside the code.
- **`editInstruction`:** the selection and whole-file wording, with one-based
  N–M.
- **`planEditReply`:**
  - no fence → `text`;
  - unchanged code → `text`;
  - stale live text → `text`;
  - missing live text → `text`;
  - a spliced diff;
  - a whole-file-rewrite reply on a selection → unspliced;
  - a whole-file target;
  - CRLF: the right side keeps `\r\n`, never `\r\r\n`, and the line after the
    splice is intact;
  - prose present or empty.
- **Egress meta:** an edit preset adds the edit line, and the redaction note
  survives.

### `extension.test.ts`

- An edit preset sends the instruction through the gate and opens the prose tab
  before the diff.
- The capture happens after the input box: an edit made while the input box is
  open is in the payload, and it does not trip staleness.
- A non-edit reply with code shows *Show as diff* without blocking the
  command's promise. A click opens the diff. An edit between the reply and the
  click refuses the diff.
- An edit preset on a truncated selection sends no instruction, notifies, and
  opens text.
- An untitled document never offers a diff.

## Left to the builder

- The exact notification copy, keeping the facts above.
- Whether `planEditReply` returns a discriminated union (expected) or an
  equivalent shape. It must stay pure.

## Real-editor check (after merge)

- *Fix* on a selection: the diff's right side changes only those lines.
- *Docstring* on a small file with no selection: a whole-file diff that keeps
  the code.
- *Explain* on code: *Show as diff* appears, and editing the file before
  clicking refuses the diff.
- A CRLF file: only the changed lines show.
- An untitled buffer: text only, no offer.
