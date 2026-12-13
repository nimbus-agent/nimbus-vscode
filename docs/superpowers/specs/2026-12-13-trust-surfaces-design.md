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
  and `subscribeConnectorConfigChanged` already live) also holds
  `subscribeEgressAppended`. It is torn down and re-attached exactly like the
  other two.
- **Older Gateways.** A Gateway that never sends the event changes nothing:
  the existing poll keeps running at its existing cadence, and the subscription
  is additive.
- **Debounce.** The event is coalesced by a trailing debouncer of 500 ms. The
  Gateway already coalesces into 250 ms windows; this bounds the extension's
  own reads to two a second. Each fire does two things:
  1. **Badge:** calls the existing `pollEgressBadge()`. The event carries a row
     id, not the head hash the badge shows, so one `egressHead` read is still
     needed. Its supersede guard (`egressPollSeq`) already handles overlap.
  2. **Egress view:** calls `appendLatest()` on the view.
- **The view's rows.** The Egress view keeps the rows it last showed.
  - A refresh (the title button, or a connection change) is a full reload,
    exactly as today: `egressList { limit: 200 }`.
  - `appendLatest()` does nothing until the view has loaded once on the current
    connection. A view nobody opened costs no reads.
  - Otherwise it reads `egressList { since: newest − 5_000, limit: 200 }`, where
    `newest` is the newest loaded row's `timestamp`. The 5 s overlap absorbs
    a gateway clock that steps back. The read is merged by `id`, newest first,
    and capped at 200.
  - If the read returns exactly `limit` rows, a gap is possible. The view
    then does a full reload instead of merging.
  - A failed append read changes nothing on screen. It logs at warn and calls
    `noteTransportFailure`.
- **No new setting.** The live update follows the existing
  `nimbus.egress.showStatusBarBadge` for the badge only. The view always
  follows.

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
  `nextCursor` until `hasMore` is false or 1,000 decisions are held. There is
  no extension-side timeout beyond the client's.
- **Output.** A read-only Markdown document, `Approval history.md`, opened
  through the existing `openReadonlyJson` opener (it serves any file name):
  - a `#` heading;
  - one line naming the filter and the time it was read;
  - the sentence *Metadata only: the Gateway records the decision, not the
    action's contents.*;
  - a table: **When** (local time, `YYYY-MM-DD HH:mm`) | **Action** |
    **Decision** | **Answered by**.
    - The Decision column shows *approved*, *rejected* or *approved by a
      standing rule*.
    - The Answered by column shows the recorded `answerSource`, or *unknown*
      when it is `null`.
    - `actionType` is table-escaped: `|`, backslash, backtick, `<`, `>`, `*`,
      `_`, `[`, `]`, and control characters stripped.
  - When the cap was hit: *Showing the newest 1,000 decisions; the Gateway
    holds more. Narrow the window to see older ones.*
- **No decisions.** An info message, *Nimbus: no approval decisions in that
  window.*, and no document.

## 3. What Nimbus did in a session, or that mentions a file

`auditToolCalls` filters by session, tool, status and time. It **cannot**
filter by file, so the file scope is a text match, and the output says so.

- **Command.** `nimbus.showToolCalls`, titled *Show Tool Calls…*.
  - **From a Sessions row** (context menu, group `2_view`): that session.
  - **From the palette**, when connected, a Quick Pick of scope:
    - *The current chat session*, only when there is one;
    - *A session…*, which opens the Sessions picker the session commands
      already use;
    - *Calls mentioning this file*, only when the active editor is a `file:`
      document inside workspace folder 0;
    - *All recent calls*.
- **Reads.**
  - **Session:** `auditToolCalls { sessionId, limit: 100 }`, following the
    cursor up to 500 calls.
  - **File:** `auditToolCalls { since: now − 7 days, limit: 1000 }`, following
    the cursor up to 2,000 calls. A call is kept when
    `JSON.stringify(params)` contains the file's repo-relative path (forward
    slashes) or its absolute path (as recorded, both slash forms). The basename
    alone is not matched: too loose.
  - **All recent:** `auditToolCalls { limit: 100 }`, one page.
