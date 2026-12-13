# Sessions: name, pin, search, export, clear — design

Status: written 2026-12-13 under the owner's standing instruction to build Part 1
end to end and stop only for design questions or major issues; the calls below
are mine and are listed as such in the PR. Roadmap: Part 1, Phase 3 —
*Sessions*.

## Intent

The Sessions view lists chat sessions as `Session 3f2a91c0 · 2h ago · 14 msgs`
and does one thing: reopen one in the chat panel. After a week of use that list
is a wall of hex. This lets you **name** and **pin** a session (pinned ones sit
first and survive *clear all* and the Gateway's expiry), **search inside** one,
**export** its transcript, and **clear** one or all.

## Goals

- Find a session again by its name, or by what was said in it.
- Keep the sessions that matter (pin) and drop the rest (clear).
- Take a transcript out of Nimbus as Markdown.

## Non-goals

- Searching across every session at once (`sessionRecall` takes one session).
- Writing files: export opens an untitled Markdown buffer; the user saves it.
- Editing a transcript, or merging sessions.
- Predicting which sessions the Gateway will refuse to name or pin — nothing in
  `SessionListEntry` says who created a session.

## Anti-goals

- **A refusal that reads as a failure, or a guessed reason.** The roadmap says
  the Gateway refuses to name or pin a session the editor didn't create; the
  pinned client documents only a connection-*kind* check
  (`ERR_SESSION_FORBIDDEN_CLIENT`, which the editor's `kind: "editor"` passes).
  Neither the code nor the wording of a per-session refusal is known here, so a
  refusal is shown as *the Gateway's own message*, framed as a refusal, not a
  failure — never a reason we made up. An older Gateway (method not found)
  gets its own sentence.
- **A clear without a confirmation.** Both clears are modal; clear-all says how
  many pinned sessions it keeps.
- **A chat that keeps writing into a cleared session.** Clearing the session the
  chat panel is on starts a new conversation there.

## Constraints

- Client 0.24.1: `sessionList()` → `{ sessions: { sessionId, lastWriteAt,
  chunkCount, title: string | null, pinned: boolean, pinnedAt: number | null }[] }`
  (`title` null and `pinned` false from an older Gateway);
  `sessionSetTitle({ sessionId, title: string | null })` (1–200 chars trimmed, no
  control characters; `null` clears); `sessionSetPinned({ sessionId, pinned })`;
  `sessionRecall({ sessionId, query, topK? })` → `{ chunks: { chunkText, role:
  "user" | "assistant" | "tool", createdAt, distance }[] }`;
  `getSessionTranscript({ sessionId, limit? })` → `{ turns, hasMore }`;
  `sessionClear({ sessionId? })` → `{ ok, cleared, keptPinned? }`.
- None of these is an LLM completion or agent call, so none goes through the
  egress gate (the choke-point test stays untouched) — the same reason
  `searchRanked` doesn't. `sessionRecall` does embed the query with the
  Gateway's local embedding runtime, so it can fail with `-32021` while that
  runtime warms up.
- Errors arrive as the client's `JsonRpcError` (`isJsonRpcError`, numeric
  `code`, `data`, `message`); there are no exported constants for the
  `ERR_SESSION_*` names.
- `getSessionTranscript` returns only `user`/`assistant` turns; session memory
  (what `sessionRecall` searches) also holds `tool` chunks. The extension
  already rehydrates with `limit` ≤ 500 (`nimbus.transcriptHistoryLimit`'s
  max); whether the Gateway returns the first or the latest turns when it
  truncates isn't documented.
- `vscode` only in `extension.ts` / `real-*.ts`; logic in pure modules
  (`src/sidebar/sessions.ts`, a new `src/sessions/` for command logic over
  injected deps).
- Command Palette rule (CLAUDE.md): every session command can prompt for its
  target with a Quick Pick of sessions, so all stay palette-visible.

## Approaches

**Where actions live.**
1. *Row context menu (inline Pin/Unpin icon + a menu for the rest), each command
   falling back to a session Quick Pick from the palette* — **chosen**; the
   pattern the Connectors view uses.
2. *A session detail webview* — rejected: a second webview for five buttons.

**Export.**
1. *Untitled Markdown buffer* — **chosen**: nothing is written without the user
   saving; no path handling.
2. *Save dialog + `workspace.fs.writeFile`* — rejected: more surface for no gain.

**Search inside.**
1. *Input box → `sessionRecall` → a Quick Pick of hits; accepting opens the
   session in the chat panel* — **chosen**.
2. *Filter the transcript client-side* — rejected: `sessionRecall` is the
   semantic search the Gateway already offers, and transcripts are paged.

## Design

### 1. Rows — `src/sidebar/sessions.ts`

`SessionSummary` gains `title: string | null`, `pinned: boolean`, `pinnedAt:
number | null` (defaults `null`/`false`/`null` when the Gateway omits them).

- Label: the title when set, else `Session <short id>` (today).
- Description: `pinned · ` prefix when pinned, then today's `<relative> · <n> msgs`.
- Tooltip: title (if any), full id, last active, message count, `Pinned
  <date>` when pinned.
- Icon: `pinned` when pinned, else `comment-discussion`.
- `contextValue`: `nimbusSession` or `nimbusSessionPinned` (drives Pin vs Unpin).
- `payload`: the `SessionSummary` (menus read the node, not `command.arguments`).
- Order: pinned first (by `pinnedAt ?? 0` descending), then the rest in the
  Gateway's order — applied client-side so an older ordering can't bury a pin.
- `sessionLabel`, `sessionDescription` and `sortSessions` are exported so the
  commands' Quick Pick uses the same text and order as the rows. (The client
  already defaults `title`/`pinned`/`pinnedAt` for an older Gateway; the
  extension's own type makes them required and existing tests are updated.)
- A stable `id` `session:<sessionId>`.

### 2. Commands — logic in `src/sessions/commands.ts`, wiring in `extension.ts`

Each takes an optional row/summary; without one it shows a session Quick Pick
(label/description as the rows) and stops on Esc. Common rules:
- **Not connected** → `Nimbus: not connected to Gateway.` (error message, as
  Search), no prompt. The Quick Pick's session load throws when disconnected
  rather than looking like zero sessions.
- **Zero sessions** → info `Nimbus: no sessions yet.`; Pin offers only unpinned
  sessions and Unpin only pinned ones (`Nimbus: no unpinned sessions.` /
  `no pinned sessions.` when none qualify).
- **One action per session at a time** (an in-flight set keyed by session id,
  as the Connectors commands do); a second click while one runs does nothing.
- Every mutation refreshes the Sessions view; every failure goes through one
  mapper (§3); a transport failure also calls `connection.noteTransportFailure`
  (as other loaders do — `loadSessions` gains this too).

| Command | Title | Behaviour |
|---|---|---|
| `nimbus.renameSession` | Rename Session… | Input box prefilled with the title, prompt `Name this session (leave empty to clear the name)`. Live validation: empty after trim is allowed (clears → `null`); otherwise 1–200 chars after trim and no control characters. Sends `trimmed === "" ? null : trimmed`; equal to the current title → no call. |
| `nimbus.pinSession` / `nimbus.unpinSession` | Pin Session / Unpin Session | `sessionSetPinned`. Inline icon on the row (`$(pin)` / `$(pinned)`). |
| `nimbus.searchInSession` | Search in Session… | Input box (non-empty) → `sessionRecall({ sessionId, query, topK: 8 })`. **`tool` chunks are dropped** (they never appear in the chat a hit would open, and can carry raw tool output). Quick Pick: label the first non-empty line of `chunkText` (control characters stripped, clamped to 120 chars, `$(` neutralised so it can't render as an icon), icon by role (`account` user / `hubot` assistant), description relative time, detail the following ~200 chars (same cleaning). No user/assistant hit → info `Nimbus: no matches in this session.` Accepting opens the session in the chat panel **and reveals the panel** (`nimbus.openSession` today resumes without revealing an already-open panel — fixed here). `-32021` → `Nimbus: the Gateway's search is still warming up — try again in a moment.` |
| `nimbus.exportSession` | Export Session Transcript | `getSessionTranscript({ sessionId, limit: 500 })`; zero turns → info `Nimbus: nothing to export — this session's transcript is empty.` Otherwise an untitled Markdown buffer named `session-<short id>.md` (never the title: `?`/`#` would truncate the untitled URI): `# <title, or Session <short id>>`, `Exported <ISO time> · <n> turns`, then per turn a `## You — <ISO time>` / `## Nimbus — <ISO time>` heading and the text **inside a fenced block** whose fence is one backtick longer than the longest backtick run in that text — so a turn can't forge a turn boundary, inject a link/image or raw HTML into a preview. `hasMore` → a note under the header: `> Incomplete: <n> turns shown; the Gateway holds more.` |
| `nimbus.clearSession` | Clear Session… | Modal: `Clear "<label>"? Its messages are deleted from the Gateway.` (+ ` It is pinned.` when pinned), button `Clear`. If it is the current chat session (`sessionStore.get()`): **first** reset the conversation — stopping any in-flight reply — using the same path as *New Conversation* (agent, attachments, view all reset; when the panel is closed, just clear `sessionStore`, without opening the panel); **then** `sessionClear({ sessionId })`. |
| `nimbus.clearAllSessions` | Clear All Sessions… | The Sessions view's `…` menu (not next to Refresh) and the palette. Modal: `Clear all unpinned sessions?` + (` <n> pinned session(s) will be kept.` when the current list has pins), button `Clear`. If the current chat session is in the current list and **not** pinned, reset the conversation first (as above). Then `sessionClear({})` → info `Nimbus: sessions cleared` + ` — kept <n> pinned` when `keptPinned > 0`. |

### 3. Errors — one mapper, `describeSessionError(err, action)` (pure)

`action` is the verb (`rename`, `pin`, `unpin`, `search`, `export`, `clear`).
Using `isJsonRpcError(err)`:
- `code === -32601` (method not found) → info `Nimbus: this Gateway can't
  <action> sessions — update Nimbus.`
- `code === -32021` → info (search warming, as above).
- any other `JsonRpcError` (the Gateway answered and refused: forbidden, not
  found, invalid params, ownership) → info `Nimbus: the Gateway refused to
  <action> this session: <message>` and the view refreshes (a "not found" means
  the row is stale).
- anything else (transport, timeout) → warning `Nimbus: couldn't <action> the
  session: <message>`, logged at warn.
No error toasts; no reason is invented.

### 4. Manifest

Commands above (category `Nimbus`), `view/item/context` for
`viewItem =~ /^nimbusSession/` (rename, search, export, clear in groups; pin
inline for `nimbusSession`, unpin inline for `nimbusSessionPinned`), Clear All in
the Sessions view's `view/title` overflow group (`1_sessions`, `when`
`view == nimbus.sessionsView && nimbus.connected`), Refresh stays in
`navigation`; palette visible when `nimbus.connected`.

## Testing

- `sessions.ts`: label/description/tooltip/icon/contextValue/payload/id for
  titled, untitled, pinned; ordering pinned-first by `pinnedAt`; older-Gateway
  defaults.
- `src/sessions/commands.ts`: each command with a row and via Quick Pick
  (Esc stops; zero sessions → info; Pin/Unpin filtered); not connected → error,
  no prompt; in-flight guard; rename validation (empty allowed → `null`, 201
  chars / control char rejected), unchanged → no call; pin/unpin; recall: tool
  chunks dropped, `$(` neutralised, control chars stripped, empty → info,
  accept → open + reveal, `-32021` message; export: exact Markdown incl. a turn
  containing ```` ``` ```` (fence grows), a turn containing `## You`, the
  `hasMore` note, zero turns → info, file name `session-<short>.md`; clear:
  modal text incl. pinned, cancel → no call, current session → reset **before**
  `sessionClear`, panel closed → `sessionStore` cleared without opening the
  panel; clear-all: modal text with/without pins, current unpinned session
  reset first, current pinned kept, kept-pinned info; every
  `describeSessionError` branch; view refreshed after each mutation;
  `noteTransportFailure` on a transport error.
- `extension.test.ts`: wiring, palette Quick Pick fallback, manifest entries.

## Docs

CLAUDE.md (Sessions view mention), `docs/architecture.md` (why refusals aren't
predicted; export as a buffer; clearing the current session), README, ROADMAP
(remove *Sessions*), `docs/development.md` real-editor checks (rename/pin on a
CLI-created session shows the refusal; clear-all keeps pins). Spec and plan
deleted after the F5 pass.

## Left to the builder

- Menu grouping order; exact Quick Pick detail lengths.
