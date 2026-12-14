# Phase 6 — Before you merge: design

Status: revised after Antigravity's review, 2026-12-14. Implements
`docs/ROADMAP.md` → *Part 1* → *Phase 6*
on `@nimbus-dev/client` 0.26.0 against Gateway 12.7.4. Two of its five items
depart from the roadmap's wording, on owner rulings of 2026-12-14; a third
corrects a claim the roadmap makes. Each departure is stated where it applies.

## Intent

Before a branch merges, the editor should be able to say what the local index
already knows about the risk of merging it: what your own past reviews would
flag on its pull request, how risky a deploy from it looks right now and why,
whether the infrastructure directory you are editing has drifted from its
Terraform, and whether a secret has made it into anything Nimbus has indexed.
For an epic, it should be able to run a pre-mortem: what went wrong with
comparable epics, and which watchers would catch it this time.

Four of the five reads reach no model and write nothing a person would call a
change. The pre-mortem is the exception twice over: it can reach a model, and
requesting it **writes on the Gateway**. It is gated, and its preview says so
in words rather than leaving it to the JSON.

## Goals

1. **Pre-review** (`prreview.run`) of the current branch's pull request, from
   *Your branch* and the palette, in a read-only tab.
2. **Pre-mortem** (`agents.premortem`) of an epic the user names, behind the
   pre-flight gate under its own kind, with a preview that says it writes.
3. **Deploy risk** (`risk` on the `deploy.preflight` result) in the deploy-check
   document: level, why, the four factors, and whether it changed the verdict.
4. **Secret scan of the index** (`security.scan`), on demand from the palette,
   findings in a read-only tab.
5. **IaC drift** (`iac.driftLatest`) in the context panel for a Terraform file
   inside an approved workdir, and a palette command listing every workdir's
   latest finding.

## Non-goals

- **Pre-review before the pull request exists.** The roadmap says "before you
  open its pull request". `prreview.run` takes the URL of a pull request the
  index already holds and refuses anything else, so there is nothing to run
  until the PR is opened *and* synced. The editor offers it as soon as *Your
  branch* knows the PR.
- **Pre-mortem of "the branch's change".** The roadmap says the premortem runs
  on the branch. `agents.premortem` takes an **epic** reference (a Jira key,
  `jira:KEY`, `linear:<ref>` or a `linear.app` URL), and a branch has no
  meaning to it. The editor asks for the epic.
- **Secrets in the Problems panel.** The roadmap says so; the owner ruled it out.
  `security.scan` scans the index's excerpts, not the working tree; a finding
  carries no path and no line; and an Error or Warning diagnostic under
  `source: "Nimbus"` would be offered the diagnostic lightbulb's *Explain this
  problem* and *Suggest a fix*, which send the diagnostic to a model. No
  `DiagnosticCollection` is created.
- **"Security scan for this repository."** The scan has no repository or path
  parameter. Its only scope is a connector (`service`, e.g. `filesystem`) or
  everything. The editor says which it scanned, and never calls the result
  "this repository".
- **Cancelling a scan at Gateway 12.7.4.** The roadmap promises progress and
  cancel. At 12.7.4 the scan runs synchronously and the job id arrives only
  after it ends, so there is nothing left to cancel. The editor says so, and
  offers a real cancel only when a Gateway shows it can honour one (below).
- **Accepting drift, running a drift check, enabling IaC writes.** All three
  stay at the terminal. `iac.driftCheck` and `iac.acceptDrift` are CLI-only on
  the Gateway and are not typed in the client; the editor shows the command to
  copy and runs nothing.
- **`repropose` and `services` on the pre-mortem.** Never sent (below).
- **`agents.security`** (the ranked scanner-findings brief). A different method
  from `security.scan`; the Gateway refuses it to an `editor` connection.
- **Allowlisting a finding.** A muted fingerprint is an edit to `nimbus.toml`'s
  `[security]`, not an RPC. The tab shows each fingerprint so the user can.
- **New settings.** None. Every surface here is explicit (a command) or rides
  the context panel's existing `nimbus.context.enabled`.

## Anti-goals

- **A secret on screen that the Gateway redacted.** The tab shows
  `match_redacted` only. `context_snippet` is never shown, logged or stored: it
  replaces the match with `[REDACTED]`, but its forty characters on each side
  can hold a neighbouring secret the patterns missed.
- **An approximate location presented as exact.** Every code location the scan
  tab shows says *near line N*, and says why.
- **A write the user did not see coming.** The pre-mortem's preview names the
  watchers it can create, and no *Always send here* can ever skip that preview.
- **Freezing the Gateway without warning.** A scan pauses the whole Gateway at
  12.7.4. It never starts without a modal that says so.
- **A deploy-risk level read as a verdict.** Risk is advisory unless the
  Gateway says it escalated the verdict, and the document says which.
- **A drift finding matched to the wrong directory.** A Terraform file outside
  every approved workdir shows nothing, never a neighbour's finding.

## Facts this design rests on (checked 2026-12-14)

Against the installed client (`node_modules/@nimbus-dev/client/dist`, 0.26.0)
and the Gateway source at 12.7.4.

- **`prreviewRun({ url })`** → `{ markdown, brief: PrereviewBrief }`. No model,
  no write, no network. `url` is trimmed, 1–2,048 characters, and must be an
  **indexed pull request**; anything else is `-32602`
  `ERR_PREREVIEW_UNRESOLVED: <reason>` (`not_indexed`, `ambiguous`,
  `not_a_pr`, `unresolvable_url`). A connection whose kind is not `cli`, `ui`
  or `editor` is refused with `-32000` before any read; this extension declares
  `editor`, but a Gateway too old to know the declaration reads it as unknown.
  `reviewNotes` is `null` for any forge but GitHub, and holds only the owner's
  own reviews; `body` is uncapped in the brief. No timeout option; the
  connection's 120 s applies.
- **`agentsPremortem({ epicRef, services?, repropose? }, { timeoutMs? })`** →
  `PremortemBrief`. `epicRef` is trimmed and must be 1–1,024 characters
  (`MIN_REF_LEN`/`MAX_REF_LEN`), else `-32602`. Routing: a `linear.app` URL or
  `linear:` → Linear; `jira:` or a bare string → Jira; any other `prefix:` → a
  tracker pre-mortem does not cover (`epic: null`). An unresolvable ref of a
  supported tracker rejects (`AgentBriefError`). **Requesting it writes**: per
  affected service, two paused watchers (`incident_coupling`, `deploy_failure`)
  plus a tombstone each, no consent prompt; each proposal reports `created`,
  `already_present` or `suppressed` (deleted by the owner earlier, kept from
  re-creation by its tombstone). `repropose: true` first **deletes** this
  epic's tombstones. The markdown may be rewritten by a configured synthesis
  model, possibly remote. The Gateway does not ledger an editor-kind brief, so
  the extension's gate is the user's only preview. Default client timeout 30 s.
