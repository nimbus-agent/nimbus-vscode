# Your team and your day

Part of [Architecture](../architecture.md).

## Your team and your day (PR 1)

*My standup* (`agents.standup`), *My contribution record* (`agents.negotiate`)
and *How are our services doing?* (`agents.excellence`) are three more gated
briefs, from the palette and the Agents view. They reach a model, so each shows
the pre-flight preview first. `src/briefs/team-day-commands.ts` holds the three
flows over injected deps; the picks and the preview's meta are pure
(`self-window.ts`, `excellence-input.ts`), and each tab is rendered from the
structured brief, never the Gateway's prose.

- **The `"brief"` kind, no kind of its own.** The three send under the existing
  `"brief"` kind, so *Always send Agent Briefs here* covers them with the other
  briefs. Rejected: a kind of their own, as the pre-mortem has. The pre-mortem
  writes on the Gateway; these three only read, and the preview already says
  what leaves, so a second skip key would only add a prompt for the same
  decision.
- **A lazy seam, not `gateRawBriefs`.** `gateTeamDayBriefs(getClient, gate,
  withProgress)` has the shape of `gateOncallBrief`: the gate's check first,
  then the live client, else `GatewayNotConnected`, with `timeoutMs: 120_000`
  since synthesis can outlast the client's 30 s default. `gateRawBriefs`
  captures one client, and every flow here opens a Quick Pick before the gate,
  so a reconnect during the pick would send through a closed client.
- **Wire objects built from named fields.** Each wire object is assembled key
  by key, never spread, so a caller's extra key cannot reach the Gateway and the
  preview is the exact bytes sent. The contribution record's params type
  (`NegotiateSelfParams`) is `{ sinceMs? }` and nothing else: the client's type
  also takes a `personId`, which would ask for a colleague's record, and the
  extension never sends it. **A colleague's `personId` is never sent**, so the
  record is only ever about you, and a result the Gateway marks `isOther` is
  not opened (*Nimbus returned a contribution record about someone other than
  you…*). A contribution record about a colleague stays at the terminal.
