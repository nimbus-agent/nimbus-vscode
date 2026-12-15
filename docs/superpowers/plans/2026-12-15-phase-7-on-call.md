# Phase 7 — On call from the editor: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An on-call status-bar chip, *Show Who Is On Call* and the shift handoff (PR 1); then an Incidents view with record, timeline and findings tabs, remediation as copyable text, and the gated `oncall` brief (PR 2) — all on `@nimbus-dev/client` 0.26.0, writing nothing on the Gateway.

**Architecture:** PR 1 adds a pure `src/oncall/` — a `maxAgeMs` read cache for `oncallNow`, a chip formatter and a poll controller over `StatusBarItemHandle`, two Markdown renderers, a window picker and one command module over injected deps — wired in `extension.ts`. PR 2 adds a pure `src/incidents/` (client seam, error mapping, list merge, a `createDataView` view with a host-held row map and a visibility-driven refresh, three renderers, remediation text, commands), an `"incident"` `BriefContext`, a lazy `gateOncallBrief` seam in `gated-client.ts`, and the brief's pick, renderer and error handler under `src/briefs/`. No new `vscode`-importing file.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` ^0.26.0 (types from `@nimbus-dev/client` and its re-exported `@nimbus-dev/sdk` brief types), Vitest (vscode aliased to `test/unit/vscode-stub.ts`), Biome, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-15-phase-7-on-call-design.md` (binding; read it beside this plan).

## Global Constraints

- Branching: PR 1 is `feat/phase-7-oncall` (holds the spec and this plan). PR 2 is `feat/phase-7-incidents`, branched from PR 1's tip; once PR 1 merges, `git rebase --onto origin/main <PR 1 tip>`.
- TypeScript strict, no `any`, no non-null assertions, `exactOptionalPropertyTypes` (an absent optional is a missing key, never `undefined`), `noUncheckedIndexedAccess`. Only `bun run typecheck` reports the last two.
- Only `src/extension.ts` and the eleven existing `real-*.ts` adapters import `vscode`; this plan adds none. The status-bar item, the tree view, the window-focus listener and the visibility listener are created in `extension.ts`; `vscode-shim.ts` gains the narrow members they need.
- Only `src/egress/gated-client.ts` contains `.agentsOncall(` (comments included). The member `incidentProposals` and the string `incident.proposals` appear **nowhere** in `src/`, comments included (owner ruling: it stores proposal rows). No file under `src/incidents/` contains `createTerminal` or `sendText`. No file under `src/oncall/` or `src/incidents/` imports `egress/gated-client`, contains `.agentInvoke(`, `.askStream(`, `.workflowRunStream(`, or matches `/\.agents[A-Z]/`.
- Sonar: no comparator-less `.sort()` (use `codeUnitCompare` from `src/services/repo-urn.ts`); no nested template literals (build the inner part in a variable); no un-awaited promise inside `try` (S4822); a label map keyed by a Gateway string is a `Map` or is read through `Object.hasOwn`, never `LABELS[s]` on a plain object.
- Rendering (spec *Shared rendering rules*): prose in a tab → `proseLine(s, 200)` for a title, `proseLine(s, 500)` for any other single string (Task 1; `oneLine` before the clamp, *…* when cut); inline code → `inlineCode(oneLine(s))`; notifications, Quick Pick labels, tree rows, status bar and its tooltip → `plainLine(s, 80)` (40 for the chip's name); the status-bar tooltip is a plain `string`; links only via `mdLink(text, url, safeExternalUrl)` (`)` → `%29`); tab titles built from Gateway text only through `safeTitlePart`; multi-line third-party blocks through `stripLineControls` inside a `fenceFor` fence computed on its output; past times `formatRelativeTime` (rows, tooltip) or `formatTabTime` (tabs: relative + ISO); future times `formatWallTime`; a null time reads `unknown`; `userEmail`, `assigneeEmails`, `resolvedByEmail` never shown — an assignee list reads `assigned to N people`, `unassigned` when 0.
- RPC errors: codes via `jsonRpcErrorCode`; a `-32000` is told apart only by `rpcErrorToken`; an unrecognised `-32000` is never latched; `-32601` latches its method in the shared `UnsupportedLatch` until reconnect. Gateway message text beyond the token goes to the log only, except where a step says it is shown.
- Logging: counts and statuses only — no title, name, e-mail, record text or timeline text in any log call. Nothing is written to `workspaceState`, `globalState` or a file.
- Disconnected message everywhere: `"Nimbus: not connected to the Gateway."`.
- Values the spec pins: `oncallNow()` with **no** params; poll every `300_000` ms while connected; focus re-read when the last read is older than `60_000` ms; failure backoff `30_000` ms; last good read kept `3_600_000` ms (`ONCALL_STALE_MS`); chip at `createStatusBarItem(2, 97)`, click `nimbus.showOncallHandoff`; tooltip ≤10 shifts, `none_on_call` lists ≤3 `next`; handoff custom `since`/`until` trimmed 1–64 chars, one line; handoff service 1–128 chars; incident view reads `incidentList({ open: true, limit: 200 })` and `incidentList({ limit: 50 })`; view refresh every `300_000` ms while visible only; `incidentFindings({ limit: 500 })`, never `all`; `incidentTimeline({ id })`, never `version`; record id `^inc_[0-9a-f]{16}$`; clamps: record Markdown 64,000, cascade 8,000, finding detail 4,096, title 200, other prose 500, row/notification 80, `safeTitlePart` 40; brief pick list `incidentList({ open: true, source: "pagerduty", limit: 50 })`; brief service 1–64 chars; `agentsOncall(q, { timeoutMs: 120_000 })`; `sinceMs` never sent; `incidentId` and `service` never both.
- Setting `nimbus.oncall.showStatusBarItem` — boolean, default `true`, description exactly: `Show who is on call in the status bar, from PagerDuty or Jira Service Management schedules in the local index. Hidden when no schedule is indexed. Click to open the shift handoff.` Not added to the status-bar quick menu.
- Commands (category `Nimbus`, all palette-visible, no `commandPalette` `when`, no `*Focus` clause anywhere): PR 1 `nimbus.showOncallNow` "Show Who Is On Call", `nimbus.showOncallHandoff` "Show On-call Handoff", `nimbus.showOncallHandoffFor` "Show On-call Handoff for…"; PR 2 `nimbus.showIncidentRecord` "Show Incident Record", `nimbus.showIncidentTimeline` "Show Incident Timeline", `nimbus.showIncidentFindings` "Show Incident Findings" (icon `$(radio-tower)`), `nimbus.refreshIncidents` "Refresh Incidents" (icon `$(refresh)`), `nimbus.brief.oncall` "On-call brief".
- Gate: the brief uses the existing `"brief"` kind; no new `EgressKind`. Everything else in this plan is ungated.
- No new bundle, no `.vsix` change, no new `real-*.ts`.
- Per task: `bun run typecheck && bun run lint && bun run test` (never plain `bun test`; single files via `bunx vitest run <file>`). Each PR's last task runs `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents`.
- Commits end with a blank line and:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01JmSjrGz7bPEqMt7cKiXcCc`

## Review Focus

1. A PagerDuty user named `$(alert) Admin` must show as that literal text in the chip, not as a codicon. → Task 3 test.
2. Turning `nimbus.oncall.showStatusBarItem` off while an `oncallNow` read is in flight must leave the chip hidden when the read lands. → Task 4 test.
3. Two overlapping Incidents loads (a *Refresh* while the 5-minute load runs) must never let the older one, finishing last, replace the rows or the row map. → Task 15 test.
4. Escape at the *Until* box (or the *From* box after a `-32602` reopen) must send nothing and open no tab. → Task 9 test.
5. *Show Incident Record* from the palette when the last load was `none`, `no_data` or failed must say so, not show an empty Quick Pick. → Task 19 test.

---

## PR 1 — `feat(oncall): who is on call, and the shift handoff`

### Task 1: Shared text and time helpers

**Files:**
- Modify: `src/markdown-text.ts` (add `mdLink`, `proseLine`, `plainLine`), `src/branch/prereview.ts:56-65` (delete the local `link`, call `mdLink`; `prose` delegates to `proseLine`), `src/sidebar/relative-time.ts` (add `formatWallTime`, `formatTabTime`)
- Test: `test/unit/markdown-text.test.ts`, `test/unit/relative-time.test.ts` (new), `test/unit/branch-prereview.test.ts` (unchanged, passing)

**Interfaces:**
- Produces:
  - `mdLink(text: string, url: string | null, safeUrl: (u: string) => string | undefined): string` — `[text](href)` with every `)` in the accepted href written `%29`; `text` alone when `url` is null or rejected. (The third parameter keeps `markdown-text.ts` free of a `branch/` import and keeps pre-review's injected `safeUrl`.)
  - `proseLine(s: string, max: number): string` — `oneLine(s)`, then `clampText(…, max)`, then `escapeInline`, then `…` appended when cut (clamp before escaping, so a cut never splits an escape pair and escapes do not shrink the cap). Pre-review's local `prose` becomes `(s) => proseLine(s, Number.POSITIVE_INFINITY)` — the same output, one implementation.
  - `plainLine(s: string, max: number): string` — `oneLine(s)` clamped to `max`, `…` when cut; no escaping.
  - `formatWallTime(now: number, ms: number): string` — editor-local zone: `HH:MM` when `ms` is later today, `tomorrow HH:MM` on the next local date, else `Ddd D Mmm HH:MM` (English abbreviations from fixed arrays, not `toLocaleString`); `ms <= now` → `formatRelativeTime(now, ms)`.
  - `formatTabTime(now: number, ms: number | null): string` — `unknown` for null; else `formatWallTime(now, ms)` followed by ` (<ISO>)`.

- [ ] **Step 1: Write the failing tests.**
  - `proseLine("a\u202eb", 200)` contains no `\u202e`, while `escapeInline("a\u202eb")` still does (the reason for `oneLine` first). `proseLine("\u0000".repeat(300) + "abc", 200)` is `"abc"` (stripped characters do not use up the cap). `proseLine("a".repeat(201), 200)` is 200 `a`s plus `"…"`. `proseLine("[x](command:nimbus.evil)", 500)` contains `\[x\]`. `proseLine("[".repeat(201), 200)` is `"\\[".repeat(200) + "…"` (no lone trailing `\`).
  - `plainLine("Dana\nRuiz", 80)` is `"Dana Ruiz"`; a 300-char name at 40 → 40 chars + `"…"`.
  - `mdLink("t", "https://x.test/a)b", (u) => u)` is `"[t](https://x.test/a%29b)"`; `mdLink("t", "javascript:x", () => undefined)` and `mdLink("t", null, (u) => u)` are `"t"`.
  - Build times with the local `new Date(2026, 11, 15, h, m).getTime()` so the tests hold in any zone: now 10:00, ms 18:00 same day → `"18:00"`; ms next day 09:00 → `"tomorrow 09:00"`; now 23:50, ms 00:30 next day → `"tomorrow 00:30"`; ms Mon 21 Dec 09:00 → `"Mon 21 Dec 09:00"`; ms one hour ago → `"1h ago"`. `formatTabTime(now, null)` → `"unknown"`; a future time `ms` ends with `` ` (${new Date(ms).toISOString()})` `` (computed, not a literal date — the UTC date differs from the local one in some zones).
- [ ] **Step 2: Run** `bunx vitest run test/unit/markdown-text.test.ts test/unit/relative-time.test.ts` → FAIL.
- [ ] **Step 3: Implement** the five functions; switch `prereview.ts` to `mdLink`.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat: mdLink, clamped prose, and wall-clock times for future instants`.

