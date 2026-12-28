# Asking: Quick Ask, attaching and sessions

Part of [Architecture](../architecture.md).

## Quick Ask as a diff

An edit preset — *Fix*, *Docstring*, or a preset with `"edit": true` — opens
its reply as a diff against the real file; any other reply that carries a code
block offers *Show as diff*. Both were asked for: edit presets alone would leave
a free-form question without a diff, and the offer alone would turn every
example snippet into a misleading one. The decisions:

- **Captured once, after the input box.** The command keeps the document when
  it starts but reads its text and selection only when the question is final,
  so an edit made while the picker or input box was open is what is sent — and
  what the diff is checked against.
- **Whole lines.** A selection is widened to whole lines — terminator excluded,
  a selection ending at column 0 not counting that line — and those lines are
  what is sent for every preset, so the prompt and the splice cover the same
  text. The egress preview names the range (`line 2`, `lines 3–7`) rather than
  "selected code", since the widening can send text the user did not select. A
  whole-file target excludes one trailing terminator, so a splice keeps the
  final newline.
- **No target, no diff.** A document that is not a file on disk, blank code, or
  context clamped at 50,000 characters has no target: a clamped selection's
  reply would be spliced over an un-sent tail. An edit preset then sends no
  edit instruction and says why; *Show as diff* is simply not offered.
- **Re-read by path, at the moment it matters.** The open document is found by
  path (`workspace.textDocuments`, `sameFile`), never through the focused
  editor: after the reply, again after the prose tab opens (an awaited open the
  user can edit through), before *Show as diff* is offered, and again at its
  click. Any change since the capture refuses the diff with a note; a diff that
  fails to open leaves the whole reply as text.
- **Shared lines.** `isWholeFileRewrite` — also behind *Suggest a fix* and
  *Generate Docstrings* — treats a long outside line as an echo of the file
  only when the reply holds it more often than the selection does, so two
  functions sharing `const result = compute();` no longer turn a fix to one of
  them into a whole-file diff. What slips past: a whole-file reply that also
  edits the selection's own copy of that line, when no other outside line is
  repeated.
- **A line-anchored fence.** `splitFirstFence` takes the first line opening
  three or more backticks and closes it only on a line of at least as many, the
  rule `fencedBlock` uses; `extractCode` is not used, because with no fence it
  returns the whole reply — exactly the case that must not become a diff.
  Trailing *empty* lines are dropped from the code, since the target excludes
  the terminator, and a target likewise ends on its last line that is not
  empty. A whitespace-only line is content to both — it is kept, and diffs as
  any other line would.
- **CRLF.** The code's line endings are converted to the file's before the
  splice, so a CRLF file does not diff as every line changed.
- **Prose has a home.** Unlike *Suggest a fix*, the edit instruction does not
  say "no prose": what the reply says outside its code block opens in the
  usual tab, before the diff so the diff keeps focus.
- **Docstring keeps the code.** Its prompt asks for the code back with the
  docstring added; a reply holding only the comment would otherwise be spliced
  over the function and delete it.
- **The offer never blocks.** *Show as diff* is a non-modal notification the
  command does not await, and its assumption — that the first code block
  replaces the whole selection or file — is in the message itself, since a
  non-modal message renders no `detail`.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4, an Extension
  Development Host): *Fix* on a selection opened a diff against the real file
  and wrote nothing to it. The round also drove *Show as diff* after a custom
  question, a CRLF file and an untitled buffer
  ([real-editor checks](../real-editor-checks.md)).

## Streaming Quick Ask

Quick Ask's reply streams into its read-only tab and can be cancelled. The
decisions:

- **`askStream`, not `agentInvoke({ stream: true })`.** The latter streams over
  `agent.chunk` notifications, but the pinned client exposes no typed way to
  read them — the call still resolves only with the whole reply — and the
  non-negotiable forbids reaching past the typed client. `askStream` is typed,
  takes `agent`, yields `token` events and can be cancelled, so Quick Ask moved
  to it.