- **`deployPreflight`'s `risk?: DeployRisk`**: `level` (`low | elevated | high
  | unknown | string`), `why`, four `factors` (`system_state`,
  `change_velocity`, `oncall_coverage`, `time_of_week`, each with `level`,
  `evidence`, `known`), `advisory` (always `true`), `fail_at` (`elevated |
  high | null`), `verdict_escalated`. Deterministic, index-only. Absent from a
  Gateway older than its Phase 17. **The roadmap's "it never changes the
  verdict" is wrong**: when the owner set `[preflight.risk] fail_at` and the
  level reaches it while the checks say `ok`, the verdict becomes `warn` and
  `verdict_escalated` is `true`.
- **`securityScan(params?, opts?)`** → `SecurityScanHandle { jobId, done,
  cancel() }`. Params: `service?` (a **connector** id — the items'
  `service`, e.g. `filesystem` — not a catalog service) and `extended?:
  boolean`, of which the Gateway honours only `true`.
  It scans each item's `body_preview` (for a code symbol, `"<relPath>\n"` plus
  an excerpt of about 380 characters) for every connector whose depth is not
  `metadata_only`. At 12.7.4 the scan is synchronous: the Gateway's event loop
  is blocked for its whole length (Nimbus#2428), progress and done events are
  broadcast before the `{ jobId }` reply, and `cancel()` afterwards answers
  `false`. `opts.timeoutMs` bounds only that reply (`0` disables). One audit
  row (`security.scan_completed`) is written. No model, nothing leaves.
  A finding has `item_id`, `service`, `type`, `title` (for a code symbol,
  `name (kind)`), `pattern_name`, `pattern_category` (`api_key |
  private_key | token | string`), `match_redacted` (first four and last four
  characters, or `****` under eight), `match_offset` (into `body_preview`,
  which the client never returns), `context_snippet`, `modified_at_ms`, `url`
  (null for a code symbol), `fingerprint`, `external_id`, `blame | null`. The
  list is uncapped.
- **A code finding's location is in the item, not the finding.** A filesystem
  `code_symbol` item's `rawMeta` holds `file` (repo-relative), `repoRoot`
  (absolute) and `excerptStartLine` (one-based). The Gateway computes the exact
  line from `body_preview` for blame, but does not return it. `queryItems`
  returns `IndexedItem` with `rawMeta` and `indexPrimaryKey` (`service:
  external_id`), filtered by `services`, `types`, `sinceMs`/`untilMs`, paged by
  cursor. There is no get-by-id.
- **`iacDriftLatest()`** → `{ findings: IacDriftFinding[] }`, no params, no
  model, no write; served to `cli | ui | editor` only (`-32000`
  `ERR_IAC_DRIFT_OWNER_ONLY`), `-32000` `ERR_IAC_DRIFT_UNAVAILABLE` on a
  Gateway with no drift runner. One finding per **approved** workdir, keyed on
  `workdir` in its stored spelling: an absolute path, POSIX (`/a/b`) or Windows
  drive form (`C:\a\b` or `C:/a/b`), plain segments, no trailing separator,
  equal to its own canonical (real) path, at most 180 characters. `status`
  `drift | clean | failed | busy`; `driftCount`, `plannedChanges` (`null` when
  unknown); `lines` escaped by the Gateway (addresses and attribute names, never
  values); `reason` for failed and busy; `observedDriftCount` carried across
  failed and busy checks. Empty until the owner ran `nimbus connector writes
  enable iac --workdir <dir>` and a check ran. A scheduled check already raises
  an OS notification. The CLI: `nimbus iac drift [--workdir <dir>]` runs a check
  (`terraform plan` with the granted cloud credentials); `nimbus iac
  accept-drift --workdir <dir>` accepts, and only a person typing at a terminal
  can confirm it.
- **The gate** (`src/egress/gate.ts`) has two behaviours: a *skippable* kind
  prompts with *Send*, *Show full text* and *Always send <surface> here*; any
  other kind is recorded without a prompt. There is no kind that prompts and
  cannot be skipped. `gateRawBriefs` hard-codes the `"brief"` kind.
  `egressTitle` ignores its payload and always reads *Send this to the Nimbus
  agent?*; the second prompt after *Show full text* (`askAfterFullText`) reads
  *Send <action> to the Nimbus agent? (N characters)* and nothing else.
- **Shared helpers, as they are:** `gapsFooter` (`src/briefs/render.ts`)
  interpolates `gaps[].detail` **unescaped** and drops `remediation`;
  `inlineCode` (`src/markdown-text.ts`) picks a safe backtick fence but does
  not strip newlines or controls, whereas `escapeInline` does both;
  `resolveContained` returns `where: "secret"` with a `target` for an
  `isSecretPath` match, and the panel's `runRowAction` refuses that; `safeRepoPath`
  (`src/branch/safety.ts`) refuses an absolute or `..` path; `openFileAt`
  takes a **zero-based** line and `lineFromIndex` converts the index's
  one-based one. The context controller's disconnected and loading
  placeholders ignore `suppressWhenEmpty`, so a Gateway-backed signal shows a
  heading on every file until it resolves. `ContextSnapshot` carries no
  absolute path. The briefs' `contain` takes a `BriefId` and offers *Retry* on
  every error. `src/branch/watcher.ts` starts `idle` until its first tick,
  and already tells a `-32000` apart by its `ERR_…` token
  (`ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT`).

## Approaches considered

**Where pre-review is offered.**
(a) A row in *Your branch* that runs it on every refresh. Rejected: it reads up
to 400 past PRs on every tick, for a result the user may never open.
(b) **An action on the pull-request row, plus a palette command, both reading
the watcher's current state.** Chosen. No row ever carries the URL.

**How pre-review is rendered.**
(a) The Gateway's `markdown`, sanitised as the CLI does (control and invisible
characters stripped per line). Rejected: the tab is a `.md` document the user
can preview, and the review bodies inside it are Markdown the extension did not
escape — a remote image in a past review would be fetched by the preview.
(b) **A renderer over the structured `brief`**, every Gateway string through
`escapeInline` and review bodies capped by the extension. Chosen; the same
rule every Phase 5 renderer follows. The Gateway's `markdown` is not used.

**Which gate kind the pre-mortem uses.**
(a) `"brief"`. Rejected: *Always send Agent Briefs here*, given for read-only
briefs, would silently authorise a call that writes.
(b) A new skippable kind. Rejected: the owner ruled no *Always send here*.
(c) **A new kind, `"premortem"`, in a new gate category: prompts every time,
never offers *Always send here*, ignores any stored skip.** Chosen.

**How the pre-mortem's writes reach the preview.**
(a) A line in `omissions`. Rejected: omissions says what was left out; a write
is not an omission, and a reader skimming for "what is sent" would not look
there.
(b) **A new optional `effects` field on `EgressMeta`**, rendered first in the
modal's detail and in *Show full text*, never elided. Chosen.

**How a secret finding gets a location.**
(a) Parse `external_id` (`sym:<rk>:<relNorm>:<name>:<kind>`). Rejected: an
internal key format, and `relNorm` and names can hold `:`.
(b) **Look the item up through `queryItems` and read its `rawMeta`.** Chosen:
a typed read, no raw SQL, bounded (below).
(c) Search the file on disk for the snippet around the match. Rejected: it
would use `context_snippet`, which this design never touches.

**How a scan reports that it can be cancelled.**
(a) A Cancel button that only abandons the wait. Rejected: it reads as "stop",
and at 12.7.4 nothing stops.
(b) **No Cancel while waiting for the job id; a real Cancel only if the job id
arrives while the scan is still running.** Chosen (below).

**Where IaC drift shows.**
(a) A status-bar item for Terraform editors. Rejected: the bar already carries
the connection, the egress badge and the build; a scheduled check already
notifies; and a drift finding is about a directory, which the panel shows in
context.
(b) **A context-panel section, shown only for a Terraform file inside an
approved workdir, plus a palette command for every workdir.** Chosen.

## Design

### Shared rendering rules (PR 1)

Gateway text reaches four kinds of surface, and each has one rule:

- **Markdown prose** in a read-only tab: `escapeInline`, which also collapses
  whitespace and drops controls.
- **Markdown inline code** (`workdir`, `watcherId`, `match_redacted`,
  `fingerprint`, `area`, `companion`, `file`): `inlineCode(oneLine(s))`, where
  a new `oneLine` in `src/markdown-text.ts` replaces C0/C1 controls, format
  characters and line/paragraph separators with a space. Never hand-written
  backticks. A multi-line `match_redacted` from a private-key match becomes
  one line.
- **Plain-text notifications and Quick Pick labels:** `oneLine(s)`, never
  `escapeInline`, whose backslashes would show literally.
- **Context-panel rows:** the plain string; the webview's existing
  `escapeHtml` is the escape, and `escapeInline` would show backslashes.

**`gapsFooter` is fixed**, not copied: it escapes `detail` with `escapeInline`
and appends `remediation`, escaped, when present. That changes every existing
brief's footer too, which is the point — it is the one Gateway string in
`render.ts` that reaches a document unescaped today. Pre-review and the
pre-mortem both use it.

### Deploy risk (PR 1)

All in `src/services/deploy-check.ts`; no new RPC, no new cache. The existing
`DeployCheckCache` (keyed on service and branch, TTL 2 minutes) already holds
the whole result, `risk` included.

**The one-line verdict** (`deployVerdictLine`, the panel's and *Your branch*'s
row) changes in two ways:

- The escalation case keys on `risk.verdict_escalated === true`, not on "the
  verdict is `warn` and every count is zero". Today a gap alongside an
  escalation hides the risk; after this, `Deploy check: warn — could not check
  CI · deploy risk high (escalated)`.
- An advisory risk of `elevated` or `high` that did **not** escalate appends
  `· advisory risk <level>`: `Deploy check: ok · advisory risk high`. `low`,
  `unknown` and an unknown level string add nothing to the line; the document
  has them. The verdict stays first, so the line never reads as a different
  verdict.

**The document** (`deployCheckMarkdown`) gains a *Deploy risk* section after the
three check sections:

```
## Deploy risk — advisory            (or: — raised the verdict to warn)

