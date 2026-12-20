# `/oncall`, `/standup` and `/excellence` in `@nimbus` — design

Roadmap item: *Later (Part 1)* → **`/oncall` in the `@nimbus` participant, and a
streamed on-call brief** (and, per the run's order, `/standup` and `/excellence`
beside it).

## Intent

The on-call brief, *My standup* and *How are our services doing?* exist today
only as palette/Agents-view commands that open a tab after a pick. Someone already
in VS Code's Chat view, talking to `@nimbus`, should be able to ask for the same
brief in the conversation, with the argument typed after the slash command
instead of a pick, and the answer in the chat turn.

## Facts

- Client 0.26.0: `agentsOncall(p?: OncallParams)`, `agentsStandup(p?:
  StandupParams)`, `agentsExcellence(p?: ExcellenceParams)`, each `{ timeoutMs? }`,
  each answering **whole** — no client method streams a brief (`askStream` and
  `workflowRunStream` are the only streams). So "a streamed on-call brief" is not
  reachable: it becomes a *Client asks* row (a brief that streams its sections, or
  `agent.chunk` notifications for briefs as `workflowRunStream` has for runs). The
  participant shows a progress line while it waits, which it can do today.
- The renderers exist and are pure: `renderOncall(b, now, safeUrl)`,
  `renderStandup(b, now, safeUrl)` (returns `undefined` for a brief about another
  person), `renderExcellence(b)`, the last two returning `{ markdown, redacted }`
  with the Gateway's flag-advice notes already replaced.
- The participant's three ops briefs (`/incident`, `/owns`, `/blast`) go through
  `gateRawParticipantBriefs`, which **records** to the egress ledger without a
  preview: a slash-command argument is text the user just typed, and a modal must
  not interrupt a chat turn. The new three follow that rule.

## Approaches

1. **Three slash commands over the existing renderers** — *chosen.* Parse the
   argument; the same params, metadata, renderers and error sentences as the
   palette flows; record through the participant gate.
2. **One `/brief <name> …` command.** Rejected: VS Code lists slash commands with
   their descriptions; one opaque command hides what exists.
3. **Hand off to the palette command** (a button that opens the tab). Rejected as
   the whole answer — the point is the answer in the conversation — but kept as a
   follow-up button where a pick is genuinely needed (see `/excellence`).

## Design

### Commands (`package.json` `chatParticipants[0].commands`)

- `/oncall` — "The on-call brief: incidents assigned to you, or `/oncall <service>`,
  or `/oncall incident <PagerDuty incident id>`".
  - empty → `{}` (the Gateway works out who you are; the ledger's meta carries the
    self-lookup omission, as `oncallMeta({ kind: "me" })`);
  - `incident <id>` → `{ incidentId }` (1–256 characters, one line);
  - anything else → `{ service }` through `validateOncallService`; invalid → a usage
    line, nothing sent.
- `/standup` — "Your standup: `/standup [24h|3d|7d]`". Empty or `24h` → `{}`;
  `3d` / `7d` → the `sinceMs` the palette's window items use. Anything else → usage.
