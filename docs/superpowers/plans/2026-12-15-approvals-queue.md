# Approvals Queue (read-only) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tell the person in the editor, within about a minute, that an outside agent's proposed write is waiting for their approval, and show it read-only with the terminal command to approve it.

**Architecture:** A new `src/approvals/` module modelled on `src/oncall/`: a pure list cache (`approvalsList`), a status-bar controller that polls every 60 s and on focus, a pure notification tracker, pure renderers, and commands over injected deps. `src/extension.ts` wires it. No `vscode` import under `src/approvals/`; nothing reaches a model, so it sits outside the pre-flight gate.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), `@nimbus-dev/client` 0.26.0 (`approvalsList`, `approvalsGet`, types `ApprovalProposal`, `ApprovalsListResult`, `ApprovalsGetResult`), Vitest, Biome.

**Spec:** `docs/superpowers/specs/2026-12-15-approvals-queue-design.md`

## Global Constraints

- No file under `src/approvals/` imports `vscode`, `egress/gated-client`, or calls `.agentInvoke(` / `.askStream(` / `.agents*`.
- The strings `approvalsApprove`, `approvalsDecline`, `approvals.approve`, `approvals.decline` appear in no file under `src/`.
- Agent-written text (`label`, `summary`, `inputLines`, `note`) is never logged; logs carry counts and ids only.
- Poll every **60 000 ms** while connected; focus reads with max age **60 000 ms**; failure backoff **30 000 ms**; the item keeps a stale count for at most **600 000 ms** after the last good read; the command's read uses max age **5 000 ms**.
- Command text only for ids matching `^cap_[0-9a-f]{32}$`: `nimbus approvals <id>` and `nimbus approvals <id> --decline`.
- Settings: `nimbus.approvals.showStatusBarItem` (default `true`), `nimbus.approvals.notify` (default `true`).
- Item text: `$(inbox) 1 waiting`, `$(inbox) N waiting`, `$(inbox) 200+ waiting` when the list holds 200.
- Copy: notification `An agent is waiting for your approval: <name>.`; summary `N agent proposals are waiting for your approval.`; empty `No agent proposals are waiting for your approval.`
- The status-bar quick menu (`src/sidebar/quick-actions.ts`, `nimbus.quickActions`) gains *Show Waiting Approvals* and one stateful toggle for the notifications (`nimbus.toggleApprovalNotifications`), as `codeLensToggle` does for the lenses. The item setting stays in Settings: the item already hides itself when nothing waits. (Planner's call; the spec named both settings.)
- Gateway errors: a `CaptureError` arrives as `JsonRpcError` code `-32001` with the `ERR_*` token in `jsonRpcErrorData(e).code`, never in `e.code` or the message (`capture-rpc.ts:473`). Tests reject with that real shape: `new JsonRpcError(message, -32001, { code: "ERR_…" })`.
- `approvalsGet` **resolves** for a proposal that is no longer waiting (`state` `expired`, `executed`, `rejected`, `failed`, `executing`, `accepted`); it rejects only with `ERR_CAPTURE_NOT_FOUND` (no row) or `ERR_CAPTURE_STATE` (not an action). Finished rows are kept 90 days.

## Review Focus

1. A proposal whose `expiresAt` passed between reads — not counted in the item, not listed, not notified (Task 2 test `drops proposals expired by the clock`).
2. A reconnect to a different Gateway — seen ids forgotten, first read summarises instead of notifying each (Task 4 test `reconnect resets seen ids and the first-read rule`).
3. A `label` holding `$(zap)` or a newline — shown literally on one line in item tooltip, notification and pick (Task 2 test `escapes codicons and newlines in names`).
4. A proposal answered or expired after the list was read — `approvalsGet` resolves with `state !== "proposed"` (or rejects `ERR_CAPTURE_NOT_FOUND`): no tab, no command buttons, a message, then the pick reopens on a fresh read; any other error is reported as itself, never as "answered or expired" (Task 5 tests `a proposal answered since the list reopens the pick`, `a transport failure is not reported as answered`).
5. `inputLines` containing a run of backticks — the fence grows (`fenceFor`), so it cannot break out (Task 3 test `fences input lines that contain backticks`).

---

### Task 1: Client seam and the list cache

**Files:**
- Create: `src/approvals/client.ts`, `src/approvals/queue-cache.ts`
- Test: `test/unit/approvals-queue-cache.test.ts`

**Interfaces:**
- Produces:
  - `client.ts`: `export interface ApprovalsClientLike { approvalsList(): Promise<ApprovalsListResult>; approvalsGet(id: string): Promise<ApprovalsGetResult>; }`; `export const APPROVALS_LIST_METHOD = "approvals.list"`; `export const APPROVALS_UNSUPPORTED = "This Gateway has no approvals queue — update the Nimbus Gateway."`; `export const APPROVALS_FORBIDDEN = "The Gateway refused to show the approvals queue to the editor."`; `export function classifyApprovalsError(e: unknown): "unsupported" | "forbidden" | "failed"` (`-32601` via `isMethodNotFound` → unsupported; `approvalsErrorToken(e) === "ERR_CAPTURE_FORBIDDEN_CLIENT"` → forbidden); `export function approvalsErrorToken(e: unknown): string | undefined` — the string `code` of `jsonRpcErrorData(e)` when it starts `ERR_`, else `rpcErrorToken(e)`.
  - `queue-cache.ts`: `export type ApprovalsRead = { kind: "ok"; proposals: ApprovalProposal[]; at: number } | { kind: "disconnected" } | { kind: "unsupported"; message: string } | { kind: "failed"; message: string }`; `export const APPROVALS_BACKOFF_MS = 30_000`; `export interface ApprovalsQueueCache { get(opts: { maxAgeMs: number; ignoreBackoff?: true }): Promise<ApprovalsRead>; lastGood(): { proposals: ApprovalProposal[]; at: number } | undefined; clear(): void }`; `export function createApprovalsQueueCache(deps: { client(): ApprovalsClientLike | undefined; now(): number; log: Logger; latch: UnsupportedLatch }): ApprovalsQueueCache`.
- Behaviour: same as `src/oncall/now-cache.ts` (coalescing, epoch fence, `mayApply` ordering, backoff, `clear()` deletes only its own latch key). Both `unsupported` and `forbidden` set the latch under `APPROVALS_LIST_METHOD` with their message and return `{ kind: "unsupported", message }`. Logs: `approvals: N waiting` on success (count only), `approvals read failed: <errMsg>` on failure.

- [ ] **Step 1: Write the failing tests** — port `test/unit/oncall-now-cache.test.ts`'s cases to the new cache (reuse within max age, coalescing, backoff and `ignoreBackoff`, epoch fence after `clear()`, latch on `-32601`), plus:
  - `latches a forbidden client like an unsupported method`: client rejects with `new JsonRpcError("the approvals queue needs a connection that declared cli, ui or editor", -32001, { code: "ERR_CAPTURE_FORBIDDEN_CLIENT" })` → `{ kind: "unsupported", message: APPROVALS_FORBIDDEN }`, and a second `get` makes no call.
  - `never logs agent text`: a proposal with `label: "SECRET-LABEL"`, `summary: "SECRET-SUMMARY"`; after `get`, no logger call contains either string.
- [ ] **Step 2: Run** `bunx vitest run test/unit/approvals-queue-cache.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `client.ts` and `queue-cache.ts` as in Interfaces.
- [ ] **Step 4: Run** the test — Expected: PASS. Then `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(approvals): the approvals list cache`

### Task 2: Status-bar item view and the notification tracker

**Files:**
- Create: `src/approvals/item.ts`, `src/approvals/notify.ts`
- Test: `test/unit/approvals-item.test.ts`, `test/unit/approvals-notify.test.ts`

**Interfaces:**
- Consumes: `ApprovalsRead` (Task 1).
- Produces:
  - `item.ts`: `export const APPROVALS_STALE_MS = 600_000`; `export type Named = Pick<ApprovalProposal, "label" | "actionType">`; `export function rawProposalName(p: Named): string` (`oneLine(label)` when it is non-blank after trimming, else `oneLine(actionType)`; no escaping — for Markdown and titles); `export function proposalName(p: Named): string` (`noCodicons(plainLine(rawProposalName(p), 60))` — for the item, notification and pick only); `export function waiting(proposals: readonly ApprovalProposal[], now: number): ApprovalProposal[]` (drops `expiresAt <= now`); `export type ApprovalsItemView = { text: string; tooltip: string; command: "nimbus.showApprovals" }`; `export function formatApprovalsItem(read: ApprovalsRead | undefined, lastGood: { proposals: ApprovalProposal[]; at: number } | undefined, now: number): ApprovalsItemView | undefined`.
  - `notify.ts`: `export type ApprovalsNotice = { kind: "one"; proposal: ApprovalProposal; total: number } | { kind: "many"; count: number } | { kind: "summary"; count: number }`; `export interface NotifyTracker { observe(proposals: readonly ApprovalProposal[]): ApprovalsNotice | undefined; reset(): void }`; `export function createNotifyTracker(max = 1000): NotifyTracker`; `export function noticeText(n: ApprovalsNotice): string`.
- Rules: item hidden (`undefined`) when the read is `undefined`, `disconnected` or `unsupported`; for `failed`, shown only from a last good read younger than `APPROVALS_STALE_MS`; hidden when `waiting(...)` is empty. The stale (`failed`) case shows the last good count with ` $(warning)` appended and tooltip first line `The last check failed — showing the count from <relative time>.` Tooltip: up to 10 lines `<name> — expires <formatWallTime(now, expiresAt)>` (from `src/sidebar/relative-time.ts`; `formatRelativeTime` only reads the past), then `and N more`, then `Click to see them.` Count text `200+` when `proposals.length >= 200` (before expiry filtering). Tracker: first `observe` after construction or `reset()` marks all ids seen and returns `summary` when non-empty, else `undefined`; later calls return `one` (with `total` = the number waiting) for exactly one new id, `many` for more, `undefined` for none; the seen set keeps the most recent `max` ids. `noticeText`: `one` → `An agent is waiting for your approval: <proposalName>.`; `many`/`summary` → `N agent proposals are waiting for your approval.` (`1 agent proposal is waiting…` when 1).

- [ ] **Step 1: Write the failing tests**, including `drops proposals expired by the clock` (one proposal with `expiresAt = now - 1` and one with `now + 60_000` → text `$(inbox) 1 waiting`), `shows 200+ at the Gateway's cap`, `keeps a stale count with a warning for ten minutes then hides` (failed read; last good at `now - 599_999` → shown with `$(warning)`; at `now - 600_000` → `undefined`), `escapes codicons and newlines in names` (label `"$(zap) a\nb"` → name contains `\$(zap) a b`, no newline), tracker `first read summarises`, `one new id`, `several new ids give one notice`, `reset restores the first-read rule`, `forgets the oldest beyond max` (max 2).
- [ ] **Step 2: Run** `bunx vitest run test/unit/approvals-item.test.ts test/unit/approvals-notify.test.ts` — FAIL.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Run** — PASS; `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(approvals): the status-bar item view and the notification rule`

### Task 3: Renderers — pick rows and the detail tab

**Files:**
- Create: `src/approvals/render.ts`
- Test: `test/unit/approvals-render.test.ts`

**Interfaces:**
- Consumes: `proposalName` (Task 2).
- Produces: `export const APPROVAL_ID = /^cap_[0-9a-f]{32}$/`; `export function approveCommand(id: string): string | undefined` (`nimbus approvals <id>` or `undefined`); `export function declineCommand(id: string): string | undefined`; `export type ApprovalPickItem = QuickPickItemLike & { id: string }`; `export function pickItems(proposals: readonly ApprovalProposal[], now: number): ApprovalPickItem[]`; `export function detailTitle(d: ApprovalsGetResult): string` (`Approval — <safeTitlePart(rawProposalName(d))>.md`, `proposal` when that part is empty); `export function renderDetail(d: ApprovalsGetResult, readAt: number): string`.
- Rules: pick row `label` = `proposalName`; `description` = `<noCodicons(plainLine(actionType, 80))> · expires <formatWallTime(now, expiresAt)>` plus ` · label from the agent kit` / ` · label from the agent` by `labelSource` (other values: nothing); `detail` = summary through `plainLine(…, 200)` + `noCodicons`. Detail Markdown, in order: `# <escapeInline(rawProposalName(d))>`, a line `Read <local wall time> — a snapshot; the queue may have moved since.`, a bullet list (the label's source — `from the agent kit` / `from the agent` / `no label` —, action type as `inlineCode(oneLine(actionType))`, state as `inlineCode(oneLine(state))`, wave or `none`, `Approving asks you to type a confirmation.` when `typedConfirm`, created and expires or `no expiry`), `## Summary` with `escapeInline(oneLine(summary))`, `## What the agent sent` with `inputLines` joined by `\n` through `stripLineControls(…, 20_000)` inside `fenceFor`, `## Note from the Gateway` with `escapeInline(note)`, `## To approve or decline, at a terminal` with both commands in one fenced block, or the line `The command is not shown: this proposal's id is not in the form the Gateway uses.` when `approveCommand` is `undefined`.

- [ ] **Step 1: Write the failing tests**: `command text only for a well-formed id` (valid id → both commands; `cap_ABC`, `cap_<32 hex>; rm -rf ~`, `x` → `undefined`), `fences input lines that contain backticks` (input line "```" → rendered fence is longer than three backticks and the line appears inside it), `escapes the summary and the note` (summary `[x](command:foo)` appears escaped, not as a link), `pick rows say where the label came from`, `detail title is safe` (label `a/b?c` → title has no `/` or `?` and ends `.md`; label `///` → `Approval — proposal.md`), `a blank label falls back to the action type`, `action type and state stay on one line` (`actionType: "x\n- y"` does not start a new bullet), `the detail names the label's source`, `no backslash before a codicon in the heading` (label `$(zap)` → heading `# $(zap)` escaped only by `escapeInline`).
- [ ] **Step 2: Run** `bunx vitest run test/unit/approvals-render.test.ts` — FAIL.
- [ ] **Step 3: Implement** `render.ts` using `src/markdown-text.ts` helpers.
- [ ] **Step 4: Run** — PASS; `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(approvals): the pick rows and the read-only detail tab`

### Task 4: The status-bar controller (poll, focus, notify)

**Files:**
- Create: `src/approvals/controller.ts`
- Test: `test/unit/approvals-controller.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `export const APPROVALS_POLL_MS = 60_000`; `export const APPROVALS_FOCUS_MAX_AGE_MS = 60_000`; `export interface ApprovalsController { connected(): void; disconnected(): void; focused(): void; settingChanged(): void; readNow(): Promise<ApprovalsRead>; dispose(): void }`; `export function createApprovalsController(deps: { item: StatusBarItemHandle; cache: ApprovalsQueueCache; tracker: NotifyTracker; showItem(): boolean; notify(): boolean; isConnected(): boolean; now(): number; every(ms: number, fn: () => void): DisposableLike; announce(n: ApprovalsNotice): void }): ApprovalsController`.
- Behaviour: as `createOncallChipController`, with these differences: polling runs while connected **regardless of `showItem()`** (the notification needs it) and stops only on disconnect, a latched unsupported read, or both settings off; after each `ok` read, `waiting(...)` goes to `tracker.observe` and a returned notice goes to `announce` only when `notify()` is true (the tracker still observes when it is off, so turning it on later does not replay); `connected()` and `disconnected()` call `tracker.reset()` and `cache.clear()`; `readNow()` is the command's read (`maxAgeMs: 5_000`, `ignoreBackoff`), also renders and observes. `settingChanged()` renders synchronously from the last read first (so turning the item off hides it at once), then restarts or stops polling. `announce` is called and not awaited; the wiring catches its rejection.

- [ ] **Step 1: Write the failing tests**: `polls every 60 s while connected`, `focus reuses a read younger than 60 s`, `first read after connect announces one summary`, `a new proposal announces once`, `notify off: nothing announced and no replay when turned back on`, `item off but notify on: still polls, item hidden at once on the setting change`, `reconnect resets seen ids and the first-read rule`, `unsupported stops polling`, `a read from an older connection is dropped`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/approvals-controller.test.ts` — FAIL.
- [ ] **Step 3: Implement** `controller.ts`.
- [ ] **Step 4: Run** — PASS; `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(approvals): poll the queue and announce new proposals`

### Task 5: Commands — the list and the detail flow

**Files:**
- Create: `src/approvals/commands.ts`
- Test: `test/unit/approvals-commands.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: `export interface ApprovalsCommandDeps extends CommandUi { readNow(): Promise<ApprovalsRead>; client(): ApprovalsClientLike | undefined; writeClipboard(text: string): Promise<void>; openTerminalWithCommand(cmd: string): void; isTrusted(): boolean }`; `export const COPY_APPROVE = "Copy Approve Command"`, `OPEN_IN_TERMINAL = "Open in Terminal"`, `SHOW = "Show"`, `SHOW_ALL = "Show All"`; `export function createApprovalsCommands(deps: ApprovalsCommandDeps): { showApprovals(): Promise<void>; showOne(id: string): Promise<void>; onNotice(n: ApprovalsNotice): Promise<void> }`.
- Behaviour: `showApprovals` → `readNow()`; `disconnected` → `deps.warn("Nimbus is not connected to the Gateway.")`; `unsupported` → `deps.info(message)`; `failed` → `deps.error("Nimbus could not read the approvals queue.")`; empty `waiting` → `deps.info(EMPTY)`; exactly one → `showOne` directly; else `deps.pick(pickItems, { placeHolder: "Proposals waiting for your approval — oldest first" })` then `showOne(picked.id)`. `showOne` → no client: `deps.warn("Nimbus is not connected to the Gateway.")`; else `approvalsGet(id)` under `withProgress("Reading the proposal…")`. When it resolves with `state !== "proposed"` or an `expiresAt` not after `now()`, or rejects with `approvalsErrorToken(e) === "ERR_CAPTURE_NOT_FOUND"`: no tab, the info below, then `showApprovals()` once. Any other rejection: `unsupported`/`forbidden` → `deps.info(APPROVALS_UNSUPPORTED | APPROVALS_FORBIDDEN)`, else `deps.error("Nimbus could not read that proposal.")` — never the "answered" text. On a waiting proposal `deps.open(detailTitle(d), renderDetail(d, now))`, then when `approveCommand(id)` is defined `deps.info("Approve or decline it at a terminal.", COPY_APPROVE, …(isTrusted() ? [OPEN_IN_TERMINAL] : []))` and act on the choice (`writeClipboard(cmd)`; `openTerminalWithCommand(cmd)` — typed, not run, by the dep). The no-longer-waiting info is `deps.info("That proposal is no longer waiting — it was answered or expired.")`; the follow-up `showApprovals()` never recurses into another `showOne` retry. `onNotice`: `one` → `deps.info(noticeText(n), SHOW, ...(n.total > 1 ? [SHOW_ALL] : []))` → `showOne(n.proposal.id)` or `showApprovals()`; `many`/`summary` → `deps.info(noticeText(n), SHOW)` → `showApprovals()`.

- [ ] **Step 1: Write the failing tests** with a fake `CommandUi`: `one waiting goes straight to its tab`, `several open a pick oldest first`, `empty queue says so`, `disconnected, unsupported and failed each say which`, `a proposal answered since the list reopens the pick` (resolves `state: "expired"`, and separately `"executed"`, and rejects with a `-32001` `ERR_CAPTURE_NOT_FOUND`), `a transport failure is not reported as answered`, `Show on a notice after disconnect says not connected`, `a one notice offers Show All when more are waiting`, `copy puts the approve command on the clipboard`, `open in terminal is offered only in a trusted workspace and types the command`, `a malformed id offers no command buttons`, `a notice's Show opens that proposal`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/approvals-commands.test.ts` — FAIL.
- [ ] **Step 3: Implement** `commands.ts`.
- [ ] **Step 4: Run** — PASS; `bun run typecheck`.
- [ ] **Step 5: Commit** `feat(approvals): show the waiting proposals and one proposal's detail`

### Task 6: Wiring, manifest, settings and guards

**Files:**
- Modify: `src/sidebar/quick-actions.ts` (a `{ label: "$(inbox) Show waiting approvals", command: "nimbus.showApprovals" }` entry, and `approvalNotificationsToggle(enabled)` like `codeLensToggle` — `$(bell-slash) Turn off approval notifications` / `$(bell) Turn on approval notifications`, command `nimbus.toggleApprovalNotifications`; `createQuickActions` gains `approvalsNotify: () => boolean`), its test file
- Modify: `src/extension.ts` (register `nimbus.toggleApprovalNotifications`, writing `nimbus.approvals.notify` at the level `pickWriteLevel` from `src/codelens/symbols.ts` picks, as `toggleCodeLensSetting` does — reuse that adapter function by generalising it to take the setting key if that is a small change, else a sibling in the same adapter; beside the on-call wiring near the `createOncallNowCache` call, and the `register(…)` block near `nimbus.showOncallNow`; hoist the agent-kit `openTerminalWithCommand` fallback into a local `openTerminalTyped` const used by both), `src/settings.ts` (`approvalsShowStatusBarItem(): boolean`, `approvalsNotify(): boolean`), `package.json` (command `nimbus.showApprovals`, title `Show Waiting Approvals`, category `Nimbus`, palette-visible; the two settings with descriptions), `docs/settings.md` (both settings)
- Modify: `test/unit/egress-choke-point.test.ts` — a `describe("the approvals queue is read-only")` with: no gate import or gated call under `src/approvals/`; no `createTerminal`/`sendText` under `src/approvals/`; no file under `src/` contains the four approve/decline needles (built with `join`, as the briefing guard does); the scan sees the files.
- Create: `test/unit/manifest-approvals.test.ts` (both commands contributed and palette-visible; both settings with default `true`).

**Interfaces:**
- Consumes: Tasks 1–5. The item is `deps.window.createStatusBarItem(2, 96)`. `announce` → `void approvalsCommands.onNotice(n).catch((e) => log.warn(`approvals notice failed: ${errMsg(e)}`))`. `nimbus.toggleApprovalNotifications` is palette-visible. Connect/disconnect hooks beside `oncallChip.connected()` / `.disconnected()`; focus beside `oncallChip.focused()`; `affectsConfiguration("nimbus.approvals")` → `settingChanged()`.

- [ ] **Step 1: Write the failing tests** (`manifest-approvals.test.ts`, the new choke-point block).
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Implement** the wiring, manifest and settings.
- [ ] **Step 4: Run** the full gate: `bun run test`, `bun run typecheck`, `bun run lint`, `bun run build`, `bun run check-bundle`, `bun run check-vsix-contents`, `bun run check-settings-docs` — all pass.
- [ ] **Step 5: Commit** `feat(approvals): wire the approvals queue into the editor`

### Task 7: Docs

**Files:**
- Modify: `docs/architecture.md` (new section *The approvals queue, read-only*: the facts, the 60 s cadence and why polling adds no audit rows, the first-read summary rule, seen ids not persisted, command text only, why no view and not in Audit, the quick-menu correction), `CLAUDE.md` (surface list and `src/approvals/` in Layout), `docs/ROADMAP.md` (remove the item from *Later (Part 1)*; leave an *approvals change event* ask in *Gateway asks*), `docs/development.md` (open checks from the spec's *Real-editor checks*), `docs/architecture.md` *Module map* row.

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run `bun run lint` and `bun run check-settings-docs` — pass.
- [ ] **Step 3: Commit** `docs(approvals): the read-only approvals queue`