- **Still a modal preview.** The extension chooses Quick Ask's content, so it
  keeps prompting under the unchanged `quickAsk` kind and its *Always send
  here*. `gateCheckedAskStream` in `src/egress/gated-client.ts` awaits
  `gate.check` first and only then resolves the **live** client, so a reconnect
  while the modal is open sends through the new connection, a cancel at the
  preview starts nothing, and no client left at all throws
  `GatewayNotConnected`. The consumer receives that function, never a client,
  so `.askStream(` stays inside `gated-client.ts` and the choke-point allowlist
  did not widen.
- **Progress after the gate.** *Nimbus is answering…* starts only once the
  preview has cleared, so it never sits over a modal still asking whether to
  send. A `hitlBatch` event sets it to *Waiting for your approval…* (the
  request itself still reaches the HITL router); `subTaskProgress` is ignored.
- **Cancel.** An `AbortController` passed as the stream's `signal`, plus the
  handle's `cancel()`, because the client honours the signal only once the
  Gateway has named the stream. A synchronous flag, read before every event and
  again after the stream ends, makes any later `token` or `done` a no-op — no
  diff and no *Show as diff*, even for a Cancel that lands while the tab is
  opening. *— stopped —* is appended only to a tab that had opened; a cancel
  before the first token opens nothing.
- **One tab.** The tab opens once, on the first token (or at `done` for a reply
  that arrives whole, and not at all for an empty one, which gets the usual
  no-reply notice), beside the editor and without taking focus, behind a single
  `opening` promise every later write awaits. `src/real-stream-doc.ts` — a
  content provider on its own scheme, keyed by a sequence number rather than
  the title, its URI built with `Uri.from` (never `Uri.parse`, which cuts a
  title at `?` or `#` and drops the tab's `.md`; the brief and audit tabs
  follow the same rule) — fires `onDidChange` at most every 100 ms, and the
  throttle is flushed on `done`, cancel and error. For an edit preset the
  streaming tab *is* the reply tab: at `done` its content is replaced by the
  prose (or the whole reply, when the plan refuses or the diff fails) instead
  of a second `Nimbus reply.md`.
- **The diff waits for `done`.** It is built from the whole reply with the rules
  of *Quick Ask as a diff* above, re-read by path included; a cancelled or
  failed reply opens none.
- **Errors arrive as events.** An `error` event carries a `code`, not a
  `JsonRpcError`: `transport_closed` is reported to the connection manager, a
  `stream_start_failed` naming method-not-found or `-32601` gets the
  update-Nimbus copy, anything else reads *couldn't answer*. *— error: … —* is
  appended only to an open tab.
- **Sessions.** `askStream` takes no `sessionId` here, so each Quick Ask is its
  own Gateway session, as it was with `agentInvoke`. The real-editor pass of
  2026-12-14 found that it adds no row to the Sessions view (see
  [real-editor checks](../real-editor-checks.md)).
- **The real-editor pass** (2026-12-14, Gateway 12.7.4): the reply streamed
  into its tab, and *Cancel* stopped it both before the first token and
  mid-stream. *Waiting for your approval…* could not be reached: this
  Gateway's consent requests do not reach the editor, an upstream fault. A Gateway
  after 12.15.1 names the stream on each request, and the Ask panel showed it on
  2026-12-23 ([real-editor checks](../real-editor-checks-since-phase-5.md)); in Quick
  Ask it is not driven yet.

## The Ask Nimbus lens

A CodeLens above each function attaches it to Ask, and *Attach Enclosing
Function to Ask* does the same from the cursor. Both produce the `selection`
attachment *Attach Selection to Ask* does, through one shared helper in
`src/activation/`, so the three cannot drift on path or one-based lines. The
decisions:

- **Document symbols, not a parser.** Ranges come from
  `vscode.executeDocumentSymbolProvider`, so every language with an installed
  symbol provider is covered and nothing is bundled; a language without one
  gets no lens. A per-language parser was rejected: fewer languages, a bigger
  bundle, grammars to maintain.
- **Function, Method, Constructor — not nested.** A candidate inside another
  candidate's range is dropped, geometrically and inclusively (of two identical
  ranges one is kept). The geometric rule is what lets the flat
  `SymbolInformation[]` shape, which has no parentage, agree with the
  `DocumentSymbol` tree. After it no two candidates share a start line, so one
  lens per candidate is one per line.
- **Arrow-function consts, from the symbol's own text.** TypeScript reports
  `const f = () => {}` as a Variable or Constant, so in a JavaScript or
  TypeScript document such a symbol becomes a function candidate when
  `arrow-const.ts` judges its text a function. The text is the symbol's exact
  range, with characters, never whole lines: with several declarators on a
  line (`const a = 1, b = () => {}`) each declarator's range starts at its own
  name, and whole lines would judge `b` by `a`'s text. The scan has two
  phases, both capped at 2,000 characters: find the initialiser's `=` at
  bracket depth 0 (`<>` counted, since a type annotation can hold
  `<T = string>` or `(a: number) => void`), then judge only what starts right
  after it — `function`, an identifier then `=>`, or an optional
  type-parameter list and a parameter list followed by `=>` or by `:`, a
  return type and `=>`. It never looks for "the first `=>`", which a type
  annotation, a constraint or a parameter default can each hold earlier. In a
  `.jsx`/`.tsx` document a type-parameter list counts only as `<T,>` or
  `<T extends X>`, the forms TSX requires, so a JSX element is not read as
  one. A binding element of a destructuring (`const { a = () => {} } = o`,
  whose range is `a = () => {}`) is not a declaration: the text before it,
  back to its `const`/`let`/`var`, holds an unclosed `{` or `[`. Rejected:
  asking TypeScript for each variable's type (a request per variable on every
  refresh) and a lens on every multi-line variable (objects and arrays).
  Not covered: wrapped functions (`useCallback(() => …)`) and parenthesised
  casts (`((x) => x) as T`).
- **Class fields.** TypeScript reports a class property as a `Property`, and
  a type member the same way: it walks a call's type arguments, an
  `as`/`satisfies` type and a class expression's members, all of which come
  back as `Property` children of a variable, and `h: () => void` starts exactly
  like `h: () => {}`. So only a class body hands its children the context that
  lets a `Property` (or `Field`) be a function: by the arrow-const scanner,
  unless `abstract` or `declare` is among its modifiers (decorators removed;
  a field *named* `abstract` is not one). An object-literal member with a
  function value needs no rule: TypeScript already reports it as a `Method`.
  A first version also gave `Property` members after a value's `=` or `:` a
  lens; the final review found it lensed only type members
  (`useRef<{ focus: () => void }>`), and it was dropped. A flat provider
  carries no parents, so no field gets a lens there. A class expression's
  arrow fields get none (confirmed in a real editor, 2026-12-21). A TypeScript
  interface's method signatures arrive as `Method` and got a lens, a
  signature with nothing to ask about; the real-editor pass of 2026-12-21 found
  it, and an `Interface` parent now lenses none of its members — in JavaScript
  and TypeScript only, since a Java or C# interface method can have a body.
  `declare function f(): void` still gets one: it arrives as a plain
  `Function`, and telling it from a real one would mean reading its text.
