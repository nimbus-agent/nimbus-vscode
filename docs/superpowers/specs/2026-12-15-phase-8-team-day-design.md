# Phase 8 — Your team and your day: design

Status: draft, 2026-12-15, reviewed once (findings applied 2026-12-15). Implements
`docs/ROADMAP.md` → *Part 1* → *Phase 8* on `@nimbus-dev/client` 0.26.0
against Gateway 12.7.4. Four owner rulings of 2026-12-15 bind it (the people
card, the contribution brief, the tour, the briefing); they are recorded under
*Owner rulings* and every call the owner did not make is marked **Design
call** where it is made. Three corrections to the roadmap's wording, one to
the recon it was planned from, and one to the shipped Phase 7 text are stated
where they apply. Review findings not applied are listed under *Review
findings not applied*.

## Intent

Two questions a developer asks every day that today send them to a terminal:
*what did I do* (for the standup, for a review cycle) and *what is going on*
(the morning's briefing, how the team's services are doing, who someone is).
Nimbus already answers each from the local index. This phase brings those
answers into the editor, as read-only tabs, with the same rules the rest of
the extension keeps: nothing is written on the Gateway, nothing is run at a
terminal, anything that may reach a model goes through the pre-flight gate,
and third-party text never becomes live Markdown.

Two things deliberately stay at the terminal: a contribution record about a
colleague, and running a briefing now.

## Goals

1. **Your standup** (`agents.standup`): your pull requests, reviews, tickets,
   incidents and messages over a window you pick, behind the gate under the
   `"brief"` kind.
2. **Your contribution record** (`agents.negotiate`), for **you only** — no
   `personId` is ever sent — behind the gate under the `"brief"` kind.
3. **How your services are doing** (`agents.excellence`): change, DORA,
   feature flags and open incidents for one declared service, one team's
   services, or all of them, behind the gate under the `"brief"` kind.
4. **The morning briefing** in a read-only tab: the latest
   (`briefing.latest`, with `briefing.status` for its header) and earlier ones
   picked from a list (`briefing.list` → `briefing.get`).
5. **A tour of the index** (`tour.plan`) in a read-only tab: each step's title
   and reason, and its command as text to copy.
6. **The people card** (`people.get`) for a person the extension already holds
   an id for: a reviewer in *Your branch*, or a person a brief named with an
   id.

## Non-goals

- **A contribution record about anyone else.** Owner ruling 2: `personId` is
  never sent to `agents.negotiate`; a colleague's dossier stays at the
  terminal. A test keeps it so (*Gate and trust summary*).
- **Running a briefing.** Owner ruling 4: `briefing.runNow` is never called.
  The client does not type it either (`C/briefing.d.ts:1-12`). The tab shows
  `nimbus briefing now` as text.
- **Running a tour step.** Owner ruling 3: each step's command is text to
  copy. No terminal is opened, no command is typed into one.
- **The people card on the blame hover.** Owner ruling 1. The hover holds a
  name and an e-mail address, never a person id (*Facts*), and the client
  types no lookup from one to the other.
- **`people.search`, `people.items`, `people.list`, `people.merge`.** On the
  Gateway, not typed by the client; out of reach by the *no reaching past the
  typed client* rule, and `people.merge` is a write.
- **A briefing status-bar item, a context-panel signal, a notification when a
  briefing arrives.** Owner ruling 4: nothing polls. The client has no
  subscriber for `briefing.ready` (*Facts*); typing one is a client ask.
- **A streamed brief** (`subscribeAgentBrief<…>`). The promise form, as every
  other brief here.
- **New `@nimbus` participant commands** (`/standup`, `/excellence`).
  Outside the roadmap bullets; to *Later*.
- **New Gateway or client work.** Everything below is typed in 0.26.0.

## Anti-goals

- **An e-mail address on screen.** `PersonView.canonicalEmail` is never
  rendered, logged or put in a preview; nor is a `git:<email>` alias id, which
  embeds one; nor an owner string shaped like an address. A sentinel test
  covers every renderer in this phase.
- **"Nobody" read as "nothing".** A standup about an id with no person row, a
  contribution record whose subject could not be resolved, a lane that failed
  (`null`), and an excellence lane that could not be measured (`ok: false`)
  are each said as what they are, never rendered as zeros.
- **A record of someone else under your name.** If a contribution record ever
  comes back with `subject.isOther: true`, nothing of it is rendered.
- **Terminal advice phrased as editor advice.** Gateway text that names a CLI
  flag (`--person`, `--service`, `--team`) is never shown; the extension
  writes its own sentence and the Gateway's goes to the log.
- **A pasted command that does something else.** A tour command is shown only
  when it is one line, starts `nimbus `, and holds no `` ` ``, `$`, `%`, `!`
  or `\"` — inside the Gateway's double quotes a POSIX shell still expands
  `` ` `` and `$`, interactive bash history-expands `!`, `cmd.exe` expands
  `%VAR%`, and an escaped quote `\"` closes the string in PowerShell and
  `cmd.exe`, leaving `;`, `&` and `|` live.
- **A full table scan per mouse move.** `people.get` counts a person's items
  with no index behind it; it is called only on a click, and cached.

## Owner rulings (2026-12-15)

Binding. Recorded in meaning, not paraphrased into something weaker.

1. **People card.** It appears only where a person id already exists: the
   *Your branch* reviewer rows (`ReviewEntry.authorId`) and the people named
   in brief findings that carry an id. It does not appear on the blame hover.
   It never shows an e-mail address (`people.get` returns `canonicalEmail`;
   never render it). Cache it, including a negative cache, because each
   `people.get` costs a full table scan. Ask the Gateway for an author→person
   lookup later, in the ROADMAP asks.
2. **The contribution brief (`agentsNegotiate`).** It is for "me" only: never
   send a `personId`. A colleague's dossier stays at the terminal. It is gated
   like the other briefs, under the `"brief"` kind with *Always send here*
   allowed.
3. **Tour.** *Show a Tour…* opens a read-only Markdown tab. Each step shows its
   title and reason, with its command as text to copy, never run. The tab says
   plainly that it covers the Gateway's first configured root and the whole
   index, not the open folder. The oncall step's `reason` is third-party text,
   so escape it.
4. **Briefing.** *Show Morning Briefing* opens the latest briefing in a
   read-only tab, and *Show Earlier Briefings…* picks from the list. Nothing
   polls. Running a briefing now stays at the terminal; the editor never calls
   `briefing.runNow`. Typing the `briefing.ready` event is a client ask.

## Facts this design rests on (checked 2026-12-15)

Against the installed client (`node_modules/@nimbus-dev/client/dist`, 0.26.0,
`C/`), the SDK it re-exports (`node_modules/@nimbus-dev/sdk/dist/agents`,
`S/`), the Gateway source at 12.7.4 (`C:\gitrep\Nimbus`, `G/` =
`packages/gateway/src`) and the CLI (`CLI/` = `packages/cli/src`). The
extension connects with `kind: "editor"` (`src/connection/open-client.ts:20`).

**People.**

- `peopleGet(id)` → `PersonView | null` (`C/people.d.ts`, `C/nimbus-client.d.ts:1264`).
  `PersonView`: `id`, `displayName`, `canonicalEmail`, `githubLogin`,
  `gitlabLogin`, `slackHandle`, `linearMemberId`, `jiraAccountId`,
  `notionUserId`, `bitbucketUuid`, `microsoftUserId`, `discordUserId` (each
  `string | null`), `linked`, `metadata: Record<string, unknown>`,
  `itemCount`. An unknown id is a bare `null`, not an error.
- The handler (`G/ipc/people-rpc.ts:80-87`) is a primary-key read plus
  `countItemsByAuthor` (`G/people/person-store.ts:358-365`), `SELECT COUNT(*)
  FROM item WHERE author_id = ?`. The `item` table has **no index on
  `author_id`** (none in `G/index/unified-item-v3-sql.ts`; stated outright at
  `G/agents/_lib/negotiate/lanes-prs.ts:140-141`), so each call scans the
  whole table. No model, no write. `-32602 Missing or invalid id` for a
  missing id. The dispatcher skips the namespace when the Gateway has no
  local index, which reaches the client as `-32601`.
- **Where person ids reach the extension** (checked; the rest of the recon's
  list is corrected here):
  - `ReviewEntry.authorId` (`C/items.d.ts:112-125`) — the `item.author_id`
    person id; already read by `src/branch/rows.ts:105`.
  - `OwnershipOwner.externalId` on the *Who owns this?* brief
    (`S/brief-types.d.ts:207-214`) **when `resolved` is true**: the ownership
    pass keys owners by `person.id`, falling back to `git:<email>`
    (`G/ownership/ownership-pass.ts:58-60`), and `resolved` is
    `!externalId.startsWith("git:")` (`G/ownership/ownership-store.ts:133-136`).
  - `StandupIdentity.personId` and `NegotiateSubject.personId` — you.
  - **Not** `GhostFinding.peerId`, `ConflictFinding.peerId`,
    `HuddleContribution.peerId` (`S/brief-composites.d.ts:14-36`): those are
    federation peer ids (`peer:aa`, `G/agents/ghost.test.ts:43`), not person
    ids. `ExpertFinding.personId` is a person id, but it reaches only the
    `@nimbus` participant's chat answers, which have no row to act on.
  - The blame hover's `WhyPeek` carries `author` and `authorEmail` and no id
    (`S/brief-composites.d.ts:415-437`). A `git:<email>` alias "is a graph
    entity, not a person id" (`G/agents/_lib/negotiate/subject-gaps.ts:61-63`).

**Briefing.**

- `briefingLatest()` → `{ run: BriefingRun | null }` — the newest
  **successful** run, with its `markdown`; `null` before any succeeded.
  `briefingList({ limit? })` → `{ runs }`, newest first, no Markdown, any
  status; `limit` 1–100, default 20. `briefingGet(id)` → `{ run }`; an unknown
  id is `-32602 ERR_BRIEFING_NOT_FOUND: no briefing run "<id>"`.
  `briefingStatus()` → `enabled`, `schedule`, `tz`, `sections`,
  `retentionDays`, `nextFireMs`, `lastRun` (a summary of any status),
  `deadlines`, `sources`, `toastDelivers`, `demo` (`C/briefing.d.ts`,
  `G/ipc/briefing-rpc.ts:70-108`). Strict keys: any other parameter is
  `-32602`.
