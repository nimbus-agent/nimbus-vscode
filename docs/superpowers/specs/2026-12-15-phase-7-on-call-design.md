# Phase 7 — On call from the editor: design

Status: revised after Antigravity's review, 2026-12-15. Implements
`docs/ROADMAP.md` → *Part 1* → *Phase 7* on `@nimbus-dev/client` 0.26.0
against Gateway 12.7.4. Four owner rulings of 2026-12-15 bind it: remediation
as command text only; incidents in a tenth sidebar view; the chip always shown
while there is schedule data; the incident record's Markdown kept in a code
block. One correction to the roadmap's wording, and one to the recon it was
planned from, are stated where they apply. Review findings not applied are
listed under *Review findings not applied*.

## Intent

When you are on call, the editor is where you already are when the page comes
in. It should be able to say, without a trip to PagerDuty or a terminal: am I
on call right now, and who else is; what happened during my shift and what
the next person inherits; which incidents are open, what the Gateway has put
together about each, and in what order things happened; and, for the incident
in front of me, what deployed, merged and broke just before it.

Everything here reads the **local index** and writes nothing. The one
exception to "reaches no model" is the `oncall` agent's brief, which is
gated like the other briefs. Remediation stays where a person can approve it:
at the terminal. The editor shows the command to copy and never runs it.

## Goals

1. **An on-call chip** in the status bar from `oncall.now`: whether you are on
   call, who is, and whether the schedule data is stale.
2. **Who is on call**, in full, in a read-only tab (`oncall.now`).
3. **The shift handoff** (`oncall.handoff`) in a read-only tab: the shift's
   events, deployments, what is still open, what to watch, and — because this
   extension declares `editor` — the incident-record sections the Gateway
   serves only to the owner's own surfaces.
4. **An Incidents view**, the tenth view in the Nimbus container, after *Your
   Branch*: one row per incident record (`incident.list`), open first, each
   opening its **record** (`incident.get`), **timeline** (`incident.timeline`)
   or the **findings** of the incident radar (`incident.findings`) as
   read-only Markdown tabs.
5. **Remediation as text**: the incident record tab shows `nimbus incident
   remediate <id>` and its dry-run form to copy, never run.
6. **The on-call brief** (`agents.oncall`) behind the pre-flight gate under the
   existing `"brief"` kind, its incident chosen from a Quick Pick of open
   PagerDuty incidents.

## Non-goals

- **Remediation proposals in the editor.** Owner ruling: `incident.proposals`
  is never called. It is not a read: for an `editor` caller it derives the
  proposals and **stores** new proposal rows on the Gateway
  (`G/ipc/incident-rpc.ts:660-669`, `G/incident/remediation.ts:305-330`),
  which the owner's terminal listing then shows. The roadmap's "a remediation
  proposal shows the `nimbus incident remediate …` command" is met by showing
  the command for the **incident**, not for a proposal the editor has listed;
  the terminal's own listing derives the proposals when the user runs it.
- **Running anything at a terminal.** Unlike the agent-kit hint, which types
  its command without running it, nothing here even opens a terminal:
  `remediate` and `undo` are consent-gated actions that only a person at the
  terminal may approve (`--yes` is refused by the CLI on purpose).
- **`incident.investigate`, `assemble`, `remediate`, `dryRun`, `undo`, the
  runbooks, the advisory switch.** Owner-write; the Gateway refuses each to an
  `editor` connection (`requireOwnerKind`, `incident-rpc.ts:111-119`), and the
  client does not type them.
- **`incident.debt`, `incident.advisory`, cascade groups** (`cascade: true`).
  Readable by an editor, but outside the roadmap item; to *Later*.
- **Older record versions in the timeline.** The tab shows the current
  version; `version` is never sent.
- **Scoping *who is on call* to a service.** The chip and the tab read every
  indexed schedule; `nimbus oncall now --service` stays at the terminal.
- **Streaming the brief** (`subscribeAgentBrief<"oncall">`). The promise form,
  as every other brief here.
- **An `/oncall` participant command.** Outside the roadmap bullets.
- **New Gateway or client work.** Everything below is typed in 0.26.0.

## Anti-goals

- **An empty list read as "nobody".** `oncall.now`'s `shifts: []` is never
  rendered as "nobody is on call"; only `status: "none_on_call"` says that, and
  `no_data` / `no_match` are refusals, not answers (the client's own JSDoc,
  `C/oncall.d.ts:56-59`).
- **Stale schedule data shown as live.** Any `sources[].stale` puts a warning
  on the chip and a sentence in every on-call tab.
- **A refusal read as "you are clear".** `ERR_ONCALL_NO_ACTIVE_INCIDENT` and
  `ERR_ONCALL_IDENTITY_UNRESOLVED` have opposite fixes and are never collapsed
  into one message (the Gateway's own rule, `G/agents/oncall.ts:103-108`).
- **A write the user did not ask for.** No surface in this phase writes on the
  Gateway. A test keeps `incidentProposals` out of `src/`.
- **Third-party text that can act.** Titles, timeline text, finding details and
  the record's Markdown come from PagerDuty, Jira, Sentry, Monte Carlo and
  Bigeye. None of it is rendered as live Markdown, and no link opens unless
  `safeExternalUrl` accepts it.
- **A pasted command that does something else.** A remediation command is
  shown only for a record id of the Gateway's own shape (`inc_` plus 16 hex
  digits), which needs no quoting in any shell.

## Facts this design rests on (checked 2026-12-15)

Against the installed client (`node_modules/@nimbus-dev/client/dist`, 0.26.0,
abbreviated `C/`), the SDK it re-exports (`@nimbus-dev/sdk`), and the Gateway
source at 12.7.4 (`C:\Gitrep\Nimbus`, `G/` = `packages/gateway/src`). The
extension connects with `kind: "editor"` (`src/connection/open-client.ts:20`).

- **`oncallNow({ service? })`** → `OncallNowResult` (`C/oncall.d.ts`).
  `status` is `ok | none_on_call | no_match | no_data | string`; `youAreOnCall`;
  `shifts` (current, at most 50, `ONCALL_NOW_MAX_CURRENT`) and `next` (at most
  50), each an `OncallShiftView` (`source`, `userName`, `userEmail`,
  `scheduleName`, `policyName`, `level`, `startMs`, `endMs` — both null for a
  JSM shift — `isMe`, `serviceNames`, `serviceIds`); `sources[]` with
  `oldestFetchedMs` and `stale`; `known` (no_match only); `gaps: string[]`.
  With no shift rows at all the Gateway answers `no_data` with exactly one gap,
  *No on-call shifts are indexed: connect PagerDuty or Jira Service Management
  (`nimbus connector auth pagerduty` / `nimbus connector auth jira`) and let a
  sync run.*, and empty `sources` (`G/index/oncall-now-query.ts:242-259`). A
  source is `stale` when its oldest `fetched_at_ms` is null or older than
  **`ONCALL_STALE_MS` = 1 hour** (`G/index/oncall-shift-types.ts:12`,
  `oncall-now-query.ts:239`). `youAreOnCall` is computed from the whole current
  set, so the display cap never hides your own shift (`:302-303`). `isMe`
  comes from the connector: PagerDuty's `/users/me`, falling back to the
  configured `from_email` (`G/connectors/pagerduty-oncall.ts`). Params: only
  `service` (non-empty, ≤128); anything else is `-32602`. A Gateway with no
  local index skips the method, which reaches the client as `-32601`
  (`G/ipc/server/dispatchers/ops-rpcs.ts:36-41`).
- **`oncallHandoff({ since?, until?, service? })`** → `OncallHandoffResult`.
  `since`/`until` are strings the Gateway parses in **its** time zone
  (`G/util/point-in-time-parse.ts`): `2026-11-11T09:00Z`, `2026-11-11T09:00`,
  `2026-11-11`, `yesterday-09:00`, `today-14:30`, or a relative offset into the
  past, `-2h` (units `s m h d w`). Each 1–64 characters; `since < until`; a
  window over **31 days** is `-32602`; an instant in the future or before 2000
  is refused. Default window: your current shift when the index has one
  (`basis: "own_shift"`, capped at 7 days), else the last **12 hours**
  (`basis: "default"`); `window.reason` is one sentence saying which
  (`G/index/oncall-handoff-query.ts:24-30, 328-363`). Every list is capped at
  50 with its pre-cap `total` (`HANDOFF_LIST_CAP`); shift lists at 10.
  `status` is `ok` or `no_match` (an unknown `service`, with `known` service
  ids, ≤20, and empty sections). `gaps` are `{ code, detail }`.
  **`records`** is attached only when the caller's kind is an owner-read kind
  (`cli`, `ui`, `editor`), `status` is `ok` and the service filter matched a
  configured service (`G/ipc/oncall-handoff-rpc.ts:119-132`); `records.status`
  is `ok` or `no_records`. Errors are all `-32602`, prefixed
  `oncall.handoff: …`, through the same `OncallNowRpcError`.
