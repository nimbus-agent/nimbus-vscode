# Services, deploy checks and before you merge

Part of [Architecture](../architecture.md).

## Services and the deploy check

The catalog (`servicesList`) and the deploy check (`deployPreflight`) are
model-free reads of the local index, so, like *Your branch*, they sit outside
the pre-flight gate; `test/unit/egress-choke-point.test.ts` keeps `src/services/`
and `src/context/` from reaching a gated call. `src/activation/service-caches.ts` builds one
`CatalogCache` and one `DeployCheckCache` and hands them to the context panel,
the blame hover, *Your branch* and the *Who owns this?* flow.

- **The ambient owner comes from the catalog, not the brief.** The panel's
  *Service* section and the hover line read `servicesList` and match a service
  to the repository by URN (`github:acme/pay`, compared case-insensitively,
  declared services first). The forge is read from the repository itself
  (`forgeOfRepository`): looking the root up as a file inside a repository
  found nothing, so until the F5 pass of 2026-12-15 the section always said the
  repository was not in the catalog. The `ownership` brief can run model
  synthesis on the Gateway, so it would be gated, slow and wrong for something
  that runs on every cursor move; it stays an explicit command (*Who owns
  this?*), which the section's rows run bare.
- **The *Service* signal is uncached in the panel's controller** (`cacheKey`
  returns `undefined`). The controller's LRU has no TTL, and the two caches
  already own freshness and in-flight coalescing; a third would pin a stale
  verdict. Rows are capped at five, deploy checks at three, a catalog cut at
  1,000 says so, and an owner list that is empty says why from `codeowners`
  (*owner unknown — CODEOWNERS fetch failed*), never "unowned".
- **The blame hover has three parts, one `MarkdownString` each.** The blame
  facts, then the `Why? →` link, then the `Service: … · owners: …` line. Only
  the link part is trusted, for `nimbus.brief.why` alone
  (`isTrusted: { enabledCommands }`). The other two quote other people (commit
  authors and subjects, pull request and ticket labels and addresses, service
  ids and owners from `catalog-info.yaml`, Backstage and CODEOWNERS), so they
  are escaped and not trusted, and HTML is off in all three. The line is read
  synchronously from the catalog's `peek()`; a cold cache adds nothing and
  starts a background fill for the next hover, so a hover never waits on the
  Gateway for it.
- **Only `declared` services reach `deployPreflight`.** The Gateway refuses
  any other id with `-32602`. The catalog's `declared` comes from the index
  and can lag `nimbus.toml`, so a `-32602` is expected: it is cached for the
  TTL as *not configured for deploy checks* rather than retried on every
  render. Any other failure is not cached.
- **The *Deploy check* group in *Your branch*** has a stable id so a refresh
  does not collapse it, and loads its children on expand (the Workflows
  pattern). While an expired catalog refills, the group keeps the last list
  known for that repository, so it does not vanish and reappear every five
  minutes. Its rows open `nimbus.branch.openDeployCheck` (hidden from the
  palette), which re-reads the check through the cache and trusts nothing from
  the row but two strings.
- **An older Gateway is not an error.** A Gateway without `services.list`
  answers `-32601` (method not found, read from the JSON-RPC code, never the
  message). The catalog cache latches that as `unsupported` until a reconnect
  or *Refresh Services*, so it is asked once rather than on every panel
  collection, hover and *Your branch* render; the panel says *This Gateway has
  no service catalog* as a plain, settled row, and the hover and *Your branch*
  show nothing. Any other failure backs off for 30 s before the next call, and
  the panel's row says *Couldn't read the service catalog* — the RPC message
  goes to the log, not the row.
- **Reconnect and refresh.** The catalog, deploy-check and flags caches
  belong to the Gateway that produced them, so a reconnect clears all three
  beside `resubscribe()` — the read, the `unsupported` latch, the failure
  backoff — and *Your branch*'s last-known service lists with them, so a new
  Gateway never shows the old one's services; *Nimbus: Refresh Services* does
  the same and refreshes *Your branch* and the panel.