- A run: `id`, `firedAt`, `firedBy` (`schedule | manual | string`), `status`
  (`ok | skipped | failed | string`), `headline`, `counts` (eight numbers, or
  null), `toastOutcome`, `slotAt`, `errorMsg`, and on `latest`/`get`
  `markdown: string | null`. The Markdown restates the owner's PRs,
  incidents, mail subjects, calendar and on-call (`G/ipc/lan-rpc.ts:96-97`).
- No model, no write for the four reads. `briefing.runNow` writes a run and
  may raise a desktop toast; the client deliberately does not type it. The
  namespace is answered whenever the runtime exists, a demo Gateway included
  (`G/ipc/server/dispatchers/ops-rpcs.ts:115-137`); otherwise `-32601`.
- The CLI's own spelling: `nimbus briefing [now | list [--limit <n>] |
  status]` (`CLI/commands/briefing-format.ts:18`). The config section is
  `[briefing]` (`G/config/briefing-toml.ts:18`).
- A `briefing.ready` gateway event exists (`G/ipc/gateway-events.ts:99-114`);
  the client's only typed event subscriber is `subscribeEgressAppended`
  (`C/nimbus-client.d.ts:1286`).

**Tour.**

- `tourPlan({ steps? })` → `{ steps, more, skipped, t0 }` (`C/tour.d.ts`);
  `steps` 1–6, default 3, **refused, not clamped** outside
  (`G/ipc/tour-rpc.ts:44-60`). Each step: `kind`
  (`why | owners | oncall | standup | decisions | glossary | string`),
  `title`, `command` (a display string, `nimbus [--demo] <kind> <args…>`),
  `args`, `reason`. `more` holds the steps past `steps`; `skipped` holds
  `{ kind, reason }`.
- **No repository parameter.** The `why` step walks the Gateway's
  `[[filesystem.roots]]` in order and takes the first root with an indexed
  symbol (`G/agents/_lib/tour-selectors.ts:57-70`); its args are an
  **absolute** path and a line. `owners` picks a directory under the
  ownership roots; `oncall` the newest indexed incident, with `reason`
  `incident: <title>` — third-party text (`:116-120`); the other three read
  the whole index.
- `command` quotes an argument outside `[A-Za-z0-9._\-/\\:=+@]` in POSIX
  double quotes, which still expand `$(…)` and backticks
  (`G/agents/_lib/tour-plan.ts:55-92`, stated there).
- No model, no write; it reads `nimbus.toml` and may run `git config
  user.email` on the Gateway's machine (`G/ipc/tour-rpc.ts:62-115`).
  `-32603 tour.plan requires LocalIndex`, or `-32601` when the dispatcher is
  absent. The whole tour at the terminal is `nimbus wow`
  (`CLI/commands/registry.ts:100`).

**The three agents** (`C/agents.d.ts:110-150`, result types in
`S/brief-composites.d.ts:269-377` and `S/brief-types.d.ts`).

- `agentsStandup({ sinceMs? }, { timeoutMs? })` → `StandupBrief`. `sinceMs` is a
  look-back **duration**, at most 90 days, default 24 hours; there is no person
  parameter by design (`G/ipc/agents-rpc/params-people.ts:15-30`). The result's
  `query.sinceMs` is the **absolute** cutoff (`G/agents/standup.ts:312`).
  Lanes `prsActive`, `prsMerged`, `reviews`, `ticketsOpened`, `incidents`,
  `messages` of `StandupRow { id, service, title, url, atMs, timeBasis }`;
  `counts` (pre-cap); `threadCount`; `approximateCount`;
  `nonGithubMergedPrs`; `truncatedCount`; `identity { personId, source,
  displayName, personRowExists }`. An identity it cannot resolve is a refusal:
  `-32000 ERR_STANDUP_IDENTITY_UNRESOLVED: …`, whose message names `[user]
  mePersonId`, `nimbus people list` and `git config user.email`
  (`G/agents/standup.ts:49-60`).
- `agentsNegotiate({ sinceMs?, personId? }, { timeoutMs? })` →
  `NegotiateBrief`. `sinceMs` is a duration up to **365 days** inclusive
  (`raw > max` is refused, `G/ipc/agents-rpc/params-common.ts:36-45`),
  default 90 days; and here `query.sinceMs` **stays the duration**
  (`G/agents/negotiate.ts:74, 161`). `subject { personId, source, displayName,
  isOther }`; `sources`; `unavailableEvidence`; seven lanes, each **`null`
  when it failed or never ran**. With no `personId` the subject is the local
  owner; an owner it cannot resolve is **a gap, not a refusal** — `personId`
  null, every lane left `null` (`G/agents/negotiate.ts:80-82, 108-110`). The
  gap notes that name `--person` fire only when a `personId` is sent
  (`G/agents/_lib/negotiate/subject.ts:89-90`); others name `nimbus people
  search`, `nimbus people link` and `nimbus index regraph`. The ownership
  lane's `directories` are root-relative labels, except a repository root,
  labelled with its absolute path (`G/ownership/ownership-pass.ts:530-553`).
- `agentsExcellence({ service?, team?, windowDays? }, { timeoutMs? })` →
  `ExcellenceBrief`. Not both scopes (`-32602`); `team` ≤256 characters and
  matched as an owner exactly as `services.list`'s `ownedBy` is
  (`filterServiceViews`, `G/agents/_lib/excellence-queries.ts:81-82`,
  `G/ipc/services-rpc.ts:99-100`); `service` must be declared in the live
  config, else `-32602 agents.excellence: "<id>" is not a declared service
  (…)`; `windowDays` 1–90, default 30. Neither scope reads every declared
  service. Lanes `change`, `dora`, `flags`, `incidents`, each
  `{ ok: true, value } | { ok: false, reason }`; `services[]` with `declared`
  and `owners: CatalogSourced<string>[]` — owner strings may be an `@handle`,
  a Backstage ref or an **e-mail address** (`params-people.ts:284`).
- All three build their findings from the index, then pass through
  `emitBriefWithSynthesis`, which may rewrite with a configured model. None
  writes. Standup and negotiate resolve "me" on every call, through the same
  `resolveSelfPerson` (`G/agents/_lib/self-person.ts:63-76`: override, else
  `git config user.email` **run on the Gateway's machine** matched against
  indexed e-mails, else an OS user name matched against indexed GitHub
  logins), but **their handlers feed it differently on 12.7.4**:
  - **standup** — `[user] me_person_id`, else `git config user.email`. No OS
    tier: `handleStandup` passes no OS user name
    (`G/ipc/agents-rpc/handlers-core.ts:159-180`) and the resolver defaults
    it to `""` (`self-person.ts:73`); `G/ipc/tour-rpc.ts:68-74` says so
    outright. `identity.source` is therefore `override` or `git` in practice.
  - **negotiate** — `git config user.email`, else the OS user name
    (`G/agents/_lib/negotiate/subject.ts:71-75`). **It does not read `[user]
    me_person_id`**: `handleNegotiate` never loads `[user]` and passes no
    override (`G/ipc/agents-rpc/handlers-content.ts:119-132`), unlike
    `handleStandup`. Its own unresolved gap (`category:
    "missing_user_identity"`) nonetheless advises setting `[user]
    me_person_id` (`subject-gaps.ts:5-13`) — advice that has no effect on
    this agent.
  - **on-call** (Phase 7, for the correction below) — as standup: `[user]
    me_person_id`, else `git config user.email`, no OS tier
    (`handlers-core.ts:105-123`).

  No kind check on any of the three; the
  "external" exclusion of standup and negotiate
  (`G/ipc/agents-rpc.ts:148-165`) is MCP and chat-ops, not the local socket.
- **The config key is `me_person_id`, not `mePersonId`.** The `[user]` parser
  matches `key === "me_person_id"` only, with no normalisation
  (`G/config/nimbus-toml/audit-security-user.ts:198-202`,
  `G/config/nimbus-toml/shared.ts:148-175`). The Gateway's own standup
  refusal names the wrong key; so does the extension's on-call text from
  Phase 7 (`src/briefs/oncall-command.ts:43`, `src/briefs/oncall-input.ts:28`)
  — **a correction to Phase 7**, applied in PR 1. The on-call agent does read
  the key (`handleOncall` loads `[user]` as `handleStandup` does), so for it
  the key's spelling is the whole fix to `oncall-command.ts:43`; but
  `oncall-input.ts:28` also promises *else your OS user name*, a tier the
  on-call handler never feeds, so that clause is dropped too. The test that
  pins the first (`test/unit/briefs-oncall-command.test.ts:347-357`) moves
  with it; nothing pins the second yet, so PR 1 adds a test.
  The standup refusal also claims it tried the OS user name, which it did not.

**When each method arrived** (`git log -S` on `G/ipc`, then the first tag
containing the commit): `agents.negotiate` 2.2.0 (fa807e303); `agents.standup`
7.21.0 (310170239); `tour.plan` 7.31.0 (8c788493e); `briefing.*` 10.53.0
(c78b1dcaf); `agents.excellence` 11.25.0 (7d8c66604); `people.get` before
any of them. None needs the `editor` kind (12.1.0). The extension is
verified only against 12.7.4.

**Shared pieces, as they are on this branch:** `proseLine`, `plainLine`,
`inlineCode`, `escapeInline`, `oneLine`, `clampText`, `fenceFor`,
`stripLineControls`, `safeTitlePart`, `mdLink`, `noCodicons`
(`src/markdown-text.ts`); `formatRelativeTime`, `formatWallTime`,
`formatTabTime` (`src/sidebar/relative-time.ts`; PR 2 adds
`formatLocalDateTime` and exports `isValidInstant` there); `safeExternalUrl`
(`src/branch/safety.ts`);
`gapsFooter` (`src/briefs/render.ts:33`); `rpcErrorToken`,
`isMethodNotFound`, the per-connection `UnsupportedLatch`
(`src/rpc-errors.ts`); `gateOncallBrief`'s lazy-client shape
(`src/egress/gated-client.ts:419-450`); the Phase 5 catalog cache with
`peek()` (`src/services/catalog-cache.ts`); the briefs' `pickService`
(`src/briefs/commands.ts:274-297`); `createDataView`
(`src/sidebar/tree-view.ts`).

## Approaches considered

**Where the people card renders.** *Design call.*
(a) A hover. Rejected: the reviewer rows are tree items, whose tooltip is a
plain string resolved when the tree renders (it would mean a `people.get` per
row, each a full scan, for rows nobody hovers); brief tabs are text documents,
where a hover needs a new hover provider, and so a new `vscode` importer or
more code in `extension.ts`.
(b) **A read-only tab, `Person — <name>.md`, from a row action and from the
palette.** Chosen. It needs no new `vscode` importer — the read-only opener,
the tree view and the Quick Pick already exist — and it reads one person per
click.

**Which people the palette offers.** *Design call.*
(a) An input box for a person id. Rejected: nobody types an opaque hash.
(b) **A Quick Pick of the people the extension already holds ids for in this
window**: the reviewers of the last *Your branch* load, the resolved owners of
the last *Who owns this?* brief, and you from the last standup or
contribution record. Chosen. It is exactly owner ruling 1's set, and nothing
the user did not just see.

**The briefing's Markdown.** *Design call.*
(a) As live Markdown. Rejected: it restates mail subjects, calendar entries
and ticket titles; the Gateway hardens them (`hardenedPlain`,
`hardenedTitleLink`), but that is the Gateway's rule, not one this extension
can test — Phase 7's record tab rejected the same for the same reason.
(b) **An extension-rendered header from the typed run and status, then the
Markdown in a fence**, through `stripLineControls`. Chosen, as the incident
record (Phase 7 owner ruling). In the editor, where the tab opens, it reads
as the CLI prints it.

**The gate for standup and excellence.** *Design call.* Owner ruling 2 sets
negotiate's.
(a) A kind of their own. Rejected: neither writes, and standup's `git config`
is a local read on the Gateway's machine, as the on-call brief's is.
(b) **`"brief"`, as every other catalog brief, with *Always send here*.**
Chosen. All three join `GATED_BRIEF_CALLS`.

**How the three briefs reach the client.** *Design call.*
(a) Entries in `gateRawBriefs`. Rejected: it captures one concrete client, and
every flow here opens a Quick Pick before the gate, so a reconnect would send
through a closed client (Phase 7's reasoning).
(b) **A lazy seam, `gateTeamDayBriefs(getClient, gate, withProgress)`,** the
`gateOncallBrief` shape: the gate first, then the live client, else
`GatewayNotConnected`; `timeoutMs: 120_000` because synthesis can outlast the
client's 30 s default. Chosen.

**The standup window.** *Design call.* `sinceMs` is all the agent takes.
(a) No prompt — always the Gateway's 24 hours. Rejected: on a Monday that
misses Friday.
(b) A custom duration box. Rejected: nobody types milliseconds, and three
choices cover a day, a weekend and a week.
(c) **A Quick Pick: *Last 24 hours* (the default), *Last 3 days — covers a
weekend*, *Last 7 days*.** Chosen. Enter on the first item is the old
one-step flow.

**The contribution record's window.** *Design call.* *Last 90 days* (the
default), *Last 6 months*, *Last 12 months* — a quarter, a half and a year,
the review cycles the agent exists for.

**Excellence: is `team` in scope?** *Design call.*
(a) Services only. Rejected: "how are my team's services doing" is the
question the `team` parameter answers, and the owner strings it matches are
already in the Phase 5 catalog the extension holds.
(b) A typed team string. Rejected: the match is exact, so a typo answers
"no services", which reads as a fact about the team.
(c) **Teams offered from the catalog's owner strings, never typed, and never
an e-mail-shaped one.** Chosen. An address owner is a person, not a team, and
showing it would break the e-mail rule.

**Excellence: where its services come from.** *Design call.* Declared
services only (`ServiceView.declared`), since anything else is `-32602`; the
catalog's `declared` can lag the live config, so a `-32602` naming an
undeclared service reopens the pick rather than failing (*Errors*).

**The tour's size.** *Design call.* `{}` — the Gateway's three — and the tab
also renders `more`, so every step the Gateway found is in the tab either way;
there is no prompt. The command keeps the owner's title, *Show a Tour…*,
ellipsis included (see *Left to the builder*).

**Context-panel offers.** *Design call.* None of the three briefs is offered
by the ambient panel: the panel is about the code you are reading, and none of
them is. Two new `BriefContext` members make `offerFor`'s `never` check force
that decision.

## Design

### Shared rendering rules (both PRs)

Phase 7's rules, unchanged, applied to every Gateway string in this phase:

- **Prose in a tab:** `proseLine(s, max)` — `oneLine` before the clamp, then
  `escapeInline` — at **200** characters for a title or name and **500** for
  any other string (a gap, a reason, a headline, an `errorMsg`).
- **Inline code** (person ids, service ids, team strings, logins, flag keys):
  `inlineCode(oneLine(s))`.
- **Quick Pick items** (label, description, detail, separator):
  `noCodicons(plainLine(s, 80))`, as Phase 7's picks — a Quick Pick draws
  `$(name)` as an icon. **Tree rows:** `plainLine(s, 80)`.
- **Notifications:** every Gateway string in one, a `message` included, is
  `plainLine(s, NOTIFY_MAX)` with `NOTIFY_MAX = 80`, as Phase 7's
  (`src/briefs/oncall-command.ts:45`); no notification below shows one
  unclamped. Notification copy is plain text: a notification draws no
  Markdown, so a config key, section or command in one is written bare, never
  in backticks.
- **Links** only through `safeExternalUrl`, written with `mdLink`; otherwise
  the text, unlinked.
- **Tab titles** carry Gateway text only through `safeTitlePart` (40
  characters, no `#`, `?`, `/`, `\`); empty → the title without it.
