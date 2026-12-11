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
| Who owns this file, and its service | `nimbus owners`, `nimbus services` | [Phase 5](#phase-5--know-the-code-youre-reading) |
| Decisions, a term's meaning, what changed lately | `nimbus decisions` / `glossary` / `changelog` | [Phase 5](#phase-5--know-the-code-youre-reading) |
| A feature flag's state and staleness | `nimbus flags` | [Phase 5](#phase-5--know-the-code-youre-reading) |
| Ask about a file, selection or index item | `nimbus ask` | ✅ Ask panel, `@nimbus`, Quick Ask |
| Search the index | `nimbus search` | ✅ Search, Find related |

### Your branch, pull requests and CI

| Capability | CLI | Editor |
| --- | --- | --- |
| The current branch's pull request and latest build | — | ✅ Your branch, and a row in the context panel; the draft/ready state in [Phase 1](#phase-1--your-branch-and-your-code) |
| Why a build or test failed, and the change behind it | — | Not for the editor, for now — the forges' own extensions ([Non-goals](#non-goals)) |
| Reviews and comments you received | — | ✅ Your branch (walkthrough, Suggest a fix, Draft reply) |
| Pre-review brief before you open a PR | `nimbus pre-review` | [Phase 6](#phase-6--before-you-merge) |
| Commit message, change review, tests, docstrings | — | ✅ SCM trio |
| Open the PR, reply, merge | — | [N19](#phase-n19--the-platform-layer) |

### Deploy and on-call

| Capability | CLI | Editor |
| --- | --- | --- |
| *Safe to deploy?* (the agent brief) | `nimbus preflight` | ✅ |
| The fast deploy check (open incidents, failing CI, conflicts) | `nimbus deploy preflight` | [Phase 5](#phase-5--know-the-code-youre-reading) |
| Deploy-risk block | `nimbus deploy preflight` | [Phase 6](#phase-6--before-you-merge) |
| DORA metrics | `nimbus metrics dora` | ✅ `@nimbus /deploys` |
| Who is on call; the handoff brief | `nimbus oncall` | [Phase 7](#phase-7--on-call-from-the-editor) |
| Incident records and timelines | `nimbus incident` | [Phase 7](#phase-7--on-call-from-the-editor) read-only; remediation at the terminal |

### Trust and activity

| Capability | CLI | Editor |
| --- | --- | --- |
| Preview what leaves, before it leaves | — | ✅ the pre-flight gate |
| Egress ledger, verify, prove a window | `nimbus egress`, `nimbus prove` | ✅ ledger view, status-bar badge |
| Audit chain summary and verify | `nimbus audit` | [Phase 4](#phase-4--trust-you-can-see) |
| What Nimbus sent about this file or session | — | [Phase 4](#phase-4--trust-you-can-see) |
| A live egress feed; the history of approval requests | — | [Phase 4](#phase-4--trust-you-can-see) |
| Answer a consent prompt raised by the editor's own call | — | ✅ |
| Approve an outside agent's proposal | `nimbus approvals` | Shown here, done at the terminal ([Later](#later-part-2) shows it) |

### Connectors, workflows and the index

| Capability | CLI | Editor |
| --- | --- | --- |
| Connector health, sync, pause, re-index, add MCP | `nimbus connector` | ✅ Connectors view |
| Run, dry-run, cancel a workflow | `nimbus workflow run` | ✅ Workflows view |
| Author a workflow | `nimbus workflow save` | [Later](#later-part-1) |
| Index health | `nimbus status`, `nimbus diag` | [Phase 4](#phase-4--trust-you-can-see) |
| Set up a built-in connector the first time | `nimbus connector auth` | Not for the editor — one-time setup |

### Outside the editor's job

| Capability | Verdict |
| --- | --- |
| SCIM, policy, identity, team vault, federation, LAN pairing | Not for the editor — administration |
| Model management, voice, media, the desktop's computer use | Not for the editor — not coding work |
| Install an extension; create a standing rule; run a briefing now | Shown here, done at the terminal ([Phase 8](#phase-8--your-team-and-your-day), [Later](#later-part-2)) |
| A page you are looking at in the browser | The browser extension's job ([`nimbus-web-clipper`](https://github.com/nimbus-agent/nimbus-web-clipper)) |

---

## Part 1 — No new gateway and no new client

### Phase 1 — Your branch and your code

The moments that send you out of VS Code most: checking the pull request, its
review and its build, and reading code you did not write.

- **The rest of Your branch** · *reachable* — the view, the build status-bar
  item and its notification, the review walkthrough and its two actions have
  shipped; what is left:
  - **The PR's draft or ready state**, read from the indexed pull request.
  - **GitLab and Bitbucket confirmed.** The remote parsing and the
    `metadata.repo` forms were only ever checked against GitHub. Done when: on
    an indexed GitLab and Bitbucket repository the view shows the right PR,
    build and comments.
  - **A Bitbucket fork link for the drafted PR description.** A Bitbucket
    fork gets *Copy* only, because the cross-repository `dest` form of its
    new-pull-request URL could not be confirmed. Done when: that form is
    confirmed against a real Bitbucket fork and `pr-url.ts` builds it.
  - **Handled marks that never miss a reply.** A reply indexed after the mark
    but timestamped before the thread's newest entry at marking stays hidden,
    as does one that lands between the card rendering and the click. Closing
    both needs the set of entry ids seen at marking.
  - **An unsaved edit in the review actions' drift note.** The walkthrough
    card says the line may have moved when the buffer has unsaved edits; the
    payload *Suggest a fix* and *Draft reply* send says so only for git changes
    or a clamped line.

### Phase 2 — Answers become edits

- **Quick Ask replies as a diff** · *reachable* — the reply offered as a diff
  against the real file, which you apply (the pattern *Suggest a fix* and
  *Generate Docstrings* already use). The extension never applies a
  `WorkspaceEdit`.
- **"Ask Nimbus" CodeLens** · *reachable* — above each function, opening Ask with
  that function attached.
- **Faster attaching** · *reachable* — typed `@`-mentions in the composer,
  dropping a file from the Explorer, one-click attach of the active file, and
  *Attach to Ask* on a Search result. Open question, until real use answers it:
  whether a `from index` chip should say how stale the indexed snippet is.

### Phase 3 — Find things faster

- **Search preview and filters** · *reachable* — peek a hit without leaving the
  picker; filter by service, type and time (`searchRanked` takes all three: the
  time window is `sinceMs` / `untilMs`, on the item's modification time).
- **Index browsing filters and paging** · *reachable* — by service, type and time
  (`queryItems`), and a *Load more* row instead of a fixed page, on `queryItems`'
  `cursor`. An older gateway returns no cursor, and the view then says it shows
  only the first page.
- **Sessions** · *reachable* — name and pin a session (`sessionSetTitle`,
  `sessionSetPinned`; the gateway lets the editor do this only on sessions its own
  connection created, so a session from the CLI or the desktop stays read-only
  here, and the view should say so rather than fail), search inside a session
  (`sessionRecall`, one session at a time), export a transcript, and clear one
  (`sessionClear`). A pinned session survives clear-all and the gateway's TTL.
- **Saved searches and history** · *editor only*.

### Phase 4 — Trust you can see

- **A live egress ledger** · *reachable* — the status-bar badge and the Egress
  view follow `subscribeEgressAppended` (the new head and row count) instead of
  waiting for a refresh, and read the new rows with `egressList { since }`.
- **Approval history** · *reachable* — the decisions you made on consent
  prompts, newest first and paged (`auditConsentHistory`): what was asked, the
  decision, and where it was answered. Metadata only; the gateway returns no
  action payload.
- **What Nimbus sent about this file or session** · *reachable* —
  `auditToolCalls` filters by session, tool, status and time, with a cursor.
- **Audit chain from the editor** · *reachable* — the summary and a verify
  (`auditGetSummary`, `auditVerify`), next to the egress ledger's.
- **Index health in the troubleshooter** · *reachable* — when search comes back
  empty, say why: `indexMetrics`, `diagSnapshot`, `diagGetVersion`.

### Later (Part 1)

- **Raw SQL query panel** — revisits the no-raw-SQL rule deliberately, with
  `no-raw-sql-guard.test.ts` changed on purpose, not worked around.
- **Compare agents** — ask several agents the same question and diff the answers
  (`agentInvoke` fan-out).
- **Workflow authoring** — `workflowSave` / `workflowDelete` exist, but
  `steps_json` is opaque to the gateway at save time, so a malformed workflow
  saves cleanly and fails only when it runs. Needs its own validation design
  first.
- **Agent-kit hint** — when `.vscode/mcp.json` lacks the Nimbus entry or it has
  drifted, point to `nimbus agent install vscode --scope project`. A local file
  read; nothing written.
- **Reference pivot** — a PR, issue or build reference in a commit trailer or a
  comment opens the indexed item, found exactly by `itemsResolveUrl` /
  `itemsResolveRef`.
- **Streaming, cancellable Quick Ask** — Quick Ask waits for the whole reply.
  `agentInvoke` already takes a `stream` option and the client has
  `cancelStream`; confirm they cover a Quick Ask before calling it a gateway ask.

## Part 2 — Needs a client release

The gateway serves every method below over IPC to this extension's `editor`
connection; only the typed client lacks them. Each phase is one client release's worth of
[Client asks](#client-asks).

### Phase 5 — Know the code you're reading

- **File → service → owner** — `services.list` / `services.show` (the service
  catalog Phase 8 shipped) and the `ownership` agent: "who owns this file?" in
  the panel and the hover.
- **The fast deploy check** — `deployPreflight` (open P1 incidents, failing CI,
  merge conflicts) for the current branch, in *Your branch* and the panel. The
  client already types the call; what it waits on is the service it takes,
  which the file → service map above supplies. No service picker or setting in
  the meantime: *Safe to deploy?* covers the question until then.
- **Decisions, glossary, changelog** — the `decisions`, `glossary` and
  `changelog` agents beside the `why` lens: the decision behind this code, what a
  selected term means, what changed here lately.
- **Feature flags in code** — `flags.show` on a flag key under the cursor: its
  state per environment and whether it has gone stale; `flags.list` for the
  service.

### Phase 6 — Before you merge

- **Pre-review brief** — `prreview.run` on the current branch before you open
  its pull request: what your past reviews would flag. The gateway serves it to an
  `editor` connection; the client does not type it.
- **Pre-mortem** — the `premortem` agent on the current branch's change.
- **Deploy-risk block** — the advisory `risk` field of `deploy.preflight` (level,
  one-line why, four factors) in the fast deploy check; it never changes the
  verdict.
- **Security scan for this repository** — `security.scan` (a long-running job
  with progress and cancel), its findings in the Problems panel.
- **IaC drift** — the latest Terraform drift finding (`iac.driftLatest`) while
  you edit that directory's `.tf` files. Accepting drift stays at the terminal.

### Phase 7 — On call from the editor

- **On-call chip and handoff** — `oncall.now` in the status bar, `oncall.handoff`
  in a tab, and the `oncall` agent's brief.
- **Incidents, read-only** — the list and an incident's timeline and findings;
  a remediation proposal shows the `nimbus incident remediate …` command to copy.
  The gateway already serves the owner-only parts of a record to an `editor`
  connection, which this extension declares.

### Phase 8 — Your team and your day

- **Standup, contribution and excellence briefs** — the `standup`, `negotiate`
  and `excellence` agents.
- **People on hover** — `people.get` on an author: their indexed activity.
- **Morning briefing tab** — `briefing.latest` / `list` / `get` / `status`.
  Running a briefing now stays at the terminal.
- **Tour of a repository** — `tour.plan` for a repository you are new to.

### Later (Part 2)

- **The approvals queue, read-only** — `approvals.list` / `approvals.get`: an
  outside agent's proposed writes, each with the `nimbus approvals …` command to
  copy. The gateway serves the queue to an `editor` connection and refuses it
  approve and decline, so approving stays at the terminal.
- **Marketplace, browse-only** — `registry.list` / `search` / `info`; install is
  a copied `nimbus extension install` command.
- **Schedules and standing rules, read-only** — `standing.list` / `show` /
  `fires` / `suggestions` in the Workflows view; creating or resuming a rule
  stays at the terminal.
- **Memory and tribal knowledge** — `memory.list`, `tribal.list`.
- **An MCP connector's command line** — needs a client release that *returns*
  `commandLine` from a status call (today it is only an input to
  `connectorAddMcp`).
- **Cost of a service** — `cost.why` beside the service in the panel; the
  cost-to-change join itself is [N7](#phase-n7--the-cost-pack).
- **Share a session or an answer** — `share.create` and its reads; sending it is
  an outbound action, so it goes through the pre-flight gate.

## Part 3 — Needs gateway work

In the gateway's build order, after the one item that waits on an ask from here.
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
which owns the width of the client surface. Each line is a method the gateway
already serves over IPC.

| Methods | For |
| --- | --- |
| `services.list`, `services.show`; `agents.ownership` | [Phase 5](#phase-5--know-the-code-youre-reading) |
| `agents.decisions`, `agents.glossary`, `agents.changelog`; `flags.list`, `flags.show` | [Phase 5](#phase-5--know-the-code-youre-reading) |
| `prreview.run`; `agents.premortem`; the `risk` field of `deploy.preflight`; `security.scan`; `iac.driftLatest` | [Phase 6](#phase-6--before-you-merge) |
| `oncall.now`, `oncall.handoff`, `agents.oncall`; `incident.list`, `incident.get`, `incident.timeline`, `incident.findings`, `incident.proposals` | [Phase 7](#phase-7--on-call-from-the-editor) |
| `agents.standup`, `agents.negotiate`, `agents.excellence`; `people.get`; `briefing.*` reads; `tour.plan` | [Phase 8](#phase-8--your-team-and-your-day) |
| A per-call timeout on `agentInvoke` / `askStream` (today `requestTimeoutMs` is per connection, so the editor's 120 s for slow model replies also bounds every read) | Model calls only |
| `approvals.list`, `approvals.get`; `registry.*` reads, `standing.*` reads, `memory.list`, `tribal.list`, `cost.why`, `share.*`; `commandLine` returned from a connector status | [Later](#later-part-2) |

## Gateway asks

| Ask | For |
| --- | --- |
| The `why` brief's `driver` and `downstream` lanes (counts are enough) on a model-free read, as `agents.whyPeek` already is | [The rest of the `why` lens](#an-ask-of-the-gateway) |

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