### Task 2: The `oncallNow` read cache

**Files:**
- Create: `src/oncall/now-cache.ts`
- Test: `test/unit/oncall-now-cache.test.ts`

**Interfaces:**
- Consumes: `UnsupportedLatch`, `isMethodNotFound` (`src/rpc-errors.ts`); `Logger`, `errMsg` (`src/logging.ts`).
- Produces:
  - `ONCALL_NOW_METHOD = "oncall.now"`, `ONCALL_STALE_MS = 3_600_000`, `ONCALL_BACKOFF_MS = 30_000`, `ONCALL_NOW_UNSUPPORTED = "This Gateway has no on-call view — update the Nimbus Gateway (10.51 or later), or it was started without a local index."`
  - `interface OncallClientLike { oncallNow(params?: OncallNowParams): Promise<OncallNowResult> }`
  - `type OncallRead = { kind: "ok"; result: OncallNowResult; at: number } | { kind: "disconnected" } | { kind: "unsupported"; message: string } | { kind: "failed"; message: string; code: number | undefined }`
  - `interface OncallNowCache { get(opts: { maxAgeMs: number; ignoreBackoff?: true }): Promise<OncallRead>; lastGood(): { result: OncallNowResult; at: number } | undefined; clear(): void }` — `get` never rejects; `clear` bumps the epoch and forgets the entry, the in-flight read, the backoff, the last good read and `latch.delete(ONCALL_NOW_METHOD)` (no other method).
  - `createOncallNowCache(deps: { client(): OncallClientLike | undefined; now(): number; log: Logger; latch: UnsupportedLatch }): OncallNowCache`

- [ ] **Step 1: Write the failing tests.**
  - The client is called with **no** arguments (`toHaveBeenCalledWith()`).
  - `maxAgeMs`: a read at t=0, then `get({ maxAgeMs: 0 })` at t=299_998 reads again; `get({ maxAgeMs: 60_000 })` at t=30_000 does not; at t=60_001 it does.
  - Two concurrent `get`s (any `maxAgeMs`) make one call; `get({ maxAgeMs: 0, ignoreBackoff: true })` while a read is in flight joins it (one call).
  - A rejection → `failed` with the message and `code` from `jsonRpcErrorCode` (`-32602` kept); not stored as the entry; any `get` without `ignoreBackoff` within 30 s returns that failure with no call; `ignoreBackoff: true` calls; after 30 s a background `get` calls.
  - `lastGood()` survives a failed read and is the last `ok`; `clear()` forgets it.
  - `-32601` → `unsupported` with `ONCALL_NOW_UNSUPPORTED`, latched: the next `get` (even `ignoreBackoff`) returns it with no call; `clear()` deletes only `oncall.now` (a latched `oncall.handoff` survives).
  - Epoch: a read started before `clear()` and resolving after it sets neither the entry nor `lastGood`.
  - `client()` undefined → `disconnected`, no call.
  - The log never contains a `userName` sentinel from the result.