Level: high. <why>
The verdict changes at: high ([preflight.risk] fail_at).   (or: Risk never changes the verdict here.)

- System state: elevated — <evidence>
- Change velocity: couldn't tell — <evidence>
- On-call coverage: low — <evidence>
- Time of week: high — <evidence>
```

- The heading says *advisory* unless `verdict_escalated` is `true`.
- A factor with `known: false` reads *couldn't tell*, whatever its `level`; the
  Gateway counts it nowhere and so does the document.
- Factor ids map to labels; an unknown id or level is shown as its own string.
- `why` and every `evidence` are Gateway text built from the index (they can
  carry item titles), so they go through `escapeInline`, as `finding()` does.
- `risk` absent (an older Gateway): *This Gateway does not report deploy risk.*
  A settled line, not an error.

Ungated: deterministic, index-only, as the deploy check already is.

### Pre-review (PR 1)

**Modules:** `src/branch/prereview.ts` (pure: the URL check and the renderer)
and `src/branch/prereview-commands.ts` (the command, over injected deps).

**Entry points.**

- *Your branch*: the pull-request row gains `contextValue: "nimbus.branch.pr"`,
  with *Pre-review This Pull Request* as an inline action (icon `checklist`)
  and in its context menu. The row's click still opens the PR.
- Palette: `Nimbus: Pre-review Your Branch's Pull Request`
  (`nimbus.preReview`). Visible: it reads its target from the watcher, so it
  never needs a row.

Both run the same command, which **ignores its arguments** — VS Code passes the
clicked tree item to a `view/item/context` command, and nothing in it is read.
It first awaits `watcher.tick()` (coalesced for the same repository and
branch, and switching at once when the active file's repository or branch
changed), so a command run just after start-up or a branch switch neither
reports the initial `idle` nor pre-reviews the previous branch's PR. Then it
reads the watcher's state for the repository holding the active file (the
watcher's own choice of repository), never a row's payload:

| State | What happens |
|---|---|
| Disconnected | The existing *Nimbus: not connected to the Gateway.* message. |
| `idle` (no repository, no forge, detached HEAD, …) | *Nimbus: no branch to pre-review — <the watcher's idle reason>.* |
| `ready`, `pr` undefined | *No pull request is indexed for `<branch>` yet. Pre-review needs the pull request to be open and synced.* with **Sync Branch Now** (runs `nimbus.branch.syncNow`, which the user clicked; nothing syncs on its own). |
| `ready`, `pr.url` null or not 1–2,048 characters after trimming | *The indexed pull request has no usable URL.* |
| `ready`, `pr.url` usable | `prreviewRun({ url })` under a non-cancellable progress notification, *Pre-reviewing #142…*; then the tab. |

A closed or merged PR is pre-reviewed like an open one; its state is in the
tab's header.

