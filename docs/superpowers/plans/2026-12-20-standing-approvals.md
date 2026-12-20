# Standing approvals, read-only — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the owner's standing approvals (rules, fires, suggestions) in the Workflows view and a read-only tab, calling only the four typed reads.

**Architecture:** A new `src/standing/` (client seam, pure rows and render, commands over injected deps); `src/sidebar/workflows-view.ts` appends two lazy groups and keeps a host-held rule map; `extension.ts` and `package.json` wire two commands.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` 0.26.0 (`standing.d.ts`), Vitest (`bun run test`), Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-standing-approvals-design.md` — its *Review* section is binding.

## Global Constraints

- Only `standingList`, `standingShow`, `standingFires`, `standingSuggestions`. No file under `src/` names `standingAdd`, `standingPause`, `standingResume`, `standingRevoke`, `standingDismissSuggestion`, or `standing.add` / `standing.pause` / `standing.resume` / `standing.revoke` / `standing.dismissSuggestion`.
- No scope value is ever shown or logged. Every Gateway string escaped or fenced; titles through `safeTitlePart`; pick text through `noCodicons` + `plainLine`.
- Terminal lines only for an id matching `^sr_[0-9a-f]{16}$`, shown as text, never run.
- Fires newest first, capped at 200. `-32601` latches `standing.list` (one key for the namespace) until reconnect, only from the live client.
- No `vscode` import in `src/standing/`; TypeScript strict, `exactOptionalPropertyTypes`, no `any`.

## Review Focus

1. A rule whose `workflowName` is `null` — *deleted workflow* in the row, the pick, the title and the header (Task 1).
2. A scope with a `const` holding an e-mail address, a secret or nested JSON — none of it in the tab (Task 1).
3. `workflowList()` failing while standing rules exist — the groups still shown under the error row (Task 2).
4. A connection replaced between the pick and `standingShow` — nothing sent to the new client (Task 3).
5. `standingFires` failing while `standingShow` succeeds — the tab opens with the fires note (Task 3).

---

### Task 1: The pure layer

**Files:** Create `src/standing/client.ts`, `src/standing/rows.ts`, `src/standing/render.ts`; Test `test/unit/standing-rows.test.ts`, `test/unit/standing-render.test.ts`, `test/unit/standing-client.test.ts`.

**Interfaces — Produces:**
- `client.ts`: `StandingClientLike { standingList(): Promise<StandingListResult>; standingShow(id: string): Promise<StandingShowResult>; standingFires(p?: StandingFiresParams): Promise<StandingFiresResult>; standingSuggestions(): Promise<StandingSuggestionsResult> }`; `STANDING_METHOD = "standing.list"`; `STANDING_UNSUPPORTED = "This Gateway has no standing approvals — update the Nimbus Gateway."`; `standingErrorToken(e: unknown): string | undefined` (`data.code` first, then `rpcErrorToken`); `STANDING_GONE = "That standing approval is no longer on the Gateway."`; `isRuleId(id: string): boolean`.
- `rows.ts`: `orderRules(rules: readonly StandingRuleView[]): StandingRuleView[]` (live, paused, then others; ties newest `createdAt`); `ruleLabel(r): string` (`<workflow or "deleted workflow"> · step <n>`, plain one line); `ruleDescription(r, now): string`; `ruleIcon(state: string): string`; `ruleTooltip(r, now): string`; `suggestionLabel(s): string`; `suggestionDescription(s): string`.
- `render.ts`: `standingTitle(r: StandingRuleView): string` (`Standing approval — <safeTitlePart(workflow)>.md`); `renderStandingRule(r, fires: StandingFire[] | undefined, now: number): string` (`undefined` fires = the read failed).

- [ ] **Step 1: Failing tests**
  - `orderRules`: live < paused < revoked/expired/exhausted/unknown; same state newest first.
  - `ruleLabel({ workflowName: null, stepIndex: 0 })` → `deleted workflow · step 1`; a name with a newline → one line.
  - `ruleDescription` for live: `live · 2 of 5 actions · expires in 3 days`-shaped (state, used of max, expires relative); for paused just the state.
  - `ruleIcon`: live `pass`, paused `debug-pause`, revoked `circle-slash`, expired/exhausted `history`, other `question`.
  - `renderStandingRule`: header has step one-based, the id, the approval audit row id, the window label or *any time*; Scope lists `to: a fixed value`, `body: column \`subject\` of step 2's result`, `text: the body of step 3's report`, an unknown shape `an unrecognised scope entry`; a `const` of `"dana@example.com"`, `"sk-secret"` or `{ nested: "x" }` appears nowhere; a pointer to `nimbus approve show <id>`.
  - Fires: given oldest-first input, newest first; 250 fires → 200 rows and `50 more`; none → `This rule has not fired.`; `undefined` → `The fire history could not be read.`; an audit row id or `no audit row`.
  - Terminal block: live → show, pause, revoke, audit standing; paused → show, resume, revoke, audit; revoked → show, audit; a bad id → no terminal block.
  - `standingTitle` with `null` name → `Standing approval — deleted workflow.md`; a name with `/` and `\n` made safe.
  - `standingErrorToken({ code: -32001, message: "no such rule", data: { code: "ERR_STANDING_NOT_FOUND" } })` → the token; `isRuleId`.