- [ ] **Step 2: Run** `bunx vitest run test/unit/oncall-now-cache.test.ts` → FAIL.
- [ ] **Step 3: Implement**, modelled on `src/iac/drift-cache.ts` (epoch, `started`/`applied` sequence) but with `maxAgeMs` replacing the fixed TTL and `ignoreBackoff` replacing `fresh`; `ignoreBackoff` still joins an in-flight read.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): an oncall.now read cache — max age, backoff, latch, last good read`.

### Task 3: The chip's text, tooltip and colour

**Files:**
- Create: `src/oncall/chip.ts` (the formatter; Task 4 adds the controller to the same file), `src/oncall/text.ts`
- Test: `test/unit/oncall-chip.test.ts`

**Interfaces:**
- Consumes: Task 1 `plainLine`, `formatWallTime`; `formatRelativeTime`; Task 2 `OncallRead`, `ONCALL_STALE_MS`.
- Produces:
  - `text.ts`: `sourceLabel(source: string): string` — a `Map`: `pagerduty` → `PagerDuty`, `jsm` → `Jira Service Management`, else `plainLine(source, 80)`.
  - `text.ts`: `type ShiftLike = { userName: string; isMe: boolean; scheduleName: string | null; policyName: string | null; level: number | null }`; `shiftParts(s: ShiftLike, o: { me: string; text(s: string): string; time(ms: number): string; schedule: boolean; fromMs?: number | null; untilMs?: number | null; services?: readonly string[] }): string[]` — `[who, schedule-or-policy-or-"no schedule name" (when `schedule`), "level N" (when not null), "from <time>" / "until <time>" (when the key is given and not null), services joined with ", " or "no service mapped" (when `services` is given)]`. The one shift formatter: the tooltip (Task 3, `me: "You"`, `text: (s) => plainLine(s, 80)`), Who is on call (Task 5), the handoff (Task 8) and the brief (Task 22) each call it and join the parts themselves.
  - `text.ts`: `sourceAgeLine(src: { source: string; oldestFetchedMs: number | null; stale: boolean }, now: number, form: "tooltip" | "tab"): string | undefined` — the one stale-source formatter. `tooltip`: only for a stale source, `"<Label> schedules last fetched <rel> — may be out of date."` / `"<Label> schedules never fetched — may be out of date."`; `tab`: every source, `"<Label> schedules fetched <rel>"`, a stale one adding `" — older than an hour, may be out of date"`, null → `"<Label> schedules never fetched"`.
  - `type ChipInput = { enabled: boolean; connected: boolean; read: OncallRead | undefined; lastGood: { result: OncallNowResult; at: number } | undefined }`
  - `type ChipView = { text: string; tooltip: string; command: "nimbus.showOncallHandoff"; backgroundColor: { id: string } | undefined }`
  - `formatOncallChip(input: ChipInput, now: number): ChipView | undefined`
  - `chipName(s: string): string` — `plainLine(s, 40)` with every `$(` written `\$(` so the text cannot render as a codicon. Every Gateway string placed in the chip **text** goes through it: names and the unknown-status string.

- [ ] **Step 1: Write the failing tests** — every row of the spec's chip table:
  - Hidden (`undefined`): `enabled: false`; `connected: false`; `read` undefined; `unsupported`; `disconnected`; status `no_data`; status `no_match`.
  - `ok` + `youAreOnCall` → `"$(bell) On call"`, even when `shifts[0]` is someone else's (the cap).
  - `ok`, not you, names `["Dana", "Dana"]` → `"$(bell) Dana"`; `["Dana", "Lee"]` → `"$(bell) 2 on call"`; `shifts: []` → `"$(bell) On call: no shift listed $(warning)"`, never containing `Nobody`, tooltip containing `"The Gateway reported someone on call but listed no shift."`.
  - `none_on_call` → `"$(bell-slash) Nobody on call"` with `backgroundColor` `{ id: "statusBarItem.warningBackground" }`; every other row's `backgroundColor` is `undefined` (an explicit key).
  - Status `"paused"` → `"$(bell) On call: paused"`; status `"$(x)"` → `"$(bell) On call: \\$(x)"`.
  - Any `sources[].stale` appends `" $(warning)"` and the tooltip line `"PagerDuty schedules last fetched 2h ago — may be out of date."` (`oldestFetchedMs` null → `"PagerDuty schedules never fetched — may be out of date."`).
  - `read` `failed` with `lastGood` 10 min old → the last good read's text + `" $(warning)"`, tooltip `"Could not refresh: boom — showing what was read 10m ago."`; `lastGood` 3,600,001 ms old → hidden.
  - At most one trailing `" $(warning)"`, whatever the reasons (stale sources, empty `shifts`, a failed read over `lastGood`, in any combination): e.g. a `failed` read over a `lastGood` whose sources are stale ends in exactly one. A `failed` read with `lastGood: undefined` → hidden.
  - `userName` `"$(alert) Admin"` → text `"$(bell) \\$(alert) Admin"`; a name with `\n`, `\u202e` and 300 chars → one line, no `\u202e`, 40 chars + `…`.
  - Tooltip is a `string`: first line `"On call now (as of 3m ago):"`; a shift line `"  Dana Ruiz — Payments primary, level 1, until 18:00"` (`formatWallTime`), an `isMe` shift reads `"  You — …"`, a JSM shift with null times has no `until`; `ok` adds one `"Next: Lee Park — Payments primary, from 18:00"` from `next[0]`; `none_on_call` adds `"Next on call:"` and at most 3 indented lines (4 `next` shifts → 3 listed); 12 shifts → 10 lines and `"and 2 more — Show Who Is On Call lists them all."`; each `gaps` string through `plainLine`; last line `"Click for the shift handoff."`. Schedule falls back to policy, then `"no schedule name"`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/oncall-chip.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): the on-call chip's text, tooltip and warning colour`.

### Task 4: The chip controller and its cadence

**Files:**
- Modify: `src/oncall/chip.ts`
- Test: `test/unit/oncall-chip-controller.test.ts`

**Interfaces:**
- Consumes: Task 2 `OncallNowCache`; Task 3 `formatOncallChip`; `StatusBarItemHandle`, `DisposableLike` (`src/vscode-shim.ts`).
- Produces:
  - `ONCALL_POLL_MS = 300_000`, `ONCALL_FOCUS_MAX_AGE_MS = 60_000`
  - `interface OncallChipController { connected(): void; disconnected(): void; focused(): void; connectorConfigChanged(): void; settingChanged(): void; readNow(): Promise<OncallRead>; dispose(): void }`
  - `createOncallChipController(deps: { item: StatusBarItemHandle; cache: OncallNowCache; enabled(): boolean; isConnected(): boolean; now(): number; every(ms: number, fn: () => void): DisposableLike }): OncallChipController`

- [ ] **Step 1: Write the failing tests** (fake `every`, fake cache recording `get` options):
  - `connected()` with the setting on → `get({ maxAgeMs: 0 })` once and a 300,000 ms timer; each timer tick → `get({ maxAgeMs: 0 })`; `focused()` → `get({ maxAgeMs: 60_000 })`; `connectorConfigChanged()` → `get({ maxAgeMs: 0 })`; `readNow()` → `get({ maxAgeMs: 0, ignoreBackoff: true })`, renders, and returns the read.
  - Nothing reads while disconnected (`isConnected()` false): ticks, focus and config changes make no `get`.
  - `disconnected()` stops the timer, calls `cache.clear()`, hides the item. `connected()` also calls `cache.clear()` first (spec: cache, backoff and last good read cleared on reconnect too), then reads.
  - `settingChanged()` to on while `isConnected()` is false → no `get`, no timer; a later `connected()` starts it.
  - Idempotent timer: `connected()` twice, or `connected()` then `settingChanged()` (on), leaves exactly one live timer (the earlier one disposed).
  - An `unsupported` read hides the chip and stops the timer; `connected()` after a reconnect starts it again.
  - A `no_data` read keeps the timer running.
  - Every tick re-renders, failed or not: a `failed` tick with a last good read 61 min old hides the item.
  - Every update writes `backgroundColor` explicitly: after a `none_on_call` read then an `ok` read, the item's `backgroundColor` is `undefined`.
  - `settingChanged()` with the setting off stops the timer and hides; on → reads and starts it.
  - Review Focus 2: the setting turned off while a `get` is pending → when it resolves, the item stays hidden (`show` not called).
  - `dispose()` stops the timer and disposes the item.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** The timer is started only when `enabled() && isConnected()`, and any existing one is disposed first. `render()` reads `cache.lastGood()` and the latest read, re-checks `enabled()` and `isConnected()` after every await, and applies `formatOncallChip` (hide on `undefined`).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): poll the chip every 5 minutes, on focus and on connector changes`.

### Task 5: The *Who is on call* tab

**Files:**
- Create: `src/oncall/render-now.ts`
- Test: `test/unit/oncall-render-now.test.ts`

**Interfaces:**
- Consumes: Task 1 `proseLine`, `formatTabTime`; `inlineCode`, `oneLine`; `formatRelativeTime`; Task 3 `sourceLabel`, `shiftParts`, `sourceAgeLine` (form `"tab"`).
- Produces: `renderOncallNow(r: OncallNowResult, now: number): string`.

- [ ] **Step 1: Write the failing tests.**
  - Header: `"As of <formatTabTime(asOfMs)>."`; per source `"PagerDuty schedules fetched 12m ago"`, stale → `"… — older than an hour, may be out of date"`, null → `"PagerDuty schedules never fetched"`; always `"From the local index, as of the last sync — not PagerDuty or Jira Service Management live."`.
  - Status: `ok`+`youAreOnCall` → `"You are on call."`; `ok`+not → `"You are not on call."`, also when a listed shift has `isMe: true` (the sentence reads `youAreOnCall` only, never the list); `none_on_call` → `"Nobody is on call now, by the indexed schedules."`; `no_data` → `"No on-call schedule is indexed."` plus its gap escaped — printed there **once**, and not repeated under `## Gaps` (a `no_data` result renders no `## Gaps` section; test the gap text occurs once); `"weird"` → `"Status: weird."`; `no_match` lists `known` in inline code.
  - `## On call now` grouped under `### <schedule or policy>` in first-appearance order (always grouped; `"no schedule name"` when both null); each line `- <who> · level N · until <time> · <services>` — `who` is `"you"` for `isMe` else `proseLine(userName, 200)`, `level` omitted when null, `until`/`from` via `formatTabTime` omitted when null, services `proseLine`-joined with `", "` or `"no service mapped"`. `## Next` the same with `from <time>`. `## Gaps` each escaped.
  - No `userEmail` sentinel anywhere in the output.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): render who is on call, never inferring "you" from the list`.

### Task 6: The handoff window picker (pure)

**Files:**
- Create: `src/oncall/handoff-window.ts`
- Test: `test/unit/oncall-handoff-window.test.ts`

**Interfaces:**
- Produces:
  - `type HandoffChoice = { kind: "params"; params: OncallHandoffParams } | { kind: "custom" } | { kind: "service" }`
  - `handoffWindowItems(opts: { includeService: boolean }): ReadonlyArray<QuickPickItemLike & { choice: HandoffChoice }>` — labels exactly `Your shift, else the last 12 hours` → `{}`, `Last 24 hours` → `{ since: "-24h" }`, `Last 3 days` → `{ since: "-3d" }`, `Last 7 days` → `{ since: "-7d" }`, `Custom…`, and `For one service…` only when `includeService`.
  - `FROM_PROMPT = "From — e.g. -36h, yesterday-09:00, 2026-12-14T08:00 (Gateway time zone)"`, `UNTIL_PROMPT = "Until — leave empty for now"`, `SERVICE_PROMPT = "Service id, as configured in the Nimbus Gateway"`.
  - `validateHandoffTime(v: string, opts: { allowEmpty: boolean }): string | undefined` — on the trimmed value: empty and not allowed → `"Enter a time, such as -36h or yesterday-09:00."`; over 64 → `"At most 64 characters."`; any `\r`, `\n`, `\u0085`, `\u2028`, `\u2029` in the raw value → `"One line only."`.
  - `validateHandoffService(v: string): string | undefined` — empty → `"Enter a service id."`; over 128 → `"At most 128 characters."`; line break → `"One line only."`.
  - `reopenTarget(gatewayMessage: string): "since" | "until"` — `"until"` iff it starts with `oncall.handoff: until:`.

- [ ] **Step 1: Write the failing tests** for each item's params (exact objects), `includeService: false` omitting the service item, each validation message (empty, 65 chars, `"a\nb"`; `allowEmpty: true` accepts `""`), service at 128 / 129 chars, and `reopenTarget` for `"oncall.handoff: until: bad"` vs `"oncall.handoff: since: bad"` and `"oncall.handoff: window over 31 days"`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): the handoff window choices and their input checks`.

### Task 7: The handoff's incident-record section

**Files:**
- Create: `src/oncall/render-handoff.ts` (this task: `renderHandoffRecords`; Task 8 adds the rest)
- Test: `test/unit/oncall-render-handoff-records.test.ts`

**Interfaces:**
- Consumes: Task 1 `proseLine`, `formatTabTime`; `inlineCode`, `oneLine`, `formatRelativeTime`.
- Produces: `renderHandoffRecords(r: OncallHandoffResult, now: number): string` (heading `## Incident records`, or `""`); `handoffGapLines(gaps: readonly HandoffGap[]): string[]` (`- <proseLine(detail, 500)> (<inlineCode(oneLine(code))>)`); `cappedNote(c: HandoffCounted<unknown>): string` (`"Showing 50 of 73."` when `total > items.length`, else `""`).

- [ ] **Step 1: Write the failing tests** — the spec's records table:
  - `records` present, `ok`: subsections `Opened`, `Resolved`, `Still open`, `Smouldering`; each line has the title (`proseLine` 200), severity, `service ?? triggerService`, opened/closed times, record id in inline code, **no link**; smouldering `open_over_4h` → `"open more than 4 hours"`, `retriggered` → `"triggered again"`, `"cooling"` → `cooling` escaped; then freshness lines `"<service> · connected · synced 3m ago"` / `"not connected"` / `"never synced"`, and gaps.
  - `no_records` → `"No incident record was opened, resolved or still open in this window."` plus freshness and gaps.
  - another status `"partial"` → `"Incident records: partial."` plus only the non-empty lists.
  - absent with `status: "ok"` → `"Incident records are not part of this handoff. A Gateway older than 12.1 does not send them to the editor; update the Nimbus Gateway to see them."`.
  - absent with `status: "no_match"` → `""`.
  - A capped list ends with `cappedNote`. A gap `detail` of `"[x](command:nimbus.evil)"` comes out escaped.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): the handoff's incident records, absent and empty told apart`.

### Task 8: The rest of the handoff tab

**Files:**
- Modify: `src/oncall/render-handoff.ts`
- Test: `test/unit/oncall-render-handoff.test.ts`

**Interfaces:**
- Consumes: Task 1 `mdLink`, `proseLine`, `formatTabTime`, `formatWallTime`; Task 3 `shiftParts`, `sourceAgeLine`; Task 7 `renderHandoffRecords`, `handoffGapLines`, `cappedNote`.
- Produces: `renderHandoff(r: OncallHandoffResult, sent: OncallHandoffParams, now: number, safeUrl: (u: string) => string | undefined): string`; `HANDOFF_TITLE = "On-call handoff.md"`.