- `/excellence` — "How your services are doing: `/excellence [service <id> | team
  <name>] [7d|30d|90d]`". Empty → all declared services, the Gateway's default
  window. A service id or team name is one line, 1–128 characters. An undeclared
  service (`-32602` naming it not declared) → a sentence and a button running
  *How are our services doing?* (the palette flow with its scope pick).

### Sending

- `gateRawParticipantBriefs` gains `oncall`, `standup`, `excellence`; the raw
  client interface gains the three methods. Each records under the `participant`
  kind with the same `EgressMeta` the palette builds (`oncallMeta`, `standupMeta`,
  `excellenceMeta`), so the ledger reads the same either way.
- Timeouts: 120 s for each (the palette's), passed as `timeoutMs`.
- `sink.progress("Building the on-call brief…")` (and the standup / excellence
  equivalents) before the call.
- The participant checks the per-connection latch for the method first (`agents.oncall`,
  `agents.standup`, `agents.excellence`, shared with the palette flows): a latched
  method answers with its unsupported sentence and sends nothing; a `-32601` sets it.

### Answering

- The rendered Markdown goes to `sink.markdown`. The renderers already escape
  third-party text and link only through `safeUrl`.
- Standup about another person (`renderStandup` → `undefined`): the palette's
  `OTHER_SUBJECT` sentence; nothing else shown.
- Refusals use the palette's sentences: `ERR_ONCALL_NO_ACTIVE_INCIDENT`,
  `ERR_ONCALL_IDENTITY_UNRESOLVED`, `ERR_ONCALL_INCIDENT_NOT_FOUND` (their Gateway
  messages name a CLI flag — logged, never shown), `ERR_STANDUP_IDENTITY_UNRESOLVED`,
  a timeout ("did not answer within 2 minutes"), and otherwise "Nimbus could not
  build that brief: <one line>" as the ops commands do today. The helpers are
  exported from `oncall-command.ts` / `team-day-commands.ts` rather than copied.
- What the palette does after a standup (recording your person id as *you* for the
  people card) is not done from chat: the chat flow does not touch the people
  registry. Written down as a deliberate difference.
- The contribution record (`agentsNegotiate`) gets no slash command: it is a
  document about you for a review, not a conversation answer.

### Constraints

- The participant stays pure apart from `real-participant.ts`; `normalizeCommand`
  learns the three names; `ParticipantCommand` widens.
- The choke-point test must still pass: the new calls reach the client only through
  `gated-client.ts`.
- TypeScript strict, `exactOptionalPropertyTypes`, no `any`.
- Docs: `CLAUDE.md` (the participant clause), `docs/architecture.md`,
  `docs/ROADMAP.md` (item removed; a *Client asks* row for a streamed brief),
  `docs/development.md` (a real-editor check), README.

## Left to the builder

- Exact usage strings and progress copy; whether argument parsing lives in a new
  `day-briefs.ts` beside `ops-commands.ts` (preferred) or inside it.

## Review (Antigravity, 2026-12-20) — binding corrections

1. **`renderStandup` always returns a brief**; only the contribution record can be
   about another person. Drop that branch. Every `redacted` note of `renderStandup`
   and `renderExcellence` is logged at info, as the palette's `present()` does.
2. **The participant's deps gain `latch`, `now` and `safeUrl`** (wired from
   `extension.ts`: `unsupportedLatch`, `Date.now`, `safeExternalUrl`); the day-brief
   runner also receives the turn's `cancel`.
3. **Cancellation.** The briefs take no signal, so a turn stopped by the user must
   not hang or print: the runner returns at once if already cancelled, races the
   call against `cancel.onCancelled` (listener disposed in `finally`, a late
   rejection swallowed), and prints nothing and appends no egress footer once
   cancelled. Brief cancellation joins the *Client asks* row.
4. **Record, not prompt — the reason, stated.** `gate.ts`'s rule is that a surface
   prompts when the **extension** chooses what is sent. Here the extension sends
   only what the user typed (a service, an id, a window) or nothing (`{}`): the
   Gateway, not the editor, looks up who you are, on its own machine, never in the
   workspace — so Restricted Mode is not involved. The ledger records the call with
   the self-lookup omission. Accepted for bare `/oncall` and `/standup` on that
   basis; a prompt would interrupt the chat turn for content the editor did not
   choose.
5. **Privacy.** `/excellence team <name>` refuses an e-mail-shaped name (as
   `isTeamString` does) and never echoes rejected input. `renderOncall` shows a
   shift's `userName` through `nameOr(…, "someone (name not shown)")` — a fix that
   also reaches the palette's tab. Chat replies persist in VS Code's chat history,
   unlike a tab; this is written down in `docs/architecture.md`.
6. **Parsing, exactly.**
   - `/oncall` → `{}`; `/oncall service <id>` → `{ service }` (validated by
     `validateOncallService`: 1–64, no control characters; one token);
     `/oncall incident <item id>` → `{ incidentId }` — the **index item id**
     (`pagerduty:<external id>`), one token, 1–256 characters; a bare word that is
     neither keyword is taken as a service (`/oncall pay` works); `/oncall incident`
     or `/oncall service` with no value, or extra tokens, → usage.
   - `oncallMeta` takes an optional title; with none the input reads
     `incident: <id>`.
   - `/standup` → `{}`; `/standup 24h|3d|7d` (case-insensitive) → the palette's
     window; anything else → usage.
   - `/excellence` → `{}`; a trailing `7d|30d|90d` token is a window only when it is
     not the only value after a keyword; `service <id>` (one token, 1–64, no control
     characters); `team <name…>` (the rest of the line, one line, 1–256, not
     e-mail-shaped); a bare `7d|30d|90d` alone is a window for all services;
     anything else → usage.
7. **Sending.** `gateRawParticipantBriefs` passes `{ timeoutMs: 120_000 }` for the
   three and builds each wire object from named fields only (as `gateTeamDayBriefs`
   does).
8. **Errors.** Exported for reuse: from `oncall-command.ts` the refusal mapping
   (`oncallRefusal(token, sent)`) and the timeout sentence; from
   `team-day-commands.ts` `IDENTITY_TOKEN` (as `STANDUP_IDENTITY_TOKEN`) and
   `NOT_DECLARED`. Order: `-32601` (latch, its sentence) → known `ERR_*` tokens →
   `-32602` (excellence undeclared: a sentence naming the escaped service and a
   button for `nimbus.brief.excellence`; otherwise "Nimbus could not use that
   argument.", the Gateway text logged) → timeout → fallback "Nimbus could not build
   that brief: <plainLine, 80>".
9. **`participant.ts`:** the empty-prompt hint lists the three new commands, and
   `emitEgressDelta` runs only when a call was actually sent.
