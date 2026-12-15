# Approvals queue, read-only — design

Date: 2026-12-15. Roadmap item: *The approvals queue, read-only* (`docs/ROADMAP.md`, *Later (Part 1)*).

## Intent

Outside agents that talk to Nimbus over MCP (Claude Code, Copilot and others through the agent kit)
can **propose** a write — a GitHub comment, a Jira change. The proposal waits in the Gateway's
approvals queue until a person approves it at a terminal (`nimbus approvals <id>`), and the agent
is usually blocked until then. Today nothing in the editor says a proposal is waiting.

The owner's goal, in their words: **noticing that something is waiting at all.** Reading a proposal
closely is secondary. Success is: an agent proposes a write and, within about a minute, the person
in the editor knows, without having gone to look.

## Goals

- A status-bar item that appears while at least one proposal is waiting and is gone otherwise.
- A non-modal notification the first time each new proposal is seen, with a setting to turn the
  notifications off (owner's pick, option B).
- From the item or the notification: a list of the waiting proposals, and a read-only tab for one.
- The approve and decline commands as **text**: copy them, or have them typed into a terminal
  without running.

## Non-goals

- Approving or declining from the editor. The Gateway refuses both to an `editor` connection
  (`APPROVER_BY_KIND`, invariant I63) and accepts an approval only from a person at a terminal
  (`--yes` and scripts are refused). This feature never calls `approvals.approve` or
  `approvals.decline`; the client does not type them.
- A sidebar view, or a group in the Audit view (approaches 2 and 3, below).
- Proposals that are no longer waiting (accepted, rejected, expired): approval history already
  shows decisions (*Show Approval History…*).

## Anti-goals

- A notification that nags: more than one notification per proposal, or a notification storm on
  connect when several proposals are already waiting.
- Agent-written text rendered as live Markdown or as codicons, or a command line built from an id
  the editor has not checked.
- Running anything in a terminal.

## Facts this rests on (client 0.26.0, Gateway 12.7.4 source)

- `approvalsList(): Promise<{ proposals: ApprovalProposal[] }>` — no parameters, **oldest first, at
  most 200**. Each proposal: `id`, `actionType`, `wave` (2/3/4 or `null`), `typedConfirm`, `label`
  (`null` when none), `labelSource` (`declared` | `kit`), `summary`, `createdAt`, `expiresAt` (ms).
- `approvalsGet(id)` adds `state`, `inputLines: string[]` (the agent's verbatim input, one display
  line each), `note` (the Gateway's reminder that the typed preview and the target's current state
  appear on approval), and `expiresAt` may be `null`.
- **Both reads write.** Before answering, the Gateway moves every proposal whose `expires_at` has
  passed from `proposed` to `expired` and writes one audit row for each. The update is
  `WHERE state = 'proposed' AND expires_at <= now`, so a proposal is expired once: reading more
  often adds no rows. The CLI's own reads do the same.
- An `editor` connection may read (`APPROVAL_READ_BY_KIND`); anything else gets
  `ERR_CAPTURE_FORBIDDEN_CLIENT`. The extension's connection declares `kind: "editor"`
  (`src/connection/open-client.ts`). `approvalsGet` rejects only for an unknown id
  (`ERR_CAPTURE_NOT_FOUND`) or a capture that is not an action (`ERR_CAPTURE_STATE`); a proposal
  that is no longer waiting **resolves**, with its `state` (finished rows are kept 90 days).
- A capture error reaches the client as `JsonRpcError` code `-32001` whose `ERR_*` token is in
  `jsonRpcErrorData(e).code`, not in `e.code` or the message.
- The Gateway sends **no event** when a proposal arrives or changes, so the editor can only re-read.
- `label` and `summary` are agent-written. The Gateway escapes them (`escapeUnverifiedLine`), but
  they remain third-party text. `labelSource` says whether the agent declared the label or the
  agent kit supplied it; neither is a verification.
- Ids are `cap_` plus 32 lowercase hex digits (`mcp-sink/capture-id.ts`). The CLI's verbs:
  `nimbus approvals` (list), `nimbus approvals show <id>`, `nimbus approvals <id>` (approve; the
  prompt appears in that terminal), `nimbus approvals <id> --decline`.

## Approaches

1. **Status bar, notification, a Quick Pick and a detail tab; no new view.** Mirrors the on-call
   chip (`src/oncall/`). Smallest; adds nothing to the sidebar; everything reachable from the
   palette. **Chosen by the owner.**
2. **The same plus an *Approvals* view** in the Nimbus container. Visible at a glance, but an
   eleventh view whose job the item and the notification already do; it mostly duplicates the
   Quick Pick. Could follow later if the list turns out to be something people keep open.
3. **A *Waiting for approval* group in the Audit view.** No new view, but Audit is a record of what
   happened; mixing in pending items blurs it, and it refreshes on its own cadence.

## Design

### Module: `src/approvals/` (no `vscode` import, reaches no model)

Following `src/oncall/`:

- `client.ts` — `ApprovalsClientLike`: `approvalsList()` and `approvalsGet(id)` and nothing else;
  the error classifier (`-32601` → unsupported, `ERR_CAPTURE_FORBIDDEN_CLIENT` → forbidden,
  otherwise failed).
- `queue-cache.ts` — one `approvalsList()` at a time per connection, as `now-cache.ts` does: a
  caller-chosen maximum age, in-flight coalescing, an epoch fence cleared on reconnect, a 30 s
  failure backoff, a `-32601` latch on the shared `UnsupportedLatch` until reconnect, and the last
  good read with its time.
- `item.ts` — the status-bar item's text, tooltip and visibility from the latest read. Pure.
- `notify.ts` — which proposals deserve a notification (below). Pure.
- `render.ts` — the Quick Pick rows and the detail tab's Markdown. Pure.
- `commands.ts` — *Show Waiting Approvals* and the detail flow, over injected deps (`CommandUi`,
  the cache, a clipboard, a terminal opener, a clock).

`src/extension.ts` wires it as it wires the on-call chip. No new `vscode` adapter is needed: the
status-bar item, notifications, Quick Pick, virtual document and terminal are all already reached
through existing seams.

### When it reads

- On connect, then **every 60 s while connected**, and on window focus (with a maximum age, so a
  focus inside the interval reuses the last read). No read while disconnected.
- Each read is the list only. `approvalsGet` runs only when the user opens one proposal.
- 60 s rather than the on-call chip's 5 minutes because an agent is usually blocked until the
  owner answers; the read is a small local query, and polling adds no audit rows (see Facts).
- A latched `-32601` (a Gateway without `approvals.list`) stops the timer's reads until reconnect;
  `ERR_CAPTURE_FORBIDDEN_CLIENT` is treated the same way (it cannot change without a reconnect).

### The status-bar item

- Shown only while connected, a read has succeeded, and `proposals.length > 0`. Text:
  `$(inbox) 1 waiting` / `$(inbox) N waiting` (`200+` when the list holds 200, since the Gateway
  caps there).
- Tooltip: up to 10 proposals, oldest first, each one line: label (or action type when there is
  no label), clamped and with `$(` escaped, then *expires in …*; then *and N more*; then *Click to
  see them.*
- Click: *Show Waiting Approvals*.
- After a failed read the item keeps the last good count with a `$(warning)` suffix and a tooltip
  line saying the last check failed, for up to 10 minutes; after that it hides. (Stale data about
  a queue that changes in minutes is worse than none for long.)
- Setting `nimbus.approvals.showStatusBarItem` (default `true`).
- Proposals whose `expiresAt` has passed by the clock are not counted, even before the next read.

### The notification

- Shown for a proposal the first time a read returns its id **in this window's session**, unless
  `nimbus.approvals.notify` (default `true`) is off.
- Text: *An agent is waiting for your approval: <label or action type>.* Buttons: *Show* (opens
  that proposal's tab) and *Show All* when more than one is waiting.
- **The first successful read after connect does not notify per proposal.** If anything is waiting
  then, one notification says *N agent proposals are waiting for your approval.* with *Show*. Every
  id from that read is marked seen. (Mirrors the build notification's "never for a run already
  final when first seen"; avoids a storm on connect.)
- Several new ids in one later read give **one** notification naming the count, not one each.
- Seen ids are held in memory, bounded (the 1,000 most recent), and cleared on reconnect; the first
  read after a reconnect follows the first-read rule. They are never persisted: a proposal still
  waiting after a reload is worth one summary line again.
- A proposal that expires or is answered is simply absent from the next read; nothing notifies
  about leaving.

### *Show Waiting Approvals* (`nimbus.showApprovals`, palette-visible)

- Reads with a short maximum age (5 s), so it reflects the queue now; a progress message if it
  takes longer than a moment.
- Quick Pick, oldest first. Row: label (or action type), description *action type · expires in
  2 h*, detail the summary on one line, clamped to 200 characters. `labelSource` `kit` adds *(label
  from the agent kit)*; `declared` adds *(label from the agent)* — wording the CLI uses, never
  implying verification.
- Empty queue: an information message, *No agent proposals are waiting for your approval.*
- Disconnected, unsupported or forbidden: a message saying which, with no pick.
- Picking a row opens its detail tab.

### The detail tab

- `approvalsGet(id)`, then a read-only virtual document `Approval — <label or action type>.md`
  (URI built with `Uri.from`, title through the existing tab-title sanitiser).
- Content, the extension's own header first:
  - the label and its source, the action type, the wave and whether approving asks for a typed
    confirmation, created and expires (local wall time plus relative), the state;
  - the summary, escaped;
  - *What the agent sent* — `inputLines` in a fenced block (`fenceFor`, `stripLineControls`), never
    live Markdown;
  - the Gateway's `note`, escaped;
  - *To approve or decline, at a terminal:* the commands
    `nimbus approvals <id>` and `nimbus approvals <id> --decline` as fenced text, **only when the
    id matches `^cap_[0-9a-f]{32}$`**; otherwise a line saying the command is not shown because the
    id is not in the expected form.
- The tab is a snapshot; its header says when it was read.
- A proposal no longer waiting — `approvalsGet` resolves with `state` other than `proposed`, or
  rejects with `ERR_CAPTURE_NOT_FOUND` — opens no tab and offers no command: a message saying it
  was answered or expired, and the Quick Pick reopens on a fresh read. Any other error is reported
  as itself.
- Tab actions, offered as a non-modal message when the tab opens: *Copy Approve Command* and *Open
  in Terminal*. *Open in Terminal* opens a `Nimbus` terminal and **types `nimbus approvals <id>`
  without running it** (the agent-kit hint's `openTerminalWithCommand`), so the person presses Enter
  and answers the Gateway's own prompt there. *Open in Terminal* is not offered in Restricted Mode,
  as the agent-kit hint is not.

### Egress and trust

- Both reads reach no model and make no connector call, so this sits **outside the pre-flight
  gate**, like the Incidents view. `test/unit/egress-choke-point.test.ts` gains `src/approvals/`
  in its list of directories that must not reach `agentInvoke` / `askStream`, and asserts that the
  strings `approvalsApprove`, `approvalsDecline`, `approvals.approve` and `approvals.decline`
  appear in no file under `src/`.
- Agent-written text (`label`, `summary`, `inputLines`) is shown only as plain text: one line and
  clamped in the item, tooltip, notification and Quick Pick, with `$(` escaped where codicons
  render; escaped or fenced in the tab. It is never logged; the log gets counts and ids.
- The write side effect of reading (the expiry sweep) is stated in `docs/architecture.md`.

### Settings

- `nimbus.approvals.showStatusBarItem` (boolean, default `true`).
- `nimbus.approvals.notify` (boolean, default `true`).

Both documented in `docs/settings.md` (the settings-docs check enforces it). The status-bar quick
menu (`nimbus.quickActions`) gains *Show Waiting Approvals* and a toggle for the notifications,
as it has one for the lenses.

## Left to the builder

- The exact clamps and wording beyond what is fixed above.
- Whether the item's click goes straight to the single proposal's tab when exactly one is waiting
  (suggested: yes).
- Test layout, following `test/unit/oncall-*.test.ts`.
- Docs: `CLAUDE.md`'s surface list and layout, `docs/architecture.md` (a section with the decisions
  and rejected alternatives above), `docs/development.md`'s open checks, the walkthrough only if
  its step list names surfaces.

## Real-editor checks (after merge)

Proposal creation needs an MCP agent with the agent kit. To check: the item appearing within 60 s
of a proposal; one notification per new proposal and one summary on connect; the tab's commands;
*Open in Terminal* typing without running; the item hiding after approval at the terminal; a
Gateway without `approvals.list`.