- [ ] **Step 1: Write the failing tests** — the spec's sections 1–9 in order:
  - Header `"From <formatTabTime(fromMs)> to <formatTabTime(toMs)>"`; basis `own_shift`/`default`/unknown → `window.reason` escaped; `explicit` with no `until` in `sent` → `"You chose this window; it ends now."`, with both → `"You chose this window."` — and the output never contains `--since`; `"Service: <inline service>"` when `r.service` is set; freshness `"pagerduty synced 12m ago"` / `"never synced"` and `"From the local index, as of each source's last sync."`; `historyStartsMs` → `"State changes are known from <date>; earlier ones are not."`.
  - `no_match`: `"No configured service matches <inline service>."`, `"Configured services:"` with each `known` in inline code, the shift section only — no events, deployments, open, watch, records or empty-section sentences.
  - Shift: `mine` non-empty → `"You were on call in this window."`; an `isMe` in `onCallNow` → `"You are on call now."`; `ok` with neither → neither sentence and **no** `"not on call"`; `none_on_call` → `"Nobody is on call now, by the indexed schedules."`; reduced lines `- <who> · <schedule or policy> · level N · from <time> · until <time>` with no services; stale `shift.sources` add `sourceAgeLine(src, now, "tab")`.
  - Events: `"<time> · <sourceLabel> · opened: <title>"`, title linked only when `safeUrl` accepts; `state_changed` → `"acked → resolved"` (`unknown` for null); `removed` → `"removed from the source"`; an unknown kind as its escaped string; `atBasis: "observed"` adds `"(when the index saw it)"`; `key` never shown; empty with total 0 → `"No incident or alert changed state in this window."`.
  - Deployments line with `serviceId` and the first 7 of `sha` in inline code; still-open with `acknowledged`/`not acknowledged`/nothing.
  - Watch: flagged `reopened` / `changed state repeatedly` / unknown, `detail` via `proseLine(…, 500)`; deploys-with-incidents under `"Timing only — a deploy before an incident is not shown to have caused it."`, each item `still open`/`closed`; due items `"due 18:00"` (`formatWallTime`), an overdue one relative plus `"**overdue**"`.
  - Every capped list ends `"Showing 50 of 73."`; a null time reads `"unknown"`; section 8 is `renderHandoffRecords`; section 9 is `handoffGapLines` (not `gapsFooter`).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): render the shift handoff`.

### Task 9: The three on-call commands

**Files:**
- Create: `src/oncall/commands.ts`, `src/command-ui.ts`
- Test: `test/unit/oncall-commands.test.ts`

**Interfaces:**
- Consumes: Task 4 `OncallChipController.readNow`; Tasks 5–8; `UnsupportedLatch`, `isMethodNotFound`; `jsonRpcErrorCode`.
- Produces:
  - `ONCALL_HANDOFF_METHOD = "oncall.handoff"`, `ONCALL_HANDOFF_UNSUPPORTED = "This Gateway has no on-call handoff — update the Nimbus Gateway (10.65 or later), or it was started without a local index."`, `ONCALL_NOW_TITLE = "On call now.md"`, `HANDOFF_PROGRESS = "Reading the handoff from the index…"`.
  - `src/command-ui.ts` (new, pure; declared once, extended by Tasks 19 and 24): `interface CommandUi { pick<T extends QuickPickItemLike>(items: readonly T[], opts: { placeHolder: string }): Thenable<T | undefined>; input(opts: { prompt: string; value: string; validateInput(v: string): string | undefined }): Thenable<string | undefined>; withProgress<T>(title: string, body: () => Promise<T>): Promise<T>; open(title: string, content: string): Promise<void>; info(msg: string, ...items: string[]): Thenable<string | undefined>; warn(msg: string, ...items: string[]): Thenable<string | undefined>; error(msg: string, ...items: string[]): Thenable<string | undefined>; now(): number; safeUrl(u: string): string | undefined; log: Logger }`
  - `interface OncallCommandDeps extends CommandUi { readNow(): Promise<OncallRead>; client(): { oncallHandoff(p: OncallHandoffParams): Promise<OncallHandoffResult> } | undefined; latch: UnsupportedLatch; firstDeclaredService(): string | undefined }`
  - `createOncallCommands(deps: OncallCommandDeps): { showNow(): Promise<void>; showHandoff(): Promise<void>; showHandoffFor(): Promise<void> }` — none takes an argument.

- [ ] **Step 1: Write the failing tests.**
  - `showNow`: `ok` → opens `"On call now.md"` with `renderOncallNow`; `disconnected` → the not-connected message; `unsupported` → `ONCALL_NOW_UNSUPPORTED`, no Retry; `failed` with code `-32602` → logged and `oneLine(message)` shown, no Retry; other `failed` → message with `"Retry"`, which reads again.
  - `showHandoff` sends exactly `{}` under `HANDOFF_PROGRESS` and opens `"On-call handoff.md"`; no pick, no input.
  - `showHandoffFor`: each window item sends its params; `Custom…` asks `FROM_PROMPT` then `UNTIL_PROMPT`, sending `{ since: "-36h" }` for an empty *Until* and `{ since, until }` both trimmed otherwise; `For one service…` asks `SERVICE_PROMPT` prefilled with `firstDeclaredService()` (or `""`), then the window pick **without** the service item, sending e.g. `{ since: "-24h", service: "pay" }`.
  - `-32602` from a custom send whose message starts `"oncall.handoff: until:"` reopens *Until* prefilled with the earlier entry and with the Gateway message (`oneLine`) as the validation text of that prefilled value (`validateInput(prefilled)` returns it; any other value gets the normal check); any other `-32602` reopens *From* (prefilled) then *Until* (prefilled). Entered via `For one service…` then `Custom…`, the reopened send still carries `{ service }`. From a non-custom pick, `-32602` shows the message with no Retry.
  - Review Focus 4: Escape at *Until*, at *From*, at the reopened boxes, or at the pick → no `oncallHandoff` call and no `open`.
  - `-32601` → `ONCALL_HANDOFF_UNSUPPORTED`, latched under `oncall.handoff`; the next `showHandoff`/`showHandoffFor` shows it before any pick or call. Other errors → message with `"Retry"` re-sending the same params. Disconnected → not-connected, no call.
  - No log call contains a title or name sentinel from a result.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): Show Who Is On Call, and the handoff for your shift or a window`.

### Task 10: Wiring, manifest and the setting

**Files:**
- Modify: `src/vscode-shim.ts` (`WindowApi.onDidChangeWindowState?(listener: (e: { focused: boolean }) => void): DisposableLike` — optional, as `onDidGrantWorkspaceTrust?` is), `src/settings.ts` (`oncallShowStatusBarItem(): boolean` → `cfg().get<boolean>("oncall.showStatusBarItem", true)`), `src/extension.ts`, `package.json`, `docs/settings.md` (a `### \`nimbus.oncall.showStatusBarItem\`` section), `README.md` (settings-table row), `test/unit/egress-choke-point.test.ts`
- Create: `test/unit/manifest-oncall.test.ts`
- Test: those two, `test/unit/settings.test.ts`, `test/unit/extension.test.ts` (the fixture split below moves the egress badge onto its own handle: the assertions reading the badge through `f.statusItem` — `:4477`, `:4478`, `:5804` — move to a new `f.egressStatusItem` (the `(2, 99)` handle); grep every other `f.statusItem` reader for 99/98 content and repoint it the same way)

**Interfaces:**
- Consumes: Tasks 2, 4, 9.
- The `CommandUi` adapters (Task 9): `pick` → `deps.window.showQuickPick(items, opts)`; `input` → `deps.window.showInputBox({ prompt, value, validateInput })`; `info`/`warn`/`error` → `showInformationMessage`/`showWarningMessage`/`showErrorMessage(msg, {}, ...items)`; `withProgress` → `runWithProgress`; `open` → `openReadonlyJson`; `safeUrl` → `safeExternalUrl`; `now` → `Date.now`; `log` → the extension's logger. Task 25 reuses the same object.
- Produces (in `extension.ts`): one `OncallNowCache` on the shared `unsupportedLatch`; `createOncallChipController` over `deps.window.createStatusBarItem(2, 97)`, `every` = `setInterval`/`clearInterval` wrapped as `DisposableLike`; `firstDeclaredService()` = `branchActiveFile()`, then `forgeInRepos(branchGit?.repositories() ?? [], file)`, then `catalogCache.peek()` (never `get`) → `servicesForRepo(services, repoUrn(forge))` → first with `declared` → its `id`; `undefined` at the first missing step (no file, no forge, no catalog read), never calling `repoUrn` on `undefined`.