- **The lens carries an address; the click re-resolves.** A lens drawn before an
  edit can be clicked after it. The click re-fetches symbols and re-matches on
  `(container, name, kind)`: a candidate overlapping the recorded range (nearest
  start, ties to the earlier), else one that is unique in the file (the function
  moved), else nothing — and says so. The container is what stops a deleted
  `A.init` re-matching `B.init` elsewhere, so it is the full ancestor path
  (`One.A`, never just `A`) and, for a flat provider's results — which VS Code
  also hands over merged, with empty `children` — the provider's own
  `containerName`. A text read before the symbol lookup must equal one after
  it, or the click refuses: the public symbol command carries no document
  version, and ranges from after an edit would slice the text from before. The file is read before the symbols,
  so a deleted file reports the read failure rather than a missing function.
  A live range re-read at send was rejected for the reason `selection` is a
  snapshot: a stored range drifts under edits.
- **Lenses ignore connection state.** A lens that came and went with the Gateway
  would shift every line below it. A click while disconnected gets Ask's usual
  message.
- **The toggle writes where the value comes from.** *Hide Ask Nimbus lenses* in
  the status-bar menu writes the negated value at the workspace level when the
  workspace overrides it, else the user level, so a workspace override cannot
  make it a silent no-op. Never a folder: the setting is window-scoped, VS Code
  refuses a folder-level write for one, and a resource-scoped `inspect()` in a
  single-folder workspace can report the workspace value as a folder value —
  which is how the first version, reading scoped to the active file, would
  have thrown on exactly the override it exists for.
- **No new outbound path.** Attaching sends nothing; Send is Ask's, which
  records rather than prompts because its chips show exactly what is sent.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4): a lens click attached
  the right function's lines.

## Faster attaching

Four entry points into Ask — the `@` dropdown, the suggested chip for the
active file, *Attach to Ask* on a Search result, and a drop from the Explorer —
all end in the same `ctl.attach({kind: "file" | "index", …})` the Quick Pick
calls. The shared host logic is `src/chat/attach-entry.ts` (over injected deps,
no `vscode`), with the pure trigger/ranking in `mention.ts` and the drop-URI
parser and checks in `drop.ts`. The decisions:

- **Mention keys are resolved host-side, against the latest `seq`.** The webview
  holds a row's label and an opaque `m<seq>:<n>` key, never a path or item id.
  The host keeps the candidate set of the latest *posted* result set only, so a
  key from the set currently on screen still attaches while a newer query is in
  flight, but a key from a superseded set, or a malformed one (`/^m\d+:\d+$/`),
  attaches nothing — the context panel's `<section>:<index>` pattern. The webview additionally drops
  results older than the last one rendered. Two other shapes were rejected:
  `@` opening the existing Quick Pick (it steals focus mid-sentence), and
  shipping the whole file list to the webview once to filter there (it goes
  stale, still needs a round trip for index hits, and puts every workspace path
  into the webview).
