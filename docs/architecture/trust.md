# Trust you can see

Part of [Architecture](../architecture.md).

The rest of the record a cautious user wants in the editor rather than the
CLI: the egress ledger moving as it moves, what they approved and refused,
what the agent did in a session, whether the audit chain is intact, and why a
search came back empty. Every read here is the Gateway's own audit, egress or
diagnostics store and reaches no model, so none of it goes through the
pre-flight gate; `test/unit/egress-choke-point.test.ts` keeps `src/audit/` and
`src/connection/` off `.agentInvoke` / `.askStream`. The rule throughout is to
quote the Gateway's record, say plainly where it is partial, and never imply
more than it holds — so there is no view that looks live while missing rows,
no filter claiming a precision the Gateway does not have, and no
troubleshooter that hangs on the half-broken Gateway it is opened for.

## The live egress ledger

- **Additive subscription.** `subscribeEgressAppended` lives in `resubscribe()`
  beside `subscribeHitl` and `subscribeConnectorConfigChanged`, torn down and
  re-attached the same way. A Gateway that never sends the event changes
  nothing: the existing poll keeps its cadence. `egressView` is created before
  `resubscribe()` runs, the TDZ ordering `connectorsView` already follows.
- **Coalesced to two reads a second.** Events feed a 500 ms trailing debouncer
  holding the latest `headId`; the Gateway already coalesces into 250 ms
  windows. The debouncer is cancelled on every transition away from
  `connected`, so a burst never fires against a client that is gone. Each fire
  re-reads the badge through `pollEgressBadge()` (the event carries a row id,
  not the head hash the badge shows; `egressPollSeq` supersedes an overlapping
  read) and calls `egressView.appendLatest(headId)`.
- **The view holds its rows.** `src/sidebar/egress-view.ts` keeps the rows it
  last showed and a monotonic `loadSeq`, bumped by every refresh, connection
  change and fetch; a stale fetch is discarded. A refresh is a full
  load of the **newest** 200 rows. `egressList` returns rows oldest first, so
  `{ limit: 200 }` alone returned the ledger's first 200 rows — on a real
  12.7.4 install, four months old out of 37,000, which also made every append
  read come back full and reload (found in the F5 round of 2026-12-14).
  `readNewest` reads `{ since: now − window, limit: 500 }` over widening
  windows (5 min, 1 h, 1 d, 7 d, 30 d, 365 d, then the whole ledger, and a
  window reaching past the epoch is the whole ledger) until one holds 200
  rows, and keeps the 200 highest ids. A window that comes back at the
  500-row cap was cut off at its *old* end, so it is never shown as is: it is
  halved toward the last window that held too few, up to 12 times, until one
  fits. If none does (thousands of rows inside one step, or one millisecond),
  the narrowest overflowing window's rows are joined to the complete smaller
  window's: the smaller window's newest rows show, but of a burst too dense to
  split only its oldest 500 come back, the most an oldest-first read allows.
  The read is 500 rows, not the 5,000 the Gateway allows: the client refuses
  any reply line over 1 MB and then drops the **whole connection**, failing
  every other call in flight. A row is about 220 bytes with its summary capped
  at 256 on the Gateway, so 5,000 rows passed 1 MB on a real ledger with a busy
  day of syncs (the F5 round of 2026-12-15: Audit, Sessions, Incidents and the
  catalog all failed with *Message exceeds 1MB line limit*). The client cannot
  fail only that call: the wire spec (`framing.md` §7, nimbus-sdk) makes an
  oversized frame terminal for the stream on purpose, and forbids the sender
  from writing one (§6), so the fix is a Gateway ask. No row count is a
  hard bound, since the Gateway cuts a summary at 256 characters, not bytes, and
  leaves some uncut; at 500 a reply passes 1 MB only if rows average over 2 KB.
  Never an empty view for a ledger with rows. The limit is clamped to 499, the most a complete window can
  hold, and a load superseded by a refresh stops reading. `appendLatest` does nothing until the view has
  loaded on this connection (a view nobody opened costs no reads), reloads in
  full when its cache is empty, and otherwise reads `egressList { since:
  max(0, newest − 5,000 ms), limit: 200 }`, merges by `id`, sorts by **`id`
  descending** — the chain's append order, immune to clock steps — and caps at
  200. `newest` is the timestamp of the highest-id row, not the largest
  timestamp, which a clock step back would push later. The 5 s overlap absorbs
  a small clock step; a read returning `limit` rows or more (a gap is
  possible), or one that does not contain `headId`, falls back to a full
  reload. A failed append read changes nothing on screen, logs at warn and
  notes a transport failure; a failed full load leaves the view unloaded, so
  an error row is never merged over, and marks it failed, so the next append
  reloads in full rather than waiting on a load nobody asked for.
- **No new setting.** The badge's live update follows
  `nimbus.egress.showStatusBarBadge`; the view always follows.