- **Multi-line third-party blocks** (the briefing's Markdown) through
  `stripLineControls(text, 64_000)`, in a `fenceFor` fence computed on its
  output, info string `markdown`.
- **Times:** in the past, `formatTabTime` (relative plus ISO) in a tab and
  `formatRelativeTime` in a row or pick; in the future, `formatWallTime`. A
  null time reads *unknown*.
- **No e-mail address in names or owners** (*Anti-goals*). A string is
  *e-mail-shaped* when it **contains** a match of `/[^\s@]+@[^\s@]+\.[^\s@]+/`
  (unanchored, so `Alice <alice@acme.com>` and ` alice@acme.com ` match), **or**
  contains one once every whitespace, `\p{Cc}` and `\p{Cf}` character is
  deleted — an address split by a zero-width, bidi, hair or ordinary space
  (`dana@\u200Bacme.com`, `dana@acme .com`) still reads as one, and the owner
  rule is never to show it. A lone `@handle` has nothing before its `@`, so it
  does not match; a handle after a word with a dot later (`Ping @dana.r`) now
  does, and falls back — the accepted cost of the ruling. The check runs on the
  raw value as well as the one-lined text, since `oneLine` turns those
  characters into spaces first. The test applies
  to owner strings and to every person name this phase renders or registers
  (`displayName`, `authorName`, `OwnershipOwner.label`): the Gateway stores a
  bare mailbox's address as its display name (a Gmail sender,
  `G/people/parse-from-header.ts:76-89` via
  `G/connectors/_lib/gmail/api.ts:173-180`), so an e-mail-shaped name is
  replaced by the surface's no-name text (*you*, *a reviewer*, *an owner*,
  *A person with no name recorded*). Free Gateway text is not screened and
  can contain an address: gap notes, lane reasons, evidence titles, catalog
  errors and the briefing body.
- **Nothing personal in the log.** Log lines carry method names, statuses,
  counts and error codes; never a name, title, handle, headline or Markdown.
  The one exception is the Gateway message of a mapped error (below), logged
  because the UI replaces it.

### The three briefs (PR 1)

**Catalog.** Three rows in `BRIEF_CATALOG`, so the Agents view lists them and
`nimbus.brief.<id>` is each command:

```ts
gatedBrief("standup", "My standup", "calendar", "self"),
gatedBrief("negotiate", "My contribution record", "graph", "self"),
gatedBrief("excellence", "How are our services doing?", "pulse", "serviceScope"),
```

Two new `BriefContext` members:

- **`"self"`** — about you, resolved by the Gateway; the command asks only for
  a window. `needsEditor` false.
- **`"serviceScope"`** — a declared service, a team, or all; the command asks.
  Not `"service"`: that member's commands take a `{ service }` argument from
  the context panel (`src/context/protocol.ts:81`), and excellence's scope has
  a team arm and a window the panel cannot supply.

`offerFor` (`src/context/offers.ts`) returns `undefined` for both.

**Entry points:** the palette and the Agents view, each bare → the pick.

**The gate** (`src/egress/gated-client.ts`):

```ts
export const TEAM_DAY_TIMEOUT_MS = 120_000;

/** Negotiate's params as this extension may send them: never a person. */
export type NegotiateSelfParams = { readonly sinceMs?: number };

export interface RawTeamDayClient {
  agentsStandup(p?: StandupParams, o?: { timeoutMs?: number }): Promise<StandupBrief>;
  agentsNegotiate(p?: NegotiateSelfParams, o?: { timeoutMs?: number }): Promise<NegotiateBrief>;
  agentsExcellence(p?: ExcellenceParams, o?: { timeoutMs?: number }): Promise<ExcellenceBrief>;
}

export function gateTeamDayBriefs(
  getClient: () => RawTeamDayClient | undefined,
  gate: EgressGate,
  withProgress?: ProgressRunner,
): { standup: …; negotiate: …; excellence: … };
```