- **`attachFilePath` is the picker's path too.** Its `realpath` containment (root
  and target, so a symlink leading out of the workspace is refused) and the
  secret rule (a link is refused when the secret-shapedness of its own name and
  its target's differ, in either direction) now serve the Quick Pick as well, rather than each entry point
  carrying its own copy.
- **Duplicates are a no-op.** A `file` with the same path or an `index` item with
  the same `itemId` is not attached twice, from every entry point including the
  picker. Selections are never deduplicated: two snapshots of a range can differ.
- **Single root.** Mentions, the suggestion and drops all scope to folder 0
  (`workspaceFolders?.[0]`). With no folder open the file sources offer nothing.
  Multi-root is a roadmap question, not an accident.
- **No file watcher: a 30 s TTL on the 5,000-file list.** A watcher would run
  for the whole session to serve a dropdown opened a few times; a stale list for
  at most 30 s was judged the cheaper error. The cap is 5,000 files, 8 file
  rows and 5 index rows; the index is asked only from a 2-character query, and
  the webview debounces ~120 ms.
- **`reset` keeps the suggestion chip.** Like `#attach-mount`, `#suggest-mount`
  is host-owned: the host posts the new conversation's suggestion *before* it
  posts `reset` (`leaveConversation` → `onAttachmentsChanged`, then `reset`), so
  clearing it on `reset` would erase the fresh one. `reset` does close the
  dropdown, and fences off every mention query posted so far, so a late answer
  cannot render into the new conversation.
- **The first row starts highlighted.** The spec had none highlighted, so
  Enter did nothing until ↓ was pressed; the F5 round of 2026-12-14 found that
  reads as broken, and most mention menus preselect. Enter or Tab now takes the
  first row at once; Esc closes the list, after which Enter is a newline.
- **Enter during IME composition is left to the composition**, so confirming a
  candidate never also picks a dropdown row.
- **Drag handlers act only on uri-list drags.** `dragover`/`drop` call
  `preventDefault` only when the drag carries `text/uri-list` or
  `application/vnd.code.uri-list`; a plain-text drag into the textarea still
  works. A uri-list drop is prevented on the whole footer, textarea included, or
  the browser would paste the URI text.
- **The drop is the one place the webview sends something path-like**, so the
  host treats it as untrusted, in order and touching the disk last: at most 20
  entries and 2,048 characters each; strict URI parse; scheme `file` with an
  **empty authority** (a UNC `file://host/share` is refused before any
  filesystem call, so a drop cannot make Windows reach out over SMB); lexically
  inside folder 0; then `attachFilePath`'s realpath and secret checks; a
  directory is skipped. Skips are counted and reported in one message.
  **Whether a drop needs Shift** is not settled: web sources disagree on whether
  an Explorer drag reaches a webview panel without it, so it is decided in the
  real-editor round (see [real-editor checks](../real-editor-checks.md)) and the hint text follows.
- **No new outbound path.** Attaching sends nothing; Send is Ask's own, under its
  recording, and nothing here calls `agentInvoke` or `askStream`.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove the `@` dropdown,
  the suggested chip and Search's *Attach to Ask*, and found the unhighlighted
  first row above. The drop from the Explorer was not driven, so the Shift
  question is still open.

## Sessions: name, pin, search, export, clear

`src/sessions/` — pure `text.ts` (title validation, the one error mapper
`describeSessionError`, search picks, the export Markdown) and `commands.ts`
(the seven commands over injected deps); the rows are `src/sidebar/sessions.ts`
and the wiring is `src/activation/store-commands.ts`. Six RPCs — `sessionList`, `sessionSetTitle`,
`sessionSetPinned`, `sessionRecall` (`topK: 8`), `getSessionTranscript`
(`limit: 500`) and `sessionClear` — all on the Gateway's own session store.
None is a completion or an agent call, so none goes through the egress gate,
for the same reason `searchRanked` does not.

- **Refusals are not predicted.** The Gateway lets the editor rename or pin
  only the sessions its own connection created, so a session started from the
  CLI or the desktop is read-only here. Nothing in `SessionListEntry` says who
  created a session, and the pinned client documents neither the code nor the
  wording of that refusal (only a connection-*kind* check, which the editor's
  `kind: "editor"` passes). Hiding the commands on rows we guess are foreign
  would hide ones that work; so every row offers every command, and a refusal
  — any `JsonRpcError` other than method-not-found (`-32601`, *update Nimbus*)
  and search warming up (`-32021`) — is shown as the Gateway's own message,
  framed as a refusal (`the Gateway refused to <action> this session: …`),
  never as a failure and never with a reason we made up. A refusal also
  refreshes the view, since "not found" means the row is stale. A transport
  failure is the only warning, and the only case logged and reported to the
  connection manager.
- **Export is fenced Markdown in an untitled buffer.** Nothing is written
  until the user saves it, so there is no path handling and no save dialog.
  The buffer is named `session-<short id>.md`, never after the title, because
  a `?` or `#` in a title would truncate the `untitled:` URI. Each turn's text
  sits inside a fenced block one backtick longer than its own longest backtick
  run, so a turn cannot forge a `## You` boundary or inject a link, an image or
  raw HTML into the preview. The title, the one piece of user text outside a
  fence, is backslash-escaped instead: every inline Markdown special
  (`` \ ` * _ [ ] < > ! # ``) and a leading `-`, `+` or ordered-list `.`, so
  an `<img …>` or `[x](…)` in a title shows as text. `hasMore` adds an *Incomplete* note under the
  header; whether a truncated transcript holds the first or the latest turns is
  undocumented, so the note says only that the Gateway holds more.
- **Clearing the current session resets first.** When *Clear Session…* (or
  *Clear All Sessions…*, for a current session that is not pinned) clears the
  session the chat panel is on, it first runs the same reset as *New
  Conversation* — stopping any in-flight reply, clearing the agent override and
  the attachments — and only then calls `sessionClear`, so no late reply writes
  back into a cleared session. With the panel closed it only clears the stored
  session id; it never opens the panel to reset it. The reset is one helper
  shared with *New Conversation*: `newConversation` awaits the reply's cancel,
  which rejects on a severed connection, so a rejection is logged and the
  reset run again (the reply is already dropped, so the second pass has nothing
  to cancel) rather than leaving the cleared session current.
  **The extension mints the session id.** Gateway 12.7.4 answers a streamed
  Ask with `done.sessionId` `""` and records a session only for an id the
  client passes, so a chat that waited for the Gateway to assign one never had
  a session at all: the Sessions view stayed empty and resume had nothing to
  resume (found in the F5 round of 2026-12-14). `createChatController` now
  sends every turn with a session id — the stored one, or for a conversation's
  first turn a fresh `randomUUID()` (`newSessionId`, injectable for tests) —
  and stores a minted id as soon as the request is out. That write is issued
  synchronously and not awaited: `start()` must not suspend between taking the
  stream and consuming it, or a *Stop* in that gap would leave it reading a
  stream it no longer owns, and a later `clear()` or `set()` from *New
  Conversation* or a resume is issued after it and so wins. A failed write is
  logged, not shown — it costs the session link, not the reply. A non-empty
  `done.sessionId` still replaces it, for a Gateway that does assign one.
  Every turn's end fires `onTurnEnded`, which refreshes the Sessions view: a
  turn can create a session, and nothing else tells the view. The
  first turn's id is therefore current before its reply lands; a clear while
  a reply is streaming with nothing current (or, for *Clear All*, a current id
  the list does not hold) still resets too, for the moment before the id is
  stored. And closing the chat panel stops a
  reply in flight, since a reply nobody can see must not later rewrite the
  stored session. Opening the session the panel already shows — a row, or a
  search hit — only reveals the panel, because a resume would cancel a reply
  in flight there.
- **Search drops `tool` chunks.** Session memory, which `sessionRecall`
  searches, also holds tool chunks; they never appear in the chat a hit would
  open, and they can carry raw tool output. Hits are cleaned before they reach
  a Quick Pick — control characters stripped, `$(` neutralised so a hit cannot
  render as an icon — and accepting one opens the session in the chat panel and
  reveals it (*Open Session* now reveals an already-open panel too).
- **Pinned first, client-side.** Rows sort pinned sessions first by `pinnedAt`,
  then the Gateway's order, so an older ordering cannot bury a pin; the palette
  Quick Pick uses the same labels and order. Every command can prompt for its
  target, so all seven stay palette-visible while connected.
- **Rejected:** a session detail webview (a second webview for five buttons),
  a save dialog for export (more surface, no gain), and filtering the
  transcript client-side for search (`sessionRecall` is the Gateway's semantic
  search, and transcripts are paged).
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove rename, pin,
  search, *Clear All* keeping a pin, and clear, and found that a chat made no
  session (the minted id above). It also found that the Gateway stores a
  streamed reply empty: `done.reply` is `""` and `getSessionTranscript` returns
  no turns, so *Export Session Transcript* says the session is empty and a
  resumed session shows *No messages to show* rather than a blank
  conversation. That is upstream; the extension only says so.
