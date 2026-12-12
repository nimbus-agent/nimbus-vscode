# "Ask Nimbus" CodeLens — design

Status: approved in conversation 2026-12-12. Roadmap: Part 1, Phase 2 — *Answers
become edits*, item one (*Faster attaching* follows it).

## Intent

Asking Nimbus about one function today takes three steps: select the function by
hand, right-click, *Attach Selection to Ask*. A lens above each function makes it
one click: **Ask Nimbus** opens the Ask panel with that function attached, ready
for a question. It is the cheapest way into Ask from the code itself, and the
first item of a phase whose point is moving from answers to edits.

## Goals

- A lens above every function, method and constructor in a file on disk.
- Clicking it attaches that function's **current** text to Ask as a `selection`
  attachment — the same kind *Attach Selection to Ask* produces — and reveals
  the panel.
- A palette and editor-context-menu command, **Attach Enclosing Function to
  Ask**, that does the same for the function the cursor is in (no lens needed,
  keyboard-friendly).
- A setting to switch the lenses off, and a one-click way to do it from the
  status-bar quick menu.

## Non-goals

- Lenses on classes, interfaces or other non-function symbols.
- Lenses on functions nested inside another function's body.
- Lenses in untitled buffers, virtual documents (our own reply tabs included),
  notebook cells.
- Edit presets (Fix, Docstring) on the lens — that is Quick Ask's job.
- Any new outbound path. Nothing leaves until the user presses Send in Ask,
  which already records rather than prompts because its chips show exactly what
  will be sent (`buildAttachedContext`). No `EgressKind`, no gate change.

## Anti-goals

- **Attaching the wrong code.** A lens drawn before an edit must never attach
  whatever now sits at its old line range. The click re-resolves the function;
  if it cannot, it says so and attaches nothing.
- **Layout jumping.** Lenses do not appear and disappear with the Gateway
  connection; a lens that comes and goes shifts every line below it.
- **A second attachment model.** No new attachment kind, chip state or budget —
  the existing `selection` path, its clamping and its secret-path refusal apply
  unchanged.

## Constraints

- `vscode` is imported only by `src/extension.ts` and the `real-*.ts` adapters.
  The lens provider is a new adapter, `src/codelens/real-code-lens.ts`, which
  makes **ten** `vscode`-importing files — CLAUDE.md's "nine" is updated.
- Function ranges come from `vscode.executeDocumentSymbolProvider`, so a lens
  appears only in languages whose extension provides document symbols. That
  is a deliberate limitation, not a bug.
