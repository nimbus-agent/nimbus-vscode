# On call and incidents

Part of [Architecture](../architecture.md).

## On call from the editor (PR 1)

The on-call chip, *Show Who Is On Call* and the shift handoff read `oncall.now`
and `oncall.handoff`, both local-index reads that reach no model and write
nothing, so they sit outside the pre-flight gate. Nothing in `src/oncall/` is
logged beyond counts and error messages: a read names people.

- **The chip is always shown while there is schedule data.** Owner ruling: it
  reads *On call* when you are, else the person on call (or *N on call*), else
  *Nobody on call* on a warning background; hidden when disconnected, on
  `no_data` / `no_match`, with the setting off, or when the Gateway has no
  `oncall.now`. Rejected: showing the chip only for your own shifts, which would
  make a quiet rotation and a missing one look the same. Only `none_on_call` may
  say *Nobody*; an `ok` result with no shifts reads *On call: no shift listed*.
  The warning background belongs to `none_on_call` alone; staleness is the
  `$(warning)` icon, so a stale source never looks like an empty rotation.
- **`maxAgeMs` over a TTL.** The cache takes `get({ maxAgeMs })` rather than
  `drift-cache`'s fixed TTL: the 5-minute timer and a connector-config change
  pass `0`, so jitter never lets a tick find a 299,998 ms-old entry and skip a
  cycle; focus passes 60 s; *Show Who Is On Call* passes `0` and ignores the
  backoff. Every caller joins a read already in flight, and an epoch fence drops
  a read that began before a reconnect.
- **The last good read, for an hour.** A failed read backs off 30 s and is not
  cached, but the chip keeps the last good read, marked with a warning and a
  *Could not refresh* line, for up to an hour (`ONCALL_STALE_MS`, the Gateway's
  own staleness line), then hides. A chip that vanished on one failure would
  look exactly like the rotation having gone away. The chip is re-evaluated on
  every tick, so the hour's end hides it on time.
- **`formatWallTime`.** A shift end or start is in the future, where *in 3 h*
  is worse than the clock time: later today reads `18:00`, tomorrow
  `tomorrow 09:00`, further out `Mon 21 Dec 09:00`; a past time falls back to
  the relative form. A tab adds the ISO instant (`formatTabTime`).
- **The editor's own sentence for an `explicit` window.** The Gateway's reason
  for a window the user chose names CLI flags, so for `basis: "explicit"` the
  tab says *You chose this window* (and that it ends now when no `until` was
  sent) instead of repeating it.
- **Records absent versus `no_records`.** `records` is absent when the Gateway
  is older than 12.1, which does not send it to the editor: absent reads *not
  part of this handoff — update the Nimbus Gateway*, whereas `no_records` is an
  answer and reads as one. The two are never merged into "no incidents".
- **Handoff windows.** *Show On-call Handoff* sends `{}` (your shift, else the
  last 12 hours); *…for…* picks 24 h / 3 d / 7 d / *Custom…* / *For one
  service…*. Custom asks *From* and *Until* (empty means now), sends them
  trimmed, and on a `-32602` reopens the box the Gateway's message names with
  that message leading the prompt as well as set as the validation error
  (an editor does not run `validateInput` on a box's initial value, so the
  validation text alone was never shown until the user typed), rather than
  guessing a time zone. A
  `-32601` latches `oncall.handoff` until reconnect.
- **`mdLink` moved.** The link renderer that `src/branch/prereview.ts` kept
  privately now lives in `src/markdown-text.ts` beside `proseLine` and
  `plainLine`, since the handoff is its second consumer.
- **Reconnect and refresh.** The on-call cache — read, latch, backoff, last good
  read — belongs to the Gateway that produced it, so a reconnect clears it, and
  *Nimbus: Refresh Services* clears it with the catalog, deploy-check, flags
  and IaC drift caches.
- **The handoff says only what it can prove about you.** `HandoffShiftSection`
  has no `youAreOnCall`, so the tab says *You were on call in this window.*
  when `mine` is non-empty and *You are on call now.* when an `onCallNow` entry
  is `isMe`. With neither, an `ok` shift section carries no you-or-not-you
  sentence at all: `onCallNow` is capped at 10 and cannot prove a negative. On
  `no_match` the tab renders the shift section and the list of configured
  services and nothing else, since the Gateway answers the shift without the
  service filter and the other sections would read as "nothing happened" when
  they were never asked.