- [ ] **Step 1: Write the failing tests.**
  - Manifest: the three commands contributed with the titles in *Global Constraints*, category `Nimbus`, no `commandPalette` `when`, no `Focus` anywhere; the setting `nimbus.oncall.showStatusBarItem` is boolean, default `true`, with the exact description.
  - Settings: `oncallShowStatusBarItem()` defaults to `true`.
  - Fixture first: `makeFixture`'s `createStatusBarItem` (`test/unit/extension.test.ts:587`) records `(alignment, priority)` and returns a separate handle per priority, keeping `f.statusItem` as the `(2, 100)` one and exposing `f.egressStatusItem` (99) and `f.oncallStatusItem` (97); its `WindowApi` gains `onDidChangeWindowState` capturing the listener so a test can fire `{ focused: true }`. The connector-config and `onDidChangeConfiguration` hooks the fixture already has are reused.
  - Extension: on `connected` the chip reads once and the item is created at `(2, 97)`; a `-32601` latched for `oncall.now` on the previous connection does not stop the chip on the next one; on a non-connected state the cache is cleared (a pending latch for `oncall.now` is gone on the next connect); a focus event (`{ focused: true }`) re-reads only when the last read is over 60 s old; a connector-config event re-reads; changing `nimbus.oncall` config calls `settingChanged`; the three commands are registered.
  - Choke point: a new `describe("on call reaches no gated call")` — no file under `src/oncall/` imports `egress/gated-client`, contains any of `CALLS`, or matches `/\.agents[A-Z]/` (check it fails on a planted offender, then remove it).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Construct the cache and the controller **above** `resubscribe()` (`extension.ts:1241`), so `resubscribe` never reaches them in their temporal dead zone (or hold the controller in a `let` with a no-op default, as `contextView` is). Add `oncallCache.clear()` to `dropServiceCaches` (for the disconnected-then-reconnect path). In the `connection.onState` listener (`extension.ts:1319-1334`) call `chip.connected()` when connected — no ordering against `dropServiceCaches` is needed, since `connected()` itself clears the cache and its latch (Task 4) — and `chip.disconnected()` on every non-connected state (`dropServiceCaches` runs only on connect); `onDidChangeWindowState?.((e) => e.focused && chip.focused())`; the connector-config subscription in `resubscribe()` also calls `chip.connectorConfigChanged()`; `onDidChangeConfiguration` on `nimbus.oncall` → `settingChanged()`; register the three commands over the `CommandUi` adapters above; push every disposable to `ctx.subscriptions`. `package.json`: commands and the setting.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(oncall): the on-call chip in the status bar, and its three commands`.

### Task 11: PR 1 docs and gates

**Files:**
- Modify: `CLAUDE.md` (surface list: the chip, *Show Who Is On Call*, both handoff commands, the setting, ungated; layout: `src/oncall/`), `docs/architecture.md` (beside *Before you merge*: the chip's always-shown ruling and rejected alternatives, `maxAgeMs` over a TTL, the last good read for an hour, `formatWallTime`, the editor's own `explicit` sentence, records absent vs `no_records`, `mdLink` moved), `docs/ROADMAP.md` (Phase 7: remove the chip/who/handoff bullets; the *Who is on call; the handoff brief* row → shipped; *Left out*: an on-call change event as a Gateway ask; *who is on call* by service to *Later (Part 1)*), `docs/development.md` (*Real-editor checks still open*: the spec's F5 checks for the chip, focus re-read and both handoff commands), `README.md` (feature bullets)

- [ ] **Step 1: Update the docs** as listed, nothing beyond PR 1.
- [ ] **Step 2: Run all gates:** `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents` → all pass.
- [ ] **Step 3: Commit** `docs: Phase 7 PR 1 — who is on call, and the shift handoff`.

---

## PR 2 — `feat(incidents): the Incidents view and the on-call brief`

### Task 12: Multi-line stripping, safe titles, and the remediation text

**Files:**
- Modify: `src/markdown-text.ts` (`splitStrippedLines`, `stripLineControls`, `safeTitlePart`), `src/branch/prereview.ts` (`reviewBodyLines` calls `splitStrippedLines` instead of its own split and strip)
- Create: `src/incidents/remediate.ts`
- Test: `test/unit/markdown-text.test.ts`, `test/unit/incidents-remediate.test.ts`, `test/unit/branch-prereview.test.ts` (unchanged, passing)

**Interfaces:**
- Produces:
  - `splitStrippedLines(text: string): string[]` — the shared step, moved out of `reviewBodyLines`: split on `/\r\n|\r|\n|\u2028|\u2029/` (escapes in the source, never the raw characters); in each line every run of `[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]` (with `/u`) becomes one space.
  - `stripLineControls(text: string, max: number): string` — `splitStrippedLines`, **no** Markdown escaping; cut on a line boundary at `max` characters with a last line `… (cut)`; joined with `\n`.
  - `safeTitlePart(s: string): string` — `oneLine`, then `#`, `?`, `/`, `\` removed, clamped to 40, trimmed.
  - `RECORD_ID = /^inc_[0-9a-f]{16}$/`; `isRecordId(id: string): boolean`; `remediationMarkdown(id: string): string` — heading `## To act on it, at the terminal`, then the spec's prose verbatim with the two commands each in its own fenced `sh` block: `nimbus incident remediate <id>` and `nimbus incident remediate <id> --pick <n> --dry-run`; for a non-matching id, instead: ``This record's id is not in the expected form; run `nimbus incident list` and copy it from there.``

- [ ] **Step 1: Write the failing tests.**
  - `stripLineControls("a*b_[c]`d` {\"k\":1}", 100)` returns it unchanged; `"x\u202ey\u0000z"` → `"x y z"`; `"a\u2028b\rc"` → three lines; 70,000 chars of 100-char lines at 64,000 → ends with `"\n… (cut)"`, every line whole; `fenceFor` on the output of a text holding a run of 5 backticks is 6 backticks.
  - `safeTitlePart("pay#svc?/a\\b\nc")` has none of `#?/\` and no newline; 60 chars → 40; `"#?"` → `""`.
  - `remediationMarkdown("inc_0123456789abcdef")` contains ```` "```sh\nnimbus incident remediate inc_0123456789abcdef\n```" ```` and ```` "```sh\nnimbus incident remediate inc_0123456789abcdef --pick <n> --dry-run\n```" ````, `"you approve it at the terminal"` and `"The editor cannot run either."`; for `inc_XYZ`, `"inc_0123456789abcde f"`, `"inc_0123456789abcdef;"`, ``"inc_0123456789abcde`"`` and `"inc_0123456789abcdef\n"` it contains no `nimbus incident remediate` and does contain the not-expected-form sentence.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): line-safe third-party blocks, safe tab titles, and the remediation text`.

### Task 13: The incidents client seam and error mapping

**Files:**
- Create: `src/incidents/client.ts`, `src/incidents/errors.ts`
- Test: `test/unit/incidents-errors.test.ts`

**Interfaces:**
- Produces:
  - `interface IncidentsClientLike { incidentList(p?: IncidentListParams): Promise<IncidentListResult>; incidentGet(id: string): Promise<IncidentGetResult>; incidentTimeline(p: IncidentTimelineParams): Promise<IncidentTimelineResult>; incidentFindings(p?: IncidentFindingsParams): Promise<IncidentFindingsResult> }` — nothing else.
  - `INCIDENT_METHODS = ["incident.list", "incident.get", "incident.timeline", "incident.findings"] as const`; `type IncidentMethod = (typeof INCIDENT_METHODS)[number]`.
  - `INCIDENTS_UNSUPPORTED = "This Gateway has no incident records — update the Nimbus Gateway (12.1 or later)."`, `INCIDENTS_FORBIDDEN = "This Gateway does not serve incident records to the editor — update the Nimbus Gateway (12.1 or later)."`, `TIMELINE_NOT_FOUND = "No record is stored for this incident any more (the Gateway prunes old records). Refresh the Incidents view."`
  - `type IncidentFailure = { kind: "unsupported"; message: string } | { kind: "notFound"; message: string } | { kind: "invalid"; message: string } | { kind: "failed"; message: string }`
  - `classifyIncidentError(e: unknown, method: IncidentMethod, latch: UnsupportedLatch, log: Logger): IncidentFailure`
  - `latchedIncident(method: IncidentMethod, latch: UnsupportedLatch): string | undefined`

- [ ] **Step 1: Write the failing tests.** `-32601` → `unsupported` `INCIDENTS_UNSUPPORTED`, latched under that method only; `-32000` + `ERR_INCIDENT_FORBIDDEN_CLIENT` → `unsupported` `INCIDENTS_FORBIDDEN`, latched under **all four** methods; an unrecognised `-32000` → `failed`, nothing latched; `-32602` + `ERR_INCIDENT_NOT_FOUND` → `notFound` `TIMELINE_NOT_FOUND`; other `-32602` (incl. `ERR_INCIDENT_AMBIGUOUS`) → `invalid` with `oneLine(message)`; anything else → `failed` with the message. `latchedIncident` returns the latched text.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): the incidents client seam and its error mapping`.

### Task 14: Merging the two list reads into rows

**Files:**
- Create: `src/incidents/list.ts`
- Test: `test/unit/incidents-list.test.ts`

**Interfaces:**
- Consumes: Task 13 `IncidentFailure`; Task 1 `plainLine`; `formatRelativeTime`; `codeUnitCompare`; `SidebarItem`.
- Produces:
  - `type ReadOutcome = { ok: true; result: IncidentListResult } | { ok: false; failure: IncidentFailure }`
  - `type IncidentLoad = { kind: "rows"; open: IncidentSummary[]; recent: IncidentSummary[]; openCapped: boolean } | { kind: "no_data" } | { kind: "none" } | { kind: "unsupported"; message: string } | { kind: "failed"; message: string }`
  - `mergeIncidentReads(open: ReadOutcome, recent: ReadOutcome): IncidentLoad` — either failed → that failure (`unsupported` before `failed`); both `no_data` → `no_data`; merged empty → `none`; else rows: `open` = merged with `status === "open"`, `recent` = the rest; each newest `openedAtMs` first, nulls last, ties by `id` via `codeUnitCompare`; merged by `id` (open read wins); `openCapped` when the open read returned 200.
  - `incidentDescription(s: IncidentSummary, now: number): string` — `"<severity or no severity> · <service ?? triggerService> · <age or opened time unknown>"`, plus `" · closed"` when `status === "closed"`, `" · status unknown"` when not open and not closed.
  - `rowId(id: string): string` → `incident:<id>`; `incidentRows(load: IncidentLoad, now: number): SidebarItem[]`.
  - Status-row labels as `const`s, spec text verbatim: `NO_DATA_ROW = "No incident source is connected. Connect PagerDuty, Jira Service Management, Sentry, Monte Carlo or Bigeye, then let a sync run."`, `NONE_ROW = "No incident records yet. The Gateway assembles one when an incident from a connected source is indexed."`, `OPEN_CAPPED_ROW = "Showing the newest 200 open incidents — nimbus incident list shows the rest."`, failed → `` `Could not list incidents: ${plainLine(message, 200)}` `` with icon `error`.

- [ ] **Step 1: Write the failing tests.** Open read `none` + recent `ok` with two closed → rows with a `Recently closed (2)` group (collapsed, stable id `incident-group:recent`); `no_data` only when both say so (one `no_data` + one `none` → `none`); either read failing → the failed/unsupported load, never half a list; an open record in both reads appears once; an open record older than 50 closed ones is still a top-level row; 200 from the open read → the last row `OPEN_CAPPED_ROW`; an `unknown`-status record sits in the closed group, icon `question`, description containing `"status unknown"` and never `"closed"`; null `openedAtMs` → `"opened time unknown"` and sorts last; label `plainLine(title, 80)`; icons `flame`/`pass`/`question`; `id` `incident:<id>`; `contextValue` `nimbus.incident.pagerduty` only for `triggerService === "pagerduty"`, else `nimbus.incident`; the row's click command is `nimbus.showIncidentRecord` with `arguments: [{ id: "incident:<id>" }]` (an id only, which Task 15's map resolves; never the summary); the tooltip is plain text with title, status, source, record id, opened ISO, `assembled <rel>`, `checked <rel>`; each status row.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): merge the open and recent reads into rows, status decided once`.