- **Rejected: parsing CODEOWNERS in the extension.** The Gateway already
  fetches CODEOWNERS and judges it (`codeowners` says whether it was read), and
  a second parser here would disagree with it on edge cases. The catalog also
  maps services to repositories, not paths, so in a monorepo the *Service*
  section and the hover line show every service the repository holds, and only
  the *Who owns this?* brief narrows to the path. That is the catalog's
  granularity, not a bug to fix in the editor.
- **Rejected: fetching the deploy check inside the *Your branch* watcher.** The
  watcher's state machine is the most intricate code in the repository, and the
  check needs nothing it holds except the branch name. A small cache keyed on
  service and branch, read by both *Your branch* and the panel, keeps the two
  apart; *Sync Branch Now* and the view's refresh invalidate the branch's
  entries.
- **There is no way to choose a service by hand for the deploy check.** When
  the repository maps to no declared service, no group and no row appear, and
  *Safe to deploy?* remains the answer until the catalog knows the repository.
  A setting or picker was left out on purpose: a deploy verdict for a service
  the repository does not map to would be worse than none.

## Before you merge (PR 1)

Pre-review, the deploy-risk block and IaC drift are model-free reads of the
local index, so, like the catalog, they sit outside the pre-flight gate.

- **Deploy risk lives in the existing deploy-check cache.** The `risk` field
  rides the same `deployPreflight` result, so there is no new RPC and no new
  cache. The one-line verdict's escalation case keys on
  `risk.verdict_escalated === true`, not on "warn with every count zero" (a gap
  beside an escalation used to hide the risk); an advisory `elevated` or `high`
  appends `· advisory risk <level>`, `low` and unknown add nothing, and the
  verdict stays first. A factor with `known: false` reads *couldn't tell*
  whatever its level. `why` and every `evidence` string are Gateway text that
  can carry item titles, so they are escaped.
- **Pre-review renders the structured `brief`, not the Gateway's markdown.**
  The Gateway's markdown is written for a terminal; the structured form lets
  every field go through the escaper its surface needs, links go only through
  `safeExternalUrl`, and a past review's body — the owner's words, but
  Markdown written for a forge — is stripped of control, format and separator
  characters, escaped line by line and cut at 1,200 characters. The command
  ignores its tree-item argument, awaits `watcher.tick()` and reads the
  target from `watcher.fresh()` — the published state only if it was read for
  the branch current now — so a command run after a branch switch never
  pre-reviews the previous branch. A tick superseded by a further switch
  resolves without publishing, so the command ticks at most three times and
  otherwise says *the branch changed while reading — try again*. With no indexed
  PR it offers *Pre-review This Branch* (below) and *Sync Branch Now*, or only
  the sync on a Gateway older than 12.14.0.
- **Pre-reviewing a branch that has no pull request**
  (`src/branch/draft-prereview.ts`, `draft-files.ts`; Gateway 12.14.0,
  `DRAFT_PREREVIEW_VERSION`). The version is checked before the offer, because
  an older Gateway refuses a `draft` with the same `-32602` it uses for a pull
  request it cannot find, and again on the client that sends it. The base is
  picked as *Draft Pull Request Description* picks it (`src/scm/pick-base.ts`,
  shared). The repository is the base remote's, so a fork's branch is judged by
  its parent's merged history. Only committed changes are read, and the tab says
  when there are others.
- **The file list is whole or not sent.** The Gateway judges a companion file
  absent when its path is missing, so a cut list would invent findings: over 300
  paths or 131,072 characters stops with a message. A rename sends both paths.
- **The size is optional.** VS Code's Git API has no line counts, so they are
  counted from each file's diff, four at a time, for at most 50 files and never
  with a rename (its one-path diff reads as a whole new file). A failed count
  leaves the size out rather than losing the pre-review.
- **`ERR_` token rule.** A `-32000` is told apart only by its documented
  `ERR_…` token (the error's `code` string, else the message's leading token),
  never by matching message text; `-32601` is read from the JSON-RPC code. The
  forbidden-client, owner-only and no-runner tokens are latched in a per-connection
  `UnsupportedLatch` (`src/rpc-errors.ts`), cleared on reconnect with the
  catalog caches; any other `-32000` is not latched and offers Retry.