Each member: build the **wire object** from named fields only — never a
spread — so a caller's extra key cannot reach the Gateway (negotiate's is
`sinceMs === undefined ? {} : { sinceMs }`); `gate.check("brief",
JSON.stringify(wire, null, 2), meta)` (the preview is exactly what is sent);
`"cancel"` → `EgressCancelled`; then `getClient()`, none →
`GatewayNotConnected`; then `withProgress(title, () => client.agentsX(wire, {
timeoutMs: TEAM_DAY_TIMEOUT_MS }))`. `NegotiateSelfParams` is structurally
assignable from the client's `NegotiateParams` call, so the real client
satisfies `RawTeamDayClient` with no cast.

**Meta** (`EgressMeta`), all three with `files: []`:

| Brief | `action` | `inputs` | `omissions` |
|---|---|---|---|
| standup | `My standup (agents.standup)` | `window: last 24 hours` / `last 3 days` / `last 7 days` | *The Gateway looks up who you are itself; it may run `git config user.email` on its own machine to do so.* |
| negotiate | `My contribution record (agents.negotiate)` | `window: last 90 days` / `last 6 months` / `last 12 months`; `about: you` | the same sentence |
| excellence | `How are our services doing? (agents.excellence)` | `scope: service <id>` / `scope: team <team>` / `scope: all declared services`; `window: 30 days` / `7 days` / `90 days` | none |

**Progress titles** (non-cancellable, as the other briefs): *Nimbus: building
your standup…*, *Nimbus: gathering your contribution record…*, *Nimbus:
measuring your services…*.

**A latched `-32601`** for the method is said **before** the pick and the
gate, so no preview is shown for a call that cannot run.

**Tabs:** `` `Nimbus — ${briefSpec(id).label}.md` ``, built in
`team-day-commands.ts` itself — the form of the other briefs, whose `show` is
private to `createBriefCommands` (`src/briefs/commands.ts:228-230`); a brief's
synthesis text is not used, as for every other brief.

#### My standup

**The pick** (`src/briefs/self-window.ts`, pure items):

- *Last 24 hours* — description *the Gateway's default* → `{}`
- *Last 3 days* — description *covers a weekend* → `{ sinceMs: 259_200_000 }`
- *Last 7 days* → `{ sinceMs: 604_800_000 }`

**The tab** (`src/briefs/render-standup.ts`), from the structured brief:

1. **Window:** *Since <`formatTabTime(query.sinceMs)`>, up to
   <`formatTabTime(query.nowMs)`>.* (`query.sinceMs` is absolute here.)
2. **Who:** *About: <displayName, prose>*, or *About: you* when null or
   e-mail-shaped. Then one sentence by `identity.source`:
   - `override` → *Who you are comes from `me_person_id` under `[user]` in
     the Gateway's nimbus.toml; the Gateway does not check it against the
     index.*
   - `git` → *Matched from `git config user.email` on the Gateway's machine.*
   - `os` → *Matched from your OS user name against indexed GitHub logins — a
     guess. If a section below is empty, the guess may be why.* (12.7.4's
     standup never produces `os` — *Facts* — but negotiate does, and the
     renderer stays total for a Gateway that feeds the tier.)
   - anything else → *Identified by: <source, inline code>.*

   `personRowExists: false` adds *No person record carries this id, so a
   section may be empty for that reason rather than because nothing
   happened.*
3. **Sections**, in order — *Pull requests in progress* (`prsActive`),
   *Merged* (`prsMerged`), *Reviews*, *Tickets opened*, *Incidents*,
   *Messages* — each row *<time> · <service, inline code> · <title linked when
   safe>*; a `last_touch` row adds *(when the index last touched it)*.
   Against the matching `counts` field: listed < count → *Showing N of M.*;
   count 0 → *None in this window.*; count > 0 but none listed → *M in the
   window, none listed.* Messages add *across N threads* from `threadCount`.
4. **Notes**, each only when non-zero: `approximateCount` → *N entries are
   dated by when the index last touched them, so some may belong outside this
   window.*; `nonGithubMergedPrs` → *N pull requests merged on a forge that
   records no merge time are not counted here.*; `truncatedCount` → *N more
   entries were cut for length.*
5. **Gaps** through `gapsFooter`, except the rule under *Gateway text that
   names a flag* (below).

The standup's identity id is handed to the known-people registry (PR 2) as
*you*; it is never rendered.

#### My contribution record

**Never a person.** The command takes no argument; the pick builds only
`{}` or `{ sinceMs }`; the seam builds the wire object from `sinceMs` alone;
`personId` appears in no file that names the negotiate call (*Gate and trust
summary*). The *About* meta input is the constant *you*.

**The pick** (pure, same module):

- *Last 90 days* — *the Gateway's default* → `{}`
- *Last 6 months* → `{ sinceMs: 15_552_000_000 }` (180 days)
- *Last 12 months* → `{ sinceMs: 31_536_000_000 }` (365 days, the Gateway's
  inclusive maximum)

**The tab** (`src/briefs/render-negotiate.ts`):

0. **`subject.isOther: true`** — not reachable without a `personId`, but the
   renderer is total: no tab opens; a warning reads *Nimbus returned a
   contribution record about someone other than you. The editor shows only
   your own; nothing of it was opened.* and the log records the fact (no
   name).
1. **Header:** *Your contribution record, the last N days.* N from
   `query.sinceMs` as a **duration** (`Math.round(sinceMs / 86_400_000)`).
   Then, always: *What the index can attribute to you, with the items behind
   each count — evidence for a conversation, not a measure of your work.*
   Then `unavailableEvidence`, when non-empty: *Not in the index at all:
   <items, prose, comma-separated>.*
2. **Who:** as the standup's, from `subject.displayName` and `subject.source`
   (`explicit` cannot occur; an unknown source as its string).
   `subject.personId === null` → *Nimbus could not tell which indexed person
   you are, so no contribution could be counted — not a record of nothing.
   The contribution record finds you only through `git config user.email` on
   the Gateway's machine — make it the address your commits use — or through
   an OS user name equal to your indexed GitHub login. It does not read
   `me_person_id` under `[user]` yet, so setting that, which fixes your
   standup, does not fix this.* — and the lane sections are not rendered
   (they are all `null`). The Gateway's own `missing_user_identity` gap, whose
   remediation advises `[user] me_person_id` (*Facts*), is dropped from the
   gaps — the sentence above replaces it — and logged at `info` as the flag
   rule's notes are.
3. **Lanes**, each *Could not be measured — the data gaps below say why.* when
   `null`, and its value otherwise (a zero is a real zero):
   - *Pull requests authored:* `count`; *merged* `merged` with *(merge state
     known for C of T)* from `mergedCoverage` when `covered < total`; `stats`
     → *+A −D across F files — a diffstat, not the diff* with its coverage the
     same way, `null` → *size unknown*.
   - *Pull requests reviewed:* `count` — *approved* N, *changes requested* N,
     *other or unknown* N.
   - *Tickets:* *opened* N, *closed by a pull request you authored* N.
   - *Incidents:* *resolved* N, *assigned* N; `unattributable` → *N incidents
     in the window carry no person, so they cannot be attributed to anyone*;
     `errorIssuesAssigned` → *N Sentry issues assigned (not counted as
     incident work)*.
   - *Ownership:* services in inline code; directories in inline code, with
     an **absolute** label (`/…`, `\\…`, or a drive letter) written *(a
     repository root)* instead, so no local path is pasted into a review
     document; `truncated` → *(the first 50)*; `lastPassAt` null → *The
     ownership pass has never run.*, else *as of the ownership pass
     <formatTabTime>*. `unmappedIdentitiesInIndex` is not rendered: it is a
     fact about the index, and `gaps` carries it when it matters.
   - *Decisions:* *authored* N; `unattributable` → *N decisions in the window
     have no author*.
   - *Writing:* *docs* N, *notes* N, *messages* N.
   - Each lane's `agentActions` (on `tickets` and `writing`), each clause only
     when its number is non-zero: *N excluded as made by an agent*
     (`excluded`); *N more may be* (`unmatched`), `; `-joined.
   - Each lane's `evidence`: up to its `refs`, each a bullet with the title
     linked when safe; `total > refs.length` → *and N more*.
4. **Sources:** `personalDocsConfigured` false → *No personal documents are
   configured (`<personalDocsConfigKey>` in nimbus.toml).*; recognised names
   in inline code; unrecognised → *Configured but matched nothing: …*.
5. **Gaps** through `gapsFooter`, with the flag rule.

You (`subject.personId`, when not null) go to the known-people registry.

#### How are our services doing?

**The pick** (`src/briefs/excellence-input.ts`, pure items + host wiring),
two steps:

1. **Scope.** From the Phase 5 catalog, through a dep of
   `team-day-commands.ts`'s own, `services(): Promise<{ ok: true; repo:
   readonly ServiceView[]; all: readonly ServiceView[] } | { ok: false;
   reason: string }>`, adapted in `extension.ts` from `CatalogCache.get()`
   (`disconnected`, `unsupported` and `failed { message }` each become a
   reason) — the shape of `OncallBriefDeps.listOpen()`. Not
   `BriefCommandDeps.services()`, which `pickService` reads: it folds every
   failure into `undefined` and carries no reason. Every label, description
   and separator below goes through `noCodicons(plainLine(…, 80))`.
   - `$(list-flat) All declared services` → no scope.
   - A separator *Declared services in this repository*, then *Other declared
     services*: each `ServiceView` with `declared: true` that
     `parseServiceArg` accepts → `{ service: id }`.
   - A separator *Teams, from the service catalog's owners*: every distinct
     owner `value` across the catalog's services that is a single line
     (`oneLine(value) === value`), 1–256 characters, equal to its own trim
     (the Gateway trims `team` before its exact match, and refuses a blank
     one, `G/ipc/agents-rpc/params-common.ts:53-63`), and **not
     e-mail-shaped**, labelled with the string,
     description *owns N services* (N = services listing it); most services
     first, then code-unit order; at most 50 → `{ team: value }`.
   - When `services()` answers `ok: false`, the first separator reads
     *Services could not be listed — <reason>* and only *All declared
     services* follows. An empty catalog: only that item.
2. **Window:** *Last 30 days* — *the Gateway's default* → no `windowDays`;
   *Last 7 days* → `7`; *Last 90 days* → `90`.

The two merge into one params object; `service` and `team` are never both set
(each item builds one shape).

**The tab** (`src/briefs/render-excellence.ts`):

1. **Scope:** *Service `<id>`* / *Team `<team>`* / *All declared services*;
   *the last N days* from `query.windowDays`. Then, always: *Each part is
   measured, or says why it could not be — never a zero for unknown.*
2. **Services:** each `id` in inline code, *declared* or *from the catalog
   only*, and its owners: non-address owners as prose with their source in
   parentheses; address-shaped owners counted, *and N owners listed by e-mail
   address*; none → *no owner recorded*. `services` empty → for a team, *No
   service in the catalog is owned by `<team>`.*; else *No service is in
   scope.*
3. **Recent change** (`change`): `ok: false` → *Could not be measured:
   <reason>.* Otherwise one line per row: `active` → *`<id>` — N merged pull
   requests, M deploys* (a null half reads *pull requests unknown (<prGap>)*
   / *deploys unknown (<deployGap>)*); `quiet` → *`<id>` — no merged pull
   request or deploy recorded*; `not_measurable` → *`<id>` — cannot be
   measured: <gaps, prose, `; `-joined>*; any other kind → its string. Then
   `top` non-empty → *Most active: …* in inline code.
4. **DORA** (`dora`): per service, one line per metric: *<name>: <value>
   <unit>*, or *<name>: unknown (<gap>)* when `value` is null. Without a
   `service` scope (a team, or all) the Gateway measures only the *Most
   active* services, at most three (`G/agents/excellence.ts:76-91`), and the
   section says so; an empty `value` → *No service in scope was active in
   this window, so DORA was not measured for any.*
5. **Feature flags** (`flags`): `unbound` → *No service in scope binds
   feature flags.*; `counts` → *N stale · N fresh · N not judged · N archived
   · N not applicable*; `staleKeys` (up to 10, *oldest change first*) in
   inline code; `unsynced` → *Not synced yet: …*; `zeroRows` → *Synced but
   matching no flags: …*; each `emptyBindings` line as prose;
   `unboundServices` → *Binding no flags: …*.
6. **Open incidents** (`incidents`), per service: `count` → *N open* (*at
   least N* when `capped`), *, N with unknown status* when `unknown > 0`,
   and *(not synced: …)* when `unsynced` is non-empty; `no_bindings` → *no
   incident source bound*; `no_data` → *no incident record yet — unknown,
   not zero*, and *(not synced: …)* when its `unsynced` is non-empty;
   `unsynced` → *every bound source is unsynced (…), so no count is
   honest*; any other kind → its string.
7. **Gaps** through `gapsFooter`, with the flag rule.

Every `ok: false` lane renders its `reason` (prose, 500) and nothing else.

#### Gateway text that names a flag

`gapsFooter` escapes but does not reword. Before it runs, each renderer in
this PR passes `gaps` through `withoutFlagAdvice(gaps)` (pure, in
`src/briefs/render.ts`, which has no logger): it returns `{ gaps, redacted }`,
where a gap whose `detail` or `remediation` contains `--person`, `--service`
or `--team` is replaced in `gaps` by `{ detail: "The Gateway left a note that
refers to a terminal option; it is in the Nimbus log." }` and its original
text is pushed to `redacted`. Each renderer returns `{ markdown, redacted }`
(negotiate's dropped `missing_user_identity` gap joins `redacted`), and
`team-day-commands.ts` logs each `redacted` entry at `info` through its
`log` dep — the one exception to *nothing personal in the log*, as for a
mapped error. Negotiate's `--person` notes are
unreachable without a `personId`; the rule makes that total rather than
assumed. Gaps that name a `nimbus …` command or a config key are kept: they
are how to fix the data, and Phase 7's own texts say the same.

#### Errors (all three)

Each brief's own handler (`src/briefs/team-day-commands.ts`), not `contain`,
which offers *Retry* on every error. Tokens via `rpcErrorToken`, which reads
the message whatever the numeric code (standup's arrives on `-32000`, the
briefing's `ERR_BRIEFING_NOT_FOUND` on `-32602`); codes via
`jsonRpcErrorCode`. A token is matched before the code.

| Outcome | Shown | Buttons |
|---|---|---|
| `EgressCancelled` | nothing | — |
| `GatewayNotConnected` | *Nimbus: not connected to the Gateway.* | — |
| standup `ERR_STANDUP_IDENTITY_UNRESOLVED` | warning (plain text, no backticks): *Nimbus could not tell which indexed person you are, so it cannot build your standup. Set me_person_id under [user] in the Gateway's nimbus.toml (nimbus people list shows your id), or make git config user.email on the Gateway's machine the address your commits use.* — the Gateway's message (which names the wrong key) is logged, never shown | — |
| excellence `-32602` whose message contains `is not a declared service` | information: *<service, plainLine NOTIFY_MAX> is not declared in the Gateway's config, so Nimbus cannot measure it. Choose another service.* — message logged | *Choose a Service…* (reopens the pick) |
| any other `-32602` | the Gateway's message, `plainLine(…, NOTIFY_MAX)` — not reachable with the picks above | — |
| `-32601` | latched (below) and its message | — |
| `AgentTimeoutError` | *<label> did not answer within 2 minutes.* | *Retry* |
| anything else (`AgentBriefError` included) | *Nimbus <label> failed: <message, plainLine NOTIFY_MAX>* | *Retry* |

*Retry* re-sends the same params through the gate. Negotiate has no identity
refusal: an unresolved owner is rendered (above).

### The morning briefing (PR 2)

**Modules:** `src/briefing/client.ts` (the `BriefingClientLike` seam:
`briefingLatest`, `briefingList`, `briefingGet`, `briefingStatus`, and
nothing else), `src/briefing/render.ts`, `src/briefing/pick.ts` (pure items),
`src/briefing/commands.ts` (over injected deps). No `vscode` import.

**`Nimbus: Show Morning Briefing`** (`nimbus.showBriefing`), palette-visible.
Reads `briefingLatest()` and `briefingStatus()` in parallel under a
non-cancellable progress notification, *Reading the briefing…*. A failed
status read is logged and the tab renders without the status lines; a failed
latest read is the error (below).

- `run` not null → the tab, `Morning briefing — <YYYY-MM-DD>.md` (the run's
  `firedAt` in the editor's local date; digits and dashes only, so a safe URI
  segment), or `Morning briefing.md` when `firedAt` is not a valid instant
  (the `isValidInstant` test of `src/sidebar/relative-time.ts:22`, exported
  for it).
- `run` null → no tab; an information message by status:
  - `status.demo` → *This Gateway runs a demo index, which has no briefing
    schedule.*
  - `!status.enabled` → *The morning briefing is off in this Gateway's config
    (the [briefing] section of nimbus.toml). nimbus briefing status shows
    its settings.* (plain text, as every notification here)
  - `status.lastRun` with a status other than `ok` → *No briefing has
    succeeded yet. The last run, <relative>, <skipped | failed>: <errorMsg,
    plainLine NOTIFY_MAX>.*
  - otherwise → *No briefing has run yet.* plus *The next is due
    <formatWallTime(nextFireMs)>.* when known.
  - status unread → *No briefing has run yet.*

**The tab** (`src/briefing/render.ts`):

1. **Header, the extension's, from the typed run:** `# Morning briefing`;
   *<formatTabTime(firedAt)> · <by schedule | run by hand | firedBy string>*;
   the `headline` as prose (500); the `counts`, when not null, as one line —
   *N meetings · N on-call shifts · N incidents · N reviews · N tickets due ·
   N unread mail · N unread chat · N stale flags* (each in that fixed order,
   a zero kept). Always: *Built from the local index, as of each source's last
   sync, without a model.*
2. **Freshness:** the run's local date ≠ today → *This briefing is from
   <weekday date>, not today.* `status.lastRun` newer than this run (its
   `firedAt` later) with a status other than `ok` → *A later run, <relative>,
   <skipped | failed>: <errorMsg, prose>.* `nextFireMs` → *The next is due
   <formatWallTime>.*
3. **The briefing**, under *As the Gateway composed it:* — `markdown` through
   `stripLineControls(…, 64_000)` in a `fenceFor` fence, info string
   `markdown`. `markdown` null → *This run stored no text.*
4. **To run one now, at the terminal:** a fenced `sh` line `nimbus briefing
   now`, then *The editor does not run it: it composes a new briefing and may
   raise a desktop notification.*

**`Nimbus: Show Earlier Briefings…`** (`nimbus.showEarlierBriefings`),
palette-visible. `briefingList({ limit: 30 })` under *Reading the
briefings…*, then a Quick Pick (`pick.ts`), newest first: label the run's
local time, *Mon 14 Dec 07:30*, from a new helper in
`src/sidebar/relative-time.ts`, `formatLocalDateTime(ms)` — weekday, day,
month and `HH:MM` in the editor's zone, `unknown` for an invalid instant —
since `formatWallTime` falls back to `formatRelativeTime` for any past time
(`relative-time.ts:29-31`), which would read *2d ago* for every Monday (an
exception to the *Times* rule, for this pick only); description
*run by hand* for `manual`, plus *skipped* / *failed* when not `ok`; detail
the headline, or the `errorMsg` for a run that is not `ok` — label,
description and detail each `noCodicons(plainLine(…, 80))`. No runs →
information *No briefing has run yet.* A pick → `briefingGet(id)` and
`briefingStatus()` in parallel, as *Show Morning Briefing* reads, under
*Reading the briefing…* → the same tab, with the freshness section computed
against that run (and the *later run* line omitted: the list already showed
it); a failed status read is logged and the status lines dropped, as there.

`ERR_BRIEFING_NOT_FOUND` (pruned between the list and the click; matched by
`rpcErrorToken`, though it arrives on `-32602`, not `-32000`) → information
*That briefing is no longer stored; the Gateway keeps briefings for
<retentionDays> days.* (the clause dropped when the parallel status read
failed), and the pick reopens.

**Cadence:** none. Each command reads when run. No timer, no focus listener,
no event.

**Ungated:** a local read, no model, no write.

### A tour of the index (PR 2)

**Modules:** `src/tour/client.ts` (`TourClientLike`: `tourPlan` only),
`src/tour/render.ts`, `src/tour/commands.ts`. No `vscode` import.

**`Nimbus: Show a Tour…`** (`nimbus.showTour`), palette-visible. Sends
`tourPlan({})` under *Planning a tour of your index…* (non-cancellable; it is
small and fast, and may wait on `git config` on the Gateway's machine). Opens
`Nimbus tour.md`:

1. **Header:** `# A tour of what Nimbus has indexed`, *Planned
   <formatTabTime(t0)>.* Then, always, the owner's plain statement:
   *This tour is not about the folder open here. Its first step, when there
   is one, picks code from the first of the Gateway's configured roots that
   has indexed code; every other step reads the whole index. Each step is a
   command to run at the terminal; the editor does not run them.*
2. **Steps** (`steps`), numbered: `### N. <title, prose 200>`; the `reason`
   as prose (500) — every reason, because the `oncall` one is an incident
   title from PagerDuty or Jira and others carry a symbol name; then the
   command (below).
3. **Further steps** (`more`), under *More, if you want them:*, the same shape,
   numbering continued.
4. **Skipped** (`skipped`), under *Not in this tour:* — *<kind label>: <reason,
   prose>*; kind labels *Why this code exists*, *Who owns this code*,
   *On-call triage*, *Your last 24 hours*, *Decisions*, *Glossary*, an unknown
   kind as inline code.
5. No steps and no `more` → *Nimbus found nothing to tour yet.*, followed by
   *Each skipped step above says why.* only when `skipped` is non-empty.
6. Footer: *The whole tour, at the terminal:* and a fenced `sh` line `nimbus
   wow`.

**A step's command** (`commandBlock(command)`, pure): an allowlist, not a
denylist — a denylist missed PowerShell's smart quotes (U+201C, U+201D and
U+201E close a `"…"` string, so a Gateway-quoted argument holding
`“ ; hostname ; ”` ran `hostname`). After `stripLineControls(command, 1_000)`
the text must be one line and start with `nimbus `. Outside double quotes
every character is one of `[A-Za-z0-9._\-/:+@= ]` (ASCII space only) and no
word starts with `@` (a PowerShell splat) or `=` (zsh's EQUALS). Inside
double quotes the same set plus a backslash, and a quoted argument holding a
backslash must start with a drive path `[A-Za-z]:\` — so the two Windows-path
forms stay accepted, the Gateway's `quoteForDisplay` form with backslashes
doubled (`nimbus why "C:\\Users\\Dana Ruiz\\a.ts" --line 3`) and single
backslashes (`nimbus why "C:\Users\Dana Ruiz\a.ts" --line 3`), while a UNC
path or a POSIX path with a backslash is refused. Quotes balance and `\"` is
refused. Everything else — `` ` ``, `$`, `%`, `!`, `; & | < > ( ) * ? [ ] { } ~ # ' ^`,
any non-ASCII character, a bare backslash (`nimbus why /tmp/a\b.ts`) and an
unquoted Windows path (the Gateway leaves `C:\repo\a.ts` unquoted, so on
Windows such a step is hidden; a Gateway ask) — is refused. Then it
is a fenced `sh` block
(a fence, so a triple-click copies exactly the line). Otherwise: *This step's
command is not shown: it holds characters a shell would expand. Run `nimbus
wow` at the terminal to see it.* `args` is not read: `command` is the
Gateway's one rendering of it (`tour-plan.ts:86-92`). The `why` step's command
carries an absolute path on this machine; it is the user's own, in a tab on
the same machine, so it is shown — the tab says it is not this folder.

**Errors:** `-32601` (latched) → *This Gateway has no tour — update the Nimbus
Gateway (7.31 or later), or it was started without a local index.*; `-32603`
→ the same sentence's second half, *This Gateway was started without a local
index, so it has nothing to tour.*; `-32602` → the message, `plainLine(…,
NOTIFY_MAX)` (not reachable with `{}`); anything else → *Nimbus could not plan
a tour: <message, plainLine NOTIFY_MAX>* with *Retry*.

**Ungated:** no model, no write.

### The people card (PR 2)

**Modules:** `src/people/client.ts` (`PeopleClientLike`: `peopleGet` only),
`src/people/person-id.ts` (pure: `isSendablePersonId`),
`src/people/person-cache.ts` (pure), `src/people/known-people.ts` (pure: the
registry), `src/people/render.ts`, `src/people/commands.ts`. No `vscode`
import.

**Which ids are sent.** `isSendablePersonId(id)`: 1–256 characters, no
whitespace, no control or format character, and **not** starting `git:` (an
alias that embeds an e-mail address and is not a person id). Anything else is
never sent, never registered and never rendered.

**The registry** (`known-people.ts`): entries `{ personId, label, from }`,
`from` one of `reviewer` (*Your branch*), `owner` (*Who owns this?*) or `you`
(a standup or contribution record). Each source **replaces its own entries**
on every update — the reviewers of the newest *Your branch* load, the
resolved owners of the newest *Who owns this?* brief, you from the newest
standup or record — so the set is what the user last saw. Deduped by id,
first label kept; at most 50; cleared on reconnect. A *Your branch* state
with no reviews — idle, no pull request, a failed or refused read — replaces
the `reviewer` entries with none. `label` is the display name the source
carried (`authorName`, `OwnershipOwner.label`, the identity's `displayName`
or *you*), `plainLine(…, 80)`; a null or e-mail-shaped one is replaced by *a
reviewer*, *an owner* or *you*.

**The cache** (`person-cache.ts`), owner ruling 1:

- `get(id)` → `{ kind: "person", person } | { kind: "none" }`, or throws.
- A person is kept **10 minutes**; a `null` (no such person) is kept **10
  minutes** too — the negative cache. Person rows change on sync and link,
  not by the minute, and each miss is a full scan.
- A second `get` for an id in flight **joins** it. Failures are not cached.
- At most 200 entries, least recently used dropped first.
- An epoch fence drops a read that started before a reconnect; the cache is
  cleared on reconnect, with the other caches.

**`Nimbus: Show Person`** (`nimbus.showPerson`), palette-visible:

- **From a *Your branch* reviewer row** (context menu, `viewItem ==
  nimbus.branch.reviewer`): the command reads **only** the person id the view
  itself recorded for that row in its last load — a host-held map from the
  row's `id` — never a payload. A row the map does not know falls back to the
  pick.
- **From the palette**: a Quick Pick over the registry, grouped *Reviewers on
  this branch's pull request*, *Owners from your last Who owns this?*, *You*;
  label the entry's label, description its group, each
  `noCodicons(plainLine(…, 80))`. Empty → information
  *Nimbus can show a person it has met in this window: open Your Branch on a
  pull request with reviews, or run Who owns this? on a file.*

Then `cache.get(id)` under *Reading the person from the index…* (it can take
seconds on a large index; the notification says nothing else), and:

- a person → `Person — <safeTitlePart(name)>.md`, `name` the `displayName`
  unless it is null or e-mail-shaped, else the entry's label;
- `none` → information *Nimbus has no person record for <label> any more.*
  (cached, so a second click within 10 minutes reads nothing).

**The card** (`src/people/render.ts`), from `PersonView`:

1. `# <displayName, prose 200>`, or `# A person with no name recorded` when
   it is null or e-mail-shaped.
2. **Accounts:** *GitHub* `githubLogin`, *GitLab* `gitlabLogin`, *Slack*
   `slackHandle` — each in inline code, each only when not null, not blank and
   not e-mail-shaped (a handle can be an address; it is then treated as
   absent); none → *No account handle recorded.*
3. **Also known to:** the names *Jira*, *Linear*, *Notion*, *Bitbucket*,
   *Microsoft*, *Discord* for each of `jiraAccountId`, `linearMemberId`,
   `notionUserId`, `bitbucketUuid`, `microsoftUserId`, `discordUserId` that
   is not null — **the service names only**; those ids are opaque account
   numbers, not something a reader can use.
4. `linked` → *Nimbus has linked this person's accounts across services.*;
   else *Nimbus knows this person from one service; their other accounts may
   be separate records.*
5. *Authored N items in the local index.* (`itemCount`).
6. *Person id* `<id>` in inline code.
7. Always: *From the local index, as of the last sync. Nimbus does not show
   e-mail addresses.*

`canonicalEmail` and `metadata` are never read by the renderer: a test passes
a sentinel in each and asserts it is absent from the output, the log and the
tab title.

**Feeding the registry and the rows.**

- *Your branch* (`src/branch/rows.ts`): `reviewRows` gives a reviewer row
  `id: nimbus.branch.reviewer:<generation>:<ReviewEntry.id>` — keyed on the
  review, as the view's other rows are keyed on what they show
  (`nimbus.branch.thread:<key>`), never on position, so a row from an earlier
  load cannot resolve to whoever sits at its index now; and carrying the
  view's **connection generation**, a counter bumped by the same
  `connection.onState` subscription that clears the map, so a row from
  before a reconnect misses the new map — even when the new load holds the
  same review — and falls back to the pick rather than sending the previous
  Gateway's person id to the new one. (Per connection, not per load: a load
  generation would change every reviewer row's `TreeItem.id` on each
  refresh.) It gets that id and `contextValue: nimbus.branch.reviewer`
  **only when** its `authorId` passes `isSendablePersonId`. The rows and the view's
  `id → { personId, label }` map of its last load are built in the same pass
  over `latestPerReviewer`, after `reviewRows`' own `verb === undefined`
  skip, so a row and its map entry cannot disagree; the view hands the same
  reviewers to the registry. The row's click is unchanged (it opens the
  review). A reviewer with no id gets neither.
- *Who owns this?* (`src/briefs/commands.ts`): after a successful render, the
  brief's owners with `resolved: true` and a sendable `externalId` — across
  `target`, `parentDirectory` and nothing else (the `service` and CODEOWNERS
  owners are strings, not ids) — are handed to the registry.
- The standup and contribution record (PR 1 leaves a hook; PR 2 wires it):
  the identity's id, when sendable, as *you*.

**Errors:** `-32601` (latched) → *This Gateway has no people index — it was
started without a local index.*; `-32602` → the message, `plainLine(…,
NOTIFY_MAX)` (not reachable after `isSendablePersonId`); anything else →
*Nimbus could not read that person: <message, plainLine NOTIFY_MAX>* with
*Retry*.

**Ungated:** a local read, no model, no write.

### Errors and older Gateways (both PRs)

The existing `UnsupportedLatch`, keyed by method, cleared on reconnect.
`briefing.*` is latched under all four method names at once on any one's
`-32601`, since the namespace is present or absent as a whole. A `-32000` is
never latched. Message text other than what the tables show goes only to the
log.

| Method | `-32601` (latched) message | Mapped | Other |
|---|---|---|---|
| `agents.standup` | *This Gateway has no standup agent — update the Nimbus Gateway (7.21 or later).* | `ERR_STANDUP_IDENTITY_UNRESOLVED` (above) | the brief table |
| `agents.negotiate` | *This Gateway has no contribution-record agent — update the Nimbus Gateway (2.2 or later).* | — | the brief table |
| `agents.excellence` | *This Gateway has no service-health agent — update the Nimbus Gateway (11.25 or later).* | undeclared service (above) | the brief table |
| `briefing.*` | *This Gateway has no morning briefing — update the Nimbus Gateway (10.53 or later).* | `ERR_BRIEFING_NOT_FOUND` (above) | message + *Retry* |
| `tour.plan` | *This Gateway has no tour — update the Nimbus Gateway (7.31 or later), or it was started without a local index.* | `-32603` (above) | message + *Retry* |
| `people.get` | *This Gateway has no people index — it was started without a local index.* | — | message + *Retry* |

`people.get` has no version clause: it predates every Gateway the extension
supports, so its `-32601` means only the missing index.

### Gate and trust summary

| Surface | RPC | Model? | Writes? | Gate |
|---|---|---|---|---|
| My standup | `agents.standup` | may (synthesis) | no (may run `git config` on the Gateway host) | `"brief"` |
| My contribution record | `agents.negotiate`, never with `personId` | may (synthesis) | no (same) | `"brief"` |
| How are our services doing? | `agents.excellence` | may (synthesis) | no | `"brief"` |
| Their scope pick | `services.list` (the Phase 5 cache) | no | no | outside |
| Morning briefing, earlier briefings | `briefing.latest` / `status` / `list` / `get` | no | no | outside |
| Running a briefing | none — `nimbus briefing now` as text | — | — | — |
| Tour | `tour.plan` | no | no (may run `git config`) | outside |
| Tour steps | none — text to copy | — | — | — |
| People card | `people.get` | no | no | outside |

**`test/unit/egress-choke-point.test.ts` gains:**

- **PR 1:** `.agentsStandup(`, `.agentsNegotiate(`, `.agentsExcellence(` in
  `GATED_BRIEF_CALLS` (and so in the "only in the choke point" and
  "extension.ts never touches" checks); and *the contribution record is about
  you only*: no file under `src/` that contains `agentsNegotiate` contains
  `personId` — worded so it fails with owner ruling 2 in its message. (The
  renderer reads `subject.personId`; it does not name the call.) The scan
  reads comments too, as the existing call-shape scan does
  (`egress-choke-point.test.ts:150-153`), so `gated-client.ts` — which names
  the call — must not spell `personId` even in a comment; its doc comments
  say *a person* instead.
- **PR 2:** *`src/briefing/`, `src/tour/` and `src/people/` reach no gated
  call* — none imports `egress/gated-client`, contains a `CALLS` shape or a
  `.agents[A-Z]` call; *no terminal* — none of their files contains
  `createTerminal` or `sendText`; and *a briefing is never run* — neither
  `briefingRunNow` nor `briefing.runNow` appears anywhere in `src/` (needles
  built with `join`, as the proposals test does), with owner ruling 4 in the
  message. Each with a "the scan sees the files" companion.

**Trust boundaries:**

- Every Gateway string follows the shared rules.
- No command takes an id from its arguments: the reviewer row resolves
  through the view's host-held map; the palette offers only the registry; the
  briefing pick resolves the run id the list returned; the brief picks build
  their own params.
- Nothing is written to `workspaceState`, a file or the log beyond method
  names, statuses, counts and codes.
- The negotiate wire object is built from `sinceMs` alone, so no path through
  the seam can add a person (unit-tested with a forged argument).

### Manifest and settings

- Commands, all palette-visible, no `*Focus` clauses, each finding or
  prompting for its target: `nimbus.brief.standup`, `nimbus.brief.negotiate`,
  `nimbus.brief.excellence` (PR 1); `nimbus.showBriefing`,
  `nimbus.showEarlierBriefings`, `nimbus.showTour`, `nimbus.showPerson` (PR 2).
- `view/item/context` on `view == nimbus.branchView && viewItem ==
  nimbus.branch.reviewer`: *Show Person* (PR 2).
- No new setting, view, bundle, `real-*.ts` adapter or `.vsix` change. The
  count of files importing `vscode` stays at twelve.

## Delivery

**Two PRs**, each releasable on its own. PR 1 is three gated briefs — the
gate, the catalog, the choke-point test, the reviewers' questions about
egress. PR 2 is four ungated local reads with no model in sight — the
reviewers' questions about personal data and third-party text.

1. **`feat(briefs): your standup, your contribution record, and how your
   services are doing`** — the three catalog rows and the two `BriefContext`
   members, `gateTeamDayBriefs`, the window and scope picks, the three
   renderers, `withoutFlagAdvice`, the error handler, the choke-point
   additions, and the `me_person_id` correction to Phase 7's two on-call
   strings (and the OS-user-name clause dropped from one; the tests that pin
   them).
2. **`feat(people): the morning briefing, a tour of the index, and the people
   card`** — `src/briefing/`, `src/tour/`, `src/people/`, the reviewer rows'
   id and context value, the registry hooks in *Who owns this?* and the PR 1
   briefs, the latch entries, and the remaining choke-point assertions.

PR 1 builds on Phase 7 PR 2 (#188, merged to `main` as e2cb27d, which this
branch contains): it owns `gated-client.ts`'s on-call seam, `catalog.ts`'s
`"incident"` member and the two strings PR 1 corrects.

Docs as each lands: `CLAUDE.md`'s surface list (the three briefs in the gate
paragraph's prompting briefs; the briefing, tour and people card among the
ungated reads; `briefing.runNow` and a colleague's `personId` named as never
sent, and why), `docs/architecture.md` (the decisions and rejected
alternatives above), `docs/ROADMAP.md` (Phase 8 removed as it ships; *Left
out* below recorded), and `README.md`'s feature list.

## Review findings not applied

One review, 2026-12-15, twelve findings, each checked against the pinned
client and SDK, the Gateway at 12.7.4 and this branch. All twelve held and
are applied; none touched an owner ruling. Parts of them were applied
narrower than proposed:

- **Finding 2's rendering arm.** The `os` sentence stays in the shared *Who*
  section rather than becoming standup-only dead code: negotiate does produce
  `os` on 12.7.4.
- **Finding 4's alternative id.** `nimbus.branch.reviewer:<loadSeq>:<n>` was
  not taken as proposed: the id stays keyed on `ReviewEntry.id`, following the
  view's existing convention, never on position. A later ruling (PR #189's
  review) added a connection generation in front of it,
  `nimbus.branch.reviewer:<generation>:<reviewId>`, so a row from before a
  reconnect misses the new map and opens the pick, as the wiring test
  requires.