### Task 15: The Incidents view, its row map and its refresh cadence

**Files:**
- Create: `src/incidents/incidents-view.ts`
- Test: `test/unit/incidents-view.test.ts`

**Interfaces:**
- Consumes: Tasks 13, 14; `createDataView`, `SidebarConnection` (`src/sidebar/tree-view.ts`).
- Produces:
  - `INCIDENTS_REFRESH_MS = 300_000`
  - `interface IncidentsView { view: SidebarView; ensureLoaded(opts?: { force?: true }): Promise<IncidentLoad>; lastLoad(): IncidentLoad | undefined; resolve(arg: unknown): IncidentSummary | undefined; refresh(): void; dispose(): void }`
  - `createIncidentsView(deps: { connection: SidebarConnection; client(): IncidentsClientLike | undefined; latch: UnsupportedLatch; now(): number; log: Logger }): IncidentsView` — `loadData` runs both list reads in parallel (`Promise.allSettled`-style, each through `classifyIncidentError`; a latched method short-circuits to its message), merges, stores the load and rebuilds a `Map<rowId, IncidentSummary>` — but only when its sequence number is newer than the last applied; `onConnectionChange` (passed to `createDataView`) bumps the sequence, empties the map and sets the last load to `undefined`, so nothing from the previous Gateway survives and an old in-flight load cannot land; `resolve(arg)` returns the summary only for an object whose own `id` is a key of the current map.
  - `createVisibilityRefresh(deps: { refresh(): void; every(ms: number, fn: () => void): DisposableLike }): { visibilityChanged(visible: boolean): void; dispose(): void }`

- [ ] **Step 1: Write the failing tests.**
  - The two reads are exactly `{ open: true, limit: 200 }` and `{ limit: 50 }`, issued together.
  - `resolve(row)` for a row from the last load → its summary; `resolve({ id: "inc_0123456789abcdef" })` (forged), `resolve("incident:x")`, `resolve(undefined)` and a row from an earlier load whose id is gone → `undefined`.
  - Review Focus 3: load A starts, load B starts and resolves, then A resolves → `lastLoad()` and `resolve` reflect B.
  - `ensureLoaded()` with no load yet loads once; with an `ok`/`none`/`no_data`/`unsupported` load, returns it without a call; with a `failed` load, or with `{ force: true }`, loads again.
  - A connection change clears `lastLoad()` and makes `resolve` of a previous row `undefined`; a load started before the change and resolving after it applies nothing.
  - Disconnected → `createDataView`'s placeholder, no read.
  - Cadence: `visibilityChanged(true)` starts a 300,000 ms timer calling `refresh`; `false` stops it; a second `true` does not start a second timer; `dispose()` stops it.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): the Incidents view, a host-held row map, and refresh while visible`.

### Task 16: The incident record tab

**Files:**
- Create: `src/incidents/render-record.ts`
- Test: `test/unit/incidents-render-record.test.ts`

**Interfaces:**
- Consumes: Task 1 `proseLine`, `formatTabTime`; Task 12 `stripLineControls`, `isRecordId`, `remediationMarkdown`; `fenceFor`, `inlineCode`, `oneLine`.
- Produces: `recordTitle(id: string): string` (`Incident <id>.md` for a record id, else `Incident record.md`); `renderRecord(d: IncidentRecordDetail, now: number): string`; `recordMissingMessage(r: Extract<IncidentGetResult, { record: null }>): string`.

- [ ] **Step 1: Write the failing tests.**
  - Header `# <proseLine(title, 200)>` with no link; `"open · sev1 · pay · pagerduty"` (`no severity` when null, `service ?? triggerService`); `"Opened … · assembled … · checked …"`; record id and trigger item id in inline code; `triggerStillIndexed: false` → the spec's *no longer in the index* sentence.
  - Versions: one → `"Version 1 of 1"` line; unsorted `[v1, v3, v2]` → `v3, v2, v1` (a copy sorted with `(a, b) => b.version - a.version`; `d.versions` not mutated), each `assembled <formatTabTime>` (relative + ISO) and the first 12 of `sha256` in inline code.
  - The remediation block from Task 12 appears for a record id, and the not-expected-form sentence otherwise.
  - Under `"As the Gateway assembled it:"` the Markdown is in a `markdown`-info fence longer than any backtick run inside; a `\u202e` and a `\u0000` are gone; 70,000 chars → cut with `"… (cut)"` on a line boundary; `"![x](https://evil.test/i.png)"` inside stays inside the fence, unescaped.
  - Cascade `{ markdown: "…" }` → under `"Where it sits among open incidents (live):"`, clamped at 8,000; `null`, `{ status: "unavailable" }`, `{ markdown: 3 }` → nothing.
  - `recordMissingMessage`: `no_item` → `"No incident record is stored for this id any more. Refresh the Incidents view."`; `not_assembled` with `triggerItemId: "pagerduty:Q1"` → `"The Gateway has not assembled a record for this incident yet. Trigger item: pagerduty:Q1."`; `"gone"` → `"gone"`.
  - `recordTitle("inc_0123456789abcdef")` → `"Incident inc_0123456789abcdef.md"`; `recordTitle("x#y")` → `"Incident record.md"`. `record.record` is never read (a getter that throws is not triggered).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): the incident record tab — our header, the Gateway's Markdown fenced`.

### Task 17: The timeline tab

**Files:**
- Create: `src/incidents/render-timeline.ts`
- Test: `test/unit/incidents-render-timeline.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 12 `isRecordId`, `remediationMarkdown`.
- Produces: `timelineTitle(id: string): string` (`Incident <id> — timeline.md` for a record id, else `Incident timeline.md`); `renderTimeline(t: IncidentTimelineResult, now: number): string`.

- [ ] **Step 1: Write the failing tests.** `"Version 3"`, and `"Version 2 of 3"` when `currentVersion` differs; `notes` come **before** the events under `"What this timeline may be missing:"`, each escaped; an event line `"<time> · <source> · <kind>: <proseLine(text, 500)>"`, `atBasis: "observed"` adds `"(when the index saw it)"`, `itemId` in inline code when not null, `"rule <inline rule>"` when not null, both absent when null; no events → `"The record has no timeline events."`; the remediation block for `recordId`; titles for a record id and for `"pagerduty:Q1"`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): the timeline tab, its caveats first`.

### Task 18: The findings tab

**Files:**
- Create: `src/incidents/render-findings.ts`
- Test: `test/unit/incidents-render-findings.test.ts`

**Interfaces:**
- Consumes: Task 1; Task 12 `stripLineControls`, `safeTitlePart`.
- Produces: `type FindingsScope = { kind: "all" } | { kind: "service"; service: string } | { kind: "unmapped" }`; `findingsTitle(scope: FindingsScope): string`; `renderFindings(r: IncidentFindingsResult, scope: FindingsScope, now: number): string`; `FINDINGS_LIMIT = 500`.

- [ ] **Step 1: Write the failing tests.**
  - Header always `"Open findings of the incident radar — what the Gateway noticed and recorded; it acts on none of them."`; `service` scope adds ``"For `pay` only. The radar is not tied to one incident; Show Incident Findings from the view's title bar lists every service."`` and filters case-insensitively (`"PAY"` matches `"pay"`); `unmapped` → `"This incident has no mapped service, so every finding is listed."` and lists every finding.
  - Groups `"Expectation radar"` (`radar`), `"Anomalies"` (`anomaly`), an unknown kind under its escaped string; within a group newest `lastSeenAtMs` first.
  - Each finding: `key` in inline code, service or `"no service"`, `"opened <formatTabTime> · last seen <formatTabTime>"` (relative + ISO), then `JSON.stringify(detail, null, 2)` through `stripLineControls(…, 4096)` in a `json` fence — `detail` as a string, `null` and a nested object each render; 10,000 chars → `"… (cut)"`. `clearedAtMs` never rendered.
  - The 500 note keys on the **raw** count: 500 findings of which 2 match `{ kind: "service", service: "pay" }` → the 2 listed **and** the note.
  - Exactly 500 → ``"Showing the 500 newest — `nimbus incident findings` lists the rest."``; none in scope → `"No open findings."`.
  - `findingsTitle`: `all`/`unmapped` → `"Incident findings.md"`; a service `"pay#1?/x\\y\nz"` → a title with none of `#?/\` and no newline; a service that strips to empty → `"Incident findings.md"`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): the findings tab, filtered to the row's service`.

### Task 19: The incident commands

**Files:**
- Create: `src/incidents/commands.ts`
- Test: `test/unit/incidents-commands.test.ts`

