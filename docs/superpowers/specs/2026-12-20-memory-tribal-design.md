# Memory and tribal knowledge, read-only — design

Roadmap item: *Later (Part 1)* → **Memory and tribal knowledge** · *reachable* —
`memory.list`, `tribal.list`.

## Intent

Nimbus keeps two kinds of long-lived knowledge the editor cannot see today:

- **Episodic memory** — summaries of past conversations that the agent can recall
  later. A user should be able to see what is remembered about them, how long it
  is kept, and how to make it forget.
- **Tribal knowledge** — clusters of questions people keep asking in watched chat
  channels, each a candidate for a knowledge-base page. A team lead should be
  able to see what keeps coming up and what has been written up.

## Facts

- `memoryList({ limit?: 1..500, offset? })` → `{ enabled, retentionDays,
  pendingTurns, total, memories: StoredMemory[] }`; a memory is `{ id (mem_ + 16
  hex), sessionId, summary, turnCount, startedAt, endedAt, createdAt, embedded }`.
  Needs an `editor` connection (ours is); refused with `ERR_MEMORY_UNAVAILABLE` on
  a demo Gateway (seen) or one without the store, `ERR_MEMORY_FORBIDDEN_CLIENT`
  otherwise. Answers with `enabled: false` when episodic memory is off.
  `memory.forget` is a write, served to `cli` / `ui` only, not typed.
- `tribalList({ status? })` → a bare array, newest `lastSeen` first:
  `{ clusterId, representativeQuestion, occurrenceCount, firstSeen, lastSeen,
  status (pending | suggested | captured | dismissed), channelId, platform,
  suggestedAt, cooldownUntil, capturedPageRef }`. The namespace exists only while
  `[tribal].enabled`: off, it answers `-32601` (seen on Gateway 12.7.4).
- Both read the local database: no model, no connector call, nothing written.
- CLI: `nimbus memory list | forget <id>|--all`; `nimbus tribal …`.

## Approaches

1. **Two palette commands, each opening a read-only tab** — *chosen.* Both are
   occasional, whole-picture reads ("what does it remember?", "what keeps being
   asked?"), which a document answers better than a tree.
2. **New sidebar views.** Rejected: the container already holds ten views, and
   neither list changes often enough to watch.
3. **Rows in the Sessions view.** Rejected as the only home: tribal knowledge has
   nothing to do with sessions. The memory command is also offered from the
   Sessions view's title overflow, where someone thinking about past
   conversations will look.

## Design

### *Show What Nimbus Remembers* — `nimbus.showMemory`

- Pages `memoryList({ limit: 500, offset })` until `total` is read or 2,000
  memories are held (then a line says how many were not shown).
- Opens `Nimbus memory.md`:
  - status: on or off (`enabled`), kept for `retentionDays` days, `pendingTurns`
    turns waiting to be summarised, `total` memories;
  - when off: *Episodic memory is off, so new conversations are not summarised*
    plus the setting (`[memory] episodic = true` in `nimbus.toml`);
  - each memory, newest `endedAt` first: when (start – end), turns, whether it can
    be recalled (`embedded`), its session id, and the summary in a fenced block
    (`stripLineControls` + `fenceFor`, clamped to 4,000 characters), since a
    summary is model-written text about the user's own conversations;
  - *At the terminal*: `nimbus memory forget <id>` per memory is too long — one
    line `nimbus memory forget <id>` explained once, with each memory's id shown
    in inline code when it matches `^mem_[0-9a-f]{16}$` (otherwise *id not
    shown*), and `nimbus memory forget --all`.
- No memories → the status block and *Nothing is remembered.*
- `ERR_MEMORY_UNAVAILABLE` → information message: *This Gateway keeps no
  episodic memory (a demo Gateway never does).*; `ERR_MEMORY_FORBIDDEN_CLIENT` →
  warning that the Gateway refused this editor; `-32601` → latch until reconnect,
  *This Gateway has no episodic memory — update the Nimbus Gateway.*
- Offered from the palette and the Sessions view's title overflow.

### *Show Repeated Questions…* — `nimbus.showTribal`

- A Quick Pick of the status: *All*, *Pending*, *Suggested*, *Captured*,
  *Dismissed* (default *All*, sends `{}`).
- Opens `Repeated questions.md` (`… — <status>.md` when filtered):
  - a count by status;
  - each cluster, in the Gateway's order (newest `lastSeen` first), at most 500:
    the question — **third-party chat text** — through `proseLine` with every
    e-mail-shaped word replaced by *(an address)*, clamped to 300 characters;
    asked N times; first and last seen; the platform and channel id in inline
    code; status; when suggested; the captured page: a link only through
    `safeExternalUrl`, else inline code.
- None → *No repeated questions* (for that status).
- `-32601` → *Tribal knowledge is off on this Gateway — it is turned on with
  `[tribal] enabled = true` in `nimbus.toml`, or the Gateway predates it.*
  Latched until reconnect, since switching it on needs a Gateway restart.
- Palette only.

### Boundaries

- New `src/memory/` and `src/tribal/` (client seams with one read each, pure
  render, commands over injected deps); no `vscode` import; no model reached, so
  outside the gate. `egress-choke-point.test.ts` adds both directories and
  asserts no file under `src/` names `memoryForget` / `memory.forget` or a
  tribal write (`tribalStart`, `tribalStop`, `tribalScan`, `tribalDismiss`,
  `tribalCapture` and their `tribal.*` wire names).
- Nothing is logged from a summary or a question; errors log their code only.
- Docs: `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md` (item removed),
  `docs/development.md` (a real-install check; the demo refuses memory and has
  tribal off), README.

## Left to the builder

- Copy; the paging loop's shape; how the status pick labels read.

## Review (Antigravity, 2026-12-20) — binding corrections

1. **Summaries stay, redacted.** A summary is shown (it is how the user sees what
   is remembered and what to forget) after `redactAddresses`: each
   whitespace-separated word that is e-mail-shaped becomes `(an address)`, and if
   the result is still e-mail-shaped as a whole (an address split by spaces) the
   whole text becomes `(text not shown: it contains an address)`. Then
   `stripLineControls`, clamp to 2,000 characters, `fenceFor`. The session id via
   `inlineCode(plainLine(…))`.
2. **Questions:** `oneLine` → `redactAddresses` → clamp 300 → `escapeInline` (no
   Markdown in the placeholder). `platform`, `channelId` and a non-link
   `capturedPageRef` through `plainLine` before `inlineCode`; a link through
   `mdLink` with `CommandUi.safeUrl`.
3. **Tokens from `data.code`.** `rpc-errors.ts` gains `rpcDataToken(e)` (`data.code`
   first, then `rpcErrorToken`); `src/standing/client.ts` uses it too.
4. **Memory refusals:** `ERR_MEMORY_FORBIDDEN_CLIENT` latches until reconnect
   (warning); `ERR_MEMORY_UNAVAILABLE` is an information message, latched too (a
   demo or store-less Gateway does not change without a restart); neither offers
   Retry. **Tribal:** the latch and the connection are checked before the status
   pick; the latched `-32601` message is information, not a warning.
5. **Memory: one page.** `memoryList({ limit: 500 })`, sorted newest `endedAt`
   first in the tab; when `total` exceeds what came back, a line says how many
   are not shown and points to `nimbus memory list`.
6. **Tribal rendering:** an unknown status is counted and escaped; counts are
   taken before the 500 cap and `N more not shown` follows the cap; the per-status
   breakdown is shown only for *All*.
7. **Sessions title menu:** `nimbus.showMemory` in its own group `0_memory`
   (ahead of and apart from *Clear All Sessions…*), always visible.