## Who is on call, by service

The context panel's Service section, *Show Who Is On Call for…* and an
incident row ask `oncall.now({ service })` for one service. Like the chip, it
reads the local index, reaches no model and writes nothing, so it sits outside
the pre-flight gate. The owner's two moments are "something is going wrong"
and "a client needs a change fast", so the answer sits where they already are,
with no pick first.

- **A read per service, not the chip's answer regrouped.** Grouping the chip's
  unfiltered shifts by their `serviceIds` / `serviceNames` was rejected: it sees
  only services PagerDuty links to a schedule, not the Gateway's own
  `[ci.service.<id>]` bindings, so many repositories would show nothing when
  there is an answer.
- **The cache.** `src/oncall/service-cache.ts`, beside the chip's: keyed by the
  exact string sent, 5-minute TTL, one read in flight per key, a 30 s backoff
  per key, at most 50 keys. It shares the chip's `oncall.now` latch, so both
  caches are cleared in the same place — on connect and *Refresh Services*
  (`dropServiceCaches`) and on disconnect, where the chip's own clear lifts the
  shared latch. The connection is checked before a stored read is reused. A
  `-32602` is logged there, once per read, since the panel's Service section is
  uncached and re-collected on every tick.
- **Exact and loose matches.** The Gateway's `resolvedVia` names the step that
  matched, not whether it matched by equality or containment (its
  `service_name` and `schedule_or_policy` steps fall back to "contains"). The
  editor decides: `binding` and `service_id` are exact; the other two are exact
  only when a returned shift (current or next) carries a name equal to the
  term, trimmed and case-insensitive. Anything else is **loose**, and is shown
  rather than hidden (the owner's pick), labelled with what it matched —
  `On call (schedule "Payroll primary"): Dana` — so a wrong match is visible at
  a glance; with no matching name to show it reads *loose match*. The
  Gateway's order (its `index/oncall-now-query.ts`): the first step that finds
  any shift wins — a `[ci.service.<id>]` binding whose id equals the term, a
  PagerDuty service id equal to it, a PagerDuty service name equal to or
  containing it, then a schedule or policy name equal to or containing it,
  all case-insensitive.
- **The panel line.** One sibling row after each of the first three services,
  counted apart from the deploy checks, awaited in `serviceSection` like them
  but for at most 2 s (`ONCALL_LINE_WAIT_MS`): a slow read leaves the line out
  and the section transient, and keeps filling its cache for the next tick, so
  a wedged Gateway cannot blank the owner rows until the client times out.
  `ok` reads *On call: <at most two names, then +N> (until <time>)* with
  *next: <name>*; `none_on_call` *Nobody on call for <service>* (a warning
  icon); `no_match` *No rotation matched to <service>*; a stale source adds
  *schedule data may be old*. `no_data`, an older Gateway, a disconnect and a
  `-32602` give no row — saying "no schedule" under every service is noise,
  and a `-32602` is the editor's bug, not news. Any other failure is a
  transient *Couldn't read who is on call*.
- **Names.** An e-mail-shaped or blank `userName` reads *someone (name not
  shown)*, in the panel and in both on-call tabs (the unfiltered tab gained
  this too); several such people read *N people (names not shown)* in the
  panel rather than collapsing into one; `userEmail` is never read. An unknown
  `resolvedVia` counts as loose in the tab as in the panel.
- **The incident entry.** A row whose `service` is a term the read accepts gets
  `.service` on its `contextValue`; the On-call brief's clause became a regex
  on `.pagerduty` so it still matches. The command is the palette's own
  *Show Who Is On Call for…*: the handler resolves the service from the view's
  last load by the row's id, never the payload, and a row no longer there falls
  through to the pick.

## On call from the editor (PR 2)

The Incidents view and its three tabs read `incident.list`, `incident.get`,
`incident.timeline` and `incident.findings`, the Gateway's own records, which
reach no model and write nothing, so they sit outside the pre-flight gate. The
On-call brief is the one model-backed part, and it is gated. `src/incidents/`
imports no `vscode`; the tree view is created in `src/activation/side-views.ts`.

- **The record is our header over the Gateway's Markdown, fenced.** The tab opens
  with a header built from `summary` (title, status, severity, source, times,
  the record and trigger-item ids, and a line when the triggering item has left
  the index), then the versions, then the command text, then the Gateway's
  `markdown` inside a `fenceFor` fence with the info string `markdown`
  (64,000 characters; the cascade's `markdown`, 8,000, under its own line).
  Owner ruling: **not live Markdown.** A stored record quotes titles, URLs and
  messages from PagerDuty, Sentry and chat, and rendered, its links and images
  would be clickable and fetched; a fence shows exactly what the Gateway
  stored. Rejected: rendering `record.record`, which the client types as
  unknown, so there is nothing checked to render from (a client ask in
  `docs/ROADMAP.md`). The cascade is read only as a string `markdown`; any
  other shape, or `{ status: "unavailable" }`, shows nothing.
- **Remediation is command text** (on Gateway 12.13.0 or later the record tab
  also lists proposals, read without storing: *Remediation proposals in the record tab*).
  Owner ruling. The Gateway **stores** each proposal row as it lists them, so a
  read that looked harmless would write on the Gateway from a tab opening. The
  record and timeline tabs instead show `nimbus incident remediate <id>` and its
  `--pick N --dry-run` form as two fenced `sh` lines (a fence, so a
  triple-click copies one command), for an id of the form `inc_` plus 16 hex
  digits; any other id shows a sentence and no command. The placeholder is a
  bare `N`, and the prose says to replace it: the earlier `<n>`, pasted
  unedited, made a shell read `<n> --dry-run` as redirections and create or
  overwrite a file named `--dry-run`. The editor never runs
  either. `egress-choke-point-features.test.ts` fails if `incident.proposals` is named
  outside `proposals-client.ts`, and `IncidentsClientLike` simply lacks it.
- **Two list reads, one status decided after the merge.** `incidentList({ open:
  true, limit: 200 })` guarantees every open record appears however many closed
  ones are newer; `incidentList({ limit: 50 })` supplies the recent closed
  ones; they merge by id. The reads answer separately (with nothing open, the
  first says `none` while the second says `ok`), so the load's status is
  decided once: either read failed or latched, and the whole load fails rather
  than half a list that looks complete; `no_data` only when both say it;
  `none` when the merge is empty. A last row says when the open read returned
  its 200. `unknown`-status records sit in *Recently closed* and read *status
  unknown*, never counted as open or closed.
- **The host holds the row map.** A row's command argument is only `{ id:
  "incident:<id>" }`; the view keeps a map from that id to the summary of its
  own last load, and `resolve` returns nothing for an id it did not produce, so
  a forged or stale argument cannot name a record. With no usable row the
  commands fall back to a Quick Pick over the last load (open first), loading
  first when there is none; *Pick an incident* is its placeholder. Rows have
  stable ids so a refresh does not collapse *Recently closed*.
- **The 2 s reuse.** A command that loads rows (`ensureLoaded`) asks the tree to
  render. For `RENDER_APPLIED_MS` (2 s) the tree shows that load instead of
  reading again, so what is on screen and what the row map holds are the same
  load; later, or after *Refresh*, it reads as usual. Loads take a sequence
  number and an older one landing late is dropped.
- **Refresh only while visible.** On connect, on *Refresh*, and every 5 minutes
  while the view is visible, from `onDidChangeVisibility` on the view
  `createTreeView` returns (a registered provider has no such event). Nothing
  polls while it is hidden or collapsed.
- **And when the Gateway says so.** `incident.assembled` (client 0.31.0) says a
  record was created or got a new version. A visible view re-reads once a burst
  has been quiet for 500 ms; a hidden one only remembers, and reads once when it
  is next shown. The event's payload is not used, so the two list reads stay the
  only source of rows, and it raises no notification. The 5-minute refresh stays:
  switching advisory mode sends no event, and an event can be missed.
- **A replaced client is not asked again.** A command remembers the client its
  incident came from. If the connection has been replaced by the time it reads,
  or a failed read's client is no longer the current one, it says *The Gateway
  connection changed while incidents were loading — try again.* and neither
  latches the failure nor re-sends the id to another Gateway. Only the read
  sits in the `try`, so a render or open failure is never offered *Retry* for a
  request that already succeeded. An `-32601` latches that method; the
  forbidden-client token (`ERR_INCIDENT_FORBIDDEN_CLIENT`) latches all four,
  both until reconnect; `ERR_INCIDENT_NOT_FOUND` says the Gateway prunes old
  records.
- **Wording the code chose.** The progress titles are *Reading the incident
  record…*, *…timeline…* and *…findings…*; a failed read is *Nimbus: could not
  read the incident record: …* with *Retry*. The timeline puts the Gateway's
  `notes` first, under *What this timeline may be missing:*, since they change
  how the rest reads. Findings are the open radar, 500, filtered by the
  extension case-insensitively on `service` when a row has one; a row without
  a service lists every finding and says why.
- **The brief's refusals, told apart.** Its own handler, not `contain`, which
  offers *Retry* on everything. The three `ERR_ONCALL_*` tokens are matched on
  the token alone, and the Gateway's message for them is logged and never
  shown, because it tells the user to pass `--incident`, a CLI flag the editor
  has not got. Each offers *Choose an Incident…*, which reopens the pick and
  sends again through the gate. With an `incidentId` sent, a
  `ERR_ONCALL_NO_ACTIVE_INCIDENT` reads *That incident is no longer in the
  Nimbus index.* (the incident was chosen, so "no active incident" would
  mislead); with a service, *No active incident on <service>…*; with `{}`, *No
  active incident is assigned to you…*. The identity warning
  names `me_person_id` under `[user]` and `"nimbus people list"` in **plain text**: a
  notification does not render Markdown, so backticks would show as backticks.
  A `-32601` latches `agents.oncall` and is said **before** the pick and the
  gate, so no preview is shown for a call that cannot run; a timeout says
  *did not answer within 2 minutes* with *Retry*.
- **The lazy client and the `"brief"` kind.** `gateOncallBrief` takes a
  `getClient` rather than a client, awaits the gate's check, and only then
  resolves the live one, as `gateCheckedAskStream` and the pre-mortem do, so a
  reconnect during the pick or the preview sends through the new client and
  `GatewayNotConnected` is reachable. Not an entry in `gateRawBriefs`, which
  captures one client. It sends under the existing `"brief"` kind (its skip key
  is the briefs'), with a 120 s timeout since the lanes plus a synthesis pass
  can outlast the client's 30 s default. The preview is
  `JSON.stringify(params, null, 2)`, exactly what is sent; `{}` adds an
  omission saying the Gateway may run `git config user.email` on its machine.
  `sinceMs` is never sent, and `incidentId` and `service` never together (each
  pick builds one shape).
- **The trigger item's id, not the record id.** `agents.oncall` takes the
  PagerDuty *item* id (`triggerItemId`); `incident.get` takes the record id.
  The row map therefore hands the brief `triggerItemId`, and only rows whose
  `triggerService` is `pagerduty` with a non-empty item id are offered the
  brief or listed in its pick (`contextValue` `nimbus.incident.pagerduty`). A
  row the map does not know falls back to the pick.
- **The brief renders from structure.** The Gateway's synthesis text is not
  used, as for every other brief. Freshness leads, because it qualifies
  everything below it, and always ends with *The incident's status is as
  PagerDuty last reported it to the index.* Sections: *Incident* (and why this
  one was chosen), *Who is on call*, the service-mapping line, *The last
  deploy before it opened* (always *Timing only — not shown to have caused the
  incident.*), *The change in it*, *Its CI run*, *Chat about the service*,
  *Earlier incidents*, then a cut-for-length line and the gaps footer. The
  on-call section reads `none_on_call` as *Nobody is on call for this service
  now, by the indexed schedules.* and `no_match` as *No indexed schedule covers
  this service.*; a shift has no start time or services in this shape, so a
  shift line carries a name (*you* for `isMe`), schedule or policy, level and
  *until* only. An unbound service says the deploy, change and CI lanes are
  empty by construction. People are counted, never listed, and every link goes
  through `safeExternalUrl`.
- **Not offered on the context panel.** The brief's `BriefContext` is
  `"incident"`: it needs an incident, a service or your identity, none of which
  is an editor path, and `offerFor` returns nothing for it, so the panel never
  offers it on every file.
- **Why a tenth view, and what was rejected.** Incidents are something a user
comes back to, so a Quick Pick alone was rejected; a group inside *Your branch*
  or the Agents view was rejected because neither is about incidents and each
  already has its own cadence. The palette commands still fall back to a Quick
  Pick when run without a row.
- **The brief's incident is picked, not typed.** Rejected: an input box for an
  item id. Nobody knows `pagerduty:Q1X2…` by heart, and the `inc_…` id they can
  see is the wrong one for `agents.oncall`. The pick is *Incidents assigned to
  me*, the open PagerDuty incidents from `incident.list`, then *A service…*.
- **No gate kind of its own for the brief.** Rejected, as for the team-day
  briefs: unlike the pre-mortem it writes nothing, and the no-parameter shape's
  `git config user.email` is a local read on the Gateway's machine, neither
  egress nor a write, which the preview already says.
- **Nothing here opens a terminal, even to type a command.** The agent-kit hint
  types its command without running it; the incident tabs do not even do that.
  `remediate` and `undo` are consent-gated actions that only a person at the
terminal may approve (the CLI refuses `--yes` on purpose), and the rest of the
owner-write family (`incident.investigate`, `assemble`, `remediate`, `dryRun`,
  `undo`, the runbooks, the advisory switch) is refused by the Gateway to an
  `editor` connection and not typed by the client. `egress-choke-point-features.test.ts`
  keeps `createTerminal` and `sendText` out of `src/incidents/`.

### More of an incident

Three read-only commands beside the record, timeline and findings tabs, all local
records that reach no model and write nothing, so outside the gate:

- ***Show an Earlier Timeline…*** (`nimbus.showIncidentTimelineVersion`, the row
  menu and the palette): `incident.get` for the stored versions, then
  `incident.timeline({ id, version })`. The pick offers integer versions below
  the record's current one, deduped, newest first, with when each was assembled —
  the first version is what the pager knew. One version reads a message, not a
  pick. The versions belong to the Gateway that answered, so a connection
  replaced before the pick stops there. A `-32602` on the versioned read — a
  version pruned between the two reads — says that version is no longer stored,
  never that the record is gone, and never the Gateway's text. The tab title
  takes the version the Gateway answered.
- ***Show Incident Findings, Cleared Too*** (`nimbus.showIncidentFindingsAll`, the
  title overflow and the row menu): `incident.findings({ all: true, limit: 500 })`,
  open findings first as before, then `## Cleared`, grouped by kind, newest
  cleared first, each with when it cleared. A finding without `clearedAtMs` counts
  as open.
- ***Show Open Cascade*** (`nimbus.showIncidentCascade`, the title overflow):
  `incident.list({ open: true, cascade: true, limit: 200 })` into
  `Incident cascade.md`. Four outcomes are told apart, and only a non-empty list
  opens a tab: no incident source, a Gateway that sends no `groups` key, `null`
  (it could not read the open records) and none. A group is rendered from its
  structure (typed in client 0.32.0, whose guard refuses a malformed one): the
  root candidate's title, how the group was ranked, then each incident with its
  service, source, open time and *Why*, in fixed words per reason kind, at most
  50 groups of 50. The words are the Gateway's: *root candidate*, never *cause*.
  An unknown role, relation or reason is kept as text or left out. What a member
  leaves out comes from the same read's record. Every Gateway string has its
  addresses replaced, is one escaped line and never starts a line or a list item,
  since `escapeInline` does not escape a `~~~` fence. The list reply does not say
  when the Gateway left the oldest incidents out (over 500 open), so the tab
  always does. Before 0.32.0 the groups were untyped and the tab guessed the key
  naming the incidents, wrongly. Rejected: cascade groups as tree rows.

### Advisory status and incident debt

Two more reads (client 0.27.0), both local state and no model, so outside the gate.

- **Advisory mode refuses running, not listing.** `incident.advisory` refuses a
  remediation run and an undo; `remediate` and `--dry-run` still work. So the
  record and timeline tabs (the earlier-version one too) keep both command lines
  and add *Advisory mode is on: running a remediation is refused until `nimbus
  incident advisory off`.* Each tab reads the status itself beside its own read,
  so a switch flipped at the terminal shows without a view reload (checked
  against the demo on 2026-12-21). The Incidents view reads it with each load,
  whatever the list's status, and puts *Advisory mode is on: remediation is
  refused* first. Only `true` claims anything: off, `ERR_REMEDIATION_UNAVAILABLE`,
  a failure or an older Gateway (`-32601`, latched apart from the incident reads)
  shows nothing. Switching it stays at the terminal; `incidentAdvisorySet` appears
  in no file under `src/`.
- ***Show Incident Debt…*** (`nimbus.showIncidentDebt`, palette and the Incidents
  title overflow, `src/incidents/debt.ts` + `debt-commands.ts`): code tied to
  several incidents and untouched for a long time. The Gateway runs `git log` over
  its own roots, so the pick says so, and the call waits 120 s (each root can cost
  three 30 s `git` calls). `since` must exceed `untouched` or the Gateway answers
  `none` (`window_too_short`), so the windows are *Last 90 days*
  `{ since: 90, untouched: 30 }`, *Last year* `{}` and *Last 2 years*
  `{ since: 730 }`. The tab names each symbol, its file **and root** (so one
  relative path under two roots is not confused), its incident count, last touch
  (or *before the history read*) and incident titles, escaped with addresses
  replaced; the Gateway caps titles at 10, so *N more* is `incidentCount −
  incidents.length`. Gaps show their detail, not the category, which is the
  Gateway's internal code (its CLI omits it too). A file is text, not a link: its
  root is on the Gateway's machine. *Go to Incident Debt Symbol…*
  (`nimbus.goToDebtSymbol`, `debt-file.ts`, also offered after the tab when a
  listed file is here) opens one from the last result, sending nothing: the root
  must be a local absolute path (on Windows with a drive or UNC, since `/app`
  would mean the current drive), the path pass `safeRepoPath`, and the resolved
  target be a regular file inside a window folder, checked again at the click. A
  secret-named file is refused, as Related rows refuse it, and one folder calling
  it secret is enough. The result has no line, so the cursor goes to the name's
  first declaration, else its first mention, else the top. The refusals are classified in the debt command itself and
  latch only debt: `ERR_DEBT_UNAVAILABLE` information, `ERR_INCIDENT_FORBIDDEN_CLIENT`
  and `-32601` warnings.

### Remediation proposals in the record tab

`incident.proposals` stored each proposal as it listed it, so until 12.13.0 the
editor never called it and the record tab showed only the
`nimbus incident remediate` lines. Nimbus#2483 added `store: false` (and makes an
editor's call never store); the record tab now lists the proposals on 12.13.0 or
later, read with exactly `{ id, store: false }` — the version gate and the flag
both, so neither alone stands between opening a tab and a write. A result with no
`derived` list means the Gateway stored them anyway (the gate was wrong); the tab
says so and asks for an update rather than showing them.

- The read runs only after `incidentGet` returned a record, in the same progress,
  under a 30 s race with its timer cleared and a late rejection swallowed; a
  failure is one sentence in the tab, never a notification, and `-32601` latches
  the method until reconnect.
- Three groups: *Stored* (newest first, with a `--pick <prp_id> --dry-run` line
  for a well-formed id), *Not stored yet* (what running `remediate` would store;
  no reversibility, which the Gateway does not derive — a Gateway ask), and *Could
  not be proposed*; 50 rows each with *N more*; every Gateway string escaped with
  addresses replaced, each input fenced JSON cut at 2,000.
- The terminal section's wording switches to the `prp_` ids shown above; the
  advisory sentence stays the tab's own, once.
- The method is named only in `src/incidents/proposals-client.ts`, every call
  there sends `{ id, store: false }`, and only `commands.ts` imports it.