**Interfaces:**
- Consumes: Tasks 13–18.
- Produces: `interface IncidentCommandDeps extends CommandUi { view: Pick<IncidentsView, "ensureLoaded" | "lastLoad" | "resolve" | "refresh">; client(): IncidentsClientLike | undefined; latch: UnsupportedLatch }` (`CommandUi` from Task 9's `src/command-ui.ts`); `createIncidentCommands(deps): { showRecord(arg?: unknown): Promise<void>; showTimeline(arg?: unknown): Promise<void>; showFindings(arg?: unknown): Promise<void>; refresh(): void }` (the Quick Pick fallback is a private helper).

- [ ] **Step 1: Write the failing tests.**
  - A row argument resolves through `view.resolve`; an unknown or forged argument falls back to a Quick Pick over the last load (open first, labels and descriptions as the rows); no load yet → `ensureLoaded()` first; `client()` undefined → the not-connected message before any `ensureLoaded`; *Retry* on a failed load calls `ensureLoaded({ force: true })`.
  - Review Focus 5: the load is `none` → info `"No incident records yet. The Gateway assembles one when an incident from a connected source is indexed."` and no pick; `no_data` → the `NO_DATA_ROW` text; `unsupported`/`failed` → that message (failed with `"Retry"`).
  - `showRecord`: `incidentGet(summary.id)` under `"Reading the incident record…"`; a record → opens `recordTitle(id)` with `renderRecord`; `record: null` → `recordMissingMessage` as information, no tab.
  - `showTimeline`: `incidentTimeline({ id })` — the params object has exactly the key `id`; `ERR_INCIDENT_NOT_FOUND` → `TIMELINE_NOT_FOUND`, no Retry.
  - `showFindings`: from a row with `service: "pay"` → scope `service`; a row with `service: null` → `unmapped`; no argument (title bar, palette) → `all`, no pick; the call is exactly `{ limit: 500 }`.
  - A latched method is shown before any call; `-32601`/forbidden from any call shows its message and latches per Task 13; `invalid` → message, no Retry; `failed` → message with `"Retry"`, which repeats the call for the same record. Disconnected → not-connected.
  - `refresh()` calls `view.refresh()`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): Show Incident Record, Timeline and Findings, from a row or a pick`.

### Task 20: The `"incident"` brief context and the `oncall` catalog row

**Files:**
- Modify: `src/briefs/catalog.ts` (`BriefId` + `"oncall"`; `BriefContext` + `"incident"` with a doc comment; `gatedBrief("oncall", "On-call brief", "flame", "incident")` last in `BRIEF_CATALOG`), `src/context/offers.ts` (`case "incident": return undefined;` with the spec's reason as a comment), `package.json` (the `nimbus.brief.oncall` command entry only — title `On-call brief`, category `Nimbus` — so `manifest-briefs.test.ts` stays green; its menus come in Task 25)
- Test: `test/unit/briefs-catalog.test.ts` (the hard-coded id list at lines 6–19 gains `"oncall"`, and the test is renamed from *all ten*), `test/unit/context-offers.test.ts` (lines 22 and 102 compare against `BRIEF_CATALOG.filter((b) => b.context !== "incident")`), `test/unit/context-protocol.test.ts` (a new case: `validateInbound({ type: "run", command: "nimbus.brief.oncall", args: [{ ref: "a.ts", line: 0 }] })` is `rejected` — it takes no arguments, like `huddle`), `test/unit/agents.test.ts` (unchanged: it derives from `BRIEF_CATALOG`)

**Interfaces:**
- Produces: `BriefContext` member `"incident"`; `briefSpec("oncall")` → `{ id: "oncall", label: "On-call brief", iconId: "flame", command: "nimbus.brief.oncall", context: "incident", gated: true }`.

- [ ] **Step 1: Write the failing tests.** The catalog holds `oncall` with context `"incident"`; `needsEditor(briefSpec("oncall"))` is false; `builtInBriefRows()` includes an `On-call brief` row; `offersFor` never returns an offer with `briefId: "oncall"` across a snapshot with a path and line, one with a selection, one with a branch, and an empty one.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): an "incident" context and the On-call brief in the catalog`.

### Task 21: The `gateOncallBrief` seam and the choke-point assertions

**Files:**
- Modify: `src/egress/gated-client.ts` (`RawOncallClient`, `GatedOncallBrief`, `gateOncallBrief`, `ONCALL_TIMEOUT_MS`), `test/unit/egress-choke-point.test.ts`
- Test: `test/unit/egress-gated-client.test.ts`

**Interfaces:**
- Produces: `ONCALL_TIMEOUT_MS = 120_000`; `interface RawOncallClient { agentsOncall(p?: OncallParams, o?: { timeoutMs?: number }): Promise<OncallBrief> }`; `type GatedOncallBrief = (params: OncallParams, meta: EgressMeta, progressTitle: string) => Promise<OncallBrief>`; `gateOncallBrief(getClient: () => RawOncallClient | undefined, gate: EgressGate, withProgress?: ProgressRunner): GatedOncallBrief`.

- [ ] **Step 1: Write the failing tests.**
  - The gate is checked with kind `"brief"` and prompt `JSON.stringify(params, null, 2)`; the client gets exactly `params` and `{ timeoutMs: 120000 }`; `getClient` is called only after `check` resolves `send` (a fake returning client A before and B after sees B called); `undefined` after *Send* → `GatewayNotConnected`; `cancel` → `EgressCancelled`, nothing called.
  - Choke point: `".agentsOncall("` joins `GATED_BRIEF_CALLS`; new tests — `incidentProposals` and `incident.proposals` appear in no file under `src/` (message: *owner ruling 2026-12-15: incident.proposals stores proposal rows; the editor never calls it* — build the needles with `join` so this test file does not trip other greps); no file under `src/incidents/` imports `egress/gated-client`, contains a `CALLS` shape or matches `/\.agents[A-Z]/`; no file under `src/incidents/` contains `createTerminal` or `sendText`. Show each fails on a planted offender, then remove it.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**, as `gatePremortem` does (lazy client after the gate). **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(egress): gate the on-call brief under "brief", with a lazy client`.

### Task 22: The on-call brief renderer

**Files:**
- Create: `src/briefs/render-oncall.ts`
- Test: `test/unit/briefs-render-oncall.test.ts`

**Interfaces:**
- Consumes: Task 1 `mdLink`, `proseLine`, `formatTabTime`; Task 3 `shiftParts`, `sourceAgeLine` (form `"tab"`); `gapsFooter` (`src/briefs/render.ts`); `inlineCode`, `oneLine`.
- Produces: `ONCALL_BRIEF_TITLE = "On-call brief.md"`; `renderOncall(b: OncallBrief, now: number, safeUrl: (u: string) => string | undefined): string`.

- [ ] **Step 1: Write the failing tests** — every arm, in the spec's order:
  - Freshness first: `lastSyncMs` set → `"PagerDuty last synced 12m ago"`; `no_sync_record` → `"PagerDuty has never been scheduled to sync"`; `never_synced` → `"PagerDuty has not finished a sync yet"`; always `"The incident's status is as PagerDuty last reported it to the index."`.
  - Incident: title linked when safe; `status · severity · urgency` each omitted when null; `assigned to 2 people` / `unassigned`; PagerDuty service id in inline code. Selection `explicit` → `"You chose this incident."`, `auto_assigned` → `"The newest active incident assigned to you."`, `auto_service` → `"The newest active incident on this service, whoever it is assigned to."`, unknown → its escaped string. `otherActiveIncidents` under `"Also active:"` with the item id in inline code and `"pick it from On-call Brief to brief it instead."`.
  - `onCallNow: null` → `"The incident carries no PagerDuty service id, so who is on call for it is unknown."`; `ok` → `"Someone is on call for this service."`, or `"You are on call for this service."` with an `isMe` shift, never `"not on call"`; stale sources and `onCallNow.gaps` (each once — a `no_data` status sentence does not repeat a gap printed beside it, as in Task 5); reduced shift lines with no services and no `from`, `until` only when `endMs` is set.
  - Binding: `pagerdutyServiceId` null → the *no PagerDuty service id … empty by construction* sentence; `nimbusServiceId` null → ``"No configured Nimbus service claims PagerDuty service `P1`, so the deploy, change and CI lanes below are empty by construction."``; both set → nothing.
  - Deployment with `"Timing only — not shown to have caused the incident."`; null → `"No deployment of this service started before the incident opened."` (nothing when unbound). Change `"+12 −3, 4 files"` (each part omitted when null) and `"a diffstat, not the diff."`; CI run. Messages `"2 of 7 shown"`, none → `"No chat about this service in the last 24 hours."`. Prior incidents with `resolved <time>`/`closed`/`still open` and `N of M`. `truncatedCount: 3` → `"3 more entries were cut for length."`. Gaps via `gapsFooter`.
  - Sentinel: an `assigneeEmails`/`resolvedByEmail` value `"leak@example.test"` appears nowhere in the output. Fixtures are typed `OncallBrief` (which has no synthesis text field; nothing else is read).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): render the on-call brief, freshness first, no e-mail addresses`.

### Task 23: The brief's incident pick and manifest

**Files:**
- Create: `src/briefs/oncall-input.ts`
- Test: `test/unit/briefs-oncall-input.test.ts`

**Interfaces:**
- Consumes: Task 13 `classifyIncidentError`, `latchedIncident`; Task 14 `incidentDescription`; Task 1 `plainLine`.
- Produces:
  - `type OncallChoice = { kind: "me" } | { kind: "incident"; incidentId: string; title: string } | { kind: "service" }`
  - `type OncallTarget = { kind: "me" } | { kind: "incident"; incidentId: string; title: string } | { kind: "service"; service: string }`
  - `oncallPickItems(list: { ok: true; records: readonly IncidentSummary[] } | { ok: false; reason: string }, now: number): ReadonlyArray<QuickPickItemLike & { choice?: OncallChoice }>` — `$(account) Incidents assigned to me` (detail: the spec's *The Gateway works out who you are…* sentence) → `me`; a separator `Open PagerDuty incidents` (or `Open incidents could not be listed — <reason>` with no items, or `No open PagerDuty incidents in the index`); one item per record whose `triggerService === "pagerduty"` (label `plainLine(title, 80)`, description `incidentDescription`) → `{ kind: "incident", incidentId: triggerItemId, title }`; `$(server) A service…` → `service`. Separators use `kind: -1`.
  - `validateOncallService(v: string): string | undefined` — trimmed 1–64, one line (`"Enter a service id."`, `"At most 64 characters."`, `"One line only."`).
  - `oncallParams(t: OncallTarget): OncallParams` — `{}` / `{ incidentId }` / `{ service }`.
  - `oncallMeta(t: OncallTarget): EgressMeta` — `action: "On-call brief"`, `files: []`, `inputs`: `["incident: <plainLine(title, 80)> (<incidentId>)"]` / `["service: <service>"]` / `["the incidents assigned to you"]`; `omissions`: for `me` only, `["The Gateway looks up who you are itself; it may run git config user.email on its own machine to do so."]`, else `[]`.
  - `targetForSummary(s: IncidentSummary): OncallTarget | undefined` — an incident target only when `triggerService === "pagerduty"`.

- [ ] **Step 1: Write the failing tests.** The three shapes' params are exactly `{}`, `{ incidentId: "pagerduty:Q1" }` (never the `inc_` id) and `{ service: "pay" }`; no params object ever has both keys; a Jira or Sentry record in the list is never offered and `targetForSummary` refuses it; a failed list keeps *assigned to me* and *A service…*; 64 vs 65 chars; the meta's inputs and the `me`-only omission.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): the on-call brief's incident pick — PagerDuty trigger items only`.