- **The window picks.** Each flow asks for a window (service health asks for
  its scope first and its window second), Enter on the first item being the
  Gateway's default: the standup *Last 24 hours*, *Last 3 days*
  (covers a weekend), *Last 7 days*; the contribution record *Last 90 days*,
  *Last 6 months*, *Last 12 months* (the Gateway's 365-day ceiling); excellence
  *Last 30 days*, *Last 7 days*, *Last 90 days* as `windowDays`. A custom
  duration box was rejected: nobody types milliseconds.
- **The two `sinceMs`.** The standup's result carries `query.sinceMs` as an
  **absolute** cutoff; the contribution record's carries the **duration**.
  Rendering the second as a date gives *since 1970*, the first as a duration a
  window of 56 years, so each renderer reads its own.
- **Excellence's scope comes from the catalog.** One pick over `servicesList`
  (the shared 5-minute catalog): *All declared services*, the repository's
  declared services, the other declared services, then **teams** derived from
  the catalog's owners, most services first, at most 50. Only `declared`
  services are offered, since the Gateway refuses any other. A team is a string
  read from an owner's value, never typed by the user, and a value shaped like
  an e-mail address is never listed as a team or shown as an owner. A catalog that
  cannot be read still offers *All declared services*, with the reason.
- **A refused service reopens the pick.** The catalog's `declared` can lag the
  Gateway's `nimbus.toml`, so the Gateway may answer `-32602` *is not a declared
  service*. The message offers *Choose a Service…*, which reopens the scope pick
  (the catalog read again). The refused service is marked undeclared for the
  rest of that run, so it is left out as a service while its owners still count
  toward their teams.
- **Gateway notes that name a terminal flag.** `withoutFlagAdvice` finds a gap
  whose detail or remediation says to pass `--person`, `--service` or `--team`,
  none of which the editor has. The first such note becomes `FLAG_NOTE` (*The
  Gateway left a note that refers to a terminal option; it is in the Nimbus
  log.*), later ones are dropped, and every original is logged at info, one line
  each.
- **Unknown is not zero.** A missing or non-numeric count reads *unknown*; a
  lane that failed reads *could not be measured*, with the data gaps saying why.
  Neither is ever drawn as `0`, which would read as a quiet week.
- **The security lane is named, not counted.** The Gateway counts open security
  findings only for its owner's local CLI, so the excellence tab says that part
  was withheld, with the Gateway's reason. A Gateway that sends no lane gets no
  section, and a measured lane says only that it was measured.
- **No e-mail addresses in names or owners.** A name, a display name or an
  owner shaped like an e-mail address is never shown (`src/email-shaped.ts`; a
  person's name falls back to *you*). A review author's name is held to the same
  rule on every *Your branch* surface — the reviewer rows, the thread rows, the
  walkthrough card, the text the review actions send (and so their preview) and
  the draft-reply buffer's file name — through `reviewerLabel` in
  `src/people/known-people.ts`: an address, or a blank name, reads *a reviewer*
  (*A reviewer* where it opens a line or sentence), once, in `REVIEWER_FALLBACK`;
  it replaces the old *unknown reviewer*. An owner that is **only** an address is
  counted: *N owners listed by e-mail address*, after any named owners. Free
  Gateway text is not screened and can contain an address: gap notes, lane
  reasons, evidence titles, catalog errors and the briefing body.
- **Who you are.** The briefs resolve you differently, and the tabs say so rather
  than printing *nothing happened* over *Nimbus does not know who you are*. The
  **standup** and the **On-call brief** use `me_person_id` under `[user]`, then
  `git config user.email` on the Gateway's machine, and never the OS user name.
  The **contribution record** adds a third step, the OS user name matched against
  an indexed GitHub login, and reads `me_person_id` only on Gateway 12.14.0 or
  later. Its unresolved sentence names that version rather than asking the
  Gateway for its own: the tab is the same on both, and the git address works on
  either. The Gateway's own `missing_user_identity` gap is kept out of the tab
  and logged, since the sentence already says what to do. An `os` source is
  described as a guess, and an override id with no person row says a section may
  be empty for that reason.
- **The standup's own refusal.** `ERR_STANDUP_IDENTITY_UNRESOLVED` is matched on
  the token alone, before any code; before Gateway 12.14.0
  its message named `[user] mePersonId`, which that parser ignores (the key is
  `me_person_id`), so the extension's
  warning replaces it and the Gateway's text is logged at info only.
- **The Phase 7 correction.** The On-call brief's identity warning and its
  *Incidents assigned to me* detail said `[user] mePersonId`, and the detail
  offered an OS user name tier; both were wrong for 12.7.4. They now name
  `me_person_id` under `[user]`, and the second drops the OS tier. The `{}`
  omission (*The Gateway looks up who you are itself; it may run git config
  user.email…*) is now the one `SELF_LOOKUP_OMISSION` shared by the standup,
  the contribution record and the On-call brief's `{}` arm; service health
  is not about you, so it has none.
- **Tabs.** Each opens `Nimbus — <label>.md` (the catalog's label), read-only,
  with no H1: the title is the tab's. Third-party text goes through the shared
  escapers and every link through `safeExternalUrl`; no local directory path is
  pasted.
- **Errors and logs.** Only the gated call sits in the `try`, so a render or
  open failure never offers *Retry*. A `-32601` latches that method until
  reconnect and is said before the pick and the preview; a timeout reads *did
  not answer within 2 minutes* with *Retry*. Every failure logs the method and
  the JSON-RPC code; the Gateway's message is logged, at info, only for the
  errors the extension maps (the standup refusal, the undeclared service, a
  rejected request), since an unmapped message is third-party text.
- **Not offered on the context panel.** The new `BriefContext` members `"self"`
  and `"serviceScope"` return nothing from `offerFor`: nothing in the file being
  read supplies them, and excellence's team arm and window cannot be asked there.
- **Rejected scope and window shapes.** For excellence's scope, services only
  was rejected: *how are my team's services doing* is the question the `team`
  parameter answers, and the owner strings it matches are already in the
  catalog the extension holds. A team typed into a box was rejected too: the
  Gateway matches `team` exactly after trimming it, so a typo answers *no
  services*, which reads as a fact about the team. For the standup's window, no
  pick (always the Gateway's 24 hours) was rejected because on a Monday it
  misses Friday. The pick's three choices cover a day, a weekend and a week.
- **`"serviceScope"`, not `"service"`.** The new `BriefContext` member is
  separate because the context panel's `"service"` brief commands take a `{
  service }` argument from the panel (`src/context/protocol.ts`), and
  excellence's scope has a team arm and a window that the panel cannot supply.
- **DORA is not measured for every service in scope.** Without a single
  `service` in scope (a team, or all declared services) the Gateway measures
  DORA only for the most active services, at most three. The excellence tab
  says so under *DORA*; with none active it says DORA was not measured for any,
  rather than listing unknowns per service.

## Your team and your day (PR 2)

*Show Morning Briefing*, *Show Earlier Briefings…*, *Show a Tour…* and *Show
Person* are four commands over three reads of the local index:
`briefing.latest` / `list` / `get` / `status`, `tour.plan` and `people.get`.
None reaches a model or writes, so none is gated. `src/briefing/`, `src/tour/`
and `src/people/` each hold a one-interface client seam, pure renderers and a
`commands.ts` over injected deps, with no `vscode` import.
`test/unit/egress-choke-point-features.test.ts` checks that no file under the three
imports `egress/gated-client`, makes a gated call or an `agents*` call, or
touches a terminal (`createTerminal`, `sendText`).

### The morning briefing

- **Read, never run.** The editor never calls `briefing.runNow` (owner ruling
  2026-12-15): it composes and stores a new run and may raise a desktop
  notification. The client does not type it, `BriefingClientLike` has no slot
  for it, and `test/unit/egress-choke-point-features.test.ts` fails if either
  spelling of the name appears anywhere in `src/`. The tab ends with `nimbus briefing now` as text to
  run at the terminal and says why the editor does not run it.
- **Nothing polls.** Each command reads when run. There is no timer, focus
  listener, chip or context-panel signal.
- **A notice only when asked for (owner ruling 2026-12-23).** With
  `nimbus.briefing.notify` on, the Gateway's `briefing.ready` event raises *Your
  morning briefing is ready.* with *Show*. It is off by default because the
  Gateway can already raise its own desktop notification for the same briefing,
  and every open window shows its own. The event's headline, counts and run id
  are dropped where the subscription is made, so none is shown or logged. *Show*
  reads the latest run rather than the event's: no id is held, so a click after a
  reconnect or a newer run is still right, and one notice at a time is enough.
  Events are not replayed, and nothing reads on connect to make up for one.
- **Our header, the Gateway's Markdown fenced.** The briefing's Markdown
  restates mail subjects, calendar entries and ticket titles. The Gateway
  hardens them, but that is the Gateway's rule, not one this extension can
  test. So the header is built from the typed run — `# Morning briefing`, when
  it fired and whether by schedule or by hand, the headline, the eight counts
  in a fixed order (a zero kept, a missing count *unknown*) and *Built from the
  local index, as of each source's last sync, without a model.* — and the
  Markdown follows under *As the Gateway composed it:*, through
  `stripLineControls(…, 64_000)` in a `fenceFor` fence computed on its output.
  Rejected: live Markdown, as Phase 7's incident record rejected it.
- **Freshness.** A run from another local date says *This briefing is from
  <weekday date time>, not today.*; *Show Morning Briefing* adds a later run
  that did not succeed (*A later run, 2h ago, failed: …*), and both add when
  the next is due. `briefingLatest` and `briefingStatus` are read in parallel;
  a failed status read is logged and only drops these lines.
- **No successful run is a message, not a tab.** By status: a demo Gateway, the
  `[briefing]` section off (named in plain text, since a notification draws no
  Markdown), the last run skipped or failed with its time and error, else *No
  briefing has run yet.* with the next due time when known. A run that
  finishes between the two parallel reads leaves `briefingLatest` empty while
  the status records a successful last run; then the latest is read once more,
  through the same client, and opened if it is there now. If it is still empty
  the message says the last run succeeded but the Gateway sent no briefing for
  it, never *has run yet*. One re-read, no loop.
- **Earlier briefings.** `briefingList({ limit: 30 })` into a Quick Pick,
  newest first, labelled by `formatLocalDateTime` (*Mon 14 Dec 07:30*):
  `formatWallTime` reads any past time relatively, which would label every
  Monday *2d ago*. The pick's item carries the run id the list returned, and
  `briefingGet` is sent only through the client that listed it: a reconnect
  between the list and the click says *The Gateway connection changed* rather
  than sending one Gateway's id to another. `ERR_BRIEFING_NOT_FOUND`, a run
  pruned in between (matched by token before the code, though it arrives on
  `-32602`), says how many days the Gateway keeps briefings and reopens the
  pick, read again. A picked run that did not succeed says so under the
  header (*This run failed: …*), its status through the same word rule as
  the later-run line and its error escaped and cut at 500, left out when
  blank; the later-run line stays a separate thing, about a different run.
- **One latch for the namespace.** A `-32601` on any `briefing.*` method
  latches all four, since the namespace is present or absent as a whole.

### The tour

- **Aimed at this folder when the Gateway can, and said so.** Folder 0's path
  goes as `root` when it is a `file:` folder (client 0.29.0); a Gateway that
  honours it scopes *Why this code exists* and *Who owns this code* to it and
  echoes `root`, and the tab then names that folder, in inline code, as what
  those two steps are about. A plan with no `root` (no folder open, or an
  older Gateway that ignores the parameter) gets the original statement: the
  first step picks code from the first configured root with indexed code, and
  the rest read the whole index (owner ruling 3). A folder under none of the
  Gateway's configured roots is refused with `data.code`
  `ERR_TOUR_ROOT_NOT_CONFIGURED`; that is said as information, not an error,
  with *Show the Whole-Index Tour*, which plans `{}`. It is neither latched nor
  retried, and the path is never logged.
- **Everything it returns.** The Gateway's three steps, then `more`
  under *More, if you want them:* and `skipped` under *Not in this tour:*,
  numbered on, so every step the Gateway found is in the tab and there is no
  size prompt. Each title and reason is escaped: the on-call step's reason is an
  incident title from PagerDuty or Jira, others carry a symbol name. `args` is
  never read; `command` is the Gateway's one rendering of it.
- **The command rule is an allowlist.** Every command is text to copy, never
  run, in a fenced `sh` block so a triple-click copies exactly the line. It is
  shown only when, after `stripLineControls`, it is one line starting
  `nimbus ` and:
  - outside double quotes, every character is in `[A-Za-z0-9._\-/:+@= ]`
    (ASCII space only), and no word starts with `@` (a PowerShell splat) or
    `=` (zsh's EQUALS expansion);
  - a quote wraps a whole word: an opening quote only starts a word, and a
    closing quote is followed by a space or the end of the line, because
    PowerShell starts a new token right after a closing quote, so `""@env:VAR`
    would splat;
  - a backslash appears only inside a quoted argument that starts with an
    `X:\` drive path, so both the Gateway's doubled-backslash form and single
    backslashes are accepted for `nimbus why "C:\Users\Dana Ruiz\a.ts" --line
    3`, while a UNC path, a POSIX path with a backslash, a bare backslash and a
    quoted argument ending in one are not.

  Anything else reads *This step's command is not shown: it holds characters a
  shell would expand. Run `nimbus wow` at the terminal to see it.* Rejected: a
  denylist of `` ` ``, `$`, `%`, `!` and `\"`, the spec's first rule. It missed
  PowerShell's smart quotes: U+201C, U+201D and U+201E close a `"…"` string
  there, so a Gateway-quoted argument holding `“ ; hostname ; ”` ran
  `hostname`. The cost of the allowlist: the Gateway leaves an argument inside
  its own safe set unquoted, so an unquoted Windows path (`C:\repo\a.ts`) is
  hidden, which on Windows is usually the `why` step. Always quoting a path
  holding a backslash is a Gateway ask. The `why` step's absolute path is the
  user's own, in a tab on the same machine, so it is shown.
- **Errors.** `-32601` latches *no tour* (7.31 or later, or no local index);
  `-32603` says the Gateway has no local index; `-32602` shows the message,
  or *Nimbus could not plan a tour.* when it is blank; anything else *Nimbus
  could not plan a tour: …* with *Retry*. A failure that arrives after the
  connection was replaced says *The Gateway connection changed; run the
  command again.* and is neither latched, logged nor retried; so does a plan
  that arrives after it, which is not rendered. The Gateway's message reaches
  the log as one line of at most 500.

### The people card

- **A tab, not a hover.** Rejected: a hover. A *Your branch* reviewer row's
  tooltip is resolved when the tree renders, so it would cost a `people.get`
  per row nobody hovers, and each `people.get` counts the person's items with
  a full table scan (the `item` table has no index on `author_id`). A hover on
  a brief tab would need a new hover provider, and so a new `vscode` importer.
  The card is a read-only `Person — <name>.md` tab, opened by *Show Person*
  from a reviewer row's context menu or the palette, one read per click. It is
  not on the blame hover either: the hover holds a name and an address, never a
  person id, and an author→person lookup is a Gateway ask (owner ruling 1).
  Measured in the F5 round of 2026-12-15 on Gateway 12.7.4: a `people.get`
  for a person with 473 items took about 120 ms (three reads, 114–122 ms), and
  the card opened about 1.3 s after the pick.
- **The registry is exactly owner ruling 1's set.** `known-people.ts` holds
  the people the editor already has a person id for in this window, from three
  sources, each replacing its own entries on every update so the set is what
  the user last saw: the reviewers of the newest *Your branch* load (a load
  with no reviews replaces them with none), the resolved owners of the newest
  *Who owns this?* (`resolved: true`, of the target and its parent directory
  only, handed on only after the tab opened, and not at all when the
  connection changed since the brief was sent, since the reconnect has cleared
  the registry), and *you* from the newest
  standup or contribution record. Deduped by id, first label kept, at most 50.
  The palette's *Show Person* is a Quick Pick over it, grouped by source, under
  the search below; with nobody in it, the search box opens at once. Rejected: an input box for
  an id (nobody types an opaque hash).
- **A search, only when typed.** Owner ruling 2026-12-23, widening the one above:
  *Search everyone in the index…* sends what the user typed to `people.search`
  (client 0.32.0), 25 matches at most, since the Gateway counts each match's
  items with a full scan. The matches are sorted by name (the Gateway orders by an
  opaque id) and shown with their GitHub, GitLab and Slack handles and item count;
  a match on an address does not say so. A match is a whole person, so the card
  opens from it with no `people.get`, and matches go in neither the registry nor
  the cache. The query may be an address and a Gateway message may repeat it, so
  neither is shown or logged. A reply from a replaced connection is dropped.
- **Which ids are sent.** `isSendablePersonId`: 1–256 characters, no
  whitespace, control or format character, and not a `git:` alias, which
  embeds an address and is not a person id. Anything else is never sent or
  registered.
- **The cache, misses included.** `person-cache.ts` keeps a person 10 minutes
  and a `null` (no such person) 10 minutes too, since each miss is a full scan
  and person rows change on sync and link, not by the minute. At most 200,
  least recently used dropped first; a second read for an id in flight joins
  it; failures are not cached. `clear()` unregisters in-flight reads, so one
  that started before a reconnect still settles for its caller but is not
  stored.
- **What the card shows.** The display name (else *A person with no name
  recorded*), the GitHub, GitLab and Slack handles in inline code, the other
  six services by name only (their ids are opaque account numbers), whether
  the accounts are linked, the item count, the person id and *Nimbus does not
  show e-mail addresses.* `canonicalEmail` and `metadata` are never read; a
  sentinel test asserts neither reaches the tab, its title or the log.
- **E-mail-shaped ids and errors.** An e-mail-shaped person id is sent but
  never shown: the card says *The person id is not shown: it looks like an
  e-mail address.*, and an unsendable one is not shown at all. A Gateway error
  message that is e-mail-shaped, or contains the id that was sent, is neither
  shown nor logged; the user sees *Nimbus could not read that person.*, as
  they do for a blank `-32602` message. A failure that arrives after the
  connection was replaced says *The Gateway connection changed; run the
  command again.* and is neither latched, logged nor retried, as the tour's.
- **The reviewer row map.** A reviewer row whose author has a sendable id gets
  `contextValue: nimbus.branch.reviewer` and the id
  `nimbus.branch.reviewer:<connection generation>:<reviewId>`, keyed on the
  review as the view's other rows are keyed on what they show, never on
  position. Its rows and the view's `row id → person` map for that load are
  built in one pass, so the two cannot disagree, and the row's label and its
  person's share one name: an e-mail-shaped, blank or invisible-only name
  reads *a reviewer* on both. *Show Person* reads the
  person only from that host-held map of the last load, looked up by the
  argument's own `id` and never from a payload; a row the map does not know
  opens the pick. The generation is bumped, and the map emptied, by the view's
  `connection.onState` subscription, so a row from before a reconnect misses
  the new map even when the new load holds the same review, and the previous
  Gateway's person id is never sent to the new one. Rejected: a load
  generation, which would change every reviewer row's `TreeItem.id` on each
  refresh and collapse the group.
- **Clearing.** The registry and the person cache are cleared in
  `dropServiceCaches`, on every connect and by *Refresh Services*, which
  therefore also forgets the owners and *you*. *Your branch* does not hand the
  registry an empty list on reconnect; the clear covers it.
- **Known gap.** On a direct connected → connected Gateway swap, with no
  disconnected state between, the reviewer map could briefly rebuild from the
  old Gateway's reviews before the watcher re-reads. Unchecked; it is on the
  F5 list in [the real-editor checks](../real-editor-checks-since-phase-5.md).

### E-mail-shaped

`isEmailShaped` is true when the text contains an address match
(`/[^\s@]+@[^\s@]+\.[^\s@]+/`, run as one linear scan), either as written or
once every whitespace, `\p{Cc}` and `\p{Cf}` character is deleted, so an
address split by a zero-width, bidi, hair or ordinary space
(`dana@\u200Bacme.com`, `dana@acme .com`) still counts. Callers check the raw
value as well as the one-line form, since `oneLine` turns those characters into
spaces first. A lone `@handle` has nothing before its `@` and does not match.
The accepted cost: a handle after a word with a dot later, such as `Ping
@dana.r`, matches and falls back to the surface's no-name text. Free Gateway
text — gap notes, reasons, evidence titles, catalog errors, the briefing body —
is not screened (owner ruling 2026-12-15).

### The day briefs in chat

`/oncall`, `/standup` and `/excellence` in the `@nimbus` participant
(`src/chat-participant/day-briefs.ts`) answer the on-call brief, *My standup* and
*How are our services doing?* in the chat turn.

- **Three commands, not one.** Rejected: a single `/brief <name> …`, since VS
  Code lists slash commands with their descriptions and one opaque command
  hides what exists; and handing off to the palette as the whole answer, since
  the point is the answer in the conversation (a button to the palette is kept
  only where a pick is needed).
- **Record, not prompt.** `gate.ts` prompts when the *extension* chooses what is
  sent. Here the editor sends only what the user typed (a service, an index item
  id, a window) or nothing (`{}`). Who "you" are is worked out by the Gateway on
  its own machine (`me_person_id`, else `git config user.email`), never in the
  workspace, so Restricted Mode is not involved. The ledger row carries the same
  metadata the palette's preview would, self-lookup omission included. A modal
  would interrupt the chat turn for content the editor did not choose.
- **Same params, same sentences.** The palette's `oncallMeta` / `standupMeta` /
  `excellenceMeta`, its renderers and its refusal sentences are reused; the wire
  objects are built from named fields in `gateRawParticipantBriefs`. A rejected
  argument gets the usage line alone, never the input echoed back. An
  undeclared service gets a sentence and a button for the palette's flow, which
  has the scope pick chat lacks.
- **Stopping a turn abandons, not cancels.** The three briefs take no signal, so
  a turn stopped in Chat drops the call: nothing is printed after, a late answer
  or failure is swallowed, and no egress footer is written. A cancellable brief
  is a client ask.
- **Not a stream.** No client method streams a brief; the turn shows a progress
  line and the whole answer. A streamed brief is a client ask.
- **Chat history keeps it.** Unlike a tab, a chat reply persists in VS Code's
  chat history, names in it included. On-call names that are addresses read
  *someone (name not shown)* here and in the palette's tab.
- **Deliberately not done.** No `/negotiate` — the contribution record is a
  document for a review, not a conversation answer; and the chat path does not
  register you as *you* for the people card, as the palette's standup does.
