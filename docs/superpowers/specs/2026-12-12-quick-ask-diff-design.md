# Quick Ask replies as a diff — design

Status: approved by the owner 2026-12-12. Roadmap: `docs/ROADMAP.md` Phase 2,
*Quick Ask replies as a diff*. One PR.

## Intent

Quick Ask (`nimbus.quickAsk`, `src/extension.ts`, helpers in `src/quick-ask.ts`)
works like this today:

- It sends a question about the selection, or the whole file when nothing is
  selected.
- The reply opens in a read-only Markdown tab.
- When the reply holds a fix, the user copies it out of that tab by hand.

The roadmap's direction is *answers become edits*: a reply that changes code
should arrive as a **diff against the real file**, which the user applies.
Two surfaces already work this way, the diagnostic *Suggest a fix* and
*Generate Docstrings*. The owner asked for both of the following:

- **A, edit presets.** Some presets ask for an edit, and their reply opens as
  a diff.
- **B, *Show as diff*.** Any other reply that contains code offers a *Show as
  diff* button.

## Goals

- *Fix* and *Docstring* (the built-in defaults) are **edit presets**.
- A user preset in `nimbus.quickAsk.presets` opts in with `"edit": true`.
- An edit preset's reply opens as a diff of the real file against the file
  with the reply's code spliced over the target lines.
- Any prose around that code still opens, in the usual Markdown tab.
- A non-edit reply that contains a fenced code block opens as today, plus a
  *Show as diff* action that runs the same splice on request.

## Non-goals

- **Applying an edit.** Both sides of the diff stay read-only virtual
  documents (`createDiffOpener`). The user copies what they want. The extension
  never builds a `WorkspaceEdit`. This is a roadmap non-goal.
- **Streaming or cancellable Quick Ask.** That is a separate *Later* item.
- **More than one code block.** Only the first fenced block is spliced.
- **Write tests.** *Generate Tests* already owns that, writing into an untitled
  test buffer.
- **The ops presets** (*Blast radius*, *Ownership*, *Recent changes*). They
  stay prose.

## Anti-goals

- **A misleading diff.** These cases must never be diffed as if they were
  fine:
  - a diff against a file that changed while the request was in flight;
  - a whole-file reply spliced into a selection, which would duplicate
    everything around it;
  - a diff built from truncated context.
- **Losing the explanation.** An edit preset's prose does not vanish because
  the code went to a diff.
- **A silent no-op.** Every case that refuses a diff says why, in the
  Markdown tab or a notification.

## Constraints

- Every model call goes through the pre-flight gate under the existing
  `"quickAsk"` kind (`gateRawAgentInvoke`). There is no new `EgressKind`.
  `extension.ts` must keep not naming the agent-call member; the egress
  choke-point test guards this.
- Reuse what exists. The approaches below name each helper.
- `nimbus.quickAsk.presets` is untrusted setting data. `edit` is accepted only
  as the boolean `true`. Anything else means *not an edit preset*.
- The default preset list is pinned at five sites plus a jsonc starter block
  (`test/unit/quick-ask-presets.test.ts`, the seams skill §6). Labels do not
  change, so the enumerations stay as they are. The starter block in
  `docs/settings.md` must carry `"edit": true` on *Fix* and *Docstring*,
  otherwise copying it silently loses edit mode.
- Conventions from `CLAUDE.md`: strict TypeScript,
  `exactOptionalPropertyTypes`, `vscode` only in `extension.ts` and the
  `real-*.ts` adapters, tests first.

## Approaches

The owner picked *both*: edit presets, and *Show as diff* on other replies.
Two other options were weighed and dropped:

- **Edit presets only.** Reliable, but a free-form question never gets a diff.
- ***Show as diff* only.** Covers everything, but a code fragment or an example
  snippet produces a misleading diff. B's tooltip states that assumption.

How it is built: **one pure module, `src/quick-ask-edit.ts`, with
`extension.ts` wiring.** The pure module reuses the existing helpers:

