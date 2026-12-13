# Trust You Can See Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Five read-only trust surfaces:

- a live egress ledger;
- approval history;
- tool calls by session or file;
- the audit chain summary and verify;
- index health in the troubleshooter.

**Architecture:** Pure modules carry all the logic: `src/markdown-text.ts`, `src/audit/*.ts` and `src/connection/index-health.ts`. They are tested directly. The `vscode`-shaped flows sit over injected deps in `src/audit/commands.ts`, the pattern `src/sessions/commands.ts` uses. `src/extension.ts` wires them up.

The Egress view becomes stateful so that it can merge appended rows.

No call reaches a model, so the egress gate is untouched.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), Vitest, `@nimbus-dev/client` 0.24.1.

**Spec:** `docs/superpowers/specs/2026-12-13-trust-surfaces-design.md`. It is the authority for all user-facing copy. Copy it verbatim.

## Global Constraints

- **Imports.** No `vscode` import outside `src/extension.ts` and `real-*.ts`. Logic modules use the `*Like` interfaces from `src/vscode-shim.ts`.
- **Type rules.**
  - No `any`, no `console` and no non-null assertions.
  - Optional properties are absent keys, never `undefined`. An index read is `T | undefined`.
- **Commands and line endings.** Run `bun run test`, never `bun test`. Files use LF line endings, which Biome enforces.
- **Egress gate.** `src/audit/` and `src/connection/` must not touch `.agentInvoke` or `.askStream`; `test/unit/egress-choke-point.test.ts` must stay green.
- **`showInformationMessage` arguments.** Its options argument is required: pass `{}`, or `{ modal: true }` for a modal.
- **Not connected.** Every new command starts with `Nimbus: not connected to the Gateway.`, as an error message shown before any prompt.
- **Error copy.**
  - JSON-RPC code `-32601` reads `Nimbus: this Gateway can't <verb> — update Nimbus.`
  - Any other error reads `Nimbus: couldn't <verb>: <message>.` and logs at warn.
  - `noteTransportFailure(e)` is called only when `!isJsonRpcError(e)`.
  - The verbs are `show approval history`, `show tool calls` and `verify the audit chain`.
- **Caps.**
  - Approval history: page 100, total 1,000.
  - Tool calls by session: page 100, total 500.
  - Tool calls by file: 7 days, page 1,000, total 2,000.
  - Tool calls, all recent: one page of 100.
  - Params are clamped at 4,000 characters, and `resultEnvelope` at 2,000.
  - Egress view: 200 rows, 5,000 ms overlap, 500 ms debounce.
  - Troubleshooter reads: 3,000 ms each.
- **No new settings.** `check-settings-docs` must stay green.

## Review Focus

1. **The live Egress view must not lose or misorder rows** across a reconnect, a refresh racing an append, an empty first load, or a clock step. Task 4 tests the stale `loadSeq` discard, the `headId`-missing fallback, the empty-cache reload and the `id` sort.
2. **The file scope must never read as a clean negative.** That covers Windows backslash paths in params, a scan capped at 2,000, and calls with null or sentinel params. Task 2 tests a Windows path match and the counts; Task 3 tests the no-match message with both qualifiers.
3. **No Gateway string can escape its Markdown slot.** That covers a newline or `|` in `actionType`, backticks in params, and `?#/` in a tab title. Tasks 1 and 2 test each.
4. **The troubleshooter opens on a wedged Gateway** whose ping never answers, within the ping race. Task 5 tests a never-resolving ping with fake timers.
5. **Paging stops on a misbehaving cursor**: one that repeats, is null while `hasMore` is set, or comes with an empty page. Task 1 tests `shouldContinuePaging`; Task 3 tests that the loop ends.

---

### Task 1: Shared Markdown helpers and approval history rendering

**Files:**
- Create: `src/markdown-text.ts`, `src/audit/approvals.ts`
- Modify: `src/sessions/text.ts` (drop the private `fenceFor` and `escapeMarkdownTitle`; import from `markdown-text`)
- Test: `test/unit/markdown-text.test.ts`, `test/unit/audit-approvals.test.ts`; `test/unit/sessions-text.test.ts` must still pass

