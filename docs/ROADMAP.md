# Nimbus Companion for VS Code — Roadmap

> **Status:** a direction, not a commitment. This file holds only what is **not
> built yet**. What shipped is in the [changelog](../CHANGELOG.md); how it is
> built, and why, is in [`architecture.md`](./architecture.md).
>
> **Checked against** the Nimbus gateway's `main` at `28ddc7cef` (2026-12-06) —
> its IPC handlers (`packages/gateway/src/ipc/*-rpc.ts`), the connection kinds it
> serves owner-only reads to (`ipc/_lib/owner-kinds.ts`,
> `ipc/server/client-kind.ts`) and its phase order (`docs/roadmap.md`
> § Build order; Phase 8.5, Contextual Surfaces, has shipped every row) — and
> against `@nimbus-dev/client` **0.24.1**, the latest release and this
> extension's pin, which types all of Phase 8.5's reads (0.24.1 also keeps
> `rawMeta` on `queryItems` items, which 0.24.0 dropped). Re-check those before
> trusting a cell below.

## Vision

**VS Code is a front door to your Nimbus gateway.** You should not have to leave
the editor for the terminal or the browser to get something Nimbus knows — why a
line exists, who owns it, what your branch's build says, whether the change is
safe to ship. The test for every capability the gateway has is one question:
**would you leave VS Code for it?** If yes, it belongs here. If you would only
ever do it once, or it is not engineering work at all, it does not.