- [ ] **Step 2:** `bunx vitest run test/unit/standing-rows.test.ts test/unit/standing-render.test.ts test/unit/standing-client.test.ts` — Expected: FAIL (modules missing).
- [ ] **Step 3:** Implement; use `formatRelativeTime` / `formatTabTime` from `src/sidebar/relative-time.ts`, `proseLine` / `inlineCode` / `safeTitlePart` / `plainLine` from `markdown-text.ts`.
- [ ] **Step 4:** Same command — Expected: PASS.
- [ ] **Step 5:** Commit `feat(standing): rows and the rule's tab`.

### Task 2: The Workflows view

**Files:** Modify `src/sidebar/workflows-view.ts`, `src/extension.ts` (wiring only); Test `test/unit/workflows-view.test.ts` (existing).

**Interfaces — Consumes:** Task 1. **Produces:** `createWorkflowsView` deps gain `standing?: () => StandingClientLike | undefined` and `latch?: UnsupportedLatch`; the returned view gains `resolveStandingRule(key: string): StandingRuleView | undefined`; group ids `nimbus.standing.rules` / `nimbus.standing.suggestions`; rule row id and key `standing:<rule id>`; rule row command `nimbus.showStandingApproval` with `arguments: [key]`; `STANDING_RULE_CONTEXT = "nimbus.standingRule"`.

- [ ] **Step 1: Failing tests**
  - connected: the root has the workflow rows, then the two groups (collapsible, no children yet, stable ids), never with `contextValue: "nimbus.workflow"`; with no workflows and with a failed `workflowList`, the groups still follow the info / error row; disconnected → only the not-connected row.
  - expanding *Standing approvals* calls `standingList` once and returns ordered rule rows with the command and key; none → `No standing approvals`; a `-32601` → `STANDING_UNSUPPORTED` row and the latch set, and the next expand calls nothing; another error → an error row.
  - `resolveStandingRule("standing:sr_…")` returns the rule from the last expand; after a connection change it returns `undefined`; a stale expand that resolves after a connection change neither fills the map nor sets the latch.
  - expanding *Suggestions* → rows, or `No suggestions`, no command on rows.
  - an existing workflow row still loads its runs.
- [ ] **Step 2:** `bunx vitest run test/unit/workflows-view.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement; in `extension.ts` pass `standing: connectedClient`, `latch: unsupportedLatch` and switch the view's `getClient` to `connectedClient`.
- [ ] **Step 4:** Expected: PASS.
- [ ] **Step 5:** Commit `feat(standing): standing approvals and suggestions in the Workflows view`.

### Task 3: Commands

**Files:** Create `src/standing/commands.ts`; Modify `src/extension.ts`, `package.json`; Test `test/unit/standing-commands.test.ts`, `test/unit/manifest-standing.test.ts`.

**Interfaces — Consumes:** Tasks 1–2. **Produces:** `createStandingCommands(deps: StandingCommandDeps): { showAll(): Promise<void>; showOne(arg: unknown): Promise<void> }` where `StandingCommandDeps extends CommandUi { client(): StandingClientLike | undefined; latch: UnsupportedLatch; resolve(key: string): StandingRuleView | undefined; refreshView(): void; now(): number; log: Logger }`; commands `nimbus.showStandingApprovals` (visible) and `nimbus.showStandingApproval` (hidden).

- [ ] **Step 1: Failing tests**
  - `showAll`: latched → warn, no call; not connected → info, no call; `standingList` → pick (ordered, `noCodicons`/`plainLine` text) → `standingShow(id)` + `standingFires({ id })` through the **same** client → open `standingTitle`, `renderStandingRule`; empty → info message; cancel the pick → nothing.
  - client replaced between pick and read → `CONNECTION_CHANGED`-style warning, no read on either client.
  - `standingFires` rejects → tab opens with `undefined` fires; `standingShow` rejects with `ERR_STANDING_NOT_FOUND` (in `data.code`) → warn `STANDING_GONE`, `refreshView` called, no Retry; `ERR_STANDING_BAD_ID` → the same; other error → error with Retry, Retry re-reads.
  - `-32601` on `standingList` from the live client → latch set; from a replaced client → not set.
  - `showOne("standing:sr_…")` resolves through `resolve` and opens; an unknown key or a non-string → nothing sent, a debug log.
  - manifest: both commands contributed; `nimbus.showStandingApproval` has `"when": "false"` in `commandPalette`; `nimbus.showStandingApprovals` is not hidden.
- [ ] **Step 2:** `bunx vitest run test/unit/standing-commands.test.ts test/unit/manifest-standing.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement; register in `extension.ts` next to the workflow commands.
- [ ] **Step 4:** The full gate (`bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs`) — Expected: pass.
- [ ] **Step 5:** Commit `feat(standing): show a standing approval`.