**Interfaces:**
- Produces (`src/markdown-text.ts`):
  - `fenceFor(text: string): string`. Moved verbatim: backticks, at least three, one more than the longest run.
  - `inlineCode(text: string): string`. A code span whose delimiter is one backtick longer than the longest run in `text`, padded with a space when `text` starts or ends with a backtick.
  - `escapeInline(text: string): string`.
    1. Collapse `\s+` to `" "`.
    2. Strip C0 and C1 controls (U+0000–U+001F, U+007F–U+009F).
    3. Trim.
    4. Backslash-escape `` \ ` * _ [ ] < > ! # | ``.
    5. Escape a leading `-`, `+`, `N.` or `N)` list marker by putting a backslash before its punctuation.
  - `clampText(text: string, max: number): { text: string; clamped: boolean }`.
- Produces (`src/audit/approvals.ts`):
  - `type ApprovalWindow = { label: string; sinceMs?: number }`.
  - `approvalWindows(now: number): ApprovalWindow[]`. The labels, in order, are `Last 24 hours`, `Last 7 days`, `Last 30 days` and `All time`; the last has no `sinceMs`.
  - `type DecisionFilter = { label: string; decision?: ConsentDecisionStatus }`.
  - `DECISION_FILTERS`. The labels are `All decisions`, `Approved`, `Rejected` and `Approved by a standing rule`.
  - `shouldContinuePaging(page: { hasMore: boolean; nextCursor: { id: number } | null; decisions: readonly unknown[] }, prevCursorId: number | undefined, held: number, cap: number): boolean`.
  - `renderApprovalHistory(input: { decisions: readonly ConsentDecision[]; filterLabel: string; readAt: number; moreOnGateway: boolean; timeZoneOffsetMin?: number }): string`.
  - `decisionLabel(d: string): string`.
  - `formatLocalTime(ms: number, offsetMin?: number): string`. Gives `YYYY-MM-DD HH:mm`; `offsetMin` exists so tests can pin the zone. The default is the runtime's local zone.
- Consumes: `ConsentDecision` and `ConsentDecisionStatus`, as types from `@nimbus-dev/client`.

- [ ] **Step 1: Write the failing tests**
  - `markdown-text.test.ts`:
    - `escapeInline("a\nb|c")` → `"a b\\|c"`.
    - `escapeInline("<img src=x>")` → `"\\<img src=x\\>"`.
    - `escapeInline("1) x")` → `"1\\) x"`.
    - `escapeInline("- x")` → `"\\- x"`.
    - `escapeInline("a\u0007b")` → `"ab"`.
    - `escapeInline("![x](y)")` → `"\\!\\[x\\](y)"`.
    - `inlineCode("a`b")` → ``"``a`b``"``.
    - `inlineCode("`x")` → ``"`` `x ``"``.
    - `fenceFor("```")` → ``"````"``.
    - `clampText("abcdef", 4)` → `{ text: "abcd", clamped: true }`.
  - `audit-approvals.test.ts`:
    - `approvalWindows(1_000_000_000_000)[1].sinceMs === 1_000_000_000_000 - 7*86_400_000`.
    - `shouldContinuePaging`:
      - false for `hasMore: false`;
      - false for a null cursor while `hasMore: true`;
      - false for an empty page;
      - false for `nextCursor.id >= prevCursorId`;
      - false when `held >= cap`;
      - true for a cursor that moves down.
    - `renderApprovalHistory` with offset 0:
      - contains `| 2001-09-09 01:46 | github\\|x | approved | human |` for a decision of action `github|x` at 1e12;
      - contains `Metadata only: approval history returns the decision, not the action's contents.`;
      - renders `answerSource: null` as `unknown`, and `standing_approved` as `approved by a standing rule`;
      - an `actionType` of `"a\nb"` stays on one table row;
      - `moreOnGateway: true` adds the `Showing the newest 1,000 decisions; the Gateway holds more. Narrow the window to see older ones.` line, and `false` omits it.