- **Rejected: a full reload per event.** Simpler, but it re-reads 200 rows up
  to twice a second during a burst.

## Approval history

*Show Approval History…* (`src/audit/approvals.ts`, `commands.ts`) asks for a
window (24 hours, 7 days, 30 days, all time) and a decision (all, approved,
rejected, approved by a standing rule), then reads `auditConsentHistory` 100 at
a time up to 1,000, under a cancellable *Reading approval history…*; cancelling
stops before the next page and shows nothing.

- **Paging trusts nothing it does not have to.** It stops at the cap, on
  `hasMore` false, on a `null` cursor, on an empty page, or when the cursor did
  not move strictly downward — a misbehaving Gateway cannot loop it. A stop
  other than the cap while `hasMore` is still true says *The Gateway's paging
  stopped early; older decisions were not checked.*
- **Metadata only, and it says so.** The Gateway returns the decision, not the
  action's contents, and the document's header says exactly that. Every table
  cell goes through the shared inline escaper, including the decision and
  `answerSource`, which come from closed sets: an unexpected value is shown
  escaped, not trusted. A `null` `answerSource` reads *unknown*.
- **The cap note is honest both ways.** *Showing the newest 1,000 decisions;
  the Gateway holds more* appears only when the last page read still had
  `hasMore`; exactly 1,000 with nothing more gets no note.

## Tool calls: a session, a file, or recent

*Show Tool Calls…* (`src/audit/tool-calls.ts`, `commands.ts`) takes a session
from a Sessions row (group `2_view@3`), or from the palette a scope: the
current chat session (when there is one), *A session…* (the session commands'
own `pickSession`, extracted rather than copied), *Calls mentioning this file*,
or *All recent calls* (one page of 100).

- **A session id is never empty.** `sessionId: ""` is the Gateway's filter for
  calls with *no* session, so an empty id is refused before any read. A
  session reads up to 500 calls, 100 a page.
- **Paging assumes no order.** The client does not document which way
  tool-call pages run, so nothing here assumes one: paging continues while
  `hasMore` is true, the cursor is not `null`, the page is not empty and the
  cursor (`<calledAt>:<id>`) has not been sent before, and the document sorts
  calls itself, by `calledAt` then `id`, newest first. The session cap note
  therefore reads *Showing the first 500 calls the Gateway returned; it holds
  more.* rather than claiming the newest. A stop other than `hasMore` false or
  the cap is an early stop, said in the header (*The Gateway's paging stopped
  early; older calls were not checked.*) and in the no-match message.
  **Rejected:** requiring each cursor to move strictly older, which an
  ascending Gateway would have cut off after one page.
- **The file scope is a labelled text match.** `auditToolCalls` cannot filter
  by file. So the scope reads the last 7 days (1,000 a page, up to 2,000) and
  keeps a call when some **string leaf** of its recorded `params` — walked
  recursively, not a substring of `JSON.stringify`, which doubles Windows
  backslashes — contains the file's repo-relative or absolute path as a whole
  path, `\` normalised to `/` and case-folded on Windows and macOS. Neither
  neighbour of the match may be a path character (`[A-Za-z0-9._-]`), so
  `a.ts` matches neither `data.ts` nor `a.tsx`; and the relative form may not
  follow a `/`, so `src/a.ts` does not match `/home/u/other/src/a.ts`. The
  path in the scope line is collapsed to one line before it is quoted. The scope line says
  *a text match, not a Gateway filter*. The basename alone is not matched: too
  loose. Calls whose params were `null` or the Gateway's truncation sentinel (a
  plain object whose only key is `truncated: true`) cannot be matched; their
  count and a hit cap appear in the header **and** in the no-match message, so
  a partial scan never reads as a clean negative.
- **Only a file the scope can name.** The scope is offered only for a `file:`
  document inside workspace folder 0 (`src/audit/active-file.ts`): pure string
  containment with a real path boundary, case-insensitive on win32 and darwin,
  refusing an empty relative path or one with a `..` segment. It reads the
  document's `fileName`, since `TextEditorLike`'s `uri` carries only a scheme.
- **The document shows what the Gateway recorded, after its own redaction**,
  and says so. Params are pretty-printed and clamped to 4,000 characters,
  `resultEnvelope` to 2,000, each with a *clamped* note; every fence is one
  backtick longer than the longest run inside it (the session export's rule),
  and `toolId`, `service`, `status` and the short session id go through the
  inline escaper. The tab title's scope has `?`, `#`, `/`, `\`, `%` and
  control characters replaced, since they would break the virtual-document URI.
- **One failure, one report.** The *A session…* list is read through
  `readSessions` in `src/activation/sidebar-views.ts`, the bare `sessionList` read, not
  `loadSessions`: the latter logs and notes a transport failure itself for the
  Sessions view, and the audit command's own error mapping would then report
  the same failure twice.