### Task 4: Boundary test and docs

**Files:** Modify `test/unit/egress-choke-point.test.ts`, `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md`, `docs/development.md`, `README.md`.

- [ ] **Step 1:** Add `"standing"` to the choke-point directories and a test that no file under `src/` names any write method or wire name listed in Global Constraints. Run it — Expected: PASS (and FAIL if one of the names is temporarily added to a file under `src/standing/`; check once, then remove).
- [ ] **Step 2:** Docs: CLAUDE.md (Workflows view clause + layout entry for `src/standing/`), architecture (*Standing approvals, read-only*: why only reads, why no scope values, by-state terminal lines), ROADMAP (item removed; *Schedules, read-only* added to Part 2 with a *Client asks* row for a typed `schedule.list`), development.md (real-install check: one rule needed, the demo has none), README.
- [ ] **Step 3:** `bun run lint && bun run check-settings-docs && bunx vitest run test/unit/egress-choke-point.test.ts` — Expected: pass.
- [ ] **Step 4:** Commit `docs(standing): standing approvals, read-only`.

---

## Plan review (Antigravity, 2026-12-20) — binding corrections

1. `connectedClient` is declared after the Workflows view in `extension.ts`: move its declaration above the view (still after the state subscription that clears the latch).
2. Task 2's test file is `test/unit/workflows.test.ts`; its `makeConnection` gains a state trigger. The groups are appended only when `deps.standing` is supplied, so the existing tests keep their row counts.
3. Expiry uses `formatWallTime(now, expiresAt)` (`relative-time.ts`), not `formatRelativeTime` (which cannot render the future): `expires <wall time>`.
4. Disconnected → `[]` (the placeholder); connected with no client → `[NOT_CONNECTED_ROW]`; neither has groups.
5. A not-found / bad-id from **either** read stops (warn `STANDING_GONE`, `refreshView`); a `-32601` from either latches (live client only) and stops; a replaced client stops; only other `standingFires` failures degrade to `undefined` fires.
6. `createWorkflowsView` returns `WorkflowsView extends SidebarView { resolveStandingRule(key) }`; the map and sequence are declared before `createDataView` and reset in `onConnectionChange`.
7. `loadChildren` dispatches on the group ids before `payloadOf`; groups are `collapsible: true, children: []`.
8. Each group expand captures its sequence and client before awaiting; a stale answer (either read, resolve or reject) fills nothing and latches nothing and returns `[]`; a newer rules expand wins over an older one. Tests for a stale suggestions `-32601` and a latched suggestions expand.
9. Add `suggestionTooltip`, and tests for it, `suggestionLabel`, `suggestionDescription`, `ruleTooltip`; the header shows `workflowSha256`'s first 12 characters for a deleted workflow; `standingErrorToken` falls back to `rpcErrorToken`; `showOne` runs the full read path (latch, origin client, both reads, errors), not the cached row; `showAll` retries a transient `standingList` failure; the Scope pointer and terminal lines appear only for a valid id; `standingTitle` falls back to *deleted workflow* when `safeTitlePart` leaves nothing.
10. `StandingCommandDeps` is `CommandUi` plus `client`, `latch`, `resolve`, `refreshView` (no duplicate `now` / `log`); a standing-specific `STANDING_CONNECTION_CHANGED`.
11. Narrow scope entries with `"const" in entry` and runtime checks on `query` / `column` / `report` / `part` (escape `part`); iterate with `Object.entries`; omit optional keys rather than assign `undefined`.
12. The choke-point needles are built with `.join`, and no file under `src/` mentions a write name even in a comment.