**What the tab shows** (`Pre-review — PR 142.md`, read-only — no `#`, which the opener's URI would read as a fragment), from `brief` only:

1. **Header:** `#<number> <title>` (escaped; no `#<number>` when `number` is
   null), `repo · state` (no state when null), linked only if `target.url`
   passes `safeExternalUrl`. Then the files: *N files* or, when
   `filesCovered` is false, *the index holds no file list for this PR, so
   co-change cannot be judged*; `filesTruncated` says the list was cut at
   `apiFileCount` when known.
2. **Size:** when `size` is not null, *N lines changed; larger than P% of
   C comparable PRs (median M)*.
3. **Usually changed together:** each co-change as *In `count` of `cohort`
   merged PRs that changed `area/`, `companion` also changed*, up to three
   example PRs each (title, merged date — omitted when `mergedAtMs` is null —
   linked through `safeExternalUrl`), `area` and `companion` as inline code, and
   the Gateway's own caveat, verbatim in substance: *correlation in merged
   history, never a rule*. Empty: *No co-change pattern met the bar (at least
   4 comparable PRs, 60% support).*
4. **What your past reviews said:** `reviewNotes === null` → *This forge's
   reviews are not indexed (pre-review reads them on GitHub only).* Empty →
   *None of your indexed reviews bear on this PR.* Otherwise each note: state,
   date, the reviewed PR (linked when safe), and the body as a block quote —
   each line through `escapeInline` after stripping control, format and
   line/paragraph-separator characters (the CLI's own rule), capped at 1,200
   characters per note on a line boundary with *… (cut)*. These are the
   owner's own words, but they are Markdown written for a forge and are
   treated as untrusted text.
5. **Terms you use:** `term × reviews`, escaped.
6. **Gaps:** through the fixed `gapsFooter` (`detail` and `remediation`, both
   escaped).
7. **Footer counts:** history used, history with no file coverage, areas and
   findings cut, reviews matched, and *generated <relative time>*.

Unknown keys the client passes through are ignored.

**Errors.** `-32602`: *The Gateway couldn't find this pull request in its index:
<message through `oneLine`, prefix kept>*, with **Sync Branch Now** — the
reasons are all index-state problems a sync can fix or explain. `-32000`
carrying the `ERR_PREREVIEW_FORBIDDEN_CLIENT` token: latched, *This Gateway
does not serve pre-review to the editor — update the Nimbus Gateway.* Any other
`-32000` is not latched: the message plus **Retry**. `-32601`: latched, *This
Gateway has no pre-review.* Anything else: the message plus **Retry**. The code
is read with `jsonRpcErrorCode`; a `-32000` is told apart only by its
documented `ERR_…` token (the error's `code` string, else the message's
leading token), the precedent `watcher.ts` set for
`ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT`. No other message text is matched.

**Ungated.** No model is reached and nothing is written; like *Your branch*'s
other reads and *Find related*.

### IaC drift (PR 1)

**Modules:** `src/iac/drift-cache.ts`, `src/iac/match.ts`, `src/iac/render.ts`
(pure), `src/iac/commands.ts` (over injected deps), and
`src/context/iac-signal.ts`. `isTerraformFile(fileName, languageId)` moves out
of `src/quick-ask-presets.ts` into a shared helper both use.

**Cache.** One `iacDriftLatest()` per connection, TTL **5 minutes**, in-flight
coalescing and an epoch fence, cleared on reconnect beside the catalog and
deploy-check caches. Findings change only when a check runs, which is at a
schedule's pace or by the owner at a terminal; five minutes is the catalog's
TTL and well inside any schedule. The palette command always reads afresh and
refills the cache. A failed read is not cached and backs off 30 s, as the
catalog does.

**Matching a file to a workdir** (`match.ts`, pure, with the platform passed in):

- The file's directory is resolved with `realpath` by the host (the Gateway
  stores the canonical spelling, so a symlinked checkout must resolve the same
  way), then normalised: `\` → `/`, no trailing `/`, and on Windows the whole
  path lower-cased (drive letter included), since NTFS compares that way.
- Each `workdir` is normalised the same way. A workdir that is not absolute
  after normalisation is ignored.
- **Exact match first.** Else the **longest** workdir that is a proper
  ancestor (`dir === wd || dir.startsWith(wd + "/")`): a module directory under
  an approved root is covered by that root's plan. An ancestor match is
  labelled *in approved workdir `<wd>`*. No match: nothing.
- On macOS and Linux the comparison is case-sensitive; `realpath` is trusted to
  give the on-disk spelling.

**Context panel.** A new signal, `iac`, titled *Infrastructure drift*, after
*Service*, `needsGateway: true`, `suppressWhenEmpty: true`, `cacheKey: () =>
undefined` (the drift cache owns freshness).

- **It must not appear on other files at all**, not even as a placeholder.
  Today the controller's disconnected and loading placeholders ignore
  `suppressWhenEmpty`, so the heading would flash *Loading…* (announced to a
  screen reader) on every cursor rest in every file, and *Needs the Nimbus
  Gateway* on every file while disconnected. `SignalSpec` gains an optional
  `applies(snapshot): boolean`; the controller skips a signal whose `applies`
  is false — no slot, no placeholder, no fetch. For `iac` it is "the
  snapshot's file is a Terraform file" (`languageId` `terraform`, or a `.tf` /
  `.tfvars` name). And a spec marked `suppressWhenEmpty` gets that flag on its
  disconnected placeholder too, so a Terraform file in a disconnected window
  shows nothing rather than a section that would only ever say "needs the
  Gateway". The loading placeholder still shows on a Terraform file: there the
  section is likely to have something to say.
- **The file's directory is captured with the snapshot**, not looked up later.
  `EditorInput` and `ContextSnapshot` gain a never-rendered `fileDir` (the
  active document's absolute directory, set in `real-context-view.ts` when the
  snapshot is built, the way `GitSummary.repoRoot` is), because a later read of
  the active editor races editor switches and the controller's `refresh()`
  replays the last snapshot after a reconnect. Its new optional dep,
  `SignalDeps.iac`, holds the cache and `realDir(dir): Promise<string |
  undefined>`, the host's `realpath`; no new file imports `vscode`.

One row for the matched finding:

| `status` | Row |
|---|---|
| `drift` | *Drift: N objects changed outside Terraform · checked 3 h ago* (*Drift: count unknown* when `driftCount` is null), plus *· an apply would make M changes* when `plannedChanges` is not null |
| `clean` | *No drift · checked 3 h ago* |
| `failed` | *Last check failed: <reason> · last seen drift: N* (no `: <reason>` when absent; the last part from `observedDriftCount`, only when present) |
| `busy` | *Last check found the workdir busy: <reason> · last seen drift: N*, same omissions |
| other | the status string and the age |

Row text is plain (the webview's `escapeHtml` escapes it).

A `clean` finding is shown too: on a Terraform file, "no drift as of 3 h ago"
is the answer, not noise. The row's action (a host-held key, as every panel
row) opens the drift tab scrolled to nothing in particular; the webview never
holds a path or a command.

The section renders nothing (suppressed) when the file is not Terraform, no
workdir matches, `findings` is empty, the read failed, or the Gateway latched
unsupported. An older Gateway is a state the panel does not mention on every
Terraform file; the command says it.

**Command:** `Nimbus: Show IaC Drift` (`nimbus.showIacDrift`), palette-visible,
opens `IaC drift.md`, read-only:

- One section per finding, in the Gateway's order (by workdir): the workdir in
  inline code, status, counts (*unknown* for a null), `startedBy` (*a
  schedule* for `schedule`, *you, at the terminal* for `owner_cli`, any other
  starter as its own escaped string), checked time (relative and ISO),
  `reason` when present, and `lines` in a fence chosen by `fenceFor`.
- Under each, **as text to copy**, never run: *To check again:* `nimbus iac
  drift --workdir "<workdir>"` and, for `drift`, *To accept this drift into the
  Terraform state:* `nimbus iac accept-drift --workdir "<workdir>"` — *you
  confirm by typing at the terminal; the editor cannot.* Each command is
  rendered with `inlineCode`. A pasted line must not do anything but that one
  command in bash, zsh, PowerShell or `cmd.exe`, so a workdir containing any
  control character (`U+0000`–`U+001F`, `U+007F`–`U+009F`), `"`, `` ` ``,
  `$`, `!` (bash history), `%` (`cmd.exe` variables), `\\` anywhere (a UNC
  path: inside a POSIX shell's double quotes `\\` reads as one `\`) or ending
  in `\` (which would escape the closing quote) gets no command line, and says to quote the
  path by hand. The Gateway's own shape rule already refuses controls, so
  this is a second line, not the only one.
- Empty `findings`: *No drift check has run. Approve a Terraform workdir with
  `nimbus connector writes enable iac --workdir <dir>`, then run `nimbus iac
  drift`.*
- Unsupported (`-32601`): *This Gateway has no IaC drift.* `-32000` with
  `ERR_IAC_DRIFT_OWNER_ONLY`: *This Gateway does not serve IaC drift to the
  editor — update the Nimbus Gateway.* `-32000` with
  `ERR_IAC_DRIFT_UNAVAILABLE`: *This Gateway has no IaC drift runner* (a demo
  Gateway, for one). Those three are latched; any other `-32000` is not, and
  shows its message with **Retry**. Tokens are read as pre-review reads them.
- After it reads, the command calls the context panel's `recollect()`, so an
  open panel shows the fresh finding without waiting for the next cursor move.

Ungated: it reads stored findings; no model, no check, no write.

### Pre-mortem (PR 2)

**Command:** `Nimbus: Pre-mortem an Epic…` (`nimbus.premortem`), palette only.
Not in `BRIEF_CATALOG`, so the Agents view, the context panel's offers and the
editor menus never offer it: an ambient or one-click entry to a writing call is
exactly what the owner's ruling rules out.

**Input.** An input box: *Epic to pre-mortem — a Jira key (PROJ-120),
`jira:KEY`, `linear:<ref>` or a linear.app URL*, prefilled with the last ref
used in this workspace (`workspaceState`; nothing else is remembered).
Validated as the Gateway does — trimmed, 1–1,024 characters — and, stricter,
no control characters (a single line). Escape cancels; an invalid entry keeps
the box open with the reason.

**Params: exactly `{ epicRef }`.** `services` is never sent: the Gateway derives
one service per repository the epic's child PRs touch, and the services sent
decide which watchers get written; overriding from the open repository would
both narrow the analysis and change the writes. `repropose` is never sent, by
type as well as by habit (below).

**The gate.**

- New `EgressKind` **`"premortem"`**, in a new gate category, *always prompt*:
  `check` shows the modal with *Send* and *Show full text* only, in trusted and
  Restricted Mode alike, and never consults the skip store. `SkippableKind`
  does not gain it, so *Reset Egress Preview Prompts* has nothing to reset.
- `EgressMeta` gains optional **`effects: readonly string[]`** — what sending
  does besides sending. `summarizeEgress` renders it first, under *This will
  also:*, and `renderFullEgress` likewise; it is never elided. The pre-mortem's
  meta:
  - `action`: `Pre-mortem`; `files`: `[]`; `inputs`: `epic: PROJ-120`;
  - `effects`: *Writes on the Nimbus Gateway: for each service the epic
    touches, creates two paused watchers (incident coupling, deploy failure).
    Paused means they watch nothing until you resume them. A watcher you
    deleted before is not re-created. Nothing asks you again.*;
  - `omissions`: *If the Gateway has a synthesis model configured
    (`[agents]`), it may rewrite the brief's text with it — possibly a remote
    one.*
- The modal title says it writes: *Pre-mortem PROJ-120? This writes on the
  Gateway.* `egressTitle` ignores its payload today, so `EgressMeta` gains an
  optional **`title`**, used by `egressTitle` when present; every other
  surface keeps today's title.
- **The second prompt keeps the warning.** After *Show full text*,
  `askAfterFullText` (non-modal) today asks only *Send <action> to the Nimbus
  agent? (N characters)*. When `effects` is non-empty it asks *Send
  Pre-mortem to the Nimbus agent? This writes on the Gateway. (N characters)*,
  still with *Send* and *Cancel* only; and the full-text document puts
  `effects` first.
- `gated-client.ts` gains `RawPremortemClient.agentsPremortem` and
  `gatePremortem(getClient, gate, withProgress)` →
  `(epicRef: string, meta, title) => Promise<PremortemBrief>`. It takes a
  **lazy** `getClient: () => RawPremortemClient | undefined`, as
  `gateCheckedAskStream` does: the preview, and *Show full text* above all, can
  stay open a long time, and a reconnect meanwhile would leave a captured
  client closed. The live client is resolved only after `check` returns
  `send`; none → `GatewayNotConnected`. The seam takes the string and builds
  `{ epicRef }` itself, so no call site can add `repropose` or `services`. The
  previewed text is `JSON.stringify({ epicRef }, null, 2)`, exactly what is
  sent.
- `test/unit/egress-choke-point.test.ts`: `GATED_BRIEF_CALLS` gains
  `.agentsPremortem(`, and a new assertion that the string `repropose` appears
  nowhere in `src/`.

**Call.** `timeoutMs: 120_000`, the editor connection's own bound: a synthesis
pass can outlast the client's 30 s default (the review actions' F5 pass found
the same). On a timeout: *The pre-mortem did not answer within 2 minutes. The
Gateway may already have created its paused watchers; running it again shows
them as already present.* Re-running is safe: proposals are idempotent.

**The tab** (`Pre-mortem — PROJ-120.md`), a renderer in
`src/briefs/render-premortem.ts` from the structured brief, every string
escaped, every arm rendered:

1. **What was written — first,** because it is the part with consequences:
   watchers grouped by `state` — *Created now (paused)*, *Already there*,
   *Not re-created — you deleted these before* — each as `service · riskKind`
   with its `watcherId` through `inlineCode(oneLine(…))`, and an unknown state shown as its
   string. No watchers: *No watchers were proposed* (and, when `services` is
   empty, *because no affected service was found*). Then where to manage them:
   *Watchers are listed, paused and resumed at the terminal (`nimbus watch
   list`).*
2. **The epic:** `key — title`, *(Linear project)* when `tracker` is
   `linear`; `epic: null` → *Pre-mortem does not cover this tracker — only Jira
   epics and Linear projects. Nothing was analysed.*
3. **Services:** the list, and whether they were derived or overridden
   (`query.serviceOverrides`; always derived from this extension).
4. **Risks:** each `summary`, labelled by kind (*Cycle time*, *Size overrun*,
   *Review drag*, *Incident coupling*, *Abandonment*, else the kind string);
   `value: null` → *not enough comparable history to say*; `expectationOnly` →
   *(an expectation for a young epic, not a comparison)*. Empty: *No risks —
   the cohort is empty or no service was found.*
5. **Comparable epics:** key, title (escaped), resolved date, *done* /
   *canceled*, child count, score; then *scanned N; oldest resolved <date>*
   (no date part when `oldestResolvedAtMs` is null). A member's null
   `createdAtMs` is not shown.
6. **Recurring themes:** label, service, extracted or demoted, confidence as a
   percentage, evidence count, last seen.
7. **Gaps:** through the fixed `gapsFooter`.

**Errors.** Its own handler, not the briefs' `contain`, which needs a
`BriefId` from the catalog the pre-mortem is not in and offers *Retry* on
every error, including ones a retry cannot fix:

| Outcome | Shown | Retry? |
|---|---|---|
| `EgressCancelled` (cancel at the gate) | nothing | — |
| `GatewayNotConnected` | the usual "not connected" message | no |
| `-32601` | *This Gateway has no pre-mortem agent*, latched; a latched command says so **before** the gate, so no preview is shown for a call that cannot run | no |
| `-32602` | the Gateway's message (*epicRef must be …*) | no |
| `AgentBriefError` (an unresolvable epic) | its message | no |
| `AgentTimeoutError` | the 2-minute message above | yes — safe, proposals are idempotent; Retry runs the whole flow again, preview included |
| anything else | the message | yes |

Messages go through `oneLine`.

### Secret scan of the index (PR 2)

**Modules:** `src/security/scope.ts`, `src/security/findings.ts`,
`src/security/locate.ts` (pure) and `src/security/commands.ts` (over injected
deps; the real progress, modal and openers come from `extension.ts`).

**Command:** `Nimbus: Scan the Index for Secrets…` (`nimbus.scanSecrets`),
palette only, no menus. One scan per window at a time; a second invocation says
*A scan is already running.*

**The modal, first** (warning, modal):

> **Scan the Nimbus index for secrets?**
> This reads what Nimbus has indexed — synced copies, not your working tree.
> Until it finishes, the Nimbus Gateway answers nothing else: this window's
> panels, other editors, the CLI and syncs all wait, and the scan cannot be
> stopped once started. Scanning code only is the fastest.

Buttons: **Scan Code Only** (`{ service: "filesystem" }`), **Choose a
Source…**, **Scan Everything** (`{}`); Cancel is VS Code's own. *Choose a
Source…* opens a Quick Pick over `connectorListStatus`, filtered to connectors
that have ever worked (`lastSyncAt !== null || itemCount > 0`, the panel's own
rule), each showing its item count so the user sees what they are about to
wait for. If that read fails, the pick offers only *Code (filesystem)* and
*Everything*. `extended` is never sent: `nimbus.toml`'s `[security]` already
decides the tier, and the Gateway ignores anything but `true`.

The scope is a **source**, not a catalog service and not a repository; the
modal, the progress and the tab all say *code (filesystem)*, *<source>* or
*everything indexed*.

**Running.**

1. A **non-cancellable** progress notification, *Scanning <scope> for
   secrets — Nimbus is paused until this finishes*, opens and
   `securityScan(params, { onProgress, timeoutMs: 600_000 })` starts.
   `onProgress` reports *N of M items*. At 12.7.4 every progress event lands at
   once at the end; on a Gateway that scans asynchronously they arrive as it
   goes, with no change here.
2. **`timeoutMs: 10 minutes`.** The default would be the connection's 120 s,
   and at 12.7.4 the reply cannot come before the scan ends, so an unfiltered
   scan of a large index would time out and lose a result that the Gateway
   still computes (and still audits). `0` would wait forever behind a
   notification the user cannot dismiss. Ten minutes is far beyond a regex
   pass over short excerpts at any plausible index size, so reaching it means
   something is wrong. On a timeout: *The editor stopped waiting after 10
   minutes. The Gateway may still be scanning; its result will not reach this
   window. Try a narrower source.*
3. **Detecting a Gateway that can cancel.** When the handle resolves, the
   command checks whether `handle.done` has already settled, racing it against
   one macrotask (`setTimeout(0)`, so the client's buffered events have
   replayed). At 12.7.4 it always has. If it has **not**, the job id arrived
   while the scan was still running — the only condition under which
   `cancel()` can work — and the first notification closes and a second,
   **cancellable** one opens: *Scanning <scope> for secrets — Cancel stops the
   scan.* Cancel calls `handle.cancel()`: `true` → the tab opens marked
   *stopped after N of M items — partial*; `false` → *The scan had already
   finished.* No version check: the behaviour is observed, so a Gateway that
   fixes Nimbus#2428 gets a working Cancel without an extension release.

   *Kept after review, on the merits.* The review called this speculative and
   warned of a false Cancel if the socket yields between the `{ jobId }` reply
   and `scanDone`. At 12.7.4 that order cannot occur: the Gateway writes
   progress and `scanDone` **before** the reply, on one socket, so the client
   has read them by the time the handle exists, and `done` is settled when the
   check runs. A Cancel can appear only when the reply came first — which is
   exactly a Gateway whose scan is still running and whose cancel is real. The
   worst case, a Cancel that loses the race to completion, gets `false` from
   `cancel()` and the honest *already finished* message. The cost is one race
   and a second notification; the alternative is a release to unlock a Cancel
   the client already supports.
4. **Then the location lookup** under *Looking up file locations…* (below):
   in the same notification on the non-cancellable path; on the cancellable
   path, that notification closes when `done` settles (VS Code cannot make a
   notification non-cancellable) and a fresh, non-cancellable one runs the
   lookup. The Gateway is free again by then.
5. **On completion the results tab opens by itself** (the user asked for it
   and waited), and a non-modal message offers **Go to a Finding…** only.
6. The one-scan-per-window lock is released in a `finally`: on success, on
   any error, on a timeout and after a cancel.

**Locating code findings** (`locate.ts`, after `done`, when the Gateway is free
again).

**Verified first, built second.** Its two assumptions — that `queryItems`
returns `rawMeta.file`, `repoRoot` and `excerptStartLine` for a code symbol,
and that an item's `modifiedAt` lies within a second of the finding's
`modified_at_ms` — are checked against a live 12.7.4 as the **first task** of
PR 2, before `locate.ts` is written. If either fails, `locate.ts` is not
built: every code finding reads *location unknown — this Gateway does not
return it*, *Go to a Finding…* lists only items with a URL, and a Gateway ask
(return the absolute line, which the Gateway already computes for blame) goes
to `docs/ROADMAP.md` in the same PR.

- For findings whose `type` is `code_symbol`, group by `service` and a window of
  `modified_at_ms ± 1 s` (tolerating a second-rounded `modifiedAt`), and call
  `queryItems({ services: [service], types: ["code_symbol"], sinceMs, untilMs,
  limit: 200 })`, following `nextCursor` up to five pages per window. A finding
  is matched when an item's `indexPrimaryKey` equals `` `${service}:${external_id}` ``.
- **Bound:** at most 50 `queryItems` calls per scan, four at a time. Findings
  beyond it say *location not looked up (more than the editor resolves per
  scan)*.
- From the matched item's `rawMeta`: `repoRoot` (absolute), `file`
  (repo-relative), `excerptStartLine` (one-based), each type-checked; any
  missing → *location unknown*. No match → *location unknown — the item has
  changed since it was scanned*.
- **Approximate, and why.** The Gateway knows the exact line but does not
  return it; the editor knows only where the indexed excerpt starts. The match
  lies in an excerpt of about 380 characters beginning at `excerptStartLine`,
  so the tab says *near line N* and, once: *Lines are where the indexed excerpt
  that holds the match begins; the secret is within its next few lines. The
  index may be older than the file on disk.*
- **Openable** when, in order: `safeRepoPath(repoRoot, file)` accepts the
  path (no absolute path, no `..`, so a malformed `rawMeta.file` cannot reach
  a different file that happens to sit in a workspace folder); then
  `resolveContained(realpath, folder, abs)` for some workspace folder of this
  window answers `ok` **or `secret`** with a `target`. Otherwise the path is
  shown as text with *(not in this window)*. A file `isSecretPath` matches
  **is** openable here, unlike the panel's Related row: the user asked to be
  taken to secrets. That is why this surface does not reuse `runRowAction`,
  whose `file` branch refuses `secret`; it calls `openFileAt` itself.
- **Checked again at the click.** The scan-time result only orders the list.
  *Go to a Finding…* re-runs both checks when an item is picked and opens the
  freshly resolved `target`, so a symlink swapped since the scan cannot lead
  out of the folder.
- **The line** is `lineFromIndex(excerptStartLine)` — `openFileAt` takes a
  zero-based line and the index's is one-based.

**The tab** (`Secret scan — <scope>.md`, read-only):

- **Header:** scope; *scanned at* (relative and ISO); items scanned; findings;
  duration; *partial* when cancelled. Then, always: *From the local index, as
  of each source's last sync — not your working tree. Unsaved edits, files the
  index does not hold, and anything changed since the last sync are not
  reflected.*
- **Findings,** sorted `private_key`, `api_key`, `token`, then any other
  category; within a category, findings openable in this window first, then by
  service and title. Each:
  - title (escaped) · source · type;
  - `pattern_name` and category; the **redacted match** through
    `inlineCode(oneLine(…))`, as the Gateway redacted it (first and last four
    characters; a multi-line match becomes one line);
  - where: for a code symbol, `file` near line N; otherwise the item's `url`
    as a link when `safeExternalUrl` accepts it, else *no link*;
  - indexed blame when present: author name, short commit, date — no e-mail;
  - `fingerprint` through `inlineCode(oneLine(…))`, *to mute it, add it to `[security]
    allowlist_fingerprints` in nimbus.toml*.
- **Cap:** 500 findings shown; beyond that, *N more not shown — scan a narrower
  source*. The cap is the tab's; the Gateway's list is uncapped.
- **Footer:** `muted_count` (*allowlisted in nimbus.toml*);
  `items_skipped_depth` and each `skipped_connectors` entry (*indexes metadata
  only, so its content was not scanned*).
- No findings: *No likely secrets in <scope>.* — with the same footer, since
  skipped sources are exactly what a clean result can hide.

**Going to a finding:** `Nimbus: Go to Secret Finding…`
(`nimbus.goToSecretFinding`), palette-visible, and offered as **Go to a
Finding…** on the scan's completion message. A Quick Pick over the last scan's
findings in this window, labels through `oneLine` (title, `file:N` or source,
redacted match): an openable code finding is re-checked and opened at its line
(above); an item with a safe URL opens it externally. A Quick Pick item cannot
be disabled, so the rest come after a separator, each with its reason in
`detail` (*not in this window*, *location unknown*, *no link*); picking one
shows that reason as a message and opens nothing. With no scan in this window:
*Run Scan the Index for Secrets first.*

**What is kept.** The last outcome is held in memory for this window only —
findings, scope, time — and dropped on reload. Never written to
`workspaceState`, a file or the log; the log gets counts only — no
`match_redacted`, no `context_snippet`, no title. `context_snippet` is dropped
as soon as the outcome arrives.

**Errors.** `SecurityScanError`: *The scan failed: <message>*. The connection
closing first: *The connection to the Gateway closed during the scan.*
`-32601`: latched, *This Gateway has no secret scan*, said before the modal.
Disconnected: the usual message, before the modal.

**Ungated.** No model is reached and nothing leaves the machine; the Gateway
writes its own audit row, and the tab's header says *Nimbus recorded this scan
in its audit log.*

### Gate and trust summary

| Surface | RPC | Model? | Writes? | Gate |
|---|---|---|---|---|
| Deploy risk | `deploy.preflight` (cached) | no | no | outside (as today) |
| Pre-review | `prreview.run` | no | no | outside |
| IaC drift | `iac.driftLatest` | no | no | outside |
| Secret scan | `security.scan` | no | one audit row | outside; its own modal warns of the pause |
| Item lookup for scan locations | `index.queryItems` | no | no | outside |
| Pre-mortem | `agents.premortem` | may (synthesis) | paused watchers + tombstones | `"premortem"`, prompts every time, no *Always send here* |

The choke-point test already forbids `agentInvoke` and `askStream` outside
`gated-client.ts` and keeps `src/context/` from any gated call; `src/iac/`,
`src/security/` and the pre-review files add none.

Trust boundaries, all as existing surfaces do:

- Every Gateway string follows the *Shared rendering rules* above —
  `escapeInline` in prose, `inlineCode(oneLine(…))` in code spans, a `fenceFor`
  fence for the drift `lines`, `oneLine` in notifications and picks, the
  webview's `escapeHtml` in panel rows — and every link goes through
  `safeExternalUrl`. Review bodies are also stripped and capped.
- No command takes a URL, path or workdir as an argument. *Pre-review*
  ignores what VS Code passes and reads the watcher; *Show IaC Drift* and *Go
  to Secret Finding…* read their own state; the panel row carries only a
  host-resolved key. `protocol.ts` matches row keys with its generic pattern
  and learns only `ROW_COMMAND_IDS.showIacDrift`; `signals.ts` learns `"iac"`
  in `SignalId` and `SECTION_TITLES`.
- Files open only inside this window's folders after `realpath` containment.

### Older Gateways

An older Gateway is a state, not an error. Each method's `-32601` is latched as
unsupported for the connection — one small shared `createUnsupportedLatch()`
keyed by method name, cleared on reconnect beside the catalog, deploy-check and
flags caches — so a command says it at once rather than calling again, and a
gated command says it **before** its preview.

| Method | `-32601` | Other settled refusals |
|---|---|---|
| `deploy.preflight` `risk` | (the check itself is Phase 5's) | `risk` absent → *This Gateway does not report deploy risk* |
| `prreview.run` | *This Gateway has no pre-review* | `-32000` + `ERR_PREREVIEW_FORBIDDEN_CLIENT` → *does not serve pre-review to the editor*, latched |
| `iac.driftLatest` | panel silent; command: *no IaC drift* | `-32000` + `ERR_IAC_DRIFT_OWNER_ONLY` → *does not serve IaC drift to the editor*; + `ERR_IAC_DRIFT_UNAVAILABLE` → *has no IaC drift runner*; both latched, panel silent |
| `agents.premortem` | *no pre-mortem agent*, before the gate | — |
| `security.scan` | *no secret scan*, before the modal | — |

All codes are read with `jsonRpcErrorCode`. A `-32000` is the generic
application-error code, so it is latched only with one of the documented
`ERR_…` tokens above (the `watcher.ts` precedent); an unrecognised `-32000` is
never latched, and offers **Retry**. Beyond those tokens, message text only goes
to the log.

### Manifest

- Commands: `nimbus.preReview`, `nimbus.showIacDrift`, `nimbus.premortem`,
  `nimbus.scanSecrets`, `nimbus.goToSecretFinding` — all palette-visible (each
  finds its own target or prompts). No `*Focus` clauses.
- `view/item/context`: `nimbus.preReview` on `viewItem == nimbus.branch.pr`,
  inline and in the menu.
- No settings. No new `real-*.ts` adapter: the count of files importing
  `vscode` stays at twelve.

## Delivery

Two PRs, each releasable on its own.

1. **`feat(branch): deploy risk, pre-review, and IaC drift`** — the reads.
   Deploy risk in `deploy-check.ts`; pre-review and the PR row's action; the
   IaC cache, matcher, panel section and command; the controller's `applies`
   and `fileDir` on the snapshot; `isTerraformFile` shared; `oneLine` and the
   `gapsFooter` fix; the unsupported latch.
2. **`feat: pre-mortem and the index secret scan`** — first, the live check of
   the locator's two assumptions; then the `"premortem"` gate kind and the
   gate's always-prompt category, `effects` and `title` on the preview, the
   pre-mortem command, its error handler and renderer, the scan command, its
   locator (if the check passed) and tab, and *Go to Secret Finding…*.

Docs as each lands: `CLAUDE.md`'s surface list (and its pre-flight gate
paragraph for the new kind and category), `docs/architecture.md` (the decisions
and rejected alternatives above, beside *Services and the deploy check*),
`docs/ROADMAP.md` (Phase 6 items removed as they ship, its capability tables
updated, and the departures recorded where they leave something undone — a
pre-review before the PR is indexed, a scan scoped to a repository, a cancel at
12.7.4 — as Gateway asks), and `README.md`'s feature list.

## Left to the builder

- Row icons and wording beyond what is fixed above.
- The exact factor labels, and whether the factors render as a list or a table.
- Where the shared `isTerraformFile` lives.

## Testing

Unit tests for every pure module, including:

- **Deploy risk:** each factor with `known: false` reading *couldn't tell*;
  advisory versus escalated headings; the verdict line with an escalation
  beside a gap; `ok · advisory risk high`; `low` and `unknown` adding nothing
  to the line; `risk` absent; an evidence string holding `[x](command:…)`
  rendering as text.
- **Pre-review:** each watcher state's outcome (no PR offers *Sync Branch
  Now*; nothing is called); `reviewNotes` `null` versus empty; a review body
  with a remote image, a bidi override and 5,000 characters coming out escaped,
  stripped and cut; unsafe URLs unlinked; `-32602` / `-32000` / `-32601`
  handling, the latter two latched, and an unrecognised `-32000` not latched;
  `watcher.tick()` awaited before the state is read (a stale `idle` and a
  previous branch's PR are not used); a tree-item argument ignored; null
  `number`, `state` and `mergedAtMs` omitted.
- **Shared:** `gapsFooter` escaping `[x](command:…)` in both `detail` and
  `remediation`, for every brief; `oneLine` on newlines, C1 controls and bidi
  overrides; `inlineCode(oneLine(…))` on a value holding backticks and a
  newline.
- **IaC:** the matcher on Windows (`C:\Infra\Prod` against `c:/infra/prod/main.tf`'s
  directory; backslash and slash workdirs), exact before ancestor, longest
  ancestor, a sibling prefix (`/infra/prod2` not matching `/infra/prod`), a
  relative workdir ignored; the cache's TTL, coalescing and epoch; the row per
  status including `failed` with `observedDriftCount`, null `driftCount` and
  `plannedChanges`, absent `reason`, and an unknown `startedBy`; through the
  controller, a non-Terraform file producing **no** `iac` slot — no
  *Loading…*, no *Needs the Nimbus Gateway* — connected or not, and a
  Terraform file in a disconnected window showing nothing; `fileDir` taken
  from the snapshot, not the live editor, on a `refresh()` replay; the command
  lines' refusal of `"`, `` ` ``, `$`, `!`, `%`, `\n`, `\r`, a C1 control,
  a `\\` (UNC) and a trailing `\`; the three `-32000` cases (`ERR_IAC_DRIFT_OWNER_ONLY`,
  `ERR_IAC_DRIFT_UNAVAILABLE`, unknown and unlatched); `recollect()` after
  the command reads.
- **Pre-mortem:** the gate's always-prompt category offering no *Always send*,
  trusted or not, and ignoring a stored skip; `effects` rendered first and
  never elided; the seam sending exactly `{ epicRef }`; `GATED_BRIEF_CALLS`
  with `.agentsPremortem(`; no `repropose` in `src/`; input validation (empty,
  1,025 characters, a newline); every renderer arm (`epic: null`, empty
  services, each proposal state, `value: null`, `expectationOnly`, unknown
  kinds, null `oldestResolvedAtMs`); the timeout message; a latched `-32601`
  skipping the gate; `title` on the modal and the *writes on the Gateway*
  wording kept by the post-*Show full text* prompt, which offers no *Always
  send*; the live client resolved after *Send* and `GatewayNotConnected` when
  none is left; the error table — no Retry for `-32602`, `-32601`,
  `AgentBriefError`, Retry for `AgentTimeoutError` and the rest.
- **Secret scan:** scope params per button; `extended` never sent; the
  settled-`done` detector choosing the non-cancellable path when `done` is
  already settled and the cancellable one when it is not; `cancel()` `true`
  and `false`; the timeout message; the one-scan lock refusing a second
  invocation and released after success, error, timeout and cancel; the
  locator's grouping, paging, the 50-call bound and key matching; an
  `isSecretPath` file (`.env`) inside a folder **openable**;
  `rawMeta.file = "../../etc/passwd"` and an absolute `file` refused by
  `safeRepoPath`; containment refusing a symlink out of the folder, and
  re-checked at the click (a link swapped after the scan is refused); a
  one-based `excerptStartLine` opening at the right zero-based line; sorting
  and the 500 cap; neither `context_snippet` nor `match_redacted` text in the
  log, and no `context_snippet` in the tab or the Quick Pick (sentinel
  tests); a multi-line or backtick-holding `match_redacted` not breaking the
  Markdown; *Go to a Finding…* with no prior scan and on a non-openable item
  (a message, nothing opened); the tab opening on completion; skipped
  connectors in the footer of a clean result.
- **Manifest:** the five new commands palette-visible with no `*Focus`
  clause, and `nimbus.preReview` on `viewItem == nimbus.branch.pr`.

Then the F5 pass against a live Gateway (12.7.4+), checking what no unit test
can:

- *Your branch*'s PR row action and the palette command on a branch with an
  indexed GitHub PR, on one without (the *Sync Branch Now* offer), on a
  closed or merged PR, with no remote, on a detached HEAD, and straight after
  a branch switch.
- The deploy-check document with `[preflight.risk] fail_at` set and unset, and
  an escalated verdict.
- **IaC drift on Windows:** the stored spelling of a real workdir from `nimbus
  connector writes enable iac`, and that a `.tf` file in it — and in a module
  below it — shows the row; a `.tf` file elsewhere shows nothing; a
  TypeScript file shows no *Infrastructure drift* heading, not even briefly.
  *Show IaC Drift* updates an open panel's row. Paste each rendered command
  into PowerShell and `cmd.exe` (and a POSIX shell) and confirm it is the one
  command, correctly quoted.
- The pre-mortem's modal text, with and without trust; *Show full text*
  (effects first in the document, the follow-up prompt still saying it writes);
  a second run reporting *Already there*; deleting a watcher at the terminal
  and seeing *Not re-created*; an unsupported tracker ref (`epic: null`); an
  unresolvable Jira key (`AgentBriefError`, no Retry).
- The scan's modal, the frozen-Gateway experience (do *Your branch*, the
  status bar or the context panel misreport during the pause?), the 12.7.4
  path taking the non-cancellable branch, the tab opening by itself, and a
  real `.env` finding opened through *Go to a Finding…* at the right line.
- **The locator's assumptions** are checked before PR 2's code, not in this
  pass (see *Locating code findings*); this pass re-confirms them on the
  build.