- `extractCode`, `spliceSelection` and `isWholeFileRewrite` from
  `src/scm/generate.ts`;
- `lineStartOffsets` and `lineEndOffset` from `src/diagnostics/context.ts`.

A `real-*.ts` adapter is not needed. The command already lives in
`extension.ts`, and the new `vscode` calls are an `openDiff` that already
exists plus a `showInformationMessage` action.

## Design

### The target: what a diff replaces

Captured **when the request is sent**, from the active editor:

- **With a selection:** the selection widened to **whole lines**.
  - It starts at the start of its first line.
  - It ends at the end of its last line, including that line's terminator only
    when the selection reached it.
  - A selection ending at column 0 of a line does **not** drag that line in.
  - This mirrors the diagnostic context's rule (`context.ts`) so that the
    prompt and the splice agree.
  - The code sent as context for **any** preset becomes those whole lines, not
    the raw selection. That way B's diff and the prompt cover the same lines.
- **With no selection:** the whole document. This holds only if
  `clampContext` did **not** truncate it. A truncated whole file has **no
  target**: A and B both fall back to text, with a note.

The target is `{ start, end, text: fullText, version: documentText }`. The full
document text is captured at send, so the staleness check can compare it.

### A. Edit presets

- **`QuickAskPreset` gains `edit?: true`.** An absent key means not an edit
  preset. `exactOptionalPropertyTypes` holds: never `edit: undefined`.
  - `DEFAULT_QUICK_ASK_PRESETS`: *Fix* and *Docstring* get `edit: true`.
  - `resolvePresets` carries `edit: true` through only when the raw value is
    exactly `true`.
- **Prompt.** For an edit preset, `buildQuickAskPrompt` receives the user's
  question, which may have been edited in the input box. Then a fixed
  **edit instruction** is appended, in a pure `buildQuickAskEditPrompt`:
  - *With a selection:* "Reply with the replacement for the whole of lines
    N–M as a single fenced code block, indented as it should appear in the
    file. Explanation, if any, goes after the block."
  - *Whole file:* "Reply with the complete updated file as a single fenced
    code block. Explanation, if any, goes after the block."
  - Unlike *Suggest a fix*, it does **not** say "no prose", because the
    prose has a home here.
  - Line numbers are one-based for the model.
- **Egress preview.** The gate's `EgressMeta` for an edit preset adds a note
  that the reply is requested as a code edit. The payload preview already
  shows the full prompt, instruction included. `action` stays `"Quick Ask"`.
  The builder adds an `omissions`-style line or reuses `files[].note`, as long
  as the preview says it.
- **Reply handling** (pure `planQuickAskReply`, returning a plan that
  `extension.ts` executes):
  1. The reply has **no fenced block**: open the Markdown tab as today, plus a
     notification: "Nimbus: the reply had no code block, so there is no
     diff."
     - Use a real fence check, not `extractCode`. `extractCode` falls back to
       the whole reply when there is no fence.
  2. **No target** (truncated whole file): Markdown tab, plus "the file was
     too large to send whole, so there is no diff."
  3. **The document changed since send.** Re-read the live text by **path**
     (`workspace.textDocuments`, as the diagnostic fix does) and compare it
     with the captured full text. If it differs or cannot be read: Markdown
     tab, plus "<file> changed while Nimbus was answering, so the diff would
     be misleading."
  4. **Otherwise:** diff.
     - Left side: the captured full text.
     - Right side: `spliceSelection(fullText, start, end, code)`. If the
       target is a selection and `isWholeFileRewrite(code, fullText, start,
       end)` is true, the right side is the reply's code unspliced, which is
       the same rule as *Suggest a fix*.
     - Whole-file target: the right side is the code.
     - The diff is titled `<file> ↔ Nimbus quick ask`.
     - When the reply has prose outside the first block (anything left after
       removing that block, trimmed), that prose also opens in the Markdown
       tab as `Nimbus reply.md`.