That is not "everything the gateway can do". Each gateway capability gets one of
three verdicts in the [coverage map](#the-coverage-map):

- **In the editor** — reachable from VS Code, today or on a phase below.
- **Shown here, done at the terminal** — the editor shows it read-only, with the
  exact `nimbus …` command to copy. Today that covers an outside agent's proposed
  write, consent-gated incident remediation, installing an extension and creating
  a standing rule: the gateway's owner decision of 2026-11-26 is that the editor
  approves nothing, reconsidered in its Phase 19. (Approval prompts raised by the
  editor's *own* calls are different: those are answered in the editor today.)
  Running a briefing now, a tour's steps and a colleague's contribution record
  stay there too, by the owner rulings of 2026-12-15.
- **Not for the editor** — with the reason: administration, one-time setup, or a
  surface that suits another client better.

**The editor shows, asks and drafts.** It turns answers into diffs you apply and
drafts you post yourself; it never applies an edit or writes to a connector on
your behalf. Writing — opening the pull request, posting the reply, merging —
follows the gateway: it lands here when [Phase N19](#phase-n19--the-platform-layer)
does.

## How this roadmap is built

The editor reaches the gateway only through the typed `@nimbus-dev/client` (IPC,
never HTTP — see [`architecture.md`](./architecture.md#1-ipc-only--one-nimbus-dependency)).
So an item can be blocked twice: on the client, or on the gateway. The roadmap is
in three parts, by what each item waits on:

1. **[Part 1](#part-1--no-new-gateway-and-no-new-client)** needs nothing new:
   the gateway serves it and the pinned client already types it. Its phases are
   ordered by priority — how often you would otherwise leave VS Code for it.
2. **[Part 2](#part-2--needs-a-client-release)** needs a `@nimbus-dev/client`
   release and no gateway code: the gateway already serves the method, the client
   does not type it. Ordered by priority too.
3. **[Part 3](#part-3--needs-gateway-work)** needs gateway work. Its phases follow
   the gateway's build order and carry **its** phase numbers (`N12` waits on
   Nimbus Phase 12). The gateway is the core product; its order is the priority
   every satellite follows.

Occasional items that earn a place but should not hold up the rest sit in a
**Later** list at the end of their part, unranked.

Every item carries one tag:

| Tag | Meaning |
| --- | --- |
| **reachable** | The client already types every method it needs. Editor work only. |
| **needs a client release** | The gateway serves it over IPC; the client does not type it yet. See [Client asks](#client-asks). |
| **needs gateway work** | The gateway does not serve it. Names the Nimbus phase it waits on. See [Gateway asks](#gateway-asks). |
| **editor only** | No gateway or client involvement. |

Part 1 items carry their tag inline; every Part 2 item is *needs a client
release* and every Part 3 item *needs gateway work*.

## The coverage map

✅ = the editor reaches it today. The CLI column names the command you would
otherwise switch to.

### Understand the code you are reading

| Capability | CLI | Editor |
| --- | --- | --- |
| Why a line exists, who knew it, who else is touching it | `nimbus why` / `ghost` / `conflicts` | ✅ commands, blame hover, context panel offers |
| The rest of the `why` lens (incidents near a line's commit, what depends on it), in the hover | `nimbus why` | ✅ in the *Why is this here?* tab; in the hover, [Part 3](#an-ask-of-the-gateway) |
| Who owns this file, and its service | `nimbus owners`, `nimbus services` | ✅ context panel *Service* section, blame-hover line, *Who owns this?* |
| Decisions, a term's meaning, what changed lately | `nimbus decisions` / `glossary` / `changelog` | ✅ *Decisions here*, *What does this mean?*, *What changed lately?* |
| A feature flag's state and staleness | `nimbus flags` | ✅ hover on a flag key, *Show Feature Flags…* |
| Ask about a file, selection or index item | `nimbus ask` | ✅ Ask panel, `@nimbus`, Quick Ask |
| Search the index | `nimbus search` | ✅ Search, Find related |

### Your branch, pull requests and CI

| Capability | CLI | Editor |
| --- | --- | --- |
| The current branch's pull request and latest build | — | ✅ Your branch, and a row in the context panel, with a GitHub PR's draft state, and its deploy check |
| Why a build or test failed, and the change behind it | — | Not for the editor, for now — the forges' own extensions ([Non-goals](#non-goals)) |
| Reviews and comments you received | — | ✅ Your branch (walkthrough, Suggest a fix, Draft reply) |
| Pre-review brief before you open a PR | `nimbus pre-review` | ✅ *Your branch* pull-request row and the palette |
| Commit message, change review, tests, docstrings | — | ✅ SCM trio |
| Open the PR, reply, merge | — | [N19](#phase-n19--the-platform-layer) |

### Deploy and on-call

| Capability | CLI | Editor |
| --- | --- | --- |
| *Safe to deploy?* (the agent brief) | `nimbus preflight` | ✅ |
| The fast deploy check (open incidents, failing CI, conflicts) | `nimbus deploy preflight` | ✅ *Your branch* *Deploy check* group, context panel |
| Deploy-risk block | `nimbus deploy preflight` | ✅ the deploy-check line and document |
| DORA metrics | `nimbus metrics dora` | ✅ `@nimbus /deploys` |
| Who is on call; the shift handoff | `nimbus oncall` | ✅ the status-bar chip, *Show Who Is On Call*, *Show On-call Handoff* |
| The `oncall` agent's brief | `nimbus oncall` | ✅ *On-call brief* (palette, Agents view, a PagerDuty row of *Incidents*), behind the pre-flight gate |
| Incident records and timelines | `nimbus incident` | ✅ the *Incidents* view and its record, timeline and findings tabs, read-only; remediation is the `nimbus incident remediate …` command to copy, never run (listing proposals without storing them is a [Gateway ask](#gateway-asks)) |
| Incident debt; whether advisory mode is on | `nimbus incident debt`, `nimbus incident advisory status` | ✅ *Show Incident Debt…*; the *Incidents* view's advisory row and the tabs' sentence; switching advisory stays at the terminal |

### Trust and activity

| Capability | CLI | Editor |
| --- | --- | --- |
| Preview what leaves, before it leaves | — | ✅ the pre-flight gate |
| Egress ledger, verify, prove a window | `nimbus egress`, `nimbus prove` | ✅ ledger view, status-bar badge |
| Audit chain summary and verify | `nimbus audit` | ✅ Audit view, *Verify Audit Chain* |
| What Nimbus did in a session or that mentions a file | — | ✅ *Show Tool Calls…* (tool calls; what left the machine is the egress ledger) |
| A live egress feed; the history of approval requests | — | ✅ live Egress view and badge, *Show Approval History…* |
| Answer a consent prompt raised by the editor's own call | — | ✅ |
| Approve an outside agent's proposal | `nimbus approvals` | Shown here (the approvals queue, read-only), done at the terminal |

### Connectors, workflows and the index

| Capability | CLI | Editor |
| --- | --- | --- |
| Connector health, sync, pause, re-index, add MCP | `nimbus connector` | ✅ Connectors view |
| Run, dry-run, cancel a workflow | `nimbus workflow run` | ✅ Workflows view |
| Author a workflow | `nimbus workflow save` | ✅ *Open Workflow as JSON…*, *Save Workflow from This Editor*, *Delete Workflow…*; setting a schedule stays at the terminal |
| Workflow schedules, and a scheduled run waiting for you | `nimbus workflow list` | ✅ the Workflows view's *Schedules* group, *Show Workflow Schedules* |
| Index health | `nimbus status`, `nimbus diag` | ✅ the troubleshooter |
| Set up a built-in connector the first time | `nimbus connector auth` | Not for the editor — one-time setup |

### Your team and your day

| Capability | CLI | Editor |
| --- | --- | --- |
| Your standup, your contribution record, how your services are doing | `nimbus standup` / `negotiate` / `excellence` | ✅ *My standup*, *My contribution record*, *How are our services doing?*, behind the pre-flight gate |
| A colleague's contribution record | `nimbus negotiate --person` | Shown here, done at the terminal — the editor never sends a `personId` |
| The morning briefing, and earlier ones | `nimbus briefing` | ✅ *Show Morning Briefing*, *Show Earlier Briefings…* |
| A tour of what the index holds | `nimbus wow` | ✅ *Show a Tour…*, each command as text to copy; a tour of one repository is a [Gateway ask](#gateway-asks) |
| Who a person is | `nimbus people` | ✅ *Show Person*, for a reviewer, an owner or you; on the blame hover, a [Gateway ask](#gateway-asks) |

### Outside the editor's job

| Capability | Verdict |
| --- | --- |
| SCIM, policy, identity, team vault, federation, LAN pairing | Not for the editor — administration |
| Model management, voice, media, the desktop's computer use | Not for the editor — not coding work |
| Install an extension; create a standing rule; run a briefing now | Shown here, done at the terminal: *Search Nimbus Extensions…* gives `nimbus extension install …`, the Workflows view's standing approvals give the `nimbus approve …` lines, and the morning briefing tab gives `nimbus briefing now` |
| A page you are looking at in the browser | The browser extension's job ([`nimbus-web-clipper`](https://github.com/nimbus-agent/nimbus-web-clipper)) |

---

## Part 1 — No new gateway and no new client

### Phase 1 — Your branch and your code

The moments that send you out of VS Code most: checking the pull request, its
review and its build, and reading code you did not write.

- **The rest of Your branch** · *reachable* — the view, the build status-bar
  item and its notification, the review walkthrough and its two actions have
  shipped; what is left:
  - **GitLab and Bitbucket confirmed.** The remote parsing and the
    `metadata.repo` forms were only ever checked against GitHub. Done when: on
    an indexed GitLab and Bitbucket repository the view shows the right PR,
    build and comments.
  - **A Bitbucket fork link for the drafted PR description.** A Bitbucket
    fork gets *Copy* only, because the cross-repository `dest` form of its
    new-pull-request URL could not be confirmed (re-checked 2026-12-14: still
    no documented form). Done when: that form is
    confirmed against a real Bitbucket fork and `pr-url.ts` builds it.

### Phase 2 — Answers become edits

- **A staleness note on `from index` chips** · *reachable* — open question,
  until real use answers it: whether a `from index` chip should say how stale
  the indexed snippet is.

### Phase 3 — Find things faster

Nothing left here: Search's preview and filters, the Index view's paging and
the Sessions view's rename, pin, search, export and clear have all shipped.

### Phase 4 — Trust you can see

Nothing left here: the live egress ledger, approval history, tool calls by
session or file, the audit chain's summary and verify, and the index's health
in the troubleshooter have all shipped.

### Phase 5 — Know the code you're reading

Nothing left here: the service catalog and deploy check, ownership, the decisions,
glossary and changelog briefs, and feature flags in the editor have all shipped.

### Later (Part 1)

Nothing left here: schedules and an incident's debt and advisory status shipped
on 2026-12-21, on client 0.27.0. Opening a debt symbol's file from the tab is a
possible next step; it would need the secret scan's containment checks, since
its root is a path on the Gateway's machine.

## Part 3 — Needs gateway work

In the gateway's build order, after the two items that wait on an ask from here.
Each item also needs a client release once the gateway side ships.

### An ask of the gateway

- **The rest of the `why` lens, in the hover** — the blame hover gains the two
  lanes it lacks: incidents in the 48 hours before the line's commit (the
  gateway's `driver` lane — temporal, never causal, and the hover must say so)
  and the code that depends on the file (`downstream`, which needs `code_index`
  on the root). The *Why is this here?* tab already shows both, but only through
  `agents.why`, whose markdown synthesis may reach a model, so it sits behind the
  pre-flight gate and cannot run ambiently. The ask: those two lanes as counts
  on a model-free read — `agents.whyPeek` or a sibling. A stack frame (a terminal
  link or a selection) is the lens's second entry point once it exists. Pinning
  the gated brief inline instead was considered and dropped on 2026-12-11: it
  adds a surface without adding information.

- **An on-call change event** — the chip polls every 5 minutes and on focus because
  the client has no `subscribe*` for a rotation changing, so a handover can show
  up to 5 minutes late. The ask: an event when `oncall.now` would answer
  differently, which the chip would re-read on. The Incidents view has the same
  problem: a record is assembled by the Gateway's engine with no event, so the
  view re-reads every 5 minutes while visible.

- **An MCP connector's command line** — a registered MCP connector's command
  line, in its Connectors row. `commandLine` is only an input to
  `connectorAddMcp`; no status call returns it, and client 0.26.0 could not type
  what the gateway does not send. The ask: return it from a connector status call.

### Phase N7 — The Cost Pack

- **Cost beside the change** — when the gateway's *cost-to-change join* binds a
  cost series to a service, show a spike beside that service's deploys and pull
  requests in the panel. Read-only. Waits on Nimbus Phase 7's row.

### Phase N12 — Security Engineering

- **Dependency-update risk** — on the current branch's Dependabot or Renovate
  bump, `nimbus deps update`'s risk brief. Waits on Phase 12's command.
- **Ranked findings for this repository** — `nimbus security`'s findings beyond
  the plain scan, with owners. Waits on Phase 12's scanner connectors.

### Phase N19 — The Platform Layer

- **Writing from the editor** — open the pull request, post the review reply,
  merge, approve a proposal. The gateway already has the connector writes; what
  waits is its owner decision that the editor approves nothing, which Phase 19
  reconsiders with the team band's collaboration features.
- **Onboarding brief** — `nimbus onboard <service|team>` for a repository you
  are new to. Waits on Phase 19's new-hire onboarding agent.

---

## Client asks

Owned by [`nimbus-client/ROADMAP.md`](https://github.com/nimbus-agent/nimbus-client/blob/main/ROADMAP.md),
which owns the width of the client surface.

| Ask | For |
| --- | --- |
| A typed cascade group on `incident.list({ cascade: true })` (today each group is passed through untyped, so the editor shows it fenced) | *Show Open Cascade* |
| A typed `IncidentRecordV1` on `IncidentRecordDetail.record` (today it is untyped), so a record renders from its structure with checked links instead of the Gateway's Markdown in a code fence | *Incidents* record tab |
| A typed `briefing.ready` subscriber (the Gateway emits the event; the client's only typed event subscriber is `subscribeEgressAppended`), so a briefing tab or chip could learn of a new run without polling | *Show Morning Briefing* |
| `people.search`, typed, which covers part of an author→person lookup (see [Gateway asks](#gateway-asks)) | *Show Person*, the blame hover |
| A brief that streams its sections, or `agent.chunk` notifications for briefs as `workflowRunStream` has for runs, and a cancel for a brief in flight — today `agentsOncall`, `agentsStandup` and `agentsExcellence` answer whole and take no signal, so a stopped chat turn can only abandon the call | `/oncall`, `/standup`, `/excellence` in `@nimbus` |
| A typed `share.approvalRequest`, and an editor-safe way to answer it, with the redacted share it asks about | Creating a share from the editor |
| A conditional `workflow.save` (an expected `updated_at`), so a save cannot overwrite an edit made between the editor's read and its write | *Save Workflow from This Editor* (today: read again just before saving) |
| A `workflow.save` that can keep the existing schedule, for a connection allowed to save but not to schedule | *Save Workflow from This Editor* (today: a save removes the schedule, and the modal says so) |

`@nimbus-dev/client` 0.26.0 (2026-12-14) typed every other method the earlier table
listed, the per-call timeout on `agentInvoke` / `askStream` included.

## Gateway asks

| Ask | For |
| --- | --- |
| A share consent something can answer: on 12.7.4 neither the CLI nor the desktop app listens for `share.approvalRequest`, so `nimbus share create` waits out the 120 s owner prompt and is rejected; plus a connection-kind gate on `share.approvalRespond`, and `--out` resolved against the caller's directory rather than the Gateway's | Creating a share at all, then from the editor |
| The `why` brief's `driver` and `downstream` lanes (counts are enough) on a model-free read, as `agents.whyPeek` already is | [The rest of the `why` lens](#an-ask-of-the-gateway) |
| `commandLine` returned from a connector status call | [An MCP connector's command line](#an-ask-of-the-gateway) |
| Pre-review before the pull request is indexed (today the PR must be open and synced) | *Pre-review Your Branch's Pull Request* |
| A secret scan scoped to a repository or path (today: a source, or everything) | *Scan the Index for Secrets…* |
| A secret scan that acknowledges before it finishes, so it can be cancelled (12.7.4 runs it synchronously, and the Gateway serves nothing else meanwhile) | *Scan the Index for Secrets…* |
| Each code finding's absolute line in the scan result (the editor can only land on the indexed excerpt's start) | *Go to Secret Finding…* |
| A read that lists an incident's remediation proposals **without storing them** (`incident.proposals` stores each row as it lists it, so the editor does not call it) | *Incidents* record tab |
| An event when an on-call rotation or an incident record changes, so the chip and the Incidents view need not poll (5 minutes today) | The chip, *Incidents* |
| A reply that would pass the 1 MiB frame limit answered with an error for that call instead (seen 2026-12-15: one `egressList` of 5,000 rows took Audit, Sessions, Incidents and the catalog down together). Not a client fix: the wire spec (`framing.md` §6–§7, nimbus-sdk) says a frame **MUST NOT** pass 1 MiB and that a reader seeing one MUST treat the stream as dead, so a sender cannot resynchronise it; only the sender knows which call an oversized reply belongs to. The editor keeps its reads small meanwhile (500 egress rows) | Every view |
| The filesystem connector removing an item when its file is deleted (seen 2026-12-14: a removed file's item stayed in the index) | *Scan the Index for Secrets…* |
| `ERR_STANDUP_IDENTITY_UNRESOLVED` naming `[user] mePersonId`, which the parser ignores (the key is `me_person_id`), a wording fix; the same message says it tried the OS user name, a tier `handleStandup` never feeds, so feed it or stop saying so (`tour.plan` moves with it) | *My standup* |
| `agents.negotiate` reading `[user] me_person_id` as `handleStandup` does: it passes no override, so the key that resolves your standup and On-call brief does not resolve your contribution record, while its own `missing_user_identity` gap advises setting it (until then the tab says the key is not read, and the Gateway's advice is in the log) | *My contribution record* |
| An author→person lookup, so the people card can sit on the blame hover: `agents.whyPeek` returning the blame author's person id, or a model-free lookup by name or e-mail (the hover holds a name and an address, never an id) | *Show Person*, the blame hover |
| An index on `item(author_id)`, so `people.get`'s item count is not a full table scan (today each card costs one, which is why it is read only on a click and cached, misses included) | *Show Person* |
| `tour.plan` with a root or repository parameter, so the tour can be about the folder open here (today its first step takes the first configured root with indexed code) | *Show a Tour…* |
| `tour.plan` quoting every path that holds a backslash: an unquoted Windows path (`C:\repo\a.ts`) fails the editor's command allowlist, so on Windows that step's command is hidden | *Show a Tour…* |
| The `iac` connector's tools loaded when `nimbus connector auth iac --enable` runs, not only at Gateway start (seen 2026-12-15: every drift check failed with *prepare: the prepare tool is unavailable* until a restart) | *Show IaC Drift*, the *Infrastructure drift* row |
| An event when a proposal enters or leaves the approvals queue, so the editor need not read it every minute | The approvals status-bar item and notification |
| The filesystem connector pruning items under a removed directory, such as a deleted git worktree (seen 2026-12-15: 40 of 50 related items were copies under removed worktrees; the editor now drops them) | The context panel's *Related* |
| The Jira connector moving to `/rest/api/3/search/jql`: Atlassian removed `/rest/api/3/search`, so every sync fails with HTTP 410 and no Jira epic can be indexed (seen 2026-12-15 on 12.7.4; Gateway main still calls the old endpoint) | *Pre-mortem an Epic…* on a Jira epic |
| A way to bind an epic, or a tracker project, to a declared service: the pre-mortem takes services only from the epic's child issues' linked pull requests (or a `services` override the editor never sends), so a new epic with no linked PRs proposes no watchers | *Pre-mortem an Epic…* |
| A drift check that runs on a refresh-only plan whose drift is an object deleted outside Terraform (seen 2026-12-15 on 12.7.4 with Terraform 1.17 and a `local_file` edited by hand: *prepare: the prepare reply cannot be shown*, though the plan's JSON meets the plan preview's own rules) | *Show IaC Drift*, the *Infrastructure drift* row |
| `agent.invoke` (and `engine.askStream`) honouring `agent`, or refusing an id it does not know: 12.7.4 ignores it — no agent, `oncall` and `no-such-agent` each answered from the same prompt (seen 2026-12-21) | *Compare Agents…*, *Ask*'s `nimbus.askAgent`, the Agents view's chat scopes |
| Demo data that gives `incident.debt` something to list: at least two incident records tied, through pull requests whose changed files are indexed, to the same symbols in a small seeded git repository the demo reads as a root (today the demo has one incident and no git-aware root, so debt answers `none`; seen 2026-12-21 on 12.7.4, and no release since changes it) | *Show Incident Debt…*: a real-editor check of a tab with symbols, which no available Gateway can give |
| `nimbus start` keeping its state file when another launcher binds the pipe first (seen 2026-12-15: the Gateway that won the race served the editor, but the CLI said *not running* until `gateway.json` was rewritten by hand) | Troubleshooting a restart |

Every earlier ask — Nimbus
[Phase 8.5](https://github.com/nimbus-agent/Nimbus/pull/2290), Contextual
Surfaces — shipped by 2026-12-06 and is typed by `@nimbus-dev/client` 0.24.0, so
its items now sit in [Part 1](#part-1--no-new-gateway-and-no-new-client).

## How items move

- An item moves to an earlier part the moment what it waits on ships: a client
  release moves a Part 2 item to Part 1; a gateway release moves a Part 3 item to
  Part 2. It keeps its place in priority order.
- When an item ships, it leaves this file: record it in the
  [changelog](../CHANGELOG.md) and, where it changes how the extension is built,
  in [`architecture.md`](./architecture.md).
- What a shipped surface was designed to do and did not, and what its
  real-editor pass never checked, goes in
  [`development.md`](./development.md#real-editor-checks-still-open) — not here.

## Non-goals

- **No inline completions or ghost text.** The gateway rejected agent-authored
  code generation on 2026-08-29.
- **No applied edits.** Answers arrive as a diff you apply.
- **No acting before the gateway allows it.** No approve, remediate or connector
  write until [N19](#phase-n19--the-platform-layer).
- **No reaching past the typed client.** No raw HTTP, no hand-rolled JSON-RPC: a
  missing method is a [Client ask](#client-asks).
- **No second PR viewer.** VS Code's GitHub Pull Requests extension owns that;
  this extension shows what Nimbus knows about the pull request and links out.
- **No live CI step view, for now.** Which step of a run failed (checkout,
  restore, compile, tests) and its progress live are what the forges' own VS
  Code extensions (GitHub Actions, GitLab Workflow, Jenkins) already show; the
  gateway indexes one row per run, with no jobs, steps or logs. Decided
  2026-12-11; revisit once Nimbus is where developers spend their day, when it
  would need a model-free jobs/steps read from the gateway first.
- **No forked editor.** Rejected by the gateway on 2026-08-29.
- **No cloud, no telemetry.** Everything goes through the local gateway.
