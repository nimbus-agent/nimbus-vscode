# Trust you can see — design

Part 1, Phase 4 of `docs/ROADMAP.md`. Five reads the pinned client
(`@nimbus-dev/client` 0.24.1) already types. None reaches a model, so none
goes through the pre-flight gate and `test/unit/egress-choke-point.test.ts`
is untouched.

## Why

The extension already says what it is *about* to send (the gate) and keeps a
ledger viewer of what *was* sent. What is missing is the rest of the record a
cautious user wants in the editor rather than the CLI:

- the ledger moving as it moves;
- what they approved and refused;
- what the agent actually did in a session;
- whether the audit chain is intact;
- why a search came back empty.

Success: each question has a one-click answer that quotes the Gateway's own
record, says plainly where the record is partial, and never implies more than
the record holds.

**Anti-goals:**

- A view that looks live but silently misses rows.
- A filter that claims precision it does not have, for example "about this file"
  when the Gateway cannot filter by file.
- A troubleshooter that hangs or fails when the Gateway is half-broken, which is
  exactly when it is opened.

## 1. A live egress ledger

- **Subscription.** `resubscribe()` in `src/extension.ts` (where `subscribeHitl`
  and `subscribeConnectorConfigChanged` live) also holds `subscribeEgressAppended`,
  torn down and re-attached exactly like the other two. A Gateway that never
  sends the event changes nothing: the existing poll keeps its cadence; the
  subscription is additive. `egressView` is created **before** `resubscribe()`
  and the state listener can reach it (the TDZ ordering `connectorsView` already
  follows).
- **Coalescing.** Events feed a trailing 500 ms debouncer that remembers the
  latest `headId`. The Gateway already coalesces into 250 ms windows; this
  bounds the extension's own reads to two a second. The debouncer is cancelled
  on every transition away from `connected`, so a burst never fires against a
  client that is gone. Each fire:
  1. calls the existing `pollEgressBadge()` — the event carries a row id, not
     the head hash the badge shows, so one `egressHead` read is still needed;
     its supersede guard (`egressPollSeq`) handles overlap;
  2. calls `egressView.appendLatest(headId)`.
- **The view holds its rows.** `src/sidebar/egress-view.ts` stops being a
  stateless `createDataView` reload and keeps the rows it last showed, plus a
  monotonic `loadSeq` bumped by every refresh, every connection change and every
  fetch; a fetch whose `loadSeq` is stale is discarded.
  - A refresh (title button, connection change) is a full reload, as today:
    `egressList { limit: 200 }`.
  - `appendLatest(headId)` does nothing until the view has loaded once on the
    current connection (a view nobody opened costs no reads). If the loaded
    cache is empty, it does a full reload. Otherwise it reads
    `egressList { since: max(0, newest - 5_000), limit: 200 }` (`newest` = the
    newest loaded row's `timestamp`; the 5 s overlap absorbs a small gateway
    clock step), merges by `id`, sorts by **`id` descending** (the chain's
    append order, immune to clock steps), caps at 200 and fires the tree change
    event from the merged cache — no second fetch.
  - It falls back to a full reload when the read returns `limit` rows or more
    (a gap is possible) or when `headId` is not among the merged rows (a larger
    clock step, or rows the window missed).
  - A failed append read changes nothing on screen; it logs at warn and calls
    `noteTransportFailure` (which itself ignores errors that are not transport
    deaths).
- **No new setting.** The badge's live update follows the existing
  `nimbus.egress.showStatusBarBadge`; the view always follows.

## 2. Approval history

- **Command.** `nimbus.showApprovalHistory`, titled *Show Approval History…*. It
  sits in the Audit view's title overflow (`1_audit`) and in the palette when
  connected.
- **Filters.**
  1. A Quick Pick of the window: *Last 24 hours*, *Last 7 days*, *Last 30
     days*, *All time*.
  2. A Quick Pick of the decision: *All decisions*, *Approved*, *Rejected*,
     *Approved by a standing rule*.

  Esc at either stops.
