# Nimbus — On-Call & Incident Agent for VS Code

A **private, local-first** agent for on-call and platform engineers. It answers
from *your own* indexed context — incidents, deploys, ownership, code — and keeps
a verifiable record of what it does off your machine. All running locally; your
data never leaves the box except through actions you can see and prove.

## Built for incident response & platform work

Structured, grounded answers via the built-in Chat participant — not generic prompts:

- **`/incident`** — what's going on right now: a catch-up brief across the services you own.
- **`/deploys <service>`** — DORA metrics (deploy frequency, lead time, change-fail rate, MTTR).
- **`/owns <file|service|topic>`** — who owns it, from your indexed history.
- **`/blast <file|PR>`** — blast radius: what a change touches downstream.

Each degrades honestly — an empty brief tells you *why* (missing connector, no data), never a confident guess.

## A verifiable record of what the agent does off your machine

Nimbus keeps a **signed, hash-chained egress ledger** of **every outbound action
the agent dispatches** — one row, appended before the action leaves. Inspect it,
verify the chain, and export a signed proof for any time window, all locally. A
claim no cloud assistant can make, because completeness *for the agent's actions*
can only be established at the point of departure, under your control.

**Scope, stated plainly:** this records the agent's *dispatched actions*, not raw
network traffic. It is not a firewall or host DLP and does not capture sockets or
HTTP made outside the agent (the OS, other processes, or an unsandboxed
third-party MCP server). It is a provable record of *what the agent did* — not a
claim about every byte that left the machine.

### Preview what leaves — before it does

The ledger answers "what left?". The **pre-flight gate** answers "should this
leave at all?", while you can still say no. Every agent-bound path routes through
one seam that renders what would be sent and can refuse to send it. On every
surface but one, that rendering is exact — every path Nimbus adds is cut down to
a file name, or to a path relative to your repository root where the Gateway
needs one to find the file. The exception is a workflow run: the extension sends
only the workflow's name and run mode, and the Gateway expands the saved steps
into model prompts the extension never sees, so what you preview is a manifest
of those steps, not the prompts themselves.

Where the extension assembles the context for you, you get the final say: **Quick
Ask**, the **dev-workflow trio**, the **built-in briefs** and the **diagnostic
actions** show a manifest of the payload (how many files, how many characters,
what was left out and why) with *Show full text* to read the exact bytes in a
tab, and *Always send … here* to stop asking per surface, per workspace. A
**workflow run** asks the same way, with its step manifest in place of the exact
bytes. `nimbus_ask` confirms inline when another chat extension calls it. The
Ask panel and `@nimbus` participant send text you typed yourself, so they record
without interrupting; anything you attach to an Ask turn is already on screen as
a sized chip in the composer before it goes.

It also warns when the payload contains an absolute path from your machine —
Nimbus never adds one, but your own code and comments sometimes do. In Restricted
Mode a stored *Always send* is ignored and you are asked again, since that is
precisely when you wanted to be. The gate needs no Gateway connection: it works
while disconnected. `Nimbus: Show Last Outbound Payload` replays the last send
verbatim — after a workflow run, its manifest — and
`Nimbus: Reset Egress Preview Prompts` clears the stored choices.

## Everything else it does