- **`incidentList({ open?, service?, source?, limit?, cascade? })`** →
  `{ status: ok | none | no_data, records: IncidentSummary[], sources[] }`.
  Newest first by open time, then id; null open times last
  (`G/incident/incident-store.ts:207-228`). `limit` 1–200, default 50.
  `source` is one of `pagerduty | jira | sentry | montecarlo | bigeye`.
  `no_data` = no record stored and no source connected; `none` = records exist
  or a source is connected, but none matches (`incident-rpc.ts:255-259`).
  A record id is `inc_` + the first 16 hex digits of SHA-256 of the trigger
  item id (`G/incident/incident-id.ts:11-13`). Records are written only by the
  Gateway's incident engine or the owner's `incident assemble`.
- **`incidentGet(id)`** → `{ record: IncidentRecordDetail }` or
  `{ record: null, reason: "no_item" | "not_assembled", triggerItemId? }`;
  never throws for an unknown id. `record.markdown` is the Gateway's rendering,
  which hardens titles and links itself (`hardenedTitleLink`,
  `G/agents/_lib/render/text.ts:88`); `record.record` is the untyped
  `IncidentRecordV1`; `cascade` is untyped and may carry a `markdown` string.
  `-32602` `ERR_INCIDENT_AMBIGUOUS` / `ERR_INCIDENT_NOT_A_TRIGGER` only for an
  id that is not a record id.
- **`incidentTimeline({ id, version? })`** → `{ recordId, version,
  currentVersion, events, notes }`; each event `atMs`, `atBasis` (`source` or
  `observed`), `kind`, `source`, `itemId`, `text`, `rule`. `-32602`
  `ERR_INCIDENT_NOT_FOUND` when no record is stored for the id (a pruned
  record).
- **`incidentFindings({ all?, limit? })`** → `{ findings }`, open first, newest
  first; `limit` 1–500, default 50. A finding's `kind` is `radar` or `anomaly`;
  its `detail` is JSON of at most 4,096 bytes (`FINDING_DETAIL_MAX_BYTES`,
  `G/incident/finding-store.ts:18`), shape by kind. Findings belong to a
  service, not to a record.
- **All five incident reads check the kind first**: anything but `cli`, `ui`
  or `editor` gets `-32000` `ERR_INCIDENT_FORBIDDEN_CLIENT: …` before any query
  (`incident-rpc.ts:122-128, 643-655`).