- **Shared rendering rules.** Gateway text reaches four surfaces: Markdown prose
  (`escapeInline`), Markdown inline code (`inlineCode(oneLine(s))`, never
  hand-written backticks), plain-text notifications and Quick Pick labels
  (`oneLine`, whose backslashes stay literal), and context-panel rows (the plain
  string; the webview's `escapeHtml` is the escape). `gapsFooter` now escapes
  `detail` and `remediation`, which changes every brief's footer.
- **IaC drift matches a file to a workdir by normalised directory.** The host
  `realpath`s the file's directory (the Gateway stores the canonical
  spelling); both sides become `/`-separated with no trailing slash, and on
  Windows lower-cased. An exact match wins, else the longest proper ancestor
  (so a module under an approved root is covered, and `/infra/prod2` does not
  match `/infra/prod`), labelled *in approved workdir*; a relative workdir is
  ignored. The directory is captured with the snapshot (`fileDir`), not read
  from the live editor later, because a later read races editor switches and
  the controller's `refresh()` replays the last snapshot.
- **The signal must not exist on other files.** `SignalSpec.applies` makes the
  controller skip a signal entirely — no slot, no *Loading…*, no fetch — and a
  `suppressWhenEmpty` spec's disconnected placeholder is suppressed too, so a
  non-Terraform file never shows an *Infrastructure drift* heading. The cache
  (5-minute TTL, coalesced, epoch-fenced, 30 s failure backoff; an ordinary
  and a fresh read can overlap, so a completed read — success or failure — is
  applied only if it started after the last one applied) is cleared on
  reconnect and clears only its own latch key; *Show IaC Drift* always reads
  fresh and then recollects the panel. Commands in the tab (`nimbus iac drift`,
  `accept-drift`) are text to copy, never run, and are withheld for a workdir a
  shell could misread — including any `\\` (a UNC path), which a POSIX shell
  reads as one `\` inside double quotes.
- **Why pre-review renders the structured brief (the image).** Besides being
  written for a terminal, the Gateway's markdown carries past review bodies as
  Markdown the extension did not escape, and a remote image in one would be
  fetched by the tab's preview. Every field of the brief goes through the
  escaper its surface needs instead.
- **Pre-review is offered from the watcher's state, never from a row that runs
  it.** A *Your branch* row that ran it on every refresh would read up to 400
  past pull requests on each tick for a result the user may never open. So it
  is a palette command and an action on the pull-request row, both reading the
  watcher; no row carries the URL.
- **IaC drift has no status-bar item and no check command.** The bar already
  carries the connection, the egress badge and the build, a scheduled check
  already raises an OS notification, and a finding is about a directory, which
  the context panel shows in context. `iac.driftCheck` and `iac.acceptDrift`
  are CLI-only on the Gateway and not typed in the client, so the editor shows
  the `nimbus iac` commands as text and runs nothing; accepting drift needs a
  person typing at a terminal.
- **A `clean` finding is shown.** On a Terraform file, "no drift as of 3 h ago"
  is the answer, not noise. The row is suppressed only when the file is not
  Terraform, no approved workdir matches, there are no findings, the read
  failed, or the Gateway latched the method unsupported. An older Gateway is a
  state the panel does not repeat on every Terraform file; the command says it.

## Before you merge (PR 2)

Pre-mortem an Epic and the index secret scan. The first writes on the Gateway
and reaches a model; the second reaches no model and writes nothing.

### Pre-mortem

- **An always-prompt category, not a skippable kind.** The `premortem` agent
  *writes*: it proposes watchers and the Gateway stores a paused watcher row per
  proposal, with no consent prompt. A modal that offered *Always send here*
  would let one click authorise that write for the workspace, every time, so
  the kind lives in `ALWAYS_PROMPT_KINDS` in `gate.ts`, outside
  `skippableKind()`: *Send* and *Show full text* only, no skip is read even if
  one was stored, trusted workspace or not.
- **`effects`, not `omissions`.** `EgressMeta.effects` lists what the call does
  beyond sending text and is rendered first, before the payload, and is never
  elided or counted as files; `omissions` describe what was *left out* of a
  payload, which is a different claim. `EgressMeta.title` overrides the modal's
  default title so it names the action. The confirmation says it writes.
- **The client is resolved after Send.** `gatePremortem` awaits the
  gate's check before it resolves the live client, as Quick Ask does, so a
  cancel starts nothing and a reconnect during the preview sends through the
  new client.
- **Params are exactly `{ epicRef }`.** Never `services` (a service list would
  be a second thing the user had not been asked about), and never the flag that
  re-proposes watchers: it first deletes the epic's tombstones, so it would
  re-create watchers the owner deleted on purpose. A plain re-send duplicates
  nothing, since each proposal comes back `created`, `already_present` or
  `suppressed`, which is why *Retry* is offered after the timeout. Nothing
  re-sends after a successful write, and the 2-minute timeout's message says
  watchers may already exist, because the Gateway can finish a call the editor
  stopped waiting for.
- **Failures.** A `-32602` or an `AgentBriefError` shows the Gateway's own
  message and offers no Retry. An unsupported tracker is not an error: it
  comes back as a brief with `epic: null`, and the tab says the tracker is not
  covered and nothing was analysed. Any other failure offers Retry, and the
  timeout's message says watchers may already exist. Retry exists only before
  a successful write; once the call has succeeded nothing can re-send.
- **It asks for an epic, not the branch, and is palette only.**
  `agents.premortem` takes an epic reference (a Jira key, `jira:KEY`,
  `linear:<ref>` or a `linear.app` URL); a branch means nothing to it. The
  command is deliberately absent from `BRIEF_CATALOG`, so the Agents view, the
  context panel's offers and the editor menus never offer it: an ambient or
  one-click entry to a call that writes is what the owner's ruling excludes.
  The last epic used in this workspace is remembered in `workspaceState` and
  nothing else is.
- **Why not the `"brief"` kind, and why not a new skippable one.** Under
  `"brief"`, an *Always send Agent Briefs here* given for the read-only briefs
  would silently authorise a call that writes. A new skippable kind was ruled
  out by the owner: no *Always send here* for a write. Only an always-prompt
  category fits. The Gateway does not ledger a brief made by an editor-kind
  connection, so this preview is the only record the user gets of what the call
  may do.
- **`services` is never sent because it decides what is written.** The Gateway
  derives one service per repository the epic's child pull requests touch, and
  the services in force decide which watchers are created. Overriding them from
  the open repository would both narrow the analysis and change the writes. A
  new epic with no linked pull requests therefore proposes nothing, which is a
  Gateway ask in `docs/ROADMAP.md`.
- **Not `contain`.** The briefs' shared failure handler needs a `BriefId` from
  the catalog and offers *Retry* on every error, including ones a retry cannot
  fix, so the pre-mortem has its own handler. A `-32601` is latched and said
  before the preview, so no preview is shown for a call that cannot run.

### Secret scan

- **The index, not the working tree.** `securityScan` reads the excerpts the
  Gateway indexed as of the last sync, so a secret added since is not found and
  one removed since may still be. Every surface says so.
- **A modal that warns, when the Gateway pauses.** Before 12.14.0 the scan runs
  synchronously and the Gateway serves nothing else until it finishes; cancel
  is inert there, and the modal says so. From 12.14.0 (`FOLDER_SCAN_VERSION`,
  through the shared per-client version gate) the scan runs in slices, so the
  modal says it can be cancelled instead. An unreadable version counts as older:
  a needless warning is better than a missing one. A Gateway that acknowledges before finishing returns a handle
  whose `done` has not settled, and only then is a Cancel offered. That
  detection by *whether `done` already settled* was kept over the version check:
  it asks the Gateway what it did rather than guessing from a number. The
  timeout is 10 minutes from the scan's start, since a large index is slow.
  The client's `timeoutMs` bounds only the start reply; after acknowledgement
  `done` waits on the job's terminal event, which an open connection may never
  deliver, so the editor races `done` against what is left of those 10 minutes.
  On expiry it sends a best-effort cancel, says it stopped waiting, releases
  the one-scan lock and opens no tab. A Cancel's reply never extends the wait.
  A stopped scan with no findings says it stopped and found nothing *in the
  items it checked*, never that the scope is clean.
- **Scope.** *Code only*, one source, or everything — never `extended`, which
  widens the scan beyond what the picker described.
- **`context_snippet` is dropped at arrival.** The Gateway's snippet is
  surrounding text around the secret, which is more of the user's code than the
  finding needs. It is removed when the outcome is received, so it cannot be
  shown, logged or kept by a later change; only the redacted match is shown.
  The log gets counts.
- **Findings in a tab, not the Problems panel.** At most 500, in a read-only
  tab. *Go to Secret Finding…* after a scan with none says so in a message (or
  that the stopped scan found none) rather than opening an empty pick. Problems
  entries would also surface the model-backed lightbulb actions on those lines
  (owner ruling), which is the opposite of the point.
- **Locating a code finding.** A finding names a service and an external id.
  `locate.ts` finds the item with a typed `queryItems` by service, type and the
  finding's modified time (verified on Gateway 12.7.4 on 2026-12-14: delta
  0 ms), reading `rawMeta.file`, `repoRoot` and `excerptStartLine`. A finding is
  called *changed* only when the lookup read every page without it; one the
  five-page cap cut short stays *not looked up*. `rawMeta` is read through local structural types, as `src/branch/ci.ts` does.
- **Opening is untrusted-data handling.** `rawMeta` is index data: the path
  goes through `safeRepoPath`, then `realpath` containment in a workspace
  folder, and the check runs again at the click, since a symlink can be
  swapped between scan and click. The scan-time answer only orders the picker:
  every code finding is resolved again at the click, so a repository added to
  the window since the scan opens without another scan. A secret-named file **is** openable here:
  most other surfaces refuse one because they would *send* it; this one only
  opens it in the user's own editor, and taking them to it is the point.
- **The line.** From 12.14.0 a finding carries its match's own line, and the tab
  says *line N*. Without one (an older Gateway, or an item whose excerpt start
  is unknown) it falls back to `excerptStartLine`, where the indexed excerpt
  starts, and says *near line N*. The path always comes from the lookup above.
- **The scope is a source or a folder.** `service` is a connector id
  (`filesystem`), not a catalog service, so the texts say *code (filesystem)*,
  the source, or *everything indexed*. *Scan This Folder* (12.14.0) sends one of
  the window's folders as `root` and shows only its name, never its path. An
  older Gateway ignores `root` and scans everything, so the outcome's echoed
  `root` decides the label: without it the result is shown as *everything
  indexed*. A folder scan that finished with 0 items says that nothing from the
  folder is indexed, since *no likely secrets* would read as clean.
- **One scan per index.** 12.14.0 refuses a second scan while one runs, from any
  client; that is said as information, not as a failed scan.
- **The 10-minute timeout, and why not the default or none.** On 12.7.4 the
  reply cannot arrive before the scan ends, so the connection's 135 s default
  would give up on a large index and lose a result the Gateway still computes
  and audits. `0` would wait forever behind a notification the user cannot
  dismiss. Ten minutes is far beyond a regex pass over short excerpts, so
  reaching it means something is wrong.
- **Rejected ways to locate a finding.** Parsing the item's `external_id`
  (`sym:<rk>:<relNorm>:<name>:<kind>`) was rejected: it is an internal key
  format, and the path and the name can both contain `:`. Searching the file on
  disk for the text around the match was rejected: it would need
  `context_snippet`, which is never touched. A typed `queryItems` lookup of the
  item's `rawMeta` was kept: typed, no raw SQL, bounded (at most 50 calls per
  scan, four at a time).
- **Not a Cancel that only stops waiting.** At 12.7.4 nothing stops the scan,
  so a button that abandons the wait would read as *stop* and be untrue. Cancel
  exists only when the job id arrived while the scan was still running.
- **Nothing is kept past the window.** The last outcome (findings, scope, time)
  is held in memory only and dropped on reload; it is never written to
  `workspaceState`, a file or the log, which gets counts and no match, snippet
  or title. Allowlisting a finding is an edit to `nimbus.toml`'s `[security]`,
  not an RPC, so the tab shows each fingerprint and the key to add it to.
  `agents.security`, the ranked scanner-findings brief, is a different method
  that the Gateway refuses to an `editor` connection, and it is not used.
- **Why a finding stays a plain tab entry even when openable.** Each finding
  opens through its own re-check at the click; the scan-time answer only orders
  the picker, with unopenable entries after a separator and their reason in
  `detail`, since a Quick Pick item cannot be disabled.
