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

- **A refusal that reads as a failure.** The Gateway may refuse to name or pin a
  session the editor didn't create (`ERR_SESSION_FORBIDDEN_CLIENT` and kin), and
  an older Gateway has no such methods. Each case gets a plain sentence saying
  why and where it can be done instead — never a bare error.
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
- All of these read or write the local Gateway's session store and reach no
  model, so none goes through the egress gate (the choke-point test stays
  untouched).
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
- Order: pinned first (by `pinnedAt` descending), then the rest in the
  Gateway's order — applied client-side so an older ordering can't bury a pin.
- A stable `id` `session:<sessionId>`.

### 2. Commands — logic in `src/sessions/commands.ts`, wiring in `extension.ts`

Each takes an optional row/summary; without one it shows a session Quick Pick
(label/description as the rows) and stops on Esc. Every mutation refreshes the
Sessions view afterwards; every failure goes through one mapper (§3).

| Command | Title | Behaviour |
|---|---|---|
| `nimbus.renameSession` | Rename Session… | Input box prefilled with the title; validates 1–200 chars after trim and no control characters, live; an **empty** box clears the title (`null`). Unchanged → no call. |
| `nimbus.pinSession` / `nimbus.unpinSession` | Pin Session / Unpin Session | `sessionSetPinned`. Inline icon on the row (`$(pin)` / `$(pinned)`). |
| `nimbus.searchInSession` | Search in Session… | Input box (non-empty) → `sessionRecall({ sessionId, query, topK: 8 })` → Quick Pick: label the first line of `chunkText` (clamped to 120 chars), icon by role (`account` user / `hubot` assistant / `tools` tool), description relative time, detail the next ~200 chars; nothing found → info `No matches in this session.`; accepting runs `nimbus.openSession` for that session. |
| `nimbus.exportSession` | Export Session Transcript | `getSessionTranscript({ sessionId, limit: 1000 })` → untitled Markdown buffer: `# <title or Session id>`, a line `Exported <ISO time> · <n> turns`, then per turn `**You** — <ISO time>` / `**Nimbus** — <ISO time>` and the text; `hasMore` → a first-line note `> Showing the first 1000 turns.` Turn text is inserted verbatim (it's the user's own conversation; the buffer renders nothing). |
| `nimbus.clearSession` | Clear Session… | Modal: `Clear "<label>"? Its messages are deleted from the Gateway.` (+ ` It is pinned.` when pinned), button `Clear`. Then `sessionClear({ sessionId })`. If it was the chat panel's current session (`sessionStore`), the panel starts a new conversation. |
| `nimbus.clearAllSessions` | Clear All Sessions… | View title bar (`$(clear-all)`) and palette. Modal: `Clear all unpinned sessions? Pinned sessions are kept.` → `sessionClear({})` → info `Nimbus: sessions cleared` + ` — kept <n> pinned` when `keptPinned > 0`. Starts a new conversation if the current chat session is no longer listed afterwards. |

### 3. Refusals — one mapper, `describeSessionError(err, action)`

Reads the error's code/message (as the connector outcome adapter does):
- `ERR_SESSION_FORBIDDEN_CLIENT` or a "not owner"/"forbidden" refusal →
  `Nimbus: this session was started outside the editor (the CLI or the desktop
  app), so the Gateway only lets you <rename|pin> it there.`
- `ERR_SESSION_NOT_FOUND` → `Nimbus: that session no longer exists.` and the view
  refreshes.
- method not found → `Nimbus: this Gateway is too old to <rename|pin> sessions
  — update Nimbus.`
- validation (`ERR_INVALID_PARAMS`-like) → the Gateway's message verbatim.
- anything else → `Nimbus: couldn't <action> the session: <message>`, logged at
  warn.
Shown as information (refusals) or warning (failures), never error toasts.

### 4. Manifest

Commands above (category `Nimbus`), `view/item/context` for
`viewItem =~ /^nimbusSession/` (rename, search, export, clear in groups; pin
inline for `nimbusSession`, unpin inline for `nimbusSessionPinned`), Clear All in
`view/title` for the Sessions view (`navigation@1`, Refresh `@2`), palette
visible (when `nimbus.connected`).

## Testing

- `sessions.ts`: label/description/tooltip/icon/contextValue/payload/id for
  titled, untitled, pinned; ordering pinned-first by `pinnedAt`; older-Gateway
  defaults.
- `src/sessions/commands.ts`: each command with a row and via Quick Pick
  (Esc stops); rename validation, empty → `null`, unchanged → no call; pin/
  unpin; recall rendering, empty → info, accept → open; export Markdown text
  exactly (incl. `hasMore` note) and opened untitled; clear modal text incl.
  pinned, cancel → no call, current session → new conversation; clear-all
  text, kept-pinned info; every refusal case of `describeSessionError`; view
  refreshed after each mutation.
- `extension.test.ts`: wiring, palette Quick Pick fallback, manifest entries.

## Docs

CLAUDE.md (Sessions view mention), `docs/architecture.md` (why refusals aren't
predicted; export as a buffer; clearing the current session), README, ROADMAP
(remove *Sessions*), `docs/development.md` real-editor checks (rename/pin on a
CLI-created session shows the refusal; clear-all keeps pins). Spec and plan
deleted after the F5 pass.

## Left to the builder

- Menu grouping order; exact Quick Pick detail lengths.