- Strict TS, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`.
- Lines sent outward are one-based (`briefs/params.ts`, `diagnostics/context.ts`,
  the existing `attachSelectionToAsk`).

## Approaches

1. **CodeLensProvider over the document-symbol API** — *chosen.* Covers every
   language the user already has a symbol provider for; no grammars to ship or
   maintain; the same source GitLens and test runners use.
2. **Our own parser (regex or tree-sitter per language)** — rejected: fewer
   languages than the installed extensions already cover, a larger bundle, and
   grammars to maintain.
3. **Attach a live range re-read at send** — rejected: a stored range drifts
   under edits, which is why `selection` is already a snapshot; re-finding a
   function by name at send is fragile under overloads and renames, and the
   chip could stop matching what was sent.

Within (1), lenses carry only an address and the click re-fetches symbols,
rather than trusting the range captured when the lens was drawn (see *Click*).

## Design

### Symbol selection — `src/codelens/symbols.ts` (pure)

Input: a plain, adapter-converted symbol list, `FunctionSymbolLike`-shaped:
`{ name, kind, container, range: { startLine, endLine }, children }` with
zero-based lines. Providers may return either `DocumentSymbol[]` (a tree) or
`SymbolInformation[]` (flat, no children); the adapter converts both to this
shape (flat → `children: []`, `container` from `containerName`; tree →
`container` is the parent symbol's name, `""` at top level).

- **Function kinds:** `Function`, `Method`, `Constructor`. Everything else is a
  container at most.
- **Candidates** are function-kind symbols, gathered from the whole tree
  (descending through classes, namespaces, modules, objects, and every other
  container) and sorted by `(startLine, endLine)` descending-length-first, then
  filtered **geometrically**: a candidate is dropped when an *earlier-kept*
  candidate's range contains it (`kept.start <= c.start && c.end <= kept.end`).
  Containment is inclusive, so of two identical ranges the first in that order
  is kept and the duplicate dropped — never both. One rule covers both
  provider shapes, since the flat shape has no parentage to inspect. A method
  inside a class survives (the class is not a candidate); a closure inside a
  function does not.
- **Lenses:** one per candidate, on its start line. After containment no two
  candidates share a start line (the shorter is contained in the longer), so
  this is also one per line. Two candidates *can* share a boundary line
  (`} function b() {` — `a` ends where `b` starts); both keep their lenses.
- `enclosingFunction(candidates, line)` returns the candidate whose range
  contains `line`; if two share a boundary line, the one that **starts** later
  (the innermost-looking one, `b` above).
- `rematch(candidates, recorded)` — used at click; `recorded` is
  `{ name, kind, container, startLine, endLine }` from the lens. The key is
  `(container, name, kind)`. Among keyed candidates:
  1. those whose range **overlaps** the recorded range → the one with the
     nearest start line (tie → earlier);
  2. else, if **exactly one** keyed candidate exists → it (the function moved,
     e.g. a paste above it, before the lens refreshed);
  3. else `undefined` (renamed, deleted, or ambiguous).
  The container is what keeps a deleted `A.init` from re-matching `B.init`
  900 lines away; two same-named functions in one container that both moved
  out of range is the ambiguous case, and attaching nothing is the safe answer.

### The lens — `src/codelens/real-code-lens.ts` (adapter)

- `registerCodeLensProvider({ scheme: "file" }, …)` — the same selector as the
  lightbulb (`diagnostics/real-provider.ts`).
- `provideCodeLenses` returns `[]` while `nimbus.codeLens.enabled` is false;
  otherwise fetches symbols, runs `symbols.ts`, and returns one lens per
  candidate titled **`$(comment-discussion) Ask Nimbus`**, whose command is the
  hidden `nimbus.attachFunctionToAsk` with argument
  `{ path, name, kind, container, startLine, endLine }` — `path` is the
  document's `fsPath` (the selector guarantees `file` scheme). An address, not
  text.
- An `onDidChangeCodeLenses` emitter fires when that setting changes, so the
  toggle takes effect without reopening files.
- The adapter also exports the symbol fetch-and-convert used by both commands,
  so `extension.ts` never handles `DocumentSymbol` / `SymbolInformation`.
- A provider that throws or returns `undefined` yields no lenses and logs one
  debug line per failed call — never an error toast on a passive surface.

### Click — `nimbus.attachFunctionToAsk` (hidden from the palette)

0. Validate the argument with a pure `parseLensArg(unknown)`: the command is
   registered, so any extension can call it. Anything malformed is ignored
   silently (no toast — a user never produces one).
1. Open the document (`workspace.openTextDocument(path)`, which returns the
   live buffer when open) and re-fetch symbols. If opening rejects (file
   deleted): *"Nimbus: that file can no longer be read."* and stop.
2. `rematch`. No match: *"Nimbus: that function is no longer in this file."*
   and stop.
3. Text = whole lines `startLine` … `endLine` of the **live** buffer, sliced
   from `getText()` by a pure `wholeLines(text, start, end)` that keeps each
   line's own line ending (the last line's included, if present). Whitespace-
   only: *"Nimbus: that function is empty."* and stop.
4. `ensureChatController()`, then `ctl.attach({ kind: "selection", path:
   toRepoRelative(workspaceRoot(), fsPath), startLine: startLine + 1,
   endLine: endLine + 1, text })`, then reveal the panel — exactly what
   `attachSelectionToAsk` does. (`ensureChatController` shows its "not
   connected" message only when it must create the controller; an already-open
   panel accepts the attachment while disconnected, as *Attach Selection* does
   today, and Send reports the disconnect.)

The attach step is shared with `attachSelectionToAsk` (one helper, so the two
cannot drift on path or line base).

### Palette — `nimbus.attachEnclosingFunctionToAsk`

*Nimbus: Attach Enclosing Function to Ask.* Visible in the palette under
`editorIsOpen` (the manifest test forbids `*Focus` clauses there) and in the
editor context menu, group `nimbus@11` after *Attach Selection to Ask*, under
`editorTextFocus && resourceScheme == file`. Behaviour:
- no active text editor (a webview or diff tab is focused): *"Nimbus: open a
  file first."*;
- active document not `file` scheme: *"Nimbus: only files on disk can be
  attached this way."*;
- cursor (the selection's `active` position) outside any function: *"Nimbus:
  the cursor is not inside a function."*;
- otherwise steps 3–4 above with that candidate.

### Setting and quick menu

- `nimbus.codeLens.enabled` — boolean, default **true**: *"Show an 'Ask Nimbus'
  link above each function, which attaches it to Ask. Needs a language extension
  that provides document symbols."* Documented in **both** `docs/settings.md`
  and `README.md`'s settings table — `check-settings-docs` fails on either
  missing.
- The status-bar quick menu (`src/sidebar/quick-actions.ts`) gains one entry
  that reflects the current value: *Hide Ask Nimbus lenses* while on, *Show Ask
  Nimbus lenses* while off. It runs `nimbus.toggleCodeLens` (palette-visible,
  *Nimbus: Toggle Ask Nimbus Lenses* — it needs no target). The toggle writes
  the negated effective value at the **most specific level that currently
  defines it** (`inspect()`: workspace-folder, then workspace, then global;
  none → global), so a workspace override cannot make the toggle a silent
  no-op. The read and write are scoped to the active file when there is one
  (an unscoped `inspect()` never reports a folder value, and an unscoped
  folder-level write throws). The write lives in the adapter against the real
  API — `WorkspaceConfigSection` in the shim exposes only `get()`, and
  widening it for one caller is not worth it. The quick-actions list takes a
  `codeLensEnabled()` dep instead of being fully static.
- Lenses show whether or not the Gateway is connected (anti-goal: layout jump).

## Testing

- `symbols.ts`: empty input; top-level functions; methods inside a class kept;
  a function nested in a function dropped; identical ranges keep exactly one;
  the flat `SymbolInformation` shape gives the same candidates as the
  equivalent tree; two candidates on one line (both candidates, one lens);
  `enclosingFunction` inside, on the boundary lines, the shared line → the
  later-starting one, outside; `rematch` overlap (nearest wins, tie → earlier),
  moved out of range but unique → it, moved and ambiguous → none, deleted
  with a same-named function in another container → none, renamed → none,
  kind mismatch → none.
- `wholeLines`: LF, CRLF, last line without newline, single line.
- `parseLensArg`: well-formed; each field missing or wrong-typed → undefined.
- The click / enclosing helpers (pure, over injected deps): the one-based
  conversion; whole-line text from the live buffer; the "no longer in this
  file", "empty" and "not inside a function" messages; the attachment shape
  equals what `attachSelectionToAsk` produces for the same lines.
- `quick-actions.ts`: Hide label when on, Show when off, both run
  `nimbus.toggleCodeLens`.
- Manifest: the hidden command is `when: false` in the palette; the enclosing
  command uses `editorIsOpen` (existing test covers the `*Focus` rule).
- `check-settings-docs` for the new setting.
- The adapter, stub-backed: disabled → `[]`; the lens argument shape;
  `DocumentSymbol` and `SymbolInformation` conversion (container included);
  a throwing / `undefined` provider → `[]` plus one debug line;
  `onDidChangeCodeLenses` fires on a `nimbus.codeLens.enabled` change and not
  on an unrelated one. `test/unit/vscode-stub.ts` needs `CodeLens`,
  `SymbolKind`, `EventEmitter`, `Uri.file` and
  `languages.registerCodeLensProvider` (check which exist first).
- The click path: `openTextDocument` rejecting → the "can no longer be read"
  message; malformed argument → nothing.
- `nimbus.toggleCodeLens`: writes the negation at workspace-folder /
  workspace / global per `inspect()` (pure level-picker, tested directly).

## Docs

- CLAUDE.md: the surface paragraph (Ask: the lens and the enclosing-function
  command), Layout (`src/codelens/`), the `vscode`-import count nine → ten.
- `docs/architecture.md`: the geometric nesting rule, re-resolve-at-click, and
  why lenses ignore connection state.
- `docs/ROADMAP.md`: remove the CodeLens item when it ships.

## Left to the builder

- Debug-log wording.

## Open until the real-editor pass

- Whether TypeScript reports `const f = () => {}` as a Function symbol (if it is
  a Variable, React-style components get no lens; accepted for now, recorded in
  ROADMAP if so).
- Lens refresh cadence on large files.