- **Ask** — chat with the Nimbus agent in a side panel; responses stream token-by-token, and a **Stop** button cancels a long generation cleanly while keeping the partial reply.
- **Attach context to Ask** — pull a workspace file, an editor selection, or a local-index item into a question, from a composer button, the editor's *Attach Selection to Ask*, or *Attach to Ask* on an Index sidebar row. The composer shows exactly what will be sent: a chip per attachment with its resolved size, or the reason it wasn't sent — a possibly-secret or binary file is refused outright, an oversized one is clamped and says how much of it made the cut. **`isSecretPath` matches file names, not contents** — an API key pasted into an ordinary source file is not detected, the same limitation *Review Changes* ships with. Attachments last for the whole session, so a follow-up question keeps them, and each sent question keeps its own permanent record of what it carried. Four quicker ways in, all producing the same attachments: type `@` and a few characters in the question for a dropdown of workspace files and index items; click the suggested chip for the file you were last editing; press *Attach to Ask* on a Search result; or drag files from the Explorer onto the composer (dropping onto a webview may need Shift held). A file or index item already attached is not added twice.
- **Ask Nimbus lens** — an *Ask Nimbus* link above each function attaches that function to Ask in one click; *Attach Enclosing Function to Ask* does the same from the keyboard or the editor context menu. Nothing is sent until you press Send. Toggle with `nimbus.codeLens.enabled`, or from the status-bar menu.
- **`@nimbus` Chat participant** — also works as a general assistant: free-form questions can pull in `#file` context (or your selection), answers stream token-by-token, and replies include clickable citations back to local-index sources — followed by the Gateway's own note when the search behind them was incomplete (keyword-only, say, or run while the index was still backfilling). Explain / Fix / Review / Docstring / Write tests live as **Quick Ask presets** rather than slash commands. `/oncall`, `/standup` and `/excellence` answer the on-call brief, your standup and your services' health in the chat turn.
- **Language Model tools** — other chat extensions and agents can call Nimbus as a tool: `nimbus_search` (ranked search over your private local index) and `nimbus_ask` (a one-shot answer from your local agent), referenceable in a prompt as `#nimbusSearch` / `#nimbusAsk`.
- **Quick Ask** — ask about a selection (or the whole file) and watch the answer stream into a read-only tab beside your editor, without opening the chat panel. *Cancel* on the *Nimbus is answering…* notification stops it and keeps what has arrived so far. You still see exactly what will be sent before anything leaves. **Fix** and **Docstring** open their answer as a diff against the file, which you apply yourself — unless it carries no code block, the file changed while Nimbus answered, or the document is not a file on disk (or too large to send whole), when it opens as text with a note saying why; any other answer with code in it offers **Show as diff**.
- **Search** — live ranked (semantic + keyword) search over your local Nimbus index; results update as you type, and selecting one opens its source (or notifies you when it has none). **Search Selection** seeds it from the editor. The highlighted hit previews in an editor tab (the eye button turns that off), type `service:github type:pr since:7d until:2026-12-01` to filter (or use the Filter button), and recent and saved searches appear on the empty box (the star saves the current one).
- **Find related** — from a selection or an Index sidebar item, pivot to the local knowledge around it (ranked search that excludes the item itself).
- **Open Referenced Item** — put the cursor on a link or a pull request reference in a comment or commit message (`#123`, `GH-123`, `owner/repo#123`, or `!123` on GitLab) and open the item your local index already holds, instead of leaving for the browser. An item not indexed yet can be fetched on the spot with *Fetch It Now* — the Gateway asks the service for that one item and records the request in the egress ledger — or opened in the browser. No model is involved.
- **Selection-aware** — right-click a selection to *Ask About Selection*, *Search Selection*, or *Find Related*.
- **Dev-workflow trio** — *Generate Commit Message* drafts a message from your staged diff, in your repository's own commit style, into the Source Control input box; *Review Changes* reviews all local changes (staged and unstaged) in a findings tab that also names what wasn't reviewed (too large, possibly secret, binary or non-textual changes, untracked); *Generate Tests* and *Generate Docstrings* work over an editor selection, opening an untitled test buffer or a docstring diff. Output is always a suggestion — nothing is written to disk or applied automatically.
- **Draft Pull Request Description** — from the Source Control title bar, the *Your branch* view or the palette: pick the branch to merge into, and Nimbus drafts a title and description from the branch's diff, its commit messages and your repository's pull-request template, into an untitled Markdown buffer. Edit it, then *Copy and open* the pull request (or the forge's new-PR page, forks included) — the copy is taken from the buffer as you left it. Behind the pre-flight gate, with an *Always send* of its own.
- **Diagnostic actions** — the lightbulb on an error or warning offers up to three Nimbus actions: *Explain this problem*, *Suggest a fix* (shown as a diff you apply yourself — nothing is ever written for you), and *Find prior occurrences*, which searches your local index for the same error and reaches no model at all. Where a line carries several diagnostics — a compiler error and a lint warning, say — one is chosen, so the lightbulb gains at most three entries rather than three per diagnostic. Toggle with `nimbus.diagnostics.showCodeActions`.
- **Blame on hover** — hover any line to see who last changed it, when, the commit subject, and the linked PR or ticket, with a *Why? →* link into the full "Why is this here?" brief. Reads local git and the local index only — no model is involved. Toggle with `nimbus.briefs.showHoverBlame`.
- **Built-in briefs** — *Why is this here?*, *Who knew this code?* and *Who else is touching this?* from the editor context menu, plus *Team huddle*, *Is this idle?* and *Safe to deploy?* from the palette and the Agents view.
- **Before you merge** — *Pre-review Your Branch* (the *Your branch* pull-request row, or the palette) asks your local index what your past reviews would flag: files that usually change together, the size against comparable PRs, and your own earlier review notes. With Gateway 12.14.0 or later it also works before the pull request exists, on your branch's committed changes against a base you pick. The deploy check now shows the Gateway's advisory deploy risk (and says when it raised the verdict). On a Terraform file in an approved workdir the context panel shows the last drift check, and *Show IaC Drift* opens every finding, with the `nimbus iac` commands to copy — accepting drift stays at the terminal. None of these reaches a model.
- **Approvals waiting** — when an outside agent (over MCP, through the agent kit) proposes a write, a status-bar item shows how many are waiting and a notification says so once; *Show Waiting Approvals* lists them and opens one read-only, with the `nimbus approvals <id>` command to copy or have typed into a terminal (never run). Approving and declining stay at the terminal. Settings: `nimbus.approvals.showStatusBarItem`, `nimbus.approvals.notify`. None of these reaches a model.
- **On call** — a status-bar chip shows who is on call from the PagerDuty or Jira Service Management schedules in your local index (*Nobody on call* on a warning background; click for the shift handoff), *Show Who Is On Call* opens the full list, *Show Who Is On Call for…* narrows it to one service (also from the line under each service in the context panel, and from an incident with a service in *Incidents*), and *Show On-call Handoff* / *Show On-call Handoff for…* open the shift handoff for your shift or a window you pick, with the incident records in it where your Gateway sends them. Setting: `nimbus.oncall.showStatusBarItem`. None of these reaches a model.
- **Cost of a service** — the context panel shows, under each of the repository's services, its cost over the last 14 days and how it moved against the 14 days before; click it, or run *Show Cost of a Service…*, for the explanation: what moved most, the spike day, and the deploys and flag changes near it. From the cost lines in your local index; it reaches no model.
- **Package history** — *Show Package History…*, from the palette or a `package.json`'s editor menu, lists each version of a package your indexed repositories have used, from merged dependency-bot pull requests and local `package.json` files, with how long each was in place and the incidents opened soon after it arrived. Needs Gateway 12.12.0 or later. Reads the local index only; it reaches no model.
- **Incidents** — a sidebar view of the incidents your Gateway has assembled records for, open ones first with the recently closed ones in a group, refreshed while the view is open: as soon as the Gateway assembles a record, and about every 5 minutes. *Show Incident Record*, *Timeline* and *Findings* open read-only tabs; *Show an Earlier Timeline…* opens a version from before the record was re-assembled, *Show Incident Findings, Cleared Too* adds the findings that have cleared, and *Show Open Cascade* lists the open incidents that opened within 30 minutes of each other, with the root candidate first and why each is ranked where it is. The Gateway's own Markdown is shown in a code block, not rendered, and the radar's findings are listed with the service you picked. On Gateway 12.13.0 or later the record lists its remediation proposals, read without storing them. Remediation is shown as the `nimbus incident remediate …` command to copy; the editor never runs it. Reads the local index only — no model is involved.
- **Raw SQL** — *Run SQL on the Local Index…* runs your own read-only `SELECT` on Nimbus's local database and shows up to 500 rows in a tab, addresses replaced.
- **Compare agents** — *Compare Agents…* asks two to four agents (from `nimbus.agents`, plus the default) the same question after one preview that names them all, shows the answers side by side in one tab, and diffs any two.
- **On-call brief** — *On-call brief* (palette, the Agents view, or a PagerDuty row of *Incidents*) briefs an active incident: who is on call for it, the last deploy and the change before it opened, chat about the service and earlier incidents. Choose the incidents assigned to you, one open PagerDuty incident, or a service. It reaches a model, so the preview shows exactly what is sent first; freshness leads, and a deploy is shown as timing, never as a cause.
- **Your standup, your contribution record, and your services** — *My standup*, *My contribution record* and *How are our services doing?* (palette and the Agents view) each ask for a window (service health for a scope and then a window), then open a tab: your pull requests, reviews, tickets, incidents and messages over the window; your own record of pull requests, reviews, tickets and incidents over a quarter, half or year; and how the services you pick, a team's or all of them, are doing. They reach a model, so the preview shows exactly what is sent first. The contribution record is only ever about you, never a colleague, and no e-mail-shaped name, display name or owner is shown.
- **Morning briefing** — *Show Morning Briefing* (palette) opens your Gateway's latest briefing in a read-only tab: when it ran, its headline and counts, whether it is today's, and the briefing itself as the Gateway composed it, shown as text in a code block rather than rendered. *Show Earlier Briefings…* picks an older one. Turn on `nimbus.briefing.notify` to be told when a new one is ready. Nothing polls, and the editor never runs a briefing: the tab shows `nimbus briefing now` to run at the terminal. No model is reached.
- **A tour of your index** — *Show a Tour…* (palette) opens a tab of a few steps through what Nimbus has indexed, each with why it was picked and its `nimbus …` command as text to copy, never run. A command a shell could read as anything other than what it says is not shown. Its code steps pick from the folder open here; without one, or on an older Gateway, from the first of the Gateway's configured roots with indexed code. The other steps read the whole index. No model is reached.
- **Show Person** — from a reviewer row in *Your branch* (right-click), or the palette for the people the editor has met in this window (reviewers, the owners from *Who owns this?*, and you) or anyone you search for by part of a name, handle or address, opens a read-only card: name, GitHub, GitLab and Slack handles, which other services know them, and how many items they authored in your index. It never shows an e-mail address. Each card is read only when you ask and kept for 10 minutes, since the Gateway counts the items with a full scan. No model is reached.
- **Pre-mortem an Epic** — *Pre-mortem an Epic…* (palette) asks the `premortem` agent about an epic and shows what it proposed. Unlike every other brief it **writes** on your Gateway — a paused watcher per proposal — so its preview says so first and it asks every time: there is no *Always send here*.
- **Scan the Index for Secrets** — *Scan the Index for Secrets…* and *Go to Secret Finding…* (palette) run your Gateway's secret scan over what it has **indexed as of the last sync** (not your working tree) and list the findings in a tab, showing only the redacted match, never the surrounding text. With Gateway 12.14.0 or later you can scan just the open folder, cancel a running scan, and open a finding at its line; an older Gateway may be unresponsive until the scan finishes, and opens it near the line. A file is opened only after the path is checked to be inside your workspace. No model is reached.
- **Workflows** — run or dry-run a saved workflow from the editor: per-step output streams as it goes, and a cancel lands at the next step boundary. The view also lists your **standing approvals** — the workflow steps you approved to run without a prompt, with how many actions are left, when each expires and every time one fired — read-only; changing one stays at the terminal. Open a workflow as JSON (or start a new one), edit it, and save it back with *Save Workflow from This Editor*; *Delete Workflow…* removes one. Each save or delete asks first, and says when it would remove a schedule or unbind standing approvals.
- **Context panel** — a sidebar view that follows whatever you're looking at: the errors and warnings in the current file, the branch and a count of files not yet committed (staged and unstaged together) in the repository that file belongs to, who last touched the line under your cursor, what else in your local index looks related, and the built-in briefs that fit right now, pre-filled with the file and line so you don't retype them. The last two ask your **local** Gateway automatically, on a short delay after you stop moving — no click needed — sending the repository-relative path, the cursor line, and the selected text when there is one. Neither call reaches a model (they are the same git-blame and local-index lookups as *Blame on hover* and *Find related*), which is why they don't raise a pre-flight preview; clicking a brief does, exactly as everywhere else. Collapse the view and it stops collecting entirely; a `nimbus.context.enabled` setting switches it off while it stays open — the view stays visible and says it's off rather than going blank.
- **Connectors** — a sidebar view of every registered source: its health, item count and last sync, with recent sync attempts and health-state changes underneath each row. Act on one without leaving the editor — sync now, pause or resume, change the interval or index depth, re-index, authenticate, or remove it. Credentials are typed into a masked prompt and handed straight to your **local** Gateway, which owns them; the extension never stores, caches or logs a credential. Adding an MCP source and removing a connector need your consent, and a request you decline (or leave unanswered) is reported as a decision, never as a failure. *Authenticate* can also set up a *built-in* connector for the first time.
- **Your branch** — a sidebar view of the branch you are on: its pull request, reviews, the CI result of its newest push (the worst of that commit's runs) and review comments, read from your local index, with bots' comments grouped last. *Next Review Comment* walks the comments in the editor, each with a hover card (reviewer text shown as plain text, never as links) and a *Mark handled* that stays on this machine and re-opens when someone replies. On a thread, *Suggest a fix* shows a diff against your file (never applied) and *Draft reply* writes a reply for you to post — both shown in the pre-flight preview first.
- **Consent prompts** — when the Gateway needs your approval (for example, before it removes a connector) a notification asks you to Approve or Reject, and every answer you click is reported to the Gateway as given by you (`answerSource: "human"`). A high-impact write asks for more: you must **type** the confirm text the Gateway names. An input box opens with the action's prompt and the exact text to type; nothing is pre-filled and there is no Approve button. What you type is sent unchanged and the Gateway alone decides whether it matches; pressing Escape rejects. The extension never answers such a request for you. Prompt and confirm text come from the Gateway and are shown as plain text only.
- **Nimbus sidebar** — activity-bar views for Context, Connectors, Your branch, Incidents, Sessions, the local Index, Agents, and Workflows. A session resumes in the chat panel, and can be renamed, pinned (pins sort first and survive *Clear All Sessions…*), searched inside, exported as a Markdown transcript, or cleared — the Gateway lets the editor rename or pin only sessions it created, and says so when it refuses. *Show What Nimbus Remembers* (the Sessions view's menu or the palette) lists the conversation summaries the Gateway keeps, with any e-mail address replaced, and *Show Repeated Questions…* the questions that keep being asked in watched chat channels; both read only, and forgetting stays at the terminal. *Search Nimbus Extensions…* finds extensions in your registries (and, if you choose, the public one) and opens an entry — publisher, versions, quality, what it asks for — with the `nimbus extension install` command to copy; the install stays at the terminal. *Show My Shares*, *Show Shares Received* and *Verify a Share File* read signed shares in the editor, and on Gateway 12.13.0 or later *Share a Session…* (the palette or a Sessions row) signs one, showing you the Gateway's consent, with the redacted body it will sign, as a modal. The Index view can be narrowed to one service, type or time window with its Filter button (the same choices as Search's), and a *Load more* row reaches older items a page at a time; a first row says when a filter is on.
- **Audit & Egress ledgers** — inspect what the agent did and everything it sent off-device; verify the egress hash-chain and export a signed proof for any time window, all locally. The Egress view and its **status-bar badge** (shown while connected, on by default) follow the ledger live as rows are appended — the badge displays the row count with a ledger-live ✓; click it to open the ledger, or toggle it with `nimbus.egress.showStatusBarBadge`. The Audit view opens with a summary of every recorded action, and three commands read the Gateway's own audit record into a read-only document: **Show Approval History…** (the consent decisions you made — metadata only), **Show Tool Calls…** (what the agent did in a session, all recent calls, or the calls whose recorded parameters mention the open file — a text match, and the document says so) and **Verify Audit Chain** (the whole chain, checked without moving the Gateway's own verify watermark).
- **Connection troubleshooter** — *Nimbus: Troubleshoot Connection* explains why you're disconnected and offers one-click fixes (start the Gateway, reconnect, open logs, or edit the socket path). When connected it also reports the index's health — how much is indexed, embedding coverage, when a source last synced, consent requests waiting — and it never waits on a wedged Gateway for more than a few seconds. An empty search points you to it.
- **Get Started walkthrough** — a first-run walkthrough (*Nimbus: Open Walkthrough*, also on the Welcome page) that guides you from connecting the Gateway through Ask, Search, and Quick Ask.
- **Agent kit hint** — Copilot and other agents in VS Code reach Nimbus through an entry in `.vscode/mcp.json`. When that entry is missing or out of date, Nimbus says so once and offers *Open in Terminal*, which types `nimbus agent install vscode --scope project` for you to read and run — the CLI shows every change before writing. The extension itself writes nothing. *Not for This Workspace* or *Never* silences it; *Nimbus: Check Agent Kit* reports the state any time.
- **Restricted Mode aware** — the extension still works in an untrusted workspace; only the workspace-level `nimbus.socketPath`, `nimbus.autoStartGateway`, `nimbus.branch.forgeHosts` and `nimbus.agents` settings are ignored, so a workspace can't redirect the IPC socket, spawn a process, or remap which forge a remote's host is read as, and setting up the agent kit is off (*Check Agent Kit* still reports).

## Install

- **VS Code Marketplace:** `ext install nimbus-agent.nimbus-vscode`
- **Open VSX** (Cursor, VSCodium): `ext install nimbus-agent.nimbus-vscode`
- **Manual:** download the `.vsix` from the [latest release](https://github.com/nimbus-agent/nimbus-vscode/releases) and run `code --install-extension nimbus-<ver>.vsix`.

## Verifying a release

Starting with the next release after v0.5.0, every release attaches a build
provenance attestation to the `.vsix` on the GitHub Release — this is an
attestation, not a signature on the file itself. To verify a `.vsix` from one
of those releases was built by this repository's publish workflow:

```bash
gh attestation verify nimbus-<version>.vsix --repo nimbus-agent/nimbus-vscode
```

This covers the `.vsix` attached to the **GitHub Release**. The Visual Studio
Marketplace performs its own repository signing, which VS Code verifies at
install time; that is a separate mechanism and this attestation is not
surfaced through it.

## Quickstart

Run **`Nimbus: Ask`** from the command palette, or right-click a selection in the editor and choose *Ask About Selection* / *Search Selection*. The extension connects to your local Nimbus Gateway automatically (enable `nimbus.autoStartGateway` to have it start the Gateway for you).

First time? Run **`Nimbus: Open Walkthrough`** (or open it from the **Get Started** / Welcome page) for a guided setup — connect the Gateway, then try Ask, Search, and Quick Ask.

## Requires

A running Nimbus Gateway. See <https://nimbus-agent.dev/user-guide/install/> for setup.

Desktop VS Code, or an editor built on it. VS Code in a browser (`code serve-web`, code-server, vscode.dev) is not supported: the extension stays disabled there.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `nimbus.socketPath` | _(auto)_ | Override the Gateway socket path. |
| `nimbus.autoStartGateway` | `false` | Spawn `nimbus start` if the socket is unreachable. |
| `nimbus.statusBarPollMs` | `30000` | Status-bar connector-health poll interval (ms). |
| `nimbus.transcriptHistoryLimit` | `50` | Turns rehydrated into the chat panel on reload. |
| `nimbus.search.limit` | `50` | Max results per search (1–500). |
| `nimbus.askAgent` | _(Gateway default)_ | Default agent name passed to Ask. |
| `nimbus.agents` | `[]` | Agents shown in the Agents sidebar view. |
| `nimbus.quickAsk.presets` | `[]` | Quick Ask preset actions (empty = Explain/Fix/Review/Docstring/Write tests). |
| `nimbus.scm.skipSecretFiles` | `true` | Exclude likely-secret files (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `*.p12`, `*.pfx`) from diffs sent by Generate Commit Message / Review Changes / Draft Pull Request Description. |
| `nimbus.scm.egressProofTrailer` | `false` | Append a signed `Nimbus-Egress-Proof` trailer (last-24h window digest + Ed25519 signature) to drafted commit messages. |
| `nimbus.egress.showStatusBarBadge` | `true` | Show the egress row-count badge (ledger-live ✓) in the status bar. |
| `nimbus.briefs.showHoverBlame` | `true` | Blame + PR/ticket on hover, with a link to the full Why brief. |
| `nimbus.flags.showHover` | `true` | Feature-flag state on hover for a flag key the local index knows. |
| `nimbus.briefs.defaultNamespace` | `""` | Prefills the namespace prompt for the Safe to deploy? brief. |
| `nimbus.connectors.showUnconfigured` | `false` | Show services in the Connectors view you have never configured. The Gateway reports every service it knows, not just yours. On, they sit below every configured connector, labelled `not configured`. The view updates as soon as you change this setting. |
| `nimbus.branch.showStatusBarItem` | `true` | Show the branch's latest CI run in the status bar; click to open Your Branch. |
| `nimbus.branch.notifyBuildFinished` | `true` | Notify when a CI run for the branch you are on finishes (never for one already finished when first seen). |
| `nimbus.branch.forgeHosts` | `{}` | Map extra git hosts (GitHub Enterprise, self-hosted GitLab) to `github` / `gitlab` / `bitbucket`. Ignored at workspace level in Restricted Mode. |
| `nimbus.approvals.showStatusBarItem` | `true` | Show how many outside agents' proposed writes wait for your approval; click to see them. |
| `nimbus.approvals.notify` | `true` | Notify once per new proposal (one summary on connect). |
| `nimbus.briefing.notify` | `false` | Notify when the Gateway finishes a morning briefing while this window is connected. |
| `nimbus.oncall.showStatusBarItem` | `true` | Show who is on call in the status bar, from indexed PagerDuty or Jira Service Management schedules; click to open the shift handoff. |
| `nimbus.context.enabled` | `true` | Keep the Context view collecting. Off keeps the view visible but stops it reading your editor and asking the Gateway. |
| `nimbus.codeLens.enabled` | `true` | Show an *Ask Nimbus* link above each function, which attaches it to Ask. |
| `nimbus.diagnostics.showCodeActions` | `true` | Offer Nimbus actions on the lightbulb for errors and warnings. |
| `nimbus.hitlAlwaysModal` | `false` | Render HITL consent as a blocking modal instead of a toast. |
| `nimbus.logLevel` | `info` | Output-channel verbosity. |

See [docs/settings.md](./docs/settings.md) for the full reference.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). This repository was extracted from the Nimbus monorepo; it consumes [`@nimbus-dev/client`](https://www.npmjs.com/package/@nimbus-dev/client) from npm and releases independently of the Gateway.

## See also

- [Documentation](./docs/) — architecture, development, settings, and release docs
- [Roadmap](./docs/ROADMAP.md) — what is not built yet, and what each item waits on
- [Nimbus User Guide](https://nimbus-agent.dev/user-guide/vscode-extension/)
- [Nimbus](https://github.com/nimbus-agent/Nimbus) — the Gateway this extension talks to
- [Ask a question](https://github.com/nimbus-agent/Nimbus/discussions) — the shared Nimbus Discussions board. If something is broken rather than unclear, run **Nimbus: Troubleshoot Connection** first, then [report it](https://github.com/nimbus-agent/nimbus-vscode/issues)

## On the roadmap (not yet shipped)

- **The rest of the `why` lens** — the hover itself ships today (see *Blame on hover*
  above). Still to come in the hover: the incident a line responded to, and what breaks if you
  change it. Both are built on the gateway and reachable through the client
  ([`agents.why`](https://github.com/nimbus-agent/Nimbus/blob/main/docs/roadmap.md)).

See the [Nimbus roadmap](https://github.com/nimbus-agent/Nimbus/blob/main/docs/roadmap.md) for the full plan.

## License

[MIT](./LICENSE)