- **`agentsOncall({ incidentId?, service?, sinceMs? }, { timeoutMs? })`** →
  `OncallBrief` (`@nimbus-dev/sdk` `brief-composites.d.ts:300-325`,
  `brief-types.d.ts:381-522`). `incidentId` is an **index item id** of type
  `incident` — only PagerDuty incidents are that type
  (`G/agents/_lib/oncall-queries.ts:154-159`,
  `G/incident/trigger-sources.ts:14-20`), so it is an `IncidentSummary`'s
  `triggerItemId` with `triggerService: "pagerduty"`, never the `inc_…`
  record id. `incidentId` ≤512 characters; `service` ≤**64**
  (`G/ipc/agents-rpc/limits.ts:6`); not both (`-32602`). With neither, the
  Gateway resolves the local owner: `[user] mePersonId`, else `git config
  user.email` **run on the Gateway's machine**, else the OS user name; an
  `editor` may use that shape. Refusals are `-32000` with
  `ERR_ONCALL_NO_ACTIVE_INCIDENT`, `ERR_ONCALL_INCIDENT_NOT_FOUND`,
  `ERR_ONCALL_IDENTITY_UNRESOLVED` (`G/agents/oncall.ts:78-121`,
  `handlers-core.ts:125-131`); their messages cite CLI flags (`--incident`,
  `--service`). An explicit `incidentId` is accepted whatever its status. The
  brief is built deterministically from the index, then may be rewritten by a
  configured synthesis model (`emitBriefWithSynthesis`). Its fields:
  `incident` (never absent: `id`, `title`, `url`, `status`, `severity`,
  `urgency`, `openedAtMs`, `pagerdutyServiceId`, `assigneeEmails`),
  `selection` (`explicit | auto_assigned | auto_service`),
  `otherActiveIncidents`, `syncFreshness` (`lastSyncMs`, `ageMs`, `reason`),
  `onCallNow` (null without a PagerDuty service id; else a status as
  `oncall.now`'s, `shifts`, `next` ≤3, `sources`, `gaps`), `binding`
  (`nimbusServiceId`, `pagerdutyServiceId`), `deployment`, `change`, `ciRun`
  (each nullable), `messages`, `priorIncidents`, `counts`, `truncatedCount`,
  and `gaps: GapNote[]`.
- **What writes.** Read in the source, per method: `queryOncallNow`,
  `queryOncallHandoff`, `readHandoffRecords`, `listRecords`, `getById`,
  `versionsOf`, `readTimeline`, `listFindings`, `readCascade` and the oncall
  agent's queries contain no `INSERT`, `UPDATE` or `DELETE`, and none calls a
  connector, the network or a model. `incidentProposals` writes (above).
  `emitBriefWithSynthesis` writes nothing; it may reach a model.
- **No change event.** The client has no `subscribe*` for on-call or
  incidents; `subscribeConnectorConfigChanged` is the nearest signal.
- **When each method arrived** (`git log` in `C:\Gitrep\Nimbus`; tags are
  Gateway versions): `agents.oncall` 7.22.0 (#1509); `oncall.now` 10.51.0
  (#1972); `oncall.handoff` 10.65.0 (#2018); `incident.list`/`get` 10.69.0
  (#2030), `timeline` and the handoff's records 11.1.0 (#2038), `findings`
  11.5.0 (#2053); and the **`editor` kind** that the incident reads and the
  handoff's records need, **12.1.0** (#2303). Before 12.1 the extension's
  declaration is an unknown kind, so the incident reads answer
  `ERR_INCIDENT_FORBIDDEN_CLIENT` and the handoff omits `records`.
- **Shared helpers, as they are on `main`:** `oneLine`, `escapeInline`,
  `inlineCode`, `fenceFor`, `clampText` (`src/markdown-text.ts`);
  `safeExternalUrl` (`src/branch/safety.ts`); `gapsFooter`, fixed in Phase 6
  to escape `detail` and `remediation` (`src/briefs/render.ts:33`);
  `reviewBodyLines` (`src/branch/prereview.ts:36`), the per-line strip and
  cap; `rpcErrorToken`, `isMethodNotFound`, `createUnsupportedLatch`
  (`src/rpc-errors.ts`), the latch cleared on reconnect; `createDataView` with
  optional `loadChildren` (`src/sidebar/tree-view.ts:166`);
  `StatusBarItemHandle` takes a command **id** only, no arguments
  (`src/vscode-shim.ts:33-41`); the status-bar priorities in use are 100, 99
  and 98 (`src/extension.ts:497, 502, 1718`). The briefs' `contain`
  (`src/briefs/commands.ts:179`) offers *Retry* on every error.

## Approaches considered

**Remediation proposals** (owner ruling).
(a) Call `incident.proposals` on an explicit click, with a notice that it
stores proposal rows. Rejected by the owner: it writes, and the editor
approves nothing.
(b) **The command text only: `nimbus incident remediate <id>` and its dry-run
form, to copy.** Chosen. The terminal's listing derives the proposals itself.

**Where incidents live** (owner ruling).
(a) A Quick Pick only. Rejected: an incident is something you come back to.
(b) A group inside *Your branch* or the Agents view. Rejected: neither is
about incidents, and both already carry their own cadence.
(c) **A tenth view, *Incidents*, after *Your Branch*.** Chosen. Palette
commands fall back to a Quick Pick when run without a row.

**How the chip learns of changes.**
(a) A Gateway event. Not available: no `subscribe*` exists for on-call.
(b) **A poll of `oncall.now` every 5 minutes while connected, on window focus,
and on a connector-config change.** Chosen. It is a local SQLite read; a
shift handover lands within 5 minutes, and the tooltip says *as of*.

**What the chip shows when you are not on call.**
(a) Nothing — a chip only when you are on call. Rejected: an on-call rotation
with nobody on it is the state worth seeing most, and a chip that appears and
vanishes teaches nothing about whether it is working.
(b) **Always while there is schedule data**: you, else who, else *nobody*,
hidden only on `no_data`, disconnected, unsupported or the setting off.
**Owner ruling, 2026-12-15.** Someone who has no PagerDuty or JSM never sees
it.

**How the incident record is rendered.** *A departure from the recon, which
recommended rendering `record.markdown`.*
(a) The Gateway's `markdown` as live Markdown. Rejected: the extension's rule
since Phase 5 is to render Gateway data from structure and never to let
third-party text become live Markdown in a tab the user can preview (Phase 6
rejected the same for pre-review). The Gateway hardens its titles and links,
but that is the Gateway's rule, not one this extension can test.
(b) The untyped `record` (`IncidentRecordV1`), rendered from structure.
Rejected: the client does not type it, so every field would be guessed.
(c) **A header the extension renders from the typed `summary` and `versions`,
then the Gateway's `markdown` inside a fence**, with control and format
characters stripped per line. **Owner ruling, 2026-12-15.** In the editor
(where these tabs open) it reads exactly as the CLI's `incident show`; in the
preview it is inert text. Links inside it are not clickable, and the header
has none to offer either: `IncidentSummary` carries no URL. A typed record is
a client ask (*Left out*).

**The brief's gate kind.**
(a) A new kind. Rejected: unlike the pre-mortem, it writes nothing; the
no-parameter shape runs `git config` on the Gateway's machine, which is a
local read, not egress and not a write.
(b) **`"brief"`, as the other catalog briefs.** Chosen. *Always send Agent
Briefs here* covers it. Unlike the other briefs, the live client is resolved
**after** the gate (below), because the pick and the preview can stay open
across a reconnect.

**How the brief's incident is chosen.**
(a) An input box for an item id. Rejected: nobody knows `pagerduty:Q1X2…` by
heart, and the record id `inc_…` they can see is the wrong id.
(b) **A Quick Pick: *Incidents assigned to me*, then the open PagerDuty
incidents from `incident.list`, then *A service…*.** Chosen. An Incidents row
pre-fills it.

## Design

### Shared rendering rules (both PRs)

Phase 6's rules, unchanged, applied to every Gateway string here:

- **Prose in a tab:** `escapeInline(oneLine(s))` — `escapeInline` alone strips
  C0/C1 controls but not format characters such as a bidi override — with
  `oneLine` applied **before** `clampText` (so stripped characters do not use
  up the cap), clamped to **200** characters for a title and **500** for any
  other single string (timeline `text`, watch `detail`, gap `detail`), with
  *…* when cut. This is pre-review's `prose` (`src/branch/prereview.ts:56`).
- **Inline code** (record ids, item ids, finding keys, service ids,
  `pagerdutyServiceId`, the copyable commands): `inlineCode(oneLine(s))`.
- **Notifications, Quick Pick labels, tree rows, the status bar and its
  tooltip:** `oneLine(s)`, clamped to 80 characters for a name or title. The
  status-bar tooltip is a **plain string**, never a `MarkdownString`.
- **Links** only through `safeExternalUrl`, and then with every `(` and `)` in the
  accepted href written `%28` / `%29`, so a URL cannot close the `[text](url)` early
  or leave it unbalanced
  (pre-review's `link`, `prereview.ts:58-65`, moved to `markdown-text.ts` as
  `mdLink(text, url)` and shared); otherwise the text, unlinked.
- **Tab titles** never carry Gateway text that could hold `#`, `?`, `/` or
  `\`: the read-only opener parses the title into a URI, where `#` or `?`
  would cut the name and its `.md` suffix (`prereview.ts:21-22`). A title built
  from a Gateway string goes through `safeTitlePart(s)`: `oneLine`, those four
  characters removed, clamped to 40 characters; empty → the title without it.
- **Multi-line third-party blocks** (the record's Markdown, a cascade
  Markdown, a finding's `detail` as JSON) go through a new
  `stripLineControls(text, max)` in `markdown-text.ts`: split on
  `\r\n|\r|\n|\u2028|\u2029`; in each line every run of
  `[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]` becomes a space; **no Markdown escaping** (it
  would corrupt fenced Markdown and JSON — this is where it parts from
  `reviewBodyLines`, which escapes each line for a block quote); cut on a line
  boundary at `max` (record 64,000 characters, cascade 8,000, detail 4,096)
  with a last line `… (cut)`. The fence is `fenceFor` computed on that
  **output**, so no backtick run inside can close it.
- **Times in the past** (opened, synced, fetched, assembled): relative
  (`formatRelativeTime`) plus ISO in a tab; relative only in rows and the
  tooltip.
- **Times in the future** (a shift's `endMs` *until*, a `next` shift's
  `startMs` *from*, a not-overdue `dueMs` *due*): `formatRelativeTime` reads
  any future time as *just now*, so these use a new pure
  `formatWallTime(now, ms)` in `src/sidebar/relative-time.ts`, in the editor's
  local zone: *18:00* today, *tomorrow 09:00*, else *Mon 21 Dec 09:00*; a time
  already past falls back to `formatRelativeTime`. In a tab the ISO follows.
- A null time reads *unknown*, never epoch.
- **People's e-mail addresses are not shown** — `userEmail`,
  `assigneeEmails`, `resolvedByEmail` — as Phase 6 dropped blame e-mail. Names
  are shown; an assignee list with no names reads *assigned to N people*.

### The on-call chip (PR 1)

**Modules:** `src/oncall/now-cache.ts` (pure: the read, its freshness rule,
backoff, latch and epoch, in the shape of `src/iac/drift-cache.ts` but **not**
its fixed TTL — below), `src/oncall/chip.ts`
(pure: `formatOncallChip(read, now)` and a controller over
`StatusBarItemHandle`, the `src/branch/status-bar.ts` shape). The item is
created in `extension.ts` at `createStatusBarItem(2, 97)`.

**Cadence.**

- One `oncallNow()` (no params) on connect, then every **5 minutes** while
  connected; on window focus (`onDidChangeWindowState`, focused) when the last
  read is older than 60 s; and on `subscribeConnectorConfigChanged`.
- **The cache takes `get({ maxAgeMs })`**, not drift-cache's fixed TTL plus
  `fresh`. A stored read younger than `maxAgeMs` is returned; otherwise a read
  starts. The 5-minute timer and a connector-config change pass `0` (so timer
  jitter never makes a tick find a 299,998 ms-old entry and skip a cycle), and
  focus passes `60_000`. Every background call still **joins an in-flight
  read** and still **respects the 30 s failure backoff**. Only *Show Who Is On
  Call* passes `{ maxAgeMs: 0, ignoreBackoff: true }`, and even it joins an
  in-flight read rather than starting a second. An epoch fence drops a read
  that started before a reconnect.
- Nothing while disconnected. On disconnect and on reconnect the cache, the
  backoff **and the last good read** are cleared, with the other caches.
- `-32601` latches `oncall.now` for the connection: the chip hides and the poll
  stops until reconnect.
- A failed read backs off 30 s and is not cached. The chip keeps the **last
  good read**, marked with a warning, for up to 1 hour (`ONCALL_STALE_MS`, the
  Gateway's own staleness line) after it was taken, then hides. A chip that
  vanished on one failed read would look exactly like "the rotation went
  away". The controller re-evaluates the chip on **every** tick, failed or
  not, so the hour's expiry hides it on time rather than at the next success.
- `no_data` keeps polling at the same cadence, so the chip appears once
  PagerDuty or JSM first syncs; a connector-config change shortens that wait.

**What it shows** (`formatOncallChip`; names through `oneLine`, 40
characters):

| Read | Text | Background |
|---|---|---|
| setting off, disconnected, `unsupported`, `no_data`, `no_match`, no read yet | hidden | — |
| `ok`, `youAreOnCall` | `$(bell) On call` | none |
| `ok`, not you, one distinct `userName` in `shifts` | `$(bell) <userName>` | none |
| `ok`, not you, N > 1 distinct names | `$(bell) N on call` | none |
| `ok`, not you, `shifts` empty | `$(bell) On call: no shift listed $(warning)` | none |
| `none_on_call` | `$(bell-slash) Nobody on call` | `statusBarItem.warningBackground` |
| any other status string | `$(bell) On call: <status>` | none |

The rows follow the owner's ruling: always shown while there is schedule
data — *On call* when you are, else who (a name, or *N on call*), else
*Nobody on call* on a warning background; hidden when disconnected, on
`no_data`, or with the setting off (and when the method is latched
unsupported, where there is no data to show). `ok` with an empty `shifts` is
not something the Gateway sends — it answers `ok` only when `shifts` is
non-empty (`oncall-now-query.ts:297`) — but the chip is total: it says it saw
nothing rather than *Nobody*, which only `none_on_call` may say. Its tooltip:
*The Gateway reported someone on call but listed no shift.*

Any `sources[].stale`, or a last-good read shown after a failure, appends
` $(warning)`. `no_match` cannot occur without a `service` param and is hidden
if it ever does. Every update sets `backgroundColor` explicitly — the warning
colour for `none_on_call`, **`undefined` for every other row** — so leaving
`none_on_call` clears it; the colour is the plain `{ id }` object
`StatusBarItemHandle` already takes, as the main item's
`statusBarItem.warningBackground` is today (`src/status-bar/status-bar-item.ts:20`).

**Tooltip** (plain text, one item per line, at most 10 shifts):

```
On call now (as of 3 min ago):
  Dana Ruiz — Payments primary, level 1, until 18:00
  You — Platform secondary, level 2, until tomorrow 09:00
Next: Lee Park — Payments primary, from 18:00
PagerDuty schedules last fetched 2 h ago — may be out of date.
Click for the shift handoff.
```

`isMe` shifts read *You*. *until* and *from* use `formatWallTime` (*Shared
rendering rules*). A JSM shift has no times and omits *until*. A stale
source adds its line; a last-good read after a failure adds *Could not
refresh: <message> — showing what was read <age> ago.* `gaps` follow, each
through `oneLine`. `none_on_call` lists `next` (up to 3) under *Next on call*.
More than 10 shifts adds *and N more — Show Who Is On Call lists them all.*

**Click:** `nimbus.showOncallHandoff` (the default window, below).

**Setting:** `nimbus.oncall.showStatusBarItem` (boolean, default `true`):
*Show who is on call in the status bar, from PagerDuty or Jira Service
Management schedules in the local index. Hidden when no schedule is indexed.
Click to open the shift handoff.* Not added to the status-bar quick menu,
which toggles neither of the other two status-bar items. Changing it shows or
hides at once; turning it off stops the poll.

**Ungated:** a local index read; no model, no network, no write.

### Who is on call (PR 1)

**Command:** `Nimbus: Show Who Is On Call` (`nimbus.showOncallNow`),
palette-visible. Reads `oncallNow()` fresh (refilling the chip's cache) and
opens `On call now.md`, read-only (`src/oncall/render-now.ts`):

1. **Header:** *As of <time>.* Then one line per source: *PagerDuty schedules
   fetched 12 min ago* / *… 2 h ago — older than an hour, may be out of date* /
   *never fetched*. Always: *From the local index, as of the last sync — not
   PagerDuty or Jira Service Management live.*
2. **Status:**
   - `ok` + `youAreOnCall`: *You are on call.*
   - `ok` + not `youAreOnCall`: *You are not on call.* This reads the
     Gateway's `youAreOnCall`, which it computes over every current shift
     before the 50-row cap; it is never inferred from the listed shifts.
   - `none_on_call`: *Nobody is on call now, by the indexed schedules.*
   - `no_data`: *No on-call schedule is indexed.* plus the gap, escaped.
   - any other string: *Status: <status>.*
3. **On call now:** one line per shift: name (*you* for `isMe`), schedule or
   policy (escaped; *no schedule name* when both are null), *level N* when
   not null, *until <time>* / *from <time>* (`formatWallTime`) when known,
   services (`serviceNames`, escaped, comma-separated; *no service mapped*
   when empty). Grouped by schedule or policy, in the Gateway's order. This is
   the **full** shift line, for `OncallShiftView`; the handoff and the brief
   carry smaller shift types and use reduced lines (below).
4. **Next:** the same shape.
5. **Gaps:** each string escaped.

`no_match` (not reachable without a service) renders `known` as inline code.
Errors and latching: the table under *Errors and older Gateways*.

### The shift handoff (PR 1)

**Commands**, both palette-visible:

- `Nimbus: Show On-call Handoff` (`nimbus.showOncallHandoff`) — the chip's
  click. Sends `{}`: the Gateway's own default (your shift, else 12 hours). No
  prompt.
- `Nimbus: Show On-call Handoff for…` (`nimbus.showOncallHandoffFor`) — a Quick
  Pick (`src/oncall/handoff-window.ts`, pure):
  - *Your shift, else the last 12 hours* → `{}`
  - *Last 24 hours* → `{ since: "-24h" }`
  - *Last 3 days* → `{ since: "-3d" }`
  - *Last 7 days* → `{ since: "-7d" }`
  - *Custom…* → an input box, *From — e.g. -36h, yesterday-09:00,
    2026-12-14T08:00 (Gateway time zone)*, then a second, *Until — leave
    empty for now*. Each trimmed, 1–64 characters, single line; the extension
    checks only those (the Gateway owns the grammar and the 31-day rule). A
    `-32602` reopens a box with the Gateway's message (`oneLine`) as the
    validation text and the user's earlier entry prefilled: the *Until* box
    when the message starts `oncall.handoff: until:`
    (`G/ipc/oncall-handoff-rpc.ts:82`), else the *From* box (followed by
    *Until* again, prefilled).
  - *For one service…* → an input box for a service id (1–128 characters,
    single line), prefilled with the active file's repository's first
    `declared` service when the Phase 5 catalog has one in hand (`peek()`,
    never a fetch), then the window pick again without this item.

Both run `oncallHandoff(params)` under a non-cancellable progress
notification, *Reading the handoff from the index…*, and open `On-call
handoff.md` (`src/oncall/render-handoff.ts`):

1. **Header:** *From <from> to <to>* (relative and ISO); then why this
   window. For `basis` `own_shift` or `default`, `window.reason` (escaped). For
   `explicit` the Gateway's reason names CLI flags (*You gave the window with
   --since; it ends now.*, `G/index/oncall-handoff-query.ts:324-332`), so the
   extension writes its own: *You chose this window; it ends now.* (no
   `until` sent), *You chose this window.* (both sent). Any other `basis`:
   `window.reason`, escaped. *Service: `<service>`* when scoped. Then
   **Freshness** — one line
   per `freshness[]`: *pagerduty synced 12 min ago* / *never synced* — and the
   standing sentence *From the local index, as of each source's last sync.*
   `historyStartsMs` not null → *State changes are known from <date>; earlier
   ones are not.*
2. **`no_match`:** *No configured service matches `<service>`.* and, when
   `known` is non-empty, *Configured services:* each in inline code. Then the
   shift section only (the Gateway answers it without the filter). Nothing
   else is rendered: the empty sections are not "nothing happened".
3. **Your shift:** `shift.status` drives the sentence, but `HandoffShiftSection`
   has no `youAreOnCall`, so: `ok` with `mine` non-empty → *You were on call
   in this window.*; `ok` with any `onCallNow` entry `isMe` → *You are on call
   now.*; otherwise `ok` gets **no** you/not-you sentence (the `onCallNow` list
   is capped at 10 and cannot prove a negative); `none_on_call`, `no_data` and
   other statuses as in *Who is on call*. Then `mine`, `onCallNow`, `next` as
   **reduced lines** — `HandoffShift` has no services: name (*you* for `isMe`),
   schedule or policy, *level N*, *from*/*until* (`formatWallTime`) when known.
   Stale `shift.sources` add the stale line.
4. **What happened** (`events`): newest first as given; each *<time> ·
   <source> · <kind label>: <title>*, title linked when safe; `opened`,
   `resolved`, `removed` → *opened*, *resolved*, *removed from the source*;
   `state_changed` → *<from> → <to>* (escaped; *unknown* for null); an unknown
   kind as its string. `atBasis: "observed"` adds *(when the index saw it)*.
   `key` is not shown. Empty, with `total` 0: *No incident or alert changed
   state in this window.*
5. **Deployments:** *<time> · `<serviceId>` · <environment> · <conclusion>:
   <title>* linked when safe, short `sha` in inline code.
6. **Still open** (`stillOpen`): title, source, severity, *opened <time>*,
   and *acknowledged* / *not acknowledged* / nothing for null.
7. **Watch:**
   - *Flagged*: *reopened* or *changed state repeatedly* (an unknown reason as
     its string), title, `detail` escaped.
   - *Deploys followed by incidents*: the deployment, then each item, *still
     open* or *closed*. Always under the sentence *Timing only — a deploy
     before an incident is not shown to have caused it.*
   - *Due in the next 24 hours*: title, service, *due <time>*
     (`formatWallTime`; an overdue item's past time reads relative), **overdue**
     when `overdue`.
8. **Incident records** — the owner-only part (below).
9. **Gaps:** each `{ code, detail }` as *<detail>* (escaped) with the code in
   inline code. `HandoffGap` is not a `GapNote`, so it does not go through
   `gapsFooter`.

Every capped list ends *Showing 50 of 73.* when `total > items.length`.

**The owner-only records** (`records`), rendered **absent and empty
differently**:

| `records` | Section |
|---|---|
| present, `status: "ok"` | *Opened*, *Resolved*, *Still open*, *Smouldering* (`open_over_4h` → *open more than 4 hours*, `retriggered` → *triggered again*, else the reason string): each record's title, severity, service (`service ?? triggerService`), times, and its record id in inline code. Then records' `freshness` (*connected / not connected · synced …*) and `gaps`. |
| present, `status: "no_records"` | *No incident record was opened, resolved or still open in this window.* plus `freshness` and `gaps` — which say whether a source could have produced one. |
| present, another status | *Incident records: <status>.* plus whatever lists are non-empty. |
| absent, `status: "ok"` | *Incident records are not part of this handoff. A Gateway older than 12.1 does not send them to the editor; update the Nimbus Gateway to see them.* |
| absent, `status: "no_match"` | nothing (section 2 already said why) |

A record id in this section is plain inline code, not a link: the Incidents
view is where records open.

**Ungated:** a local index read, no model, no write.

### The Incidents view (PR 2)

**Modules:** `src/incidents/client.ts` (the `IncidentsClientLike` seam:
`incidentList`, `incidentGet`, `incidentTimeline`, `incidentFindings`, and
nothing else), `src/incidents/list.ts` (pure: merge, order, rows),
`src/incidents/incidents-view.ts` (`createDataView`),
`src/incidents/render-record.ts`, `render-timeline.ts`, `render-findings.ts`,
`remediate.ts` (pure: the command text), `errors.ts` (the mapping below) and
`commands.ts` (over injected deps). No `vscode` import in any of them.

**Manifest:** view `nimbus.incidentsView`, name *Incidents*, placed after
`nimbus.branchView` in `contributes.views.nimbus` — the tenth view in the
container. Title bar: *Refresh* (`nimbus.refreshIncidents`, `$(refresh)`) and
*Show Incident Findings* (`$(radio-tower)`). A `viewsWelcome` entry on
`!nimbus.connected`, the same text as the other eight tree views'.

**Loading.** Two reads in parallel:
`incidentList({ open: true, limit: 200 })` and `incidentList({ limit: 50 })`,
merged by `id`. The first guarantees every open record up to 200 appears
however many closed ones are newer; the second supplies the recent closed
ones. When the open read returns 200, a last row says *Showing the newest 200
open incidents — `nimbus incident list` shows the rest.*

The two reads answer separately, and with no open record the first says
`none` while the second says `ok`. The load's status is therefore decided
once, after the merge:

- **Either read failed** (or is latched): the load fails as a whole — the
  *Could not list* row, or the latched message — rather than showing half a
  list that reads as complete.
- **`no_data`** only when **both** reads say `no_data`.
- **`none`** when the merged `records` is empty and not both say `no_data`.
- Otherwise the rows, whatever either read's own status was.

**Rows** (`list.ts`):

- **Open** (`status === "open"`) records at the top level, newest first;
  then a collapsed group **Recently closed (N)** holding the closed and
  `unknown`-status records from the second read, newest first. An `unknown`
  status is never counted as open or closed in the wording: its row reads
  *status unknown*.
- **Label:** the title (`oneLine`, 80 characters).
- **Description:** *<severity> · <service> · <age>* — `severity` or *no
  severity*; `service ?? triggerService`; the age from `openedAtMs` (*opened
  time unknown* when null); a closed row adds *· closed*.
- **Icon:** `flame` open, `pass` closed, `question` unknown.
- **Tooltip** (plain): title, status, source (`triggerService`), the record id,
  opened (ISO), *assembled <time>*, *checked <time>*.
- **`id`:** `incident:<id>`, stable, so a refresh does not collapse the group
  (the *Your branch* lesson, #152).
- **`contextValue`:** `nimbus.incident`, or `nimbus.incident.pagerduty` when
  `triggerService === "pagerduty"` (the only ones the on-call brief accepts).
- **Click:** *Show Incident Record*.

**Status rows**, each a single row with its own icon, never an empty view:

| Result | Row |
|---|---|
| disconnected | `createDataView`'s placeholder |
| `no_data` | *No incident source is connected. Connect PagerDuty, Jira Service Management, Sentry, Monte Carlo or Bigeye, then let a sync run.* |
| `none`, nothing open or closed | *No incident records yet. The Gateway assembles one when an incident from a connected source is indexed.* |
| latched unsupported / forbidden | the latched message (below) |
| failed | *Could not list incidents: <message>* with the error icon; *Refresh* retries |

**Cadence.** On connect; on *Refresh*; and every **5 minutes while the view is
visible** (`onDidChangeVisibility`, wired in `extension.ts`), since a record is
assembled by the Gateway's engine with no event. Nothing polls while the view
is hidden or collapsed. The rows are held in memory; the commands below read
the last load.

**Commands** (all palette-visible; a row passes its tree item, and the command
reads **only** the record id the view itself produced in its last load — a
host-held map from the row's `id` — never a payload; a missing or unknown
argument falls back to a Quick Pick over the last load, open first, labels as
the rows; with no load yet it loads first). The view is created with
`createTreeView` in `extension.ts`, which is what gives the visibility events
the cadence needs:

- `Nimbus: Show Incident Record` (`nimbus.showIncidentRecord`)
- `Nimbus: Show Incident Timeline` (`nimbus.showIncidentTimeline`)
- `Nimbus: Show Incident Findings` (`nimbus.showIncidentFindings`) — from a
  row with a `service`, filtered to that service; from a row whose `service`
  is null, all findings, with the header *This incident has no mapped
  service, so every finding is listed.*; from the title bar or palette, all.
- `Nimbus: Refresh Incidents` (`nimbus.refreshIncidents`)
- the brief's own command, `nimbus.brief.oncall`, with a row (below); context
  menu on `viewItem == nimbus.incident.pagerduty` only.

Context menu on `viewItem =~ /^nimbus\.incident/`: *Show Incident Record*,
*Show Incident Timeline*, *Show Incident Findings*; and *On-call brief* on
PagerDuty rows. A command has one title in every menu, so the context menu
shows the same titles as the palette; no hidden per-menu duplicates are added.

### The incident record tab (PR 2)

`incidentGet(id)` under *Reading the incident record…*, then `Incident
<id>.md` (`render-record.ts`; the id is `inc_` + hex, so the title is a safe
URI segment; any other id falls back to `Incident record.md`):

1. **Header (the extension's, from `summary`):** `# <title>` escaped, linked
   to nothing (the summary has no URL). *Status · severity · service ·
   source*. *Opened <time> · assembled <time> · checked <time>.* Record id
   and trigger item id in inline code. `triggerStillIndexed: false` → *The item
   that triggered this incident is no longer in the index; the record is what
   was assembled before it went.*
2. **Versions:** *Version N of M* (newest first: number, *assembled <time>*,
   `sha256` short in inline code). One version: one line.
3. **To act on it, at the terminal** (`remediate.ts`), when the id matches
   `^inc_[0-9a-f]{16}$`:

   ```
   To see the remediation proposals for this incident, run:
       nimbus incident remediate inc_0123456789abcdef
   The Gateway works them out and stores them when you run this. To see what
   one would do without running it, pick it by its number, replacing N with
   the proposal's number:
       nimbus incident remediate inc_0123456789abcdef --pick N --dry-run
   To run one, drop --dry-run; you approve it at the terminal. The editor
   cannot run either.
   ```

   rendered as prose plus two fenced `sh` lines (a fence, not inline code, so
   a triple-click copies exactly the line). An id of any other shape: *This
   record's id is not in the expected form; run `nimbus incident list` and
   copy it from there.* No command is shown. The placeholder is a bare `N`,
   never `<n>`: pasted unedited into a shell, `<n> --dry-run` is read as two
   redirections and creates or overwrites a file named `--dry-run`.
4. **The record** under *As the Gateway assembled it:* — `record.markdown`
   through the multi-line rule (stripped, clamped at 64,000 characters, in a
   `fenceFor` fence with info string `markdown`).
5. **Cascade:** when `cascade` is an object whose `markdown` is a string, it
   follows under *Where it sits among open incidents (live):*, same rule,
   8,000 characters. `cascade` null, or `{ status: "unavailable" }`: nothing.
   Any other shape: nothing (the field is untyped; the extension reads only a
   string `markdown`).

`record: null`: `no_item` → *No incident record is stored for this id any
more. Refresh the Incidents view.*; `not_assembled` → *The Gateway has not
assembled a record for this incident yet.* (with the trigger item id); any
other reason as its string. Each is a message, not a tab.

`record.record` (the untyped `IncidentRecordV1`) is not read.

### The timeline tab (PR 2)

`incidentTimeline({ id })` (never `version`), `Incident <id> — timeline.md`
when the id matches `^inc_[0-9a-f]{16}$`, else `Incident timeline.md`:

1. *Version N* (and *of M* when `currentVersion` differs, which cannot happen
   without `version`, but is said if it does).
2. `notes` first, under *What this timeline may be missing:*, each escaped —
   they are the Gateway's completeness caveats and change how the rest reads.
3. One line per event in the Gateway's order: *<time> · <source> · <kind>:
   <text>*, with *(when the index saw it)* for `atBasis: "observed"`, the
   `itemId` in inline code when not null, and *rule `<rule>`* when not null.
   No events: *The record has no timeline events.*
4. The same *To act on it* block as the record tab.

`ERR_INCIDENT_NOT_FOUND` → *No record is stored for this incident any more
(the Gateway prunes old records). Refresh the Incidents view.*

### The findings tab (PR 2)

`incidentFindings({ limit: 500 })` (open findings; `all` is never sent),
`Incident findings.md`, or `Incident findings — <safeTitlePart(service)>.md`
from a row with a service (*Shared rendering rules*):

1. *Open findings of the incident radar — what the Gateway noticed and
   recorded; it acts on none of them.* From a row: *For `<service>` only. The
   radar is not tied to one incident; Show Incident Findings from the view's
   title bar lists every service.*
2. Grouped by `kind` (*Expectation radar* for `radar`, *Anomalies* for
   `anomaly`, else the string), newest `lastSeenAtMs` first. Each: the `key` in
   inline code, `service` (or *no service*), *opened <time> · last seen
   <time>*, then `detail` as `JSON.stringify(detail, null, 2)` through the
   multi-line rule (4,096 characters) in a `json` fence. `clearedAtMs` is not
   null only with `all`, so it is not rendered.
3. Exactly 500 returned: *Showing the 500 newest — `nimbus incident findings`
   lists the rest.* None (for the scope): *No open findings.*

The service filter is applied by the extension over the 500, case-insensitive
on `service`; the header says so.

### The on-call brief (PR 2)

**Catalog:** `gatedBrief("oncall", "On-call brief", "flame", "incident")` in
`BRIEF_CATALOG`, so the Agents view lists it and `nimbus.brief.oncall` is its
command. A new `BriefContext` member, **`"incident"`**: the brief needs an
incident, a service, or your identity, none of which is an editor path.
`needsEditor` is false. `src/context/offers.ts` returns `undefined` for it:
the context panel is about the code you are reading, and an on-call brief
offered on every file would be noise. (The `never` check in `offerFor` forces
the decision.)

**Entry points:** the palette and the Agents view (bare → the pick); an
Incidents row on a PagerDuty record (*On-call brief* → the same command with
the row, resolved through the view's host-held map to that
record's `triggerItemId`; a row the map does not know falls back to the
pick).

**The pick** (`src/briefs/oncall-input.ts`, pure items + host wiring):

1. `$(account) Incidents assigned to me` — detail: *The Gateway works out who
   you are: `[user] mePersonId` in nimbus.toml, else `git config user.email`
   on its machine, else your OS user name.* → `{}`.
2. A separator *Open PagerDuty incidents*, then one item per record from
   `incidentList({ open: true, source: "pagerduty", limit: 50 })`: label the
   title, description *<severity> · <service> · <age>* → `{ incidentId:
   triggerItemId }`. When that read fails or is latched, the separator reads
   *Open incidents could not be listed — <reason>* and no items follow.
   None: the separator reads *No open PagerDuty incidents in the index*.
3. `$(server) A service…` → an input box (1–64 characters, single line,
   prefilled with the active repository's first `declared` service from the
   catalog's `peek()`) → `{ service }`.

`sinceMs` is never sent (the Gateway's 24 h default). `incidentId` and
`service` are never both sent (by construction: each item builds one shape).

**The gate.** `gated-client.ts` gains `RawOncallClient.agentsOncall` and
`gateOncallBrief(getClient, gate, withProgress)` → `(params, meta, title) =>
Promise<OncallBrief>`, under the `"brief"` kind. Not an entry in
`gateRawBriefs`: that constructor captures one concrete client, so a reconnect
while the pick or the preview is open would send through a closed client and
surface as a generic failure with *Retry*. Instead, as Phase 6's
`gatePremortem` does (and `gateCheckedAskStream` before it), it takes a
**lazy** `getClient: () => RawOncallClient | undefined`, awaits `gate.check`,
then resolves the live client; none → `GatewayNotConnected`, which is why that
row in the error table is reachable. It calls
`client.agentsOncall(q, { timeoutMs: 120_000 })` — the lanes plus a synthesis
pass can outlast the client's 30 s default, as the pre-mortem's can. The
previewed text is `JSON.stringify(params, null, 2)`, exactly what is sent.
Meta:

- `action`: `On-call brief`; `files`: `[]`;
- `inputs`: *incident: <title, oneLine> (`<triggerItemId>`)*, or *service:
  <service>*, or *the incidents assigned to you*;
- `omissions`, for `{}` only: *The Gateway looks up who you are itself; it may
  run `git config user.email` on its own machine to do so.*

**Call:** *Nimbus: building the on-call brief…* (non-cancellable, as the other
briefs). A `-32601` latched for `agents.oncall` is said **before** the pick and
the gate, so no preview is shown for a call that cannot run.

**The tab** (`On-call brief.md`, `src/briefs/render-oncall.ts`), from the
structured brief, every arm rendered:

1. **Freshness first**, because it qualifies everything else: *PagerDuty last
   synced 12 min ago*; `reason: "no_sync_record"` → *PagerDuty has never been
   scheduled to sync*; `never_synced` → *PagerDuty has not finished a sync
   yet*; then, always, *The incident's status is as PagerDuty last reported it
   to the index.*
2. **The incident:** title linked when safe, *status · severity · urgency*
   (each omitted when null), *opened <time>*, *assigned to N people* (no
   addresses; *unassigned* when 0), PagerDuty service id in inline code.
   **Why this one:** `explicit` → *You chose this incident.*; `auto_assigned`
   → *The newest active incident assigned to you.*; `auto_service` → *The
   newest active incident on this service, whoever it is assigned to.*;
   unknown → its string. Then `otherActiveIncidents`: *Also active:* title,
   opened, item id in inline code, and *pick it from On-call Brief to brief it
   instead.*
3. **Who is on call** (`onCallNow`): null → *The incident carries no
   PagerDuty service id, so who is on call for it is unknown.* Otherwise the
   status sentence (`ok` → *Someone is on call for this service.* or, with an
   `isMe` shift, *You are on call for this service.* — `OncallOnCallNow` has no
   `youAreOnCall`, so no *not on call* sentence; the other statuses as in *Who
   is on call*), its stale sources and `gaps`. Shift lines are **reduced** —
   `OncallNowShift` has no `startMs` and no services: name (*you* for `isMe`),
   schedule or policy, *level N*, *until <time>* (`formatWallTime`) when
   `endMs` is known. A `next` shift has no start time, so it shows no *from*.
4. **Service mapping** (`binding`): `pagerdutyServiceId` null → *This incident
   carries no PagerDuty service id, so the deploy, change and CI lanes below
   are empty by construction.*; else `nimbusServiceId` null → *No configured
   Nimbus service claims PagerDuty service `<id>`, so the deploy, change and
   CI lanes below are empty by construction.*; both set → nothing.
5. **The last deploy before it opened** (`deployment`): title linked when
   safe, *<environment> via <provider> · <conclusion>*, `sha` short and `ref`
   in inline code, started/finished. Under it, always: *Timing only — not
   shown to have caused the incident.* Null: *No deployment of this service
   started before the incident opened.* (or nothing when unbound).
6. **The change in it** (`change`): title linked, merged time, *+A −D, F
   files* (each omitted when null) — *a diffstat, not the diff.* **Its CI
   run** (`ciRun`): title linked, conclusion, time.
7. **Chat about the service** (`messages`): time, service, title linked;
   *N of M shown* from `counts.messages`. None: *No chat about this service
   in the last 24 hours.*
8. **Earlier incidents** (`priorIncidents`): title linked, opened, *resolved
   <time>* / *closed* / *still open*; *N of M* from `counts.priorIncidents`.
9. `truncatedCount > 0` → *N more entries were cut for length.*
10. **Gaps** through `gapsFooter`.

The brief's `markdown`/synthesis text is not used, as for every other brief.

**Errors** — its own handler (`src/briefs/oncall-command.ts`), not
`contain`, which offers *Retry* on every error. Tokens via `rpcErrorToken` on
a `-32000`; the Gateway's message for the three `ERR_ONCALL_*` tokens is
**logged, never shown** — it tells the user to pass `--incident`, a CLI flag.

| Outcome | Shown | Buttons |
|---|---|---|
| `EgressCancelled` | nothing | — |
| `GatewayNotConnected` | *Nimbus: not connected to the Gateway.* | — |
| `ERR_ONCALL_NO_ACTIVE_INCIDENT`, `{}` sent | information: *No active incident is assigned to you in the Nimbus index. The index counts an incident active until it has synced it resolved.* | *Choose an Incident…* |
| `ERR_ONCALL_NO_ACTIVE_INCIDENT`, `service` sent | information: *No active incident on <service> in the Nimbus index.* | *Choose an Incident…* |
| `ERR_ONCALL_IDENTITY_UNRESOLVED` | warning: *Nimbus could not tell which indexed person you are, so it cannot find the incidents assigned to you. Set `[user] mePersonId` in nimbus.toml (`nimbus people list` shows yours), or choose an incident or a service.* | *Choose an Incident…* |
| `ERR_ONCALL_INCIDENT_NOT_FOUND` | *That incident is no longer in the Nimbus index.* | *Choose an Incident…* |
| `-32602` | the Gateway's message through `oneLine` | — |
| `-32601` | latched, *This Gateway has no on-call agent — update the Nimbus Gateway (7.22 or later).* | — |
| `AgentTimeoutError` | *The on-call brief did not answer within 2 minutes.* | *Retry* |
| anything else | *Nimbus On-call brief failed: <message>* | *Retry* |

*Choose an Incident…* reopens the pick; whatever is chosen goes through the
gate again. *Retry* re-sends the same params through the gate.

### Errors and older Gateways (both PRs)

One `UnsupportedLatch` (the existing one, cleared on reconnect), keyed by
method; the incident family is latched under each of the four method names at
once when the kind is refused, since the refusal applies to all of them. A
`-32000` is latched only with a documented token. Codes are read with
`jsonRpcErrorCode`; message text other than the token only goes to the log,
except where the table says the message is shown.

| Method | `-32601` (latched) | `-32000` + token | `-32602` | other |
|---|---|---|---|---|
| `oncall.now` | chip hidden; command: the message below | — | logged; command: the message | chip: last good read + warning; command: message + *Retry* |
| `oncall.handoff` | *This Gateway has no on-call handoff — update the Nimbus Gateway (10.65 or later), or it was started without a local index.* | — | the message, `oneLine`; from *Custom…* it reopens the *From* or *Until* box with it | message + *Retry* |
| `incident.list` / `get` / `timeline` / `findings` | *This Gateway has no incident records — update the Nimbus Gateway (12.1 or later).* | `ERR_INCIDENT_FORBIDDEN_CLIENT` → *This Gateway does not serve incident records to the editor — update the Nimbus Gateway (12.1 or later).* (latched) | `ERR_INCIDENT_NOT_FOUND` → the timeline message above; `ERR_INCIDENT_AMBIGUOUS` / `NOT_A_TRIGGER` → the message (not reachable with a record id); else the message | message + *Retry* (view: the *Could not list* row) |
| `agents.oncall` | see the brief's table | see the brief's table | | |

A `-32601` on `oncall.now` or `oncall.handoff` can also mean a Gateway started
without a local index (the dispatcher skips both methods,
`ops-rpcs.ts:35-40`); *update the Nimbus Gateway* alone would mislead there,
so both messages add *, or it was started without a local index* (the
`oncall.now` one reads *This Gateway has no on-call view — update the Nimbus
Gateway (10.51 or later), or it was started without a local index.*). The versions in the messages come from
`git log` (*Facts*); the extension is verified only against 12.7.4.

### Gate and trust summary

| Surface | RPC | Model? | Writes? | Gate |
|---|---|---|---|---|
| On-call chip, *Who is on call* | `oncall.now` | no | no | outside |
| Handoff | `oncall.handoff` | no | no | outside |
| Incidents view, record, timeline, findings | `incident.list` / `get` / `timeline` / `findings` | no | no | outside |
| The brief's incident pick | `incident.list` | no | no | outside |
| On-call brief | `agents.oncall` | may (synthesis) | no (may run `git config` on the Gateway host) | `"brief"` |
| Remediation | none — text to copy | — | — | — |

Verified per method in the Gateway source (*Facts → What writes*). Like
`searchRanked`, the flags and `agentsWhyPeek`, the ungated reads sit outside
the gate because nothing they send reaches a model or leaves the machine.

**`test/unit/egress-choke-point.test.ts` gains:**

- `.agentsOncall(` in `GATED_BRIEF_CALLS` (and so in the "only in the choke
  point" and "extension.ts never touches" checks).
- *`incident.proposals` is never called*: neither the member `incidentProposals`
  nor the string `incident.proposals` appears anywhere in `src/` (a new
  assertion, worded so it fails with the owner's ruling in its message).
- *`src/oncall/` and `src/incidents/` reach no gated call*: none of their
  files imports `egress/gated-client` or contains a `CALLS` shape or a
  `.agents[A-Z]` call.
- *Remediation is text only*: no file under `src/incidents/` contains
  `createTerminal` or `sendText`.

Trust boundaries:

- Every Gateway string follows the shared rules above.
- No command takes an id, URL or service from its arguments: rows resolve
  through the view's host-held map, the chip's command takes none, the brief
  validates nothing it did not build.
- Nothing is written to `workspaceState`, a file or the log beyond counts and
  statuses; no title, name or record text is logged.

### Manifest and settings

- View `nimbus.incidentsView` (*Incidents*), after `nimbus.branchView`, with
  a `viewsWelcome` entry on `!nimbus.connected` like the other eight tree
  views.
- Commands, all palette-visible, no `*Focus` clauses: `nimbus.showOncallNow`,
  `nimbus.showOncallHandoff`, `nimbus.showOncallHandoffFor` (PR 1);
  `nimbus.showIncidentRecord`, `nimbus.showIncidentTimeline`,
  `nimbus.showIncidentFindings`, `nimbus.refreshIncidents`,
  `nimbus.brief.oncall` (PR 2). Each finds or prompts for its target.
- `view/title` on `view == nimbus.incidentsView`: refresh and findings.
  `view/item/context` on `viewItem =~ /^nimbus\.incident/` as above; the
  brief on `viewItem == nimbus.incident.pagerduty`.
- Setting `nimbus.oncall.showStatusBarItem` (PR 1), documented in
  `docs/settings.md` (`check-settings-docs` enforces both directions).
- No new `real-*.ts` adapter: the status-bar item, the tree view and the
  window-focus listener are created in `extension.ts`. The count of files
  importing `vscode` stays at twelve. No new bundle, no `.vsix` change.

## Delivery

**Two PRs**, each releasable on its own, because the two halves have
different risks and different reviewers' questions: PR 1 is a polling
status-bar surface (cadence, staleness, a setting), PR 2 is a new view plus a
gated brief (the gate, the catalog, the choke-point test). The brief belongs
with the incidents because its picker is built on `incident.list`.

1. **`feat(oncall): who is on call, and the shift handoff`** — the chip and its
   cache and controller, the setting, *Show Who Is On Call*, both handoff
   commands and the handoff renderer, `formatWallTime`, `mdLink` moved into
   `markdown-text.ts`, the latch entries for `oncall.*`, and the choke-point
   assertion for `src/oncall/`.
2. **`feat(incidents): the Incidents view and the on-call brief`** — the view
   and its `viewsWelcome`, its three tabs and the remediation text,
   `stripLineControls` and `safeTitlePart` in `markdown-text.ts` (all their
   callers are here), the `"incident"` brief context, the `oncall` catalog
   row, its pick, renderer, error handler and the lazy `gateOncallBrief` seam,
   and the remaining choke-point assertions.

PR 2 touches `gated-client.ts`, `catalog.ts`, the choke-point test and the
manifest, as Phase 6 PR 2 (`feat/phase-6-premortem-scan`, unmerged when this
was written) does; it is built after that one merges.

Docs as each lands: `CLAUDE.md`'s surface list (the tenth view; the brief in
the gate paragraph's list of prompting briefs; `incident.proposals` named as
never called and why), `docs/architecture.md` (the decisions and rejected
alternatives above, beside *Before you merge*), `docs/ROADMAP.md` (Phase 7
removed as it ships; the capability rows for on-call and incidents marked
done; *Left out* below recorded), `docs/settings.md`, and `README.md`'s
feature list.

## Review findings not applied

From Antigravity's review of 2026-12-15 (15 items; the rest are applied
above):

- **Item 14, in part — a `ThemeColor` instance for the chip's background.**
  Not adopted: the main status-bar item already sets
  `statusBarItem.warningBackground` as the plain `{ id }` object
  `StatusBarItemHandle` takes (`src/status-bar/status-bar-item.ts:20`), and the
  chip follows that precedent rather than adding a second way. The reset to
  `undefined` from the same item is applied.
- **Item 10, in part — separate context-menu titles.** Not adopted, on the
  coordinator's call: the context menu shows the palette titles; no hidden
  duplicate commands are added.

## Left to the builder

- Row and tab icons beyond those named; the tooltip's exact layout.
- Whether *Who is on call* groups by schedule or lists flat when there is one
  schedule.
- Whether the Incidents view carries a badge with the open count.

## Testing

Unit tests for every pure module, including:

- **Chip:** each row of the chip table, including `none_on_call`'s warning
  background and an unknown status; `backgroundColor` reset to `undefined` on
  the update after `none_on_call`; `shifts: []` with `status: "ok"` rendering
  *no shift listed*, never *Nobody*; one versus several distinct names; `youAreOnCall` true
  while the first shift is someone else's (the cap); stale sources and the
  ` $(warning)`; a JSM shift with null times; a `userName` holding a newline,
  bidi override and 300 characters; the tooltip a plain string.
- **Time:** `formatWallTime` for a time later today, tomorrow, next week, and
  one already past (relative); `formatRelativeTime` never used for `endMs`,
  `next[].startMs` or a future `dueMs`.
- **Now cache:** `maxAgeMs` — a timer tick at 299,998 ms after the last read
  still reads; focus within 60 s does not; every background call joining an
  in-flight read and honouring the 30 s backoff; *Show Who Is On Call*
  ignoring the backoff but still joining an in-flight read; the epoch after a
  reconnect; the last good read kept with a warning, hidden by a failed tick
  once an hour old, and cleared on disconnect and reconnect; `-32601` latching and
  stopping the poll, `no_data` still polling, a connector-config change
  re-reading, nothing while disconnected.
- **Handoff:** each window pick item's params (`-24h`, `-3d`, `-7d`, `{}`);
  custom input validation (empty, 65 characters, a newline); a `-32602`
  starting `oncall.handoff: until:` reopening *Until*, any other reopening
  *From*, each prefilled with the earlier entry; the `explicit` basis showing
  the editor's own sentence and never `--since`; the shift section's
  you-sentences from `mine` and `isMe` with no *not on call* claim on `ok`; the service item and its catalog
  prefill; every section's empty and capped arms (*Showing 50 of 73*);
  `no_match` rendering only the shift section and `known`; `records` absent
  with `ok` (the 12.1 sentence), absent with `no_match` (nothing),
  `no_records`, `ok` with each smouldering reason and an unknown one; an
  `observed` event; a `HandoffGap` with `[x](command:…)` in `detail` coming
  out as text; null times reading *unknown*.
- **Incidents list:** the status precedence — open read `none` plus closed
  read `ok` showing the closed group, `no_data` only when both say so, either
  read failing failing the load; the merge (an open record in both reads
  appears once),
  open first, an open record older than 50 closed ones still shown, the
  200-open note, `unknown` status in the closed group and worded as unknown,
  null `openedAtMs`, stable ids, `contextValue` by trigger service; each
  status row.
- **Row resolution:** a row from the last load resolves; a forged
  `{ id: "inc_…" }` argument or a stale row falls back to the Quick Pick.
- **Record tab:** the header from `summary`; `triggerStillIndexed: false`;
  versions; the record Markdown fenced with a fence longer than any backtick
  run inside it, a bidi override and a NUL stripped, 70,000 characters cut on
  a line with *… (cut)*; an image link inside it staying inside the fence; a
  cascade with and without a string `markdown`; `no_item` and
  `not_assembled` as messages.
- **Remediation:** the command lines for `inc_0123456789abcdef`; no command for
  `inc_XYZ`, an id with a space, a `;`, a backtick or a newline; the dry-run
  line carrying `--pick N --dry-run` in that order, and no `<n>`.
- **Timeline:** notes first; `observed` wording; null `itemId` and `rule`;
  `ERR_INCIDENT_NOT_FOUND`'s message; no `version` ever sent; the title
  falling back to `Incident timeline.md` for a non-`inc_` id.
- **Findings:** grouping, ordering, the service filter (case-insensitive,
  header sentence), a row with a null `service` listing every finding with its
  note, the title through `safeTitlePart` (a service holding `#`, `?`, `/`,
  `\` and a newline), `detail` of an unexpected shape (a string, `null`, a
  nested object) rendered as JSON in a fence, 4,096-character cut, the 500
  note.
- **Shared:** `mdLink` writing a `(` / `)` in an accepted URL as `%28` / `%29`;
  `escapeInline(oneLine(…))` removing a bidi override that `escapeInline`
  alone keeps, and `oneLine` running before the clamp; `stripLineControls`
  leaving `*`, `_`, `[`, `` ` `` and JSON punctuation untouched (no escaping)
  while stripping controls, and the fence computed on its output.
- **Catalog and offers:** `BRIEF_CATALOG` holding `oncall` with context
  `"incident"` and `needsEditor` false; the Agents view's built-in rows
  including it; `offersFor` never offering it, on any snapshot.
- **View cadence:** the 5-minute refresh started when the view becomes
  visible, stopped when hidden, and disposed with the view.
- **Brief:** the pick's three shapes (`{}`, `{ incidentId: triggerItemId }` —
  never the `inc_` id — and `{ service }`); the list read failing and latched
  leaving the other two items; the service input's 64-character bound; never
  both params; the row entry resolving to `triggerItemId`; the meta's inputs
  and the `{}`-only omission; `timeoutMs: 120_000`; every renderer arm
  (`onCallNow` null, `binding` unbound, each `selection`, each freshness
  `reason`, null `deployment`/`change`/`ciRun`, counts versus listed,
  `truncatedCount`, no e-mail address anywhere in the output — a sentinel
  test); every row of the error table, including the three `ERR_ONCALL_*`
  tokens never showing the Gateway's message (a sentinel `--incident` must
  not appear), no *Retry* for them or `-32602`, and a latched `-32601` shown
  before the pick and the gate; a disconnect while the preview is open giving
  `GatewayNotConnected` (the live client resolved after *Send*), and a
  reconnect meanwhile sending through the new client; reduced shift lines
  (no services, no *from*); `binding` with a null PagerDuty id.
- **Errors:** each row of the older-Gateways table; `ERR_INCIDENT_FORBIDDEN_CLIENT`
  latching all four incident methods; an unrecognised `-32000` not latched.
- **Choke point:** the four new assertions above, each shown to fail on a
  planted offender.
- **Manifest:** the eight commands palette-visible with no `*Focus` clause;
  the view's position after `nimbus.branchView`; the context-menu `when`
  clauses; the setting documented.

### Review focus — the five likeliest real-world failures

1. **`isMe` is false for the person who is on call.** PagerDuty's
   `/users/me` needs a user-level token; with an account token the connector
   falls back to `from_email`, and JSM may set nothing. The chip would then
   show your own name (or *N on call*) and *Who is on call* would say *You are
   not on call*. The chip's wording must not claim more than `youAreOnCall`
   says, and the F5 pass checks it with the tester on call.
2. **Stale schedules read as current.** A PagerDuty sync interval longer than
   an hour makes every read stale, so the warning shows all the time and
   stops meaning anything — or, if the staleness line were dropped to quiet
   it, a reassignment made an hour ago is missed. Check the warning against a
   real sync interval and keep the tooltip's *fetched N ago* honest either
   way.
3. **The wrong id sent to the brief.** `inc_…` (record), `pagerduty:…`
   (trigger item) and PagerDuty's own incident number are three different
   strings; only the second works, and only for PagerDuty records. A Jira,
   Sentry or data-quality record must never be offered.
4. **Third-party text escaping its block.** The record Markdown and the
   timeline `text` are the longest, least-controlled strings this extension
   has rendered; a fence chosen too short, or a missed line separator, turns
   the rest of the tab into live Markdown.
5. **Absent read as empty.** `records` absent (old Gateway, or a service that
   matched nothing), `no_records`, a capped list, a `none_on_call` with an
   empty `next`, and `incident.list`'s `none` versus `no_data` each say
   something different; collapsing any two prints "nothing happened" over a
   gap.

### F5 checks (against a live Gateway, 12.7.4+, with PagerDuty connected)

- The chip: on call (yourself), not on call, nobody on call (a schedule with a
  gap), stale (pause the connector for over an hour), disconnect and
  reconnect, the setting toggled, PagerDuty removed (`no_data` → hidden).
  Whether `isMe` is right for the tester's token type.
- A focus change re-reading; a new shift appearing within 5 minutes of a sync.
- Both handoff commands: the default (with and without a current shift — the
  `own_shift` reason sentence), each window item, a custom `yesterday-09:00`,
  a bad custom string (the Gateway's message in the box), a 40-day window,
  an unknown service (`no_match`), and that `records` arrives on 12.7.4.
- The Incidents view on a Gateway with assembled records: open first, the
  closed group, a refresh not collapsing it, the 5-minute refresh while
  visible and none while collapsed; each status row (no PagerDuty; PagerDuty
  connected but no records).
- The record tab's fenced Markdown in the editor and in the Markdown preview
  (nothing fetched, nothing clickable inside the fence); the remediation lines
  pasted into PowerShell, `cmd.exe` and a POSIX shell, each one command; and
  that the listing it runs is what the tab promised.
- The timeline and findings tabs on a real record; findings from a row
  filtered to its service.
- The brief: each pick shape, the preview's text (and the `{}` omission), a
  run with no incident assigned (`ERR_ONCALL_NO_ACTIVE_INCIDENT` as
  information, not an error), an identity the Gateway cannot resolve, a
  closed incident chosen explicitly (accepted), and a slow synthesis
  completing within 120 s.

## Left out (to `docs/ROADMAP.md`)

- **Remediation proposals in the editor.** Needs a Gateway read that lists
  proposals without storing them — a *Gateway ask* in Part 3. Until then the
  command text is the surface.
- **A typed incident record** (`IncidentRecordV1` in the client), so the
  record renders from structure with live, checked links rather than the
  Gateway's Markdown in a fence — a *client ask*.
- **An on-call / incident change event**, so the chip and the view need not
  poll — a *Gateway ask*.
- **`incident.debt`, the advisory status, cascade groups, cleared findings,
  older timeline versions, *who is on call* by service** — readable today;
  *Later (Part 1)* if asked for.
- **`incident.investigate`** and the rest of the owner-write family — not for
  the editor (the Gateway refuses it), terminal only.
- **The `/oncall` participant command** and a streamed brief — *Later*.