- [ ] **Step 2: Run them, and expect FAIL** (the modules don't exist). Run `bun run test test/unit/markdown-text.test.ts test/unit/audit-approvals.test.ts`.
- [ ] **Step 3: Implement both modules.** Then repoint `src/sessions/text.ts` to `fenceFor` and `escapeInline`. `renderTranscriptMarkdown` keeps its own title fallback (`Session <short>`), applied when the escaped title is empty.
- [ ] **Step 4: Run the suites, and expect PASS.** Run `bun run test test/unit/markdown-text.test.ts test/unit/audit-approvals.test.ts test/unit/sessions-text.test.ts`. If a sessions-text expectation changes only because the title escape now covers `|` or `N)`, update it and say so in the report.
- [ ] **Step 5: Commit** with `feat(audit): shared Markdown helpers and approval history rendering`.


**Review corrections (binding — supersede the text above where they conflict):**
- Test typing: `approvalWindows(…)[1]?.sinceMs` (`noUncheckedIndexedAccess`).

### Task 2: Tool calls: file match and rendering

**Files:**
- Create: `src/audit/tool-calls.ts`
- Test: `test/unit/audit-tool-calls.test.ts`

**Interfaces:**
- Produces:
  - `isTruncatedSentinel(params: unknown): boolean`. True only for a plain object whose only key is `truncated`, with value `true`.
  - `mentionsFile(params: unknown, paths: { relative: string; absolute: string }, caseInsensitive: boolean): boolean`.
    - It walks string leaves recursively: arrays, and plain-object values. Depth is capped at 32.
    - Each leaf is normalised by replacing `\` with `/`, and the paths are normalised the same way.
    - It matches when a leaf contains either path, lowercased when `caseInsensitive` is set.
  - `type ToolCallScope = { kind: "session"; sessionId: string } | { kind: "file"; relative: string; basename: string } | { kind: "recent" }`.
  - `toolCallsTitle(scope: ToolCallScope): string`.
    - The result is `Tool calls — <scope>.md`, with scope `session <shortId>`, `<basename>` or `recent`.
    - In the scope, `?`, `#`, `/`, `\`, `%` and controls become `_`.
  - `renderToolCalls(input: { calls: readonly ToolCallLogEntry[]; scope: ToolCallScope; readAt: number; capHit: boolean; unmatchable: number; timeZoneOffsetMin?: number }): string`.
    - It uses `escapeInline`, `fenceFor`, `inlineCode`, `clampText` and `formatLocalTime` from Task 1.
    - The section format, the scope sentences and the notes are in spec §3, verbatim.
  - `noMatchMessage(scope: ToolCallScope, unmatchable: number, capHit: boolean): string`.
    - Session: `Nimbus: no tool calls recorded for this session.`
    - Recent: `Nimbus: no tool calls recorded.`
    - File: `Nimbus: no calls in the last 7 days mention this file`, followed by ` (` + the qualifiers joined with `; ` + `)` when there are any, then `.`. The qualifiers are `<n> had no recorded parameters` and `the scan stopped at 2,000 calls`.
- Consumes: `ToolCallLogEntry` (a type from the client), `shortId` from `src/sidebar/sessions.ts`, and the Task 1 helpers.

- [ ] **Step 1: Write the failing tests.**
  - `isTruncatedSentinel`:
    - `{ truncated: true }` → true;
    - `{ truncated: true, path: "x" }` → false;
    - `null` → false;
    - `[]` → false.
  - `mentionsFile`:
    - matches `{ args: ["C:\\repo\\src\\a.ts"] }` against absolute `C:\\repo\\src\\a.ts`;
    - matches `{ p: { q: "see src/a.ts" } }` against relative `src/a.ts`;
    - `"SRC/A.TS"` matches with `caseInsensitive: true` and not with `false`;
    - a basename-only `"a.ts"` does not match.
  - `toolCallsTitle({kind:"file", relative:"x", basename:"a?b#c.ts"})` → `Tool calls — a_b_c.ts.md`.
  - `renderToolCalls`:
    - one section per call, newest first, from input given oldest first;
    - a `toolId` of `"x\n# y"` stays inside its `###` heading line;
    - params containing ```` ``` ```` get a longer fence;
    - the sentinel reads `the Gateway kept no parameters for this call (too large)`, and `null` reads `no parameters recorded`;
    - a 5,000-character envelope is clamped with the clamped note;
    - the file scope line contains `a text match, not a Gateway filter`.
  - `noMatchMessage({kind:"file",...}, 3, true)` → `Nimbus: no calls in the last 7 days mention this file (3 had no recorded parameters; the scan stopped at 2,000 calls).`
- [ ] **Step 2: Run it, and expect FAIL.**
- [ ] **Step 3: Implement `src/audit/tool-calls.ts`.**
- [ ] **Step 4: Run it, and expect PASS.**
- [ ] **Step 5: Commit** with `feat(audit): tool-call file match and rendering`.


**Review corrections (binding — supersede the text above where they conflict):**
- `renderToolCalls` with `capHit: true` adds the cap note (session: `Showing the newest 500 calls; the Gateway holds more.`; file: `The scan stopped at 2,000 calls; older calls in the window were not checked.`) and also states `unmatchable` in the file header when > 0 (`<n> calls had no recorded parameters and could not be matched.`) — add tests for both.

### Task 3: Audit command flows

**Files:**
- Create: `src/audit/commands.ts`, `src/audit/errors.ts`, `src/sessions/pick.ts`
- Modify: `src/sessions/commands.ts`. Its `resolveTarget` Quick Pick body moves to `pickSession`, and the observable behaviour is unchanged.
- Test: `test/unit/audit-commands.test.ts`; `test/unit/sessions-commands.test.ts` must still pass

**Interfaces:**
- Produces:
  - `pickSession(window, sessions: readonly SessionSummary[], now: number): Promise<SessionSummary | undefined>`, in `src/sessions/pick.ts`. It does the labels, `cleanForPick`, `placeHolder: "Pick a session"` and `matchOnDescription`.
  - `describeAuditError(err: unknown, verb: AuditVerb): string`, where `type AuditVerb = "show approval history" | "show tool calls" | "verify the audit chain"`. It lives in `src/audit/errors.ts`.
  - `createAuditCommands(deps: AuditCommandDeps): Record<"nimbus.showApprovalHistory" | "nimbus.showToolCalls" | "nimbus.verifyAuditChain", (node?: unknown) => Promise<void>>`. The deps:
    - `window: WindowApi`;
    - `client(): AuditClientLike | undefined`;
    - `currentSessionId(): string | undefined`;
    - `activeFile(): { relative: string; absolute: string; basename: string } | undefined`, meaning a `file:` document in folder 0;
    - `listSessions(): Promise<SessionSummary[]>`;
    - `openMarkdown(title: string, content: string): Promise<void>`;
    - `noteTransportFailure(e: unknown): void`;
    - `log: { warn(m: string): void; debug(m: string): void }`;
    - `now(): number`;
    - `caseInsensitivePaths: boolean`.
  - `AuditClientLike` = `Pick<NimbusClient, "auditConsentHistory" | "auditToolCalls" | "auditVerify">`, declared structurally in `commands.ts`.
- Behaviour, with copy from the spec:
  - **Approval history.**
    - Window pick, then decision pick; Esc at either stops.
    - It pages under `withProgress({ location: 15, title: "Reading approval history…", cancellable: true })` using `shouldContinuePaging`, and a cancel stops before the next page and opens nothing.
    - With zero decisions it shows info `Nimbus: no approval decisions in that window.` and nothing else.
    - Otherwise it calls `openMarkdown("Approval history.md", render…)`.
  - **Tool calls.**
    - The scope comes from the row payload first: `sessionPayloadOf(node)` gives that session.
    - Otherwise there is a Quick Pick:
      - `The current chat session`, only when there is one;
      - `A session…`, which goes through `listSessions` and `pickSession`, with the info `Nimbus: no sessions yet.` when there are none;
      - `Calls mentioning this file`, only when `activeFile()`;
      - `All recent calls`.
    - An empty `sessionId` is refused, with no read and no message.
    - Reads and caps follow the Global Constraints. The cursor loop stops when `!hasMore`, when `nextCursor` is null, when a page is empty, or when the cursor repeats.
    - It reads under `withProgress({ …, title: "Reading tool calls…", cancellable: true })`.
    - The file scope filters with `mentionsFile` and counts `unmatchable`, meaning null or sentinel params.
    - With nothing kept it shows `noMatchMessage`; otherwise `openMarkdown(toolCallsTitle(scope), renderToolCalls(…))`.
  - **Verify.**
    - It calls `auditVerify({ full: true })` under `withProgress({ location: 15, title: "Verifying the audit chain…" })`.
    - When the chain is intact, it shows info `Audit chain intact — <verifiedRows> rows verified.`.
    - Otherwise, an error message: `Audit chain broke at row <firstBreakAtId ?? "?"><reason ? ": " + reason : "">.`.
  - **All three.** Not connected shows an error before any prompt. Errors go through `describeAuditError`, which logs at warn and calls `noteTransportFailure` only for a non-JsonRpc error.

- [ ] **Step 1: Write the failing tests.** Use a fake window that records calls, and a fake client.
  - Not connected: the exact error message, and no QuickPick call, for all three commands.
  - Approval history:
    - three pages ending `hasMore: false` → one `openMarkdown("Approval history.md", …)` call;
    - a cursor that repeats → the loop ends after the second page;
    - cancel during paging → no `openMarkdown`;
    - zero decisions → the info message.
  - Tool calls:
    - a row payload → `auditToolCalls` is called with `{ sessionId: "s1", limit: 100 }` and no QuickPick;
    - an empty `sessionId` row → no call;
    - the file scope with one matching, one null and one sentinel call → a document that holds only the match and says 2 had no recorded parameters;
    - the file scope with no match → `noMatchMessage`.
  - Verify:
    - `auditVerify` receives `{ full: true }`;
    - an intact chain gives the info copy, and a broken one gives the error copy, with and without a reason.
  - Errors:
    - a `new JsonRpcError("nope", -32601)` → `Nimbus: this Gateway can't show approval history — update Nimbus.` and no `noteTransportFailure`;
    - a plain `Error("pipe")` → `Nimbus: couldn't verify the audit chain: pipe.`, `noteTransportFailure` called once, and a warn log.
- [ ] **Step 2: Run them, and expect FAIL.**
- [ ] **Step 3: Implement the module.** Extract `pickSession` and repoint `src/sessions/commands.ts`.
- [ ] **Step 4: Run them, and expect PASS.** Run `bun run test test/unit/audit-commands.test.ts test/unit/sessions-commands.test.ts`.
- [ ] **Step 5: Commit** with `feat(audit): approval history, tool calls and audit verify flows`.


**Review corrections (binding — supersede the text above where they conflict):**
- `JsonRpcError` takes three arguments: `new JsonRpcError("nope", -32601, undefined)`.
- `CancellationTokenLike` has only `onCancellationRequested`: track `let cancelled = false; const sub = token.onCancellationRequested(() => { cancelled = true; })`, dispose `sub` in `finally`. Use the existing notification-location constant if `src/` has one (grep `location:`), else `15`.
- `sessionPayloadOf` already returns `undefined` for an empty id, so check the raw node first: when the node is an object whose `payload.sessionId === ""`, return with no read and no picker. Also refuse an empty `currentSessionId()` (do not offer the scope) and an empty picked id.
- `describeAuditError(err, verb): { text: string; transport: boolean }` stays pure (`transport = !isJsonRpcError(err)`); the command shows `text` via `showErrorMessage`, **always** logs at warn, and calls `noteTransportFailure` when `transport`.
- `pickSession` sorts with `sortSessions` before offering (pinned first), as the session commands do.
- Tool-call paging: compute `since` once before the loop; a repeating cursor is one whose `(calledAt, id)` pair equals the previous one or does not move strictly older; `capHit` is true only when the cap stopped paging while `hasMore` was still true.

### Task 4: Live egress ledger

**Files:**
- Modify:
  - `src/sidebar/egress-view.ts`: stateful, with `appendLatest`;
  - `src/extension.ts`: create `egressView` before `resubscribe`; add an egress subscription in `resubscribe`; add the debouncer and cancel it on leaving `connected`.
- Test: `test/unit/egress-view.test.ts`, extended or created; `test/unit/extension.test.ts` for the wiring

**Interfaces:**
- Produces: `createEgressView(deps)` now returns `SidebarView & { appendLatest(headId: number): Promise<void> }`. The deps are unchanged, plus an optional `log?: { warn(m: string): void }` and `noteTransportFailure?: (e: unknown) => void`.
  - The view keeps `rows: EgressRow[]`, `loadedOnThisConnection: boolean` and `loadSeq: number`.
  - `refresh()` and every connection change bump `loadSeq`, clear `loadedOnThisConnection` and fire a change event. The next `getChildren` does the full load and marks the view loaded.
  - `appendLatest(headId)`:
    - If the view has not loaded on this connection, it does nothing.
    - If `rows` is empty, it falls back to `refresh()`.
    - Otherwise it records `seq = ++loadSeq` and calls `egressList({ since: max(0, newest - 5000), limit: 200 })`.
    - When the result returns, it is dropped if `seq !== loadSeq`.
    - If the result holds at least 200 rows, or `headId` is missing from the merged rows, it falls back to `refresh()`.
    - Otherwise it merges by id, sorts by id descending, keeps 200, and fires the change event. `getChildren` then renders from `rows` without a fetch.
    - A failed read leaves `rows` untouched, logs at warn and calls `noteTransportFailure`.
  - Use `createDataView`'s `onConnectionChange` hook, or write the provider directly, following the pattern of `src/sidebar/index-view.ts`.
- `src/extension.ts`:
  - `egressFeed = createDebouncer(500, () => { void pollEgressBadge(); void egressView.appendLatest(latestHeadId); })`.
  - `resubscribe` adds `egressSubscription = c.subscribeEgressAppended((ev) => { latestHeadId = ev.headId; egressFeed.trigger(); })`, disposed first like the other two.
  - In the state listener, `if (s.kind !== "connected") egressFeed.dispose()` (`dispose` clears the timer, and the debouncer stays usable).

- [ ] **Step 1: Write the failing tests** in `egress-view.test.ts`, using a fake client with a programmable `egressList`.
  - Before any load, `appendLatest` makes no `egressList` call.
  - An empty load followed by `appendLatest(5)` gives a full reload, `{ limit: 200 }`.
  - Loaded rows with ids 3 and 2, and an append read returning ids 4 and 3 (3 a duplicate) with `headId` 4, render in the order 4, 3, 2, with no further `egressList` call on `getChildren`.
  - An append read of 200 rows falls back to a full reload.
  - `headId` 9 absent from the merged rows falls back to a full reload.
  - A row with id 5 but an older timestamp than id 4 still sorts first.
  - A refresh issued while an append read is pending: when the stale append resolves it is discarded, and the rendered rows are the refresh's.
  - A failed append leaves the rows unchanged and calls `noteTransportFailure`.

  In `extension.test.ts`:
  - after connect, the fake client's `subscribeEgressAppended` handler, fired twice inside 500 ms, triggers one `egressHead` call after the timers advance;
  - a reconnect disposes the old egress subscription;
  - a disconnect before the debounce fires gives no `egressHead` call.
- [ ] **Step 2: Run them, and expect FAIL.**
- [ ] **Step 3: Implement.** Check whether `test/unit/vscode-stub.ts` or the extension test's fake client needs a `subscribeEgressAppended` stub, and add one returning `{ dispose }`.
- [ ] **Step 4: Run them, and expect PASS.** Run `bun run test test/unit/egress-view.test.ts test/unit/extension.test.ts`.
- [ ] **Step 5: Commit** with `feat(egress): live ledger — follow egress.appended in the badge and the view`.


**Review corrections (binding — supersede the text above where they conflict):**
- Add `subscribeEgressAppended: () => ({ dispose: () => undefined })` to **both** `makeFakeClient` and `FakeClassClient` in `test/unit/extension.test.ts` (resubscribe runs on every connect).
- A **full load keeps the order `egressList` returns** (the existing `egress-view.test.ts` expects it); only `appendLatest`'s merge sorts by `id` descending.
- Override `refresh()` to bump `loadSeq`, clear `loadedOnThisConnection` and fire the base change event; on a successful merge `appendLatest` fires the base change event only (no flag reset, so `getChildren` renders from `rows` without a fetch); the empty-cache and gap fallbacks call the overridden `refresh()`.
- Wire `log` and `noteTransportFailure: (e) => connection.noteTransportFailure(e)` into `createEgressView`; push `egressFeed` and `{ dispose: () => disposeQuietly(egressSubscription) }` to `ctx.subscriptions`.
- Fake timers in `extension.test.ts`: connect and `await flush()` on real timers first, snapshot/clear the `egressHead` mock count (connecting already polls once), then `vi.useFakeTimers()`, advance with `vi.advanceTimersByTimeAsync(…)` (never `runAllTimersAsync` — the status-bar `setInterval` would loop), and restore real timers and dispose in `finally`.

### Task 5: Index health, the bounded troubleshooter, and the audit summary row

**Files:**
- Create: `src/connection/index-health.ts`; `src/sidebar/audit-summary.ts`, or a new function in `src/sidebar/audit.ts`
- Modify:
  - `src/connection/troubleshooter.ts`: `TroubleshootReport.detail?`, an optional `health` input, the `Show Connectors` action and the commit suffix;
  - `src/sidebar/audit-view.ts`: add `auditGetSummary` to the client-like, and read it in parallel;
  - `src/extension.ts`: the troubleshooter command's races and `detail`, and the `runSearch` empty hint.
- Test: `test/unit/index-health.test.ts`, `test/unit/troubleshooter.test.ts`, `test/unit/audit-view.test.ts` (extend or create), `test/unit/extension.test.ts`

**Interfaces:**
- Produces:
  - `buildIndexHealth(input: { index: IndexMetrics; pendingConsent?: number; now: number }): { level: "info" | "warn"; lines: string[]; suggestConnectors: boolean }`. The lines and thresholds are in spec §5, verbatim. `suggestConnectors` is true when the index is empty or stale.
  - `formatBytes(n: number): string`. It gives `512 B`, `1.5 KB`, `41.0 MB`, `2.3 GB` (base 1024, one decimal above B).
  - `buildTroubleshooter(state, opts)` gains `opts.health?: { level; lines; suggestConnectors }` and `opts.commit?: string`, applied only on the connected path with a successful ping.
    - The commit appends ` (<first 7>)` after the version when it is non-empty after trimming.
    - A `warn` health level raises `info` to `warn`.
    - The lines join with `\n` into `detail`.
    - `suggestConnectors` adds `{ label: "Show Connectors", command: "nimbus.connectorsView.focus" }` before `Open Logs`.
  - `auditSummaryItem(summary: AuditSummary): SidebarItem | undefined`.
    - It returns undefined when `total === 0`.
    - The label is `1 action` or `<n> actions`, with `toLocaleString("en-US")`.
    - The description is `approved`, `rejected` and `not_required` (shown as `no consent required`) in that order, then any other keys alphabetically as `<n> <key>`. Zeros are omitted, and items are joined by ` · `.
    - The tooltip lists `byService` as the top 10 by count, one `<service>: <n>` per line.
    - The item has no command.
- `src/extension.ts`, the troubleshooter command:
  1. Race `gatewayPing()` against 3,000 ms, with the timer cleared in `finally`. A timeout gives `{ ok: false, error: "timed out after 3 s" }`.
  2. If the ping is ok, race `diagSnapshot()` and `diagGetVersion()` in parallel, each against 3,000 ms.
  3. If the snapshot failed, race `indexMetrics()` against 3,000 ms.
  4. Each failure logs at debug.
  5. Build the health from `snapshot.index` or the metrics, plus `snapshot.hitl.pendingConsentRequests`.
  6. Pass `{ modal: true, ...(report.detail !== undefined ? { detail: report.detail } : {}) }`.
- `runSearch` empty state: show `No results — "Nimbus: Troubleshoot Connection" shows the index's health.` only when all of these hold:
  - `mode === "search"`;
  - the parse has no errors;
  - no filters are active;
  - `opts?.emptyText === undefined`;
  - the Gateway returned zero rows before any `exclude`.

- [ ] **Step 1: Write the failing tests.**
  - `index-health`:
    - an empty index gives a warn line, `suggestConnectors`, and no `No source has synced yet` line;
    - coverage 30 gives the embeddings warn line;
    - all syncs older than 24 h gives `No source has synced in the last 24 hours (newest: github, …)`;
    - all null gives `No source has synced yet.`;
    - an empty map gives no sync line;
    - pending 2 gives the consent line;
    - p95 2,400 gives `Search is slow: p95 2.4 s.`;
    - healthy input gives level info with only the `Index:` line;
    - `<n> sources` counts only services with a positive count.
  - `formatBytes`: the values listed above.
  - `troubleshooter`:
    - a warn health raises the level;
    - `detail` joins the lines;
    - a commit of `"abcdef123"` gives `(abcdef1)`, and `""` gives no suffix;
    - `Show Connectors` is present when suggested.
  - `audit-view`:
    - the summary row comes first, with the exact label and description for `{ total: 1204, byOutcome: { approved: 1150, rejected: 3, not_required: 51 }, byService: {…} }`;
    - total 0 gives no row;
    - a rejecting `auditGetSummary` still gives the list.
  - `extension`:
    - a `gatewayPing` that never resolves still opens the modal after `vi.advanceTimersByTimeAsync(3000)`, with the timed-out copy;
    - with a snapshot whose index is empty, the modal options carry a `detail` containing `The index is empty`;
    - the search empty hint appears for a plain query with zero rows, and does not appear with an active filter.
- [ ] **Step 2: Run them, and expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them, and expect PASS.**
- [ ] **Step 5: Commit** with `feat(trust): index health in the troubleshooter, bounded ping, audit summary row`.


**Review corrections (binding — supersede the text above where they conflict):**
- Make `auditGetSummary` **optional** on `AuditClientLike` (skip the summary read when absent) so the seven existing `audit-view.test.ts` fakes still typecheck; add optional `log?: { debug(m: string): void }` to `createAuditView` and wire `log` in `src/extension.ts`.
- The fake clients lack `diagSnapshot` / `diagGetVersion` / `indexMetrics`: race through a helper `raceOptional<T>(thunk: () => Promise<T>, ms: number): Promise<T | undefined>` that calls the thunk inside `try` (a synchronous throw, a rejection or the timeout all give `undefined`, logged at debug) and clears its timer in `finally`. The ping uses its own race that maps a timeout to the failed-ping copy.
- Update any existing `nimbus.search` empty-result assertion in `extension.test.ts` that the new hint changes.
- `formatBytes` shows `B` below 1,024 (`512 B`) — deliberate; record it in `docs/architecture.md`.
- Assert the modal's `detail` through `showWarningMessage.mock.calls` (an empty index raises the level to warn).

### Task 6: Wire the audit commands, the manifest and the docs

**Files:**
- Modify: `src/extension.ts`, `package.json`, `test/unit/manifest-*.test.ts` (add a `manifest-audit.test.ts`), `CLAUDE.md`, `docs/architecture.md`, `README.md`, `docs/ROADMAP.md`, `docs/development.md`

**Interfaces:**
- Consumes: `createAuditCommands` (Task 3).
- `src/extension.ts` wiring:
  - `openMarkdown` is `openReadonlyJson`.
  - `listSessions` is the existing `loadSessions`.
  - `currentSessionId` is `sessionStore.get()`.
  - `activeFile()` is the active editor's document when `uri.scheme === "file"` and the document is inside workspace folder 0, giving `{ relative (forward slashes), absolute: fsPath, basename }`.
  - `caseInsensitivePaths` is `process.platform === "win32" || process.platform === "darwin"`.
  - Register each command with `register(id, (node) => handler(node))`, so the promise is returned.
- `package.json`: three commands, all in category `Nimbus`:
  - `nimbus.showApprovalHistory`, titled `Show Approval History…`;
  - `nimbus.showToolCalls`, titled `Show Tool Calls…`;
  - `nimbus.verifyAuditChain`, titled `Verify Audit Chain`.

  Placement:
  - Palette: `when: nimbus.connected` for all three.
  - `view/title`: the Approval History and Verify commands under `view == nimbus.auditView`, group `1_audit`.
  - `view/item/context`: `nimbus.showToolCalls` with `view == nimbus.sessionsView && viewItem =~ /^nimbusSession/`, group `2_view`.
- Docs follow the spec's Docs section. CLAUDE.md edits are surgical: the Audit, Egress and troubleshooter mentions, plus a Layout entry for `src/audit/` and `src/markdown-text.ts`. ROADMAP: remove the five Phase 4 bullets and keep the heading with `Nothing left here.`, as Phase 3 does.

- [ ] **Step 1: Write the failing tests.**
  - `manifest-audit.test.ts`: the exact command titles, the `when` clauses and the groups.
  - `extension.test.ts`:
    - `nimbus.showToolCalls`, invoked with a Sessions row payload, calls `auditToolCalls` with `{ sessionId, limit: 100 }` and opens a read-only document titled `Tool calls — session <short>.md`;
    - `nimbus.verifyAuditChain` calls `auditVerify({ full: true })`.
- [ ] **Step 2: Run them, and expect FAIL.**
- [ ] **Step 3: Wire, update the manifest, and write the docs.**
- [ ] **Step 4: Run the full gate.** Run `bun run test`, `bun run typecheck`, `bun run lint`, `bun run check-settings-docs`, `bun run build`, `bun run check-bundle` and `bun run check-vsix-contents`. All must pass.
- [ ] **Step 5: Commit**: `feat(audit): wire the trust commands` for the code, and `docs: trust surfaces` for the docs.

**Review corrections (binding — supersede the text above where they conflict):**
- `TextEditorLike.document.uri` has no `fsPath`: use `editor.document.fileName` for the absolute path, require a workspace folder 0, and compute containment and the forward-slash relative path explicitly (case-insensitive on win32/darwin; reject an empty relative path or one starting with `..`). If a shared helper already does this (`src/chat/attachment-paths.ts`), reuse it.
- The Sessions row menu entry is `2_view@3` (after `searchInSession` `@1` and `exportSession` `@2`).