- **Line endings.** A CRLF document's splice keeps the document's line
  endings: the code block's `\n` becomes `\r\n` before splicing when the
  document uses CRLF. Otherwise the diff shows every line as changed.

### B. *Show as diff* on other replies

- A non-edit reply opens the Markdown tab as today.
- If the reply **has a fenced block** and there **is a target**, a
  notification follows:
  - "Nimbus: this reply contains code."
  - Action button: **Show as diff**.
  - The detail text says the first code block is assumed to replace the whole
    selection (or file).
- Clicking runs reply-handling steps 3–4 above.
  - The staleness check runs **at the click**, against the text captured at
    send.
  - The Markdown tab is already open, so step 4's extra Markdown tab is
    skipped.
- No click: nothing more happens. The notification is not modal, and it never
  blocks.

### What stays the same

- The preset picker, the input box, and the ops presets prepended on infra
  files.
- The truncation warning, `redactPath` for the file name sent, and
  `oneShotInvokeOptions`.
- Cancelling at the preview says nothing.

## Docs

Seams §6 and coupled sites:

- `docs/settings.md`:
  - the `nimbus.quickAsk.presets` section documents `edit`;
  - the jsonc starter block gains `"edit": true` on *Fix* and *Docstring*.
- `package.json`: the setting's schema gains an `edit` boolean property. Its
  description mentions it.
- `README.md` and `resources/walkthrough/quick-ask.md` (which ships in the
  .vsix): one line saying *Fix* and *Docstring* open as a diff you apply.
- `docs/architecture.md`: the decisions, as a new *Quick Ask as a diff*
  block. That is A plus B, the whole-line target, the staleness check, the
  CRLF rule, and why there is no "no prose" instruction.
- `docs/ROADMAP.md`: remove the Phase 2 item.
- `CLAUDE.md`: the Quick Ask clause gains "edit presets reply as a diff".

## Testing

- **`quick-ask-presets`:**
  - The defaults carry `edit: true` on *Fix* and *Docstring* only.
  - `resolvePresets` keeps `edit: true` and drops `"true"`, `1`, `false` and
    `null` (the key is absent, not `undefined`).
  - The existing five-site pin still passes. The starter-block assertion
    includes `"edit": true`.
- **`quick-ask-edit`:**
  - Whole-line widening:
    - a mid-line start and a mid-line end;
    - a selection ending at column 0 of the next line;
    - a one-line selection;
    - a selection to EOF with no trailing newline.
  - Edit prompt, selection and whole-file wording, one-based line numbers,
    with the user's question first.
  - `planQuickAskReply` covers:
    - no fence → text with a note;
    - no target → text with a note;
    - changed doc → text with a note;
    - unreadable doc → text with a note;
    - spliced diff;
    - whole-file-rewrite reply on a selection → unspliced;
    - whole-file target;
    - prose outside the block → the tab also opens;
    - no prose → the diff only;
    - CRLF document → the splice keeps CRLF.
  - Show-as-diff offer: only when there is a fence and a target.
- **`extension.test.ts`:**
  - An edit preset sends the instruction through the gate and opens a diff.
  - A non-edit reply with code shows *Show as diff*, and clicking opens the
    diff.
  - Editing the document between send and click refuses the diff with the
    note.
  - The egress meta for an edit preset says it asks for an edit.

## Left to the builder

- The exact `EgressMeta` wording for "requested as a code edit".
- Whether `planQuickAskReply` returns one plan object or a small union. It must
  stay pure, with no `vscode` and no I/O.
- The notification copy, keeping the facts above.

## Real-editor check (after merge)

- *Fix* on a selection opens a diff whose right side changes only those lines.
- *Docstring* with no selection on a small file opens a whole-file diff.
- *Explain* on code shows *Show as diff*.
- Editing the file before clicking it refuses the diff with the note.
- On a CRLF file, the diff shows only the changed lines.