- **Rejected: the basename, or asking the Gateway.** A basename match is too
  loose and the Gateway has no file filter; a path match over the redacted
  params, labelled as one, was chosen.

## The audit chain

- **Summary row.** The Audit view's first row reads `<total> actions`, with
  the outcome counts as its description in the wording the rows already use (a
  zero count omitted, an unknown outcome key appended in the same form) and the
  top 10 services in its tooltip. `auditGetSummary` runs in parallel with
  `auditList`; a failed summary read omits the row and logs at debug, and the
  list still shows. A total of 0 omits the row. The row has no command.
- **Verify is the whole chain.** *Verify Audit Chain* calls `auditVerify({
  full: true })` under a non-cancellable progress notification. The default
  incremental verify is faster but advances a watermark on the Gateway, so the
  editor would change what the next CLI verify checks; the full verify is
  idempotent. **Rejected:** the incremental verify, for that reason. A break
  reads *Audit chain broke at row <id>: <reason>.*, with `?` and no reason
  when the Gateway gives none, mirroring *Verify Egress Ledger*.

## Shared rules

- **Documents, not views.** Approval history and tool calls open as read-only
  Markdown through the existing `openReadonlyJson` opener. **Rejected:** two
  more tree views in an already crowded container, for lists people
  read once and search; a document can be searched, saved and diffed.
- **One Markdown escaper.** `src/markdown-text.ts` holds the fence rule
  (`fenceFor`), an inline code span built on it, and one inline escaper that
  collapses whitespace runs, strips the characters `stripControls` replaces, then backslash-escapes
  `` \ ` * _ [ ] < > ! # | `` and a leading list marker (`-`, `+`, `N.`,
  `N)`). `src/sessions/text.ts` imports them, so the session export's title
  escape gained `|` and `N)`.
- **Errors.** Every command first says *Nimbus: not connected to the Gateway.*
  before any prompt. A `-32601` reads *this Gateway can't <verb> — update
  Nimbus*; anything else, including `ERR_AUDIT_FORBIDDEN_CLIENT` (shown as the
  Gateway's own message), reads *couldn't <verb>: <message>* and logs at warn.
  `noteTransportFailure` runs only for an error that is not a JSON-RPC reply,
  since a reply proves the transport alive.
- **No new settings.**

## Troubleshooter: index health

The connection troubleshooter's modal carries the index's health as its
`detail` (`src/connection/index-health.ts`, pure). Decisions:

- **Every read is bounded.** The ping is raced against 3 s (a timeout is a
  failed ping, *timed out after 3 s*); only after it succeeds do `diagSnapshot`
  and `diagGetVersion` run, in parallel, each against 3 s, with `indexMetrics`
  (3 s) as the fallback for a failed snapshot. Each read is optional — a
  missing method, a rejection or a timeout drops its lines and logs at debug —
  so the modal opens in about 9 s at worst, never the client's 135 s.
- **What it says.** One line always (items, sources with at least one item,
  embedding coverage, size), then a warning each for an empty index, coverage
  under 50 % (the percentage rounded down, so 49.6 never reads as 50), no sync
  in 24 hours (naming the newest, or *No source has synced yet*, skipped on an
  empty index), and pending consent requests — answered in
  the editor *or in the Nimbus CLI*, since against Gateway 7.1.0 the editor
  never receives them — and an info line when p95 search latency is over 2 s.
  A warning raises a connected report from `info` to `warn`; an empty or stale
  index adds *Show Connectors*. The stale-sync warning also fires when every
  connector is paused or disabled, or syncs on an interval over 24 hours; that
  is accepted, since the metrics carry no interval or pause state to tell the
  cases apart. The empty-index line quotes *"nimbus init"* rather than using
  backticks: the modal detail is plain text. The headline is unchanged, except that the
  version gains its 7-character commit when `diagGetVersion` gives one.
- **`formatBytes` keeps bytes as `B` below 1,024** (`512 B`, not `0.5 KB`),
  then base 1024 with one decimal up to GB; a value that one decimal would
  round to 1024.0 moves up a unit (`1.0 MB`, not `1024.0 KB`). A near-empty index reads as what
  it is.
- **Counts agree in number** (`1 source`, `1 consent request is`), where the
  spec's template wrote the plural.
- **An empty search points here.** In Search, only when the query parsed
  cleanly, no filter is active, the caller set no `emptyText` of its own and
  the Gateway returned no rows at all — not rows an `exclude` removed, which is
  *Find related* — the empty row reads *No results — "Nimbus: Troubleshoot
  Connection" shows the index's health.* Every other empty state keeps its
  text.

## The real-editor pass

The trust surfaces were driven on 2026-12-14 against Gateway 12.7.4: *Show
Approval History…*, *Show Tool Calls…*, *Verify Audit Chain*, the
troubleshooter's index health, and the Egress view showing the newest rows and
appending live. It found the oldest-first `egressList` read described under
*The view holds its rows*.