- **Finding 7's choice of clamp.** Notifications take Phase 7's 80, not the
  draft's 200, so the two phases' notifications read alike.
- **Finding 10's e-mail-shaped names.** Replaced by each surface's no-name
  text, rather than left for a later decision: the Gateway does store an
  address as a display name (`G/people/parse-from-header.ts:76-89`), and
  owner ruling 1 says the card never shows one. *Your branch*'s existing
  reviewer row labels, which predate this phase, are not changed here.

## Left to the builder

- Row and tab icons beyond those named; the three catalog icons may change if
  a codicon reads better in the Agents view.
- Whether the standup's sections with nothing in them are listed with *None in
  this window.* or folded into one line.
- The exact Quick Pick separators' wording.
- Whether *Show a Tour…* keeps its ellipsis with no prompt after it: the title
  is the owner's (ruling 3). If the builder finds it misleading, raise it with
  the owner rather than rename it.

## Testing

Unit tests for every pure module, including:

- **Catalog and offers:** `BRIEF_CATALOG` holding the three rows with
  contexts `"self"`, `"self"`, `"serviceScope"`, `needsEditor` false; the
  Agents view listing them; `offersFor` offering none on any snapshot; the
  context panel's argument allowlist unchanged (`"serviceScope"` commands are
  not in the `{ service }` set).