### Task 24: The on-call brief command and its errors

**Files:**
- Create: `src/briefs/oncall-command.ts`
- Test: `test/unit/briefs-oncall-command.test.ts`

**Interfaces:**
- Consumes: Task 21 `GatedOncallBrief`; Tasks 22, 23; Task 15 `IncidentsView.resolve`; `AgentTimeoutError`, `jsonRpcErrorCode` (`@nimbus-dev/client`); `isEgressCancelled`, `GatewayNotConnected`.
- Produces: `ONCALL_LATCH_METHOD = "agents.oncall"`, `ONCALL_AGENT_UNSUPPORTED = "This Gateway has no on-call agent — update the Nimbus Gateway (7.22 or later)."`, `ONCALL_PROGRESS = "Nimbus: building the on-call brief…"`, `CHOOSE = "Choose an Incident…"`; `interface OncallBriefDeps extends CommandUi { gated: GatedOncallBrief; connected(): boolean; listOpen(): Promise<{ ok: true; records: readonly IncidentSummary[] } | { ok: false; reason: string }>; resolveRow(arg: unknown): IncidentSummary | undefined; firstDeclaredService(): string | undefined; latch: UnsupportedLatch }` (`CommandUi` from Task 9); `runOncallBrief(deps: OncallBriefDeps, arg?: unknown): Promise<void>`. `listOpen` is built in Task 25.

- [ ] **Step 1: Write the failing tests.**
  - A latched `agents.oncall` → `ONCALL_AGENT_UNSUPPORTED` before `listOpen`, `pick` or `gated`.
  - `connected: () => false` → `"Nimbus: not connected to the Gateway."`; `listOpen`, `pick` and `gated` never called.
  - A row argument on a PagerDuty record → `gated({ incidentId: triggerItemId }, …)` with no pick; a non-PagerDuty or unknown row → the pick. *A service…* → input prefilled with `firstDeclaredService()` ?? `""`, validated by `validateOncallService`; Escape → nothing sent.
  - The tab opens as `"On-call brief.md"` with `renderOncall`; only `gated(...)` sits inside the error handler (a rejecting `open` causes no second `gated` and no Retry).
  - Error table, every row: `EgressCancelled` silent; `GatewayNotConnected` → `"Nimbus: not connected to the Gateway."`; `-32000` `ERR_ONCALL_NO_ACTIVE_INCIDENT` after `{}` → **info** `"No active incident is assigned to you in the Nimbus index. The index counts an incident active until it has synced it resolved."` with `CHOOSE`; after `{ service: "pay" }` → info `"No active incident on pay in the Nimbus index."` with `CHOOSE`; `ERR_ONCALL_IDENTITY_UNRESOLVED` → **warning** with the spec's `[user] mePersonId` sentence and `CHOOSE`; `ERR_ONCALL_INCIDENT_NOT_FOUND` → info `"That incident is no longer in the Nimbus index."` with `CHOOSE`; for these three a Gateway message holding the sentinel `--incident` never reaches any shown text (it is logged); `-32602` → `oneLine(message)`, no Retry; `-32601` → `ONCALL_AGENT_UNSUPPORTED`, latched; `AgentTimeoutError` → `"The on-call brief did not answer within 2 minutes."` with `"Retry"`; other → `"Nimbus On-call brief failed: <message>"` with `"Retry"`.
  - `CHOOSE` reopens the pick and the new choice goes through `gated` again; `Retry` re-sends the same params through `gated`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): On-call brief — refusals told apart, CLI flags never shown`.

### Task 25: Wiring and the manifest for PR 2

**Files:**
- Modify: `src/vscode-shim.ts` (`TreeViewLike<T>` gains `readonly visible: boolean` and `onDidChangeVisibility(listener: (e: { visible: boolean }) => void): DisposableLike`), `test/unit/vscode-stub.ts`, the fake `createTreeView`s in `test/unit/extension.test.ts` (`:615` and the `:9666` override) and the one in `test/unit/hitl-surfaces.test.ts:30` (`fakeWindow()`) (add both members to each), `src/extension.ts`, `package.json`
- Create: `test/unit/manifest-incidents.test.ts`
- Test: that file, `test/unit/manifest-briefs.test.ts`, `test/unit/extension.test.ts` (its `createTreeView` assertion at line 1071 becomes `["nimbus.connectorsView", "nimbus.incidentsView"]`)

**Interfaces:**
- Consumes: Tasks 15, 19, 21, 23, 24.
- Produces (in `extension.ts`): one `IncidentsView` over the raw client (ungated) and the shared latch; `deps.window.createTreeView("nimbus.incidentsView", …)` with `onDidChangeVisibility` → `createVisibilityRefresh(...).visibilityChanged(e.visible)` (and the initial `visible`); `gateOncallBrief(() => (connection.current().kind === "connected" ? nimbus() : undefined), egressGate, runWithProgress)` (`runWithProgress` at `extension.ts:428`, as `gatePremortem` uses); the brief's deps: the Task 10 `CommandUi` object, `connected` = `connection.current().kind === "connected"`, `resolveRow` = `incidents.resolve`, `firstDeclaredService` from Task 10, `latch` = `unsupportedLatch`, and `listOpen` = a closure that returns `{ ok: false, reason: latchedIncident("incident.list", latch) }` when latched, `{ ok: false, reason: "Nimbus: not connected to the Gateway." }` with no client, else calls `incidentList({ open: true, source: "pagerduty", limit: 50 })` → `{ ok: true, records }`, mapping a throw through `classifyIncidentError(e, "incident.list", latch, log)` to `{ ok: false, reason: failure.message }`; commands registered: the four incident commands and `nimbus.brief.oncall` → `runOncallBrief(deps, arg)`.

- [ ] **Step 1: Write the failing tests.**
  - Manifest: view `nimbus.incidentsView` named `Incidents` directly after `nimbus.branchView` in `contributes.views.nimbus`; a `viewsWelcome` on `!nimbus.connected` whose first three lines equal the other tree views' shared lines (`The Nimbus Gateway is not connected.`, `[Start Gateway](command:nimbus.startGateway)`, `[Troubleshoot](command:nimbus.troubleshootConnection)`) and whose fourth is `Once connected, the incident records the Gateway has assembled appear here.`; the five commands with their titles, category `Nimbus`, icons `$(refresh)`/`$(radio-tower)`, no `commandPalette` `when`, no `Focus`; `view/title` on `view == nimbus.incidentsView` for refresh (`navigation@1`) and findings (`navigation@2`), both in the title bar; `view/item/context` on `view == nimbus.incidentsView && viewItem =~ /^nimbus\.incident/` for record, timeline and findings; `nimbus.brief.oncall` on `view == nimbus.incidentsView && viewItem == nimbus.incident.pagerduty` only.
  - Extension: on connect the view loads; a visibility event `true` starts the 5-minute refresh and `false` stops it; a reconnect clears the incident latches; the five commands are registered; `nimbus.brief.oncall` with a row from the view sends `{ incidentId }` through the gate; run bare, its pick lists the records of `incidentList({ open: true, source: "pagerduty", limit: 50 })` (exact params), and a rejecting list call shows the separator *Open incidents could not be listed — …* with *assigned to me* and *A service…* still offered.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(incidents): the Incidents view in the sidebar, and the On-call brief wired`.

### Task 26: PR 2 docs and gates

**Files:**
- Modify: `CLAUDE.md` (surface list: the Incidents view as the tenth view, its three tabs, remediation as text, the on-call brief; the gate paragraph's list of prompting briefs gains `agentsOncall`; `incident.proposals` named as never called and why — in CLAUDE.md only, never in `src/`; layout: `src/incidents/`, `src/briefs/render-oncall.ts`, `oncall-input.ts`, `oncall-command.ts`), `docs/architecture.md` (the record rendered as our header plus the Gateway's Markdown fenced and why not live Markdown; the two list reads and the status precedence; the host-held row map; refresh only while visible; the lazy brief client and `"brief"` kind; the trigger-item id, not the record id), `docs/ROADMAP.md` (remove Phase 7; *Incident records and timelines* row → shipped; *Left out* items to their homes: proposals without storing as a Gateway ask, a typed `IncidentRecordV1` as a client ask, debt/advisory/cascade groups/cleared findings/older versions to *Later (Part 1)*, the `/oncall` participant command and a streamed brief to *Later*), `docs/development.md` (PR 2's F5 checks), `README.md` (feature bullets)

- [ ] **Step 1: Update the docs** as listed.
- [ ] **Step 2: Run all gates:** `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents` → all pass.
- [ ] **Step 3: Commit** `docs: Phase 7 PR 2 — the Incidents view and the on-call brief`.

---

## After both PRs

The F5 pass in the spec's *F5 checks* against a live Gateway 12.7.4+ with PagerDuty connected. Then retire this plan and the spec once their decisions are in `docs/architecture.md`.

## Plan review findings not applied

- Plan review (2026-12-15): none. All 18 findings held up against the code and the spec and are applied above.
- Pre-flight scan F10 (do not hard-code the model in the commit trailer): rejected by the coordinator's ruling; the trailer stays `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` plus the `Claude-Session` line, as given.