- **Paging.** `auditConsentHistory` is read with `limit: 100`, following
  `nextCursor` until 1,000 decisions are held or the page says stop. Paging
  also stops — defensively, against a misbehaving Gateway — when `nextCursor`
  is `null`, the page is empty, or the cursor did not move strictly downward
  (`nextCursor.id` must be below the previous cursor's). A stop of that kind
  while the Gateway still reports `hasMore`, below the cap, adds *The
  Gateway's paging stopped early; older decisions were not checked.* to the
  document. The reads run under a
  cancellable progress notification, *Reading approval history…*; cancelling
  stops before the next page and shows nothing. No extension-side timeout
  beyond the client's.
- **Output.** A read-only Markdown document, `Approval history.md`, opened
  through the existing `openReadonlyJson` opener (it serves any file name):
  - a `#` heading;
  - one line naming the filter and the time it was read;
  - the sentence *Metadata only: approval history returns the decision, not the
    action's contents.*;
  - a table: **When** (local time, `YYYY-MM-DD HH:mm`) | **Action** |
    **Decision** | **Answered by**.
    - The Decision column shows *approved*, *rejected* or *approved by a
      standing rule*.
    - The Answered by column shows the recorded `answerSource`, or *unknown*
      when it is `null`.
    - Every cell goes through the shared inline escaper (below): `actionType`,
      and `answerSource` and the decision too, although both come from closed
      sets — an unexpected value is shown escaped, not trusted.
  - When the cap stopped the paging while the Gateway still had more
    (`hasMore` true on the last page read): *Showing the newest 1,000 decisions;
    the Gateway holds more. Narrow the window to see older ones.* An exact 1,000
    with `hasMore` false gets no note.
- **No decisions.** An info message, *Nimbus: no approval decisions in that
  window.*, and no document.

## 3. What Nimbus did in a session, or that mentions a file

`auditToolCalls` filters by session, tool, status and time. It **cannot**
filter by file, so the file scope is a text match, and the output says so.

- **Command.** `nimbus.showToolCalls`, titled *Show Tool Calls…*.
  - **From a Sessions row** (context menu, group `2_view`): that session.
  - **From the palette**, when connected, a Quick Pick of scope:
    - *The current chat session*, only when there is one;
    - *A session…*, which opens the same session Quick Pick the session
      commands use — extracted from `src/sessions/commands.ts` into a shared
      `pickSession` helper rather than duplicated;
    - *Calls mentioning this file*, only when the active editor is a `file:`
      document inside workspace folder 0;
    - *All recent calls*.
- **Reads.**
  - **Session:** `auditToolCalls { sessionId, limit: 100 }`, following the
    cursor up to 500 calls.
  - **Paging takes no direction.** The client does not document the page
    order, so paging continues while `hasMore` is true, `nextCursor` is not
    `null`, the page is not empty and the cursor (`<calledAt>:<id>`) has not
    been sent before. A stop on any of those while `hasMore` is still true is
    an early stop: the document says *The Gateway's paging stopped early;
    older calls were not checked.* and the no-match message adds *the
    Gateway's paging stopped early* to its qualifiers.
  - **File:** `auditToolCalls { since: now − 7 days, limit: 1000 }`, following
    the cursor up to 2,000 calls. A call is kept when some **string leaf** of
    `params` (walked recursively, not a substring of `JSON.stringify`, which
    doubles Windows backslashes) contains the file's repo-relative path or its
    absolute path **as a whole path**: the characters on either side are not
    path characters (`[A-Za-z0-9._-]`), and the relative path must not follow
    a `/`, where it would be the tail of another path. Both are compared with
    `\` normalised to `/` and,
    on Windows and macOS, case-insensitively. The basename alone is not matched:
    too loose. The scan counts the calls it could not match because their
    params were `null` or the truncation sentinel, and whether the 2,000 cap
    was hit; both are stated in the document's header **and** in the no-match
    message (*…no calls in the last 7 days mention this file (N had no
    recorded parameters; the scan stopped at 2,000 calls)*), so a capped or
    partial scan never reads as a clean negative.
  - A session id that is empty is refused before any read: `sessionId: ""` is
    the Gateway's filter for calls with *no* session.
  - Paged reads run under a cancellable progress notification, *Reading tool
    calls…*; cancelling stops before the next page and shows nothing.
  - **All recent:** `auditToolCalls { limit: 100 }`, one page.
- **Output.** A read-only Markdown document named `Tool calls — <scope>.md`,
  where `<scope>` is `session <short id>`, the file's basename, or `recent`:
  - a heading;
  - the scope line, in exactly the scope's words. The file scope reads
    *Calls in the last 7 days whose recorded parameters mention `<path>` — a
    text match, not a Gateway filter.*;
  - the sentence *Parameters are shown as the Gateway recorded them, after its
    own redaction.*;
  - then one section per call, newest first (sorted by `calledAt`, then `id`,
    descending — not trusted to the page order):
    - heading `### <toolId> · <status> · <local time>`;
    - a line `<service> · <durationMs> ms · session <short id or "none">`;
    - the params, pretty-printed JSON in a fence, clamped to 4,000 characters
      with a *clamped* note. The sentinel — a plain object whose only key is
      `truncated`, set to `true` — reads *the Gateway kept no parameters for
      this call (too large)*; `null` reads *no parameters recorded*; a real
      params object that merely has a `truncated` field is shown as params;
    - the `resultEnvelope` in a fence, clamped to 2,000 characters with a
      *clamped* note.

    Every fence is one backtick longer than the longest run inside it, the
    rule the session export already uses. `toolId`, `service`, `status` and the
    short session id go through the shared inline escaper. The path in the
    scope line has its whitespace runs collapsed and its control characters
    stripped, then is an inline code span one backtick longer than any run in
    the path.
  - The tab title's `<scope>` is sanitised for the virtual-document URI: `?`,
    `#`, `/`, `\`, `%` and control characters become `_`.
  - A cap note when a cap was hit. The session cap reads *Showing the first 500
    calls the Gateway returned; it holds more.* — not "newest", since the page
    order is undocumented.
- **No calls.** An info message naming the scope, and no document.

## 4. The audit chain from the editor

- **Summary row.** The Audit view's first row reads
  `<total> actions` (thousands-separated; `1 action`). It is omitted when
  `total` is 0. Its description is
  `<approved> approved · <rejected> rejected · <not_required> no consent required`
  (the wording the rows already use);
  a status with a zero count is omitted, and any other `byOutcome` key is
  appended in the same form. The tooltip lists `byService`, the top 10 by
  count.
  - It is read with `auditGetSummary` in parallel with `auditList`.
  - A failed summary read omits the row and logs at debug. The list still
    shows.
  - The row has no command.
- **Verify.** `nimbus.verifyAuditChain`, titled *Verify Audit Chain*, sits in
  the Audit view's title overflow and in the palette when connected.
  - It calls `auditVerify({ full: true })`, under a non-cancellable progress
    notification, *Verifying the audit chain…*.
  - `full: true` is deliberate. The default incremental verify advances a
    watermark on the Gateway, so the editor would change what the next CLI
    verify checks. The whole-chain verify is idempotent.
  - **Intact:** info *Audit chain intact — <n> rows verified.*, the count
    thousands-separated and *1 row verified* for one.
  - **Broken:** error *Audit chain broke at row <id>: <reason>.* The id and
    reason come from `firstBreakAtId` and `reason`, with `?` and no reason
    when they are absent, mirroring *Verify Egress Ledger*.

## 5. Index health in the troubleshooter

- **The ping is bounded too.** Today the troubleshooter awaits `gatewayPing()`
  with only the client's 120 s timeout, so a wedged Gateway hangs it for two
  minutes. The ping is now raced against **3 s** (timer cleared in `finally`);
  a timeout is a failed ping, *timed out after 3 s*.
- **When the checks run.** Only when the ping succeeds. It then
  reads, in parallel, each raced against **3 s**:
  - `diagSnapshot()`;
  - `diagGetVersion()`.

  If the snapshot fails or times out, it falls back to `indexMetrics()`, also
  3 s. Every read is optional. A failed or slow one drops its lines and logs
  at debug, and the modal still opens. The troubleshooter never waits more
  than about 9 s in all (ping, then the parallel reads, then the fallback).
- **Pure function.** `buildIndexHealth({ index, pendingConsent?, now })`
  returns `{ level: "info" | "warn"; lines: string[] }`. The lines, in order:
  - Always: `Index: <total> items from <n> sources · <coverage>% with
    embeddings · <size>`, where `<n>` counts services with at least one item
    and size is in KB, MB or GB (one decimal; a value that rounds to 1024.0
    moves up a unit).
  - **Warn** when `totalItems === 0`: *The index is empty, so Search and Ask
    have nothing to draw on — connect a source in the Connectors view, or run
    "nimbus init" in a repository.* (Quotes, not backticks: the modal detail
    is plain text.)
  - **Warn** when the coverage is below 50 and there are items: *Only <n>% of
    items have embeddings yet, so search leans on keyword matching until the
    backfill finishes.*, `<n>` rounded down so 49.6 reads 49, never the 50
    that clears the warning.
  - **Warn** when no connector has synced in 24 hours: *No source has synced
    in the last 24 hours (newest: <connector>, <relative time>).* When none
    has ever synced: *No source has synced yet.* Only connectors with a
    non-null time count as candidates for *newest*. Skipped when
    `lastSuccessfulSyncByConnector` is empty, and *No source has synced yet* is
    skipped when the index is empty (the empty-index line already says it).
  - **Warn** when the snapshot reports `pendingConsentRequests > 0`: *<n>
    consent request(s) are waiting on the Gateway — answer them where Nimbus
    asks: in the editor, or in the Nimbus CLI.* (Against Gateway 7.1.0 the
    editor cannot receive those prompts at all — see CLAUDE.md — so the CLI is
    named.)
  - **Info** when p95 query latency is over 2,000 ms: *Search is slow:
    p95 <n> s.* (`(ms / 1000).toFixed(1)`)
- **Placement.** `TroubleshootReport` gains an optional `detail`; the health
  lines go there and the command passes it in the modal's options only when
  present. The headline message is unchanged, except that the version line
  gains ` (<commit7>)` when `diagGetVersion` gave a non-empty commit. A `warn` health level raises a connected
  report from `info` to `warn`. When the index is empty or stale, the actions
  gain *Show Connectors*, which focuses `nimbus.connectorsView`.
- **Empty search results.** In `runSearch`, only when `mode === "search"`, the
  query parsed cleanly, no filters are active, the caller passed no custom
  `emptyText`, and the Gateway returned no rows at all (not rows that a
  caller's `exclude` removed — that is *Find related*), the empty status row
  reads *No results — "Nimbus: Troubleshoot Connection" shows the index's
  health.* Every other empty state keeps its current text. The row stays
  non-selectable.

## Common rules

- **Not connected.** Every new command shows *Nimbus: not connected to the
  Gateway.* before any prompt.
- **Errors.**
  - A `JsonRpcError` with code `-32601` reads *Nimbus: this Gateway can't
    <verb> — update Nimbus.* The verbs are *show approval history*, *show tool
    calls* and *verify the audit chain*. (The summary row has no message: its
    failure only omits the row.)
  - Any other error reads *Nimbus: couldn't <verb>: <message>.* and logs at
    warn. That includes the `ERR_AUDIT_FORBIDDEN_CLIENT` refusal, whose message
    is the Gateway's own. `noteTransportFailure` is called only for an error
    that is not a `JsonRpcError` — a JSON-RPC reply proves the transport is
    alive.
- **No new settings.**
- **Tests.** Everything new is pure and tested. The `vscode` side follows the
  existing seams:
  - new pure modules live in `src/audit/`;
  - the index-health builder lives next to the troubleshooter, in
    `src/connection/`.
- **Shared Markdown helpers.** A new `src/markdown-text.ts` holds the fence
  rule (`fenceFor`), an inline code span with the same rule, and one **inline
  escaper** that first collapses whitespace runs (newlines included) to one
  space and strips C0/C1 control characters, then backslash-escapes
  `` \ ` * _ [ ] < > ! # | `` and a leading list marker (`-`, `+`, `N.`, `N)`).
  `src/sessions/text.ts` re-imports them; the session export's output is
  unchanged except that its title escape gains `|` and `N)`.

## Approaches considered

- **Approval history and tool calls as tree views**, instead of documents. Two
  more views in a container that already has nine, for lists people read once
  and search. A document can be searched, saved and diffed. **Rejected.**
- **The file scope by basename, or by asking the Gateway.** A basename match is
  too loose, and the Gateway has no file filter. **A labelled path match over
  the redacted parameters was chosen**, and the label says it is a text match.
- **The live Egress view as a full reload per event.** It is simpler, but
  re-reads 200 rows up to twice a second during a burst. **The incremental
  read was chosen**, with a 5 s overlap and a gap fallback.
- **The incremental `auditVerify`**, which is fast but advances the Gateway's
  watermark from the editor. **Rejected** for the idempotent full verify.

## Docs

- CLAUDE.md: the Audit, Egress and troubleshooter mentions, plus a Layout entry
  for `src/audit/` and `src/markdown-text.ts`.
- `docs/architecture.md`: the decisions above, including the rejected
  alternatives.
- README.
- `docs/ROADMAP.md`: Phase 4's bullets removed.
- `docs/development.md` real-editor checks:
  - the badge and the Egress view move on an append without a refresh;
  - an older Gateway still polls;
  - approval history against real decisions;
  - tool calls for a session that used tools;
  - the file scope;
  - the audit verify on a real chain;
  - the troubleshooter with an empty index, with a pending consent request, and
    against a wedged Gateway (it opens within about 9 s).
- On ship, this spec and its plan are deleted once their durable content has
  moved (CLAUDE.md's rule).