- **Gate seam:** each brief's wire object equal to the preview text; a forged
  negotiate argument `{ sinceMs: 1, personId: "x" }` reaching the raw client
  as exactly `{ sinceMs: 1 }`, and `{}` as `{}`; `timeoutMs: 120_000`; cancel
  → `EgressCancelled` with no client call; a disconnect while the preview is
  open → `GatewayNotConnected`; a reconnect meanwhile sending through the new
  client; the meta rows of the table (inputs, the `git config` omission on
  standup and negotiate only).
- **Picks:** each window item's params (`259_200_000`, `604_800_000`,
  `15_552_000_000`, `31_536_000_000`, `{}`); the excellence scope list —
  declared services only, repository first, an id `parseServiceArg` refuses
  left out, teams deduped and counted, an e-mail-shaped owner never offered
  while `@payments` and `group:default/payments` are, nor `Alice
  <alice@acme.com>`, a blank, a padded (` @payments`) or a multi-line owner,
  50 at most, each `ok: false` reason (disconnected, unsupported, failed)
  leaving *All declared services* under the reason's separator, a `$(…)` in
  an owner drawing no icon; `service` and `team` never both set; the window
  merged in.
- **Standup renderer:** each `identity.source` sentence and an unknown one;
  an e-mail-shaped `displayName` reading *About: you*; `personRowExists: false`; `query.sinceMs` read as absolute; each section's
  three count arms; `last_touch` wording; each note only when non-zero;
  `threadCount`; links only when safe.