- **Output.** A read-only Markdown document named `Tool calls — <scope>.md`,
  where `<scope>` is `session <short id>`, the file's basename, or `recent`:
  - a heading;
  - the scope line, in exactly the scope's words. The file scope reads
    *Calls in the last 7 days whose recorded parameters mention `<path>` — a
    text match, not a Gateway filter.*;
  - the sentence *Parameters are shown as the Gateway recorded them, after its
    own redaction.*;
  - then one section per call, newest first:
    - heading `### <toolId> · <status> · <local time>`;
    - a line `<service> · <durationMs> ms · session <short id or "none">`;
    - the params, pretty-printed JSON in a fence. A `{ truncated: true }`
      sentinel reads *the Gateway kept no parameters for this call (too
      large)*, and `null` reads *no parameters recorded*;
    - the `resultEnvelope` in a fence, clamped to 2,000 characters with a
      *clamped* note.

    Every fence is one backtick longer than the longest run inside it, the
    rule the session export already uses. `toolId` and `service` are escaped
    like the export's title.
  - A cap note when a cap was hit.
- **No calls.** An info message naming the scope, and no document.

## 4. The audit chain from the editor

- **Summary row.** The Audit view's first row reads
  `<total> actions` (thousands-separated). Its description is
  `<approved> approved · <rejected> rejected · <not_required> no consent needed`;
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
  - **Intact:** info *Audit chain intact — <n> rows verified.*
  - **Broken:** error *Audit chain broke at row <id>: <reason>.* The id and
    reason come from `firstBreakAtId` and `reason`, with `?` and no reason
    when they are absent, mirroring *Verify Egress Ledger*.

## 5. Index health in the troubleshooter

- **When the checks run.** Only when the troubleshooter's ping succeeds. It then
  reads, in parallel, each raced against **3 s**:
  - `diagSnapshot()`;
  - `diagGetVersion()`.

  If the snapshot fails or times out, it falls back to `indexMetrics()`, also
  3 s. Every read is optional. A failed or slow one drops its lines and logs
  at debug, and the modal still opens. The troubleshooter never waits more
  than about 6 s in all.
- **Pure function.** `buildIndexHealth({ index, pendingConsent?, now })`
  returns `{ level: "info" | "warn"; lines: string[] }`. The lines, in order:
  - Always: `Index: <total> items from <n> sources · <coverage>% with
    embeddings · <size>`, where size is in KB, MB or GB.
  - **Warn** when `totalItems === 0`: *The index is empty, so Search and Ask
    have nothing to draw on — connect a source in the Connectors view, or run
    `nimbus init` in a repository.*
  - **Warn** when the coverage is below 50 and there are items: *Only <n>% of
    items have embeddings yet, so search leans on keyword matching until the
    backfill finishes.*
  - **Warn** when no connector has synced in 24 hours: *No source has synced
    in the last 24 hours (newest: <connector>, <relative time>).* When none
    has ever synced: *No source has synced yet.* Skipped when
    `lastSuccessfulSyncByConnector` is empty.
  - **Warn** when the snapshot reports `pendingConsentRequests > 0`: *<n>
    consent request(s) are waiting on the Gateway — answer them in the Nimbus
    CLI.* Against Gateway 7.1.0 the editor cannot receive those prompts at
    all; see CLAUDE.md.
  - **Info** when p95 query latency is over 2,000 ms: *Search is slow:
    p95 <n> s.*
- **Placement.** The lines go in the modal's `detail`. The headline message is
  unchanged, except that the version line gains ` (<commit7>)` when
  `diagGetVersion` gave a commit. A `warn` health level raises a connected
  report from `info` to `warn`. When the index is empty or stale, the actions
  gain *Show Connectors*, which focuses `nimbus.connectorsView`.
- **Empty search results.** When a search returns no results and the query
  parsed cleanly, Search's empty status row reads *No results — "Nimbus:
  Troubleshoot Connection" shows the index's health.* The row stays
  non-selectable.

## Common rules

- **Not connected.** Every new command shows *Nimbus: not connected to the
  Gateway.* before any prompt.
- **Errors.**
  - A `JsonRpcError` with code `-32601` reads *Nimbus: this Gateway can't
    <verb> — update Nimbus.* The verbs are *show approval history*, *show tool
    calls*, *summarise the audit log* and *verify the audit chain*.
  - Any other error reads *Nimbus: couldn't <verb>: <message>.*, logs at warn
    and calls `noteTransportFailure`. That includes the
    `ERR_AUDIT_FORBIDDEN_CLIENT` refusal, whose message is the Gateway's own.
- **No new settings.**
- **Tests.** Everything new is pure and tested. The `vscode` side follows the
  existing seams:
  - new pure modules live in `src/audit/`;
  - the index-health builder lives next to the troubleshooter, in
    `src/connection/`.
- **Shared Markdown helpers.** The fence and escape helpers move from
  `src/sessions/text.ts` to a shared `src/markdown-text.ts`. The session export
  re-imports them and its behaviour is unchanged.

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
  - the troubleshooter with an empty index and with a pending consent request.
