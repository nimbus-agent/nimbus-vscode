# Standing approvals, read-only — design

Roadmap item: *Later (Part 1)* → **Schedules and standing rules, read-only** —
`standing.list` / `show` / `fires` / `suggestions` in the Workflows view;
creating or resuming a rule stays at the terminal.

## Intent

A standing approval lets a saved workflow's write step run **without a prompt**,
inside a scope the owner approved once (`nimbus approve add`). That is the
most consequential thing a Nimbus user can switch on, and today the editor cannot
see it: which workflows may write unprompted, how many actions are left, when the
rule expires, and every time one actually fired. The Workflows view is where
someone looks at workflows, so that is where they should be able to see them.

## Facts

- Client 0.26.0 types exactly four reads (`standing.d.ts`): `standingList()`,
  `standingShow(id)`, `standingFires({ id? })` (oldest first),
  `standingSuggestions()`. All read the local database: no model, no connector,
  nothing written. Creating, resuming, pausing, revoking and dismissing are not
  typed — the client says pause/revoke/dismiss have no connection-kind gate on the
  Gateway, so the editor must never call them.
- A rule (`StandingRuleView`): `id` (`sr_` + 16 hex), `state` (`live` / `paused` /
  `revoked` / `expired` / `exhausted`, open string), `workflowName` (`null` when
  the workflow was deleted), `stepIndex` (zero-based), `actionType`, `toolId`,
  `scope` (per input field: `{ const }`, `{ query, column }` or `{ report, part }`),
  `window` (`label` is the Gateway's rendering) or `null`, `createdAt`,
  `expiresAt`, `maxActions`, `actionsUsed`, `lastFiredAt`, `pausedAt`,
  `revokedAt`, `approvalAuditId`.
- A fire: `fireId`, `ruleId`, `firedAt`, `actionType`, `matchedScopeSha256`,
  `audit: { id, timestamp, rowHash } | null`.
- A suggestion: `workflowName`, `stepIndex`, `stepLabel`, `toolId | null`,
  `streak`, `createdAt`, `status`.
- Errors: `ERR_STANDING_BAD_ID`, `ERR_STANDING_NOT_FOUND` (seen on the demo:
  `-32001`, `data.code`); `-32601` on a Gateway without the namespace.
- The CLI: `nimbus approve add --workflow <name> --step <label|n> …`,
  `nimbus approve list|show|pause|resume|revoke [<id>]`, `nimbus audit standing
  [<rule>]`.
- **Schedules** (`nimbus schedule list`: next and last fire, runs waiting for you)
  have no typed read in client 0.26.0. They move to Part 2 with a *Client asks*
  row; this item builds standing approvals only.
- The demo Gateway has no rules, fires or suggestions; a real-editor pass needs a
  real install with one rule.

## Approaches

1. **Groups in the Workflows view, plus a palette command and a read-only tab** —
   *chosen.* Matches the roadmap; the view is where workflows are, and the tab
   holds what a tree row cannot (the scope, the fire history).
2. **A new container view.** Rejected: the tenth and eleventh views already
   crowd the container, and a rule only means something next to its workflow.
3. **Only a palette command.** Rejected: an unprompted write should be visible
   where the workflow is, without the user knowing to ask.

## Design

### The Workflows view

- After the workflow rows, two collapsible groups with stable ids, children
  loaded **on expand** (the view's existing `loadChildren` pattern, so opening
  the view costs nothing extra):
  - **Standing approvals** — one row per rule from `standingList()`, live rules
    first, then paused, then the rest; ties newest `createdAt` first.
    - label: the workflow name, or *deleted workflow*; then ` · step <n>`
      (one-based);
    - description: the state, then for a live rule `<used> of <max> actions` and
      `expires <relative>`;
    - icon by state (live: `pass`; paused: `debug-pause`; revoked: `circle-slash`;
      expired / exhausted: `history`; other: `question`);
    - tooltip: the action type, the tool, the window's `label` or *any time*,
      the last fire, plain text;
    - clicking opens the rule's tab (`nimbus.showStandingApproval`, hidden from the
      palette, resolved from the view's last load by the row's own key, never a
      payload).
    - none → *No standing approvals*.
  - **Suggestions** — one row per open suggestion: the workflow name and the
    step label; description *approved <streak> times in a row*; tooltip says
    creating a rule is done at the terminal. Shown only when the read returns at
    least one; otherwise *No suggestions*.
- Rows carry no person data. Workflow names, step labels and tool ids are the
  owner's own configuration; they are shown as plain tree text.

### The rule's tab — `Standing approval — <workflow>.md`

Read with `standingShow(id)` and `standingFires({ id })` in parallel. Sections:

1. A header: the workflow (or *deleted workflow*, with the pinned
   `workflowSha256`'s first 12 characters), step, action type, tool, state, the
   window's label or *any time*, created, expires, `<used> of <max>` actions,
   paused / revoked times when set, last fire.
2. **Scope** — what the owner approved, per input field: a `const` value as a
   fenced JSON block clamped to 2,000 characters, with any string value that is
   e-mail-shaped replaced by `(an address, not shown)`; `{ query, column }` as
   *column `<column>` of step <query + 1>'s result*; `{ report, part }` as *the
   <part> of step <report + 1>'s report*; an unknown shape as fenced JSON with
   the same treatment.
3. **Fires** — newest first, at most 200 (*N more* beyond): the time, the action
   type, the audit row id or *no audit row*. None → *This rule has not fired.*
4. **At the terminal** — text to copy, never run, for an id matching
   `^sr_[0-9a-f]{16}$` only: `nimbus approve show <id>`, `nimbus approve pause
   <id>` / `resume <id>` (whichever applies), `nimbus approve revoke <id>`,
   `nimbus audit standing <id>`.

Every Gateway string is escaped (`proseLine`, `inlineCode`) or fenced.

### The palette

`Nimbus: Show Standing Approvals…` (`nimbus.showStandingApprovals`): a Quick Pick
of the rules (the same order and labels), then the tab. None → an information
message. Works with the view closed.

### Errors and latching

- `-32601` on any `standing.*` read latches the namespace until reconnect: the
  groups show *This Gateway has no standing approvals — update the Nimbus
  Gateway.* and the command says so.
- `ERR_STANDING_NOT_FOUND` on the tab (a rule removed since the list) → *That
  standing approval is no longer on the Gateway.* and the view refreshes.
- Anything else → a row / message with the error clamped to one line; Retry on
  the palette command.
- Not connected → the view's existing not-connected row; the command's
  not-connected message.

### Boundaries

- New `src/standing/` (client seam with the four reads only, pure ordering/rows/
  render, commands over injected deps); no `vscode` import; reaches no model, so
  outside the gate. `egress-choke-point.test.ts` gains `standing` in its list, and
  a test that no file under `src/` names `standingAdd`, `standingPause`,
  `standingResume`, `standingRevoke`, `standingDismissSuggestion`, or the wire
  names `standing.add` / `standing.pause` / `standing.resume` / `standing.revoke` /
  `standing.dismissSuggestion`.
- Docs: `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md` (item replaced by
  schedules in Part 2 + a *Client asks* row for a typed `schedule.list`),
  `docs/development.md` (real-install check), README.

## Left to the builder

- Copy for rows and messages; relative-time helper choice (the sidebar's).