- **Negotiate renderer:** `isOther: true` opening no tab; `personId` null
  rendering the unresolved sentence (naming `git config user.email` and the
  GitHub login, and saying `me_person_id` is not read), no lane, and no
  `missing_user_identity` gap, which goes to `redacted`; `agentActions` with
  each half zero and both non-zero; each lane `null` versus a
  zero value; coverage shown only when partial; `stats` null; an absolute
  ownership directory (POSIX, UNC, `C:\`) written *(a repository root)*;
  `query.sinceMs` read as a duration (90 days → *the last 90 days*);
  `unavailableEvidence`; evidence *and N more*; sources arms.
- **Excellence renderer:** every lane arm, `ok: false` for each lane, an
  unknown `kind` in each union; owners with an address counted not shown;
  empty `services` for a team and for all; `capped`, `unknown` and
  `unsynced` on an incident count, and `unsynced` on `no_data`; an empty
  `dora` value.
- **Flag advice:** a gap naming `--person`, `--service` or `--team` in
  `detail` or in `remediation` replaced and its original in `redacted`, which
  the command logs; a gap naming `nimbus people list` kept.
- **Brief errors:** every row of the table, including
  `ERR_STANDUP_IDENTITY_UNRESOLVED` never showing the Gateway's message (a
  sentinel `mePersonId` in it must not appear; `me_person_id` must); the
  undeclared-service `-32602` reopening the pick; no *Retry* for mapped
  errors or `-32602`; a latched `-32601` shown before the pick and the gate.
- **Phase 7 correction:** the two on-call strings name `me_person_id` and not
  `mePersonId`, and `oncall-input.ts`'s no longer promises an OS user name.
- **Briefing:** `run` null with each status arm (demo, disabled, a failed last
  run, never run with and without `nextFireMs`, status unread); the header
  from the typed run, `counts` null and with zeros; the local-date staleness
  line; the *later run* line only when later and not `ok`; the Markdown fenced
  with a fence longer than any backtick run in it, a bidi override and a NUL
  stripped, 70,000 characters cut with *… (cut)*; `markdown` null; the
  run-now block present and no call made; the list pick's labels for `manual`,
  `skipped`, `failed`, a headline holding a newline, `$(…)` and 300
  characters; `formatLocalDateTime` for a past instant (*Mon 14 Dec 07:30*,
  not *2d ago*) and an invalid one; an earlier run read with its status in
  parallel, and with the status read failing; `ERR_BRIEFING_NOT_FOUND` on
  `-32602` reopening the pick with and without `retentionDays`; the tab title
  from `firedAt` only, and `Morning briefing.md` for an invalid `firedAt`;
  one `-32601` latching all four methods.
- **Tour:** the header's plain statement always present; steps, `more` with
  numbering continued, `skipped` with each kind label and an unknown one; an
  `oncall` reason holding `[x](command:…)`, a backtick fence and a newline
  coming out as text; `commandBlock` accepting `nimbus why /a/b.ts --line 3`
  and both quoted Windows-path forms, and refusing a command with `` ` ``,
  `$(`, `$HOME`, `%`, `!`, `\"`, a smart quote, `; & | < > ( )`, a glob, a
  word starting `@` or `=`, a UNC path, an unquoted Windows path, a newline, a
  backslash outside a quoted argument (`nimbus why /tmp/a\b.ts`, shown as
  text), or not starting `nimbus `; no `args` read; the empty-tour sentence with and
  without `skipped`; `-32603` and `-32601` wording.
- **People:** `isSendablePersonId` refusing empty, 257 characters, a space, a
  bidi override, `git:a@b.c`; the registry replacing per source, deduping,
  capping at 50, clearing on reconnect; the cache's 10-minute positive and
  negative entries, an in-flight join, a failure not cached, the LRU at 200,
  the epoch; the card's every field arm, a sentinel `canonicalEmail` and a
  sentinel inside `metadata` absent from the output, the title and the log;
  an e-mail-shaped `displayName` absent from the heading, the title and the
  registry label; `none` as a message; reviewer rows carrying `id` and
  `contextValue` only with a sendable `authorId`; the row map resolving a row
  of the last load, and a row id from an earlier load whose review is not in
  this one falling back to the pick even when this load has reviewers, as
  does a row from before a reconnect whose review is in the new load (its id
  carries the earlier connection generation); a
  load with no reviews emptying the registry's reviewers; *Who owns this?*
  registering only `resolved` owners with sendable ids.
- **Choke point:** the new assertions, each shown to fail on a planted
  offender.
- **Manifest:** the seven commands palette-visible with no `*Focus` clause;
  the reviewer context-menu `when` clause.

### Review focus — the five likeliest real-world failures

1. **A dossier on a colleague by another road.** `personId` is one optional
   key; a future "Show Person → their contribution record" button, a spread
   of a params object, or a widened seam type would send it. The seam builds
   the wire object by name and a test greps for it; reviewers should still
   read every negotiate call site.
2. **"Nothing happened" printed over "Nimbus does not know who you are".** An
   `os`-resolved contribution record (12.7.4's standup has no `os` tier, so
   there it refuses instead), an override id with no person row, and a
   negotiate subject that did not resolve each produce empty sections that
   look like a quiet week. The sentences in the identity sections are what
   stops that; check them on a real index where `git config user.email`
   matches nobody — and with `me_person_id` set, where the standup resolves
   and the contribution record, which ignores the key on 12.7.4, does not.
3. **The two `sinceMs`.** Standup's result carries an absolute cutoff;
   negotiate's carries the duration. Rendering negotiate's as a date gives
   *since 1970*; rendering standup's as a duration gives a window of 56 years.
4. **The people card's cost.** A full scan per `people.get` on a large index
   (hundreds of thousands of items) may take seconds and blocks the Gateway's
   other reads meanwhile. Nothing may call it for a row nobody clicked; the
   negative cache matters as much as the positive one.
5. **Third-party text in the briefing.** Mail subjects and calendar titles are
   the least-controlled strings this extension has rendered; a fence chosen
   too short, or a line separator missed, turns the tab into live Markdown.

### F5 checks (against a live Gateway, 12.7.4+)

- The standup, each window, with `me_person_id` set, with only `git config
  user.email`, and with neither (the refusal's wording, and that the Gateway's
  own message is only in the log); the preview's text and omission; *Always
  send Agent Briefs here* covering all three briefs.
- The contribution record, each window, resolved and unresolved (including
  with only `me_person_id` set, which 12.7.4 ignores here — the unresolved
  sentence must say so, and the Gateway's `me_person_id` gap must be only in
  the log); the preview's JSON showing no `personId`; a lane that fails (a
  pass never run).
- Excellence for a repository service, another declared service, a team from
  the catalog, and all; a service removed from nimbus.toml since the catalog
  was read (the reopened pick); the teams list showing no address.
- The briefing with a run today, a run from yesterday, briefing disabled, a
  demo Gateway, never run; earlier briefings including a failed run; the tab
  in the editor and in the Markdown preview (nothing fetched, nothing
  clickable inside the fence).
- The tour on a Gateway with several roots (the statement holds), with no
  incidents (`oncall` skipped), and each command pasted into PowerShell,
  `cmd.exe` and a POSIX shell.
- The people card from a reviewer row and from the palette after *Who owns
  this?*; a second click inside 10 minutes making no call (the Gateway's
  log); the time a `people.get` takes on the tester's index, recorded in
  `docs/architecture.md`.

## Left out (to `docs/ROADMAP.md`)

- **An author→person lookup** (owner ruling 1), so the people card can sit on
  the blame hover: `agents.whyPeek` returning the blame author's person id,
  or a model-free lookup by name or e-mail — a *Gateway ask*. Typing
  `people.search` would cover part of it — a *client ask*.
- **An index on `item(author_id)`**, so `people.get`'s count is not a full
  scan — a *Gateway ask*.
- **A typed `briefing.ready` subscriber** (owner ruling 4), so a briefing
  tab or chip could learn of a new run without polling — a *client ask*.
- **The standup refusal's config key**: `ERR_STANDUP_IDENTITY_UNRESOLVED`
  names `[user] mePersonId`, which the parser ignores; the key is
  `me_person_id` — a *Gateway ask* (a wording fix). The same message says it
  tried the OS user name, a tier `handleStandup` never feeds; either feed it
  or stop saying so (`tour.plan` must move with it, `G/ipc/tour-rpc.ts:68-74`).
- **`agents.negotiate` reading `[user] me_person_id`**: `handleNegotiate`
  passes no override, so the key that resolves your standup and on-call brief
  does not resolve your contribution record, while its own
  `missing_user_identity` gap advises setting it — a *Gateway ask*: load
  `[user]` as `handleStandup` does. Until then the extension says the key is
  not read and keeps the Gateway's advice in the log.
- **A tour of one repository**: `tour.plan` with a root or repository
  parameter, so the tour can be about the open folder — a *Gateway ask*.
- **`/standup` and `/excellence` in the `@nimbus` participant**, and streamed
  briefs — *Later (Part 1)*.
- **A contribution record about a colleague** — stays at the terminal (owner
  ruling 2); not a roadmap item.
