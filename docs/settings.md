# Settings

Every setting the extension contributes lives under the `nimbus.*` namespace and
is defined in [`package.json`](../package.json) (`contributes.configuration`).
Typed accessors are in [`src/settings.ts`](../src/settings.ts). Edit them via
**Settings → Extensions → Nimbus**, or directly in `settings.json`.

## Reference

### `nimbus.socketPath`

- **Type:** string · **Default:** `""` (auto-detect)
- Override the Gateway IPC socket path. Leave empty to auto-detect: the running
  Gateway's `gateway.json` first, then the environment variable
  `NIMBUS_GATEWAY_SOCKET` as VS Code was started with it, then the platform
  default. Set this only if you run the Gateway with a non-standard socket
  location. A change takes effect at once: the window leaves the Gateway it is
  connected to and connects at the new path.
- **Restricted Mode:** ignored at the workspace level in an untrusted workspace
  (`capabilities.untrustedWorkspaces.restrictedConfigurations` in
  `package.json`), so a workspace cannot redirect the IPC socket. Your user-level
  value still applies.

### `nimbus.autoStartGateway`

- **Type:** boolean · **Default:** `false`
- When `true`, the extension spawns `nimbus start` if the Gateway socket is
  unreachable. Leave `false` if you manage the Gateway lifecycle yourself (e.g. a
  service or a separate terminal); enable it for a one-step "just works" setup.
  A start that fails is said once, and the status bar shows *Gateway did not
  start* (click to try again) until a connection succeeds. It is tried again
  after 30 seconds.
- **Restricted Mode:** ignored at the workspace level in an untrusted workspace,
  so opening an untrusted folder cannot spawn a process. Your user-level value
  still applies.

### `nimbus.statusBarPollMs`

- **Type:** number · **Default:** `30000` · **Minimum:** `5000`
- Polling interval, in milliseconds, for connector-health updates in the status
  bar. Lower it for snappier health feedback at the cost of more IPC chatter;
  raise it to reduce background polling.

### `nimbus.transcriptHistoryLimit`

- **Type:** number · **Default:** `50` · **Range:** `1`–`500`
- How many turns to rehydrate from `engine.getSessionTranscript` when the Webview
  reloads. Raise it to see more history after a panel reload; lower it if
  rehydration feels heavy on long sessions.

### `nimbus.search.limit`

- **Type:** number · **Default:** `50` · **Range:** `1`–`500`
- Maximum results requested from the local index per search (`searchRanked`).
  Raise it to see more matches at once; lower it for a tighter list. The Gateway
  clamps out-of-range values to 1–500, and the extension defensively clamps a
  hand-edited value too.

### `nimbus.askAgent`

- **Type:** string · **Default:** `""` (Gateway default)
- Optional default agent name passed to `askStream`. Blank uses the Gateway's
  default agent. Set it to pin Ask to a specific agent.

### `nimbus.agents`

- **Type:** array · **Default:** `[]`
- Agents listed in the **Agents** sidebar view. Each item is an object with a
  required `id` and optional `label`/`description`; clicking one opens a chat
  scoped to that agent. Leave empty to show no custom agents. **Compare
  Agents…** offers the same list (plus the Gateway's default agent); an `id`
  must match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$` there, and a repeated or
  malformed one is skipped. In Restricted Mode a workspace-level value is
  ignored, so a repository cannot choose which agents a question goes to.

### `nimbus.quickAsk.presets`

- **Type:** array · **Default:** `[]`
- Preset actions offered in a picker before the **Quick Ask** input box. Each
  item is an object with a required `label` and `prompt` and an optional
  `description` (shown as picker detail). An optional `"edit": true` makes it
  an **edit preset**: the question asks for the whole selected lines (or the
  whole file) back as one code block, and the reply opens as a diff against
  the file — never an applied edit. Only the boolean `true` counts; **Fix** and
  **Docstring** are edit presets by default. Picking one pre-fills the input box
  with its `prompt`, editable before you send; a **Custom question…** row keeps
  the free-form flow. Empty shows the built-in defaults (**Explain**, **Fix**,
  **Review**, **Docstring**, **Write tests**); a non-empty list **replaces** them.
- Separately, on an infrastructure file (Terraform, a Dockerfile, a Compose file,
  Kubernetes or Helm YAML, a GitHub workflow or `.gitlab-ci.yml`) the extension
  prepends three **ops presets** — **Blast radius**, **Ownership**, **Recent changes** — regardless of
  this setting. They are not part of the replaceable list and cannot be
  configured away here.
- Replace semantics — to add one preset while keeping the defaults, start from
  this block:

  ```jsonc
  "nimbus.quickAsk.presets": [
    { "label": "Explain", "prompt": "Explain what this code does, step by step." },
    { "label": "Fix", "prompt": "Identify and fix any bugs or issues in this code. Show the corrected code and explain the changes.", "edit": true },
    { "label": "Review", "prompt": "Review this code for correctness, clarity, and potential improvements." },
    { "label": "Docstring", "prompt": "Add a docstring / doc comment to this code, keeping the code itself unchanged.", "edit": true },
    { "label": "Write tests", "prompt": "Write focused unit tests for this code, following the project's existing test framework and conventions." }
  ]
  ```

### `nimbus.scm.skipSecretFiles`

- **Type:** boolean · **Default:** `true`
- Exclude likely-secret files — `.env*`, `*.pem`, `*.key`, `id_rsa*`, `*.p12`,
  `*.pfx` — from the diffs that **Generate Commit Message**, **Review
  Changes** and **Draft Pull Request Description** send to the agent. A
  renamed file is skipped when either its old or its new name looks secret. Skipped files are reported, never dropped
  silently. Turn this off only if you genuinely need those files reviewed.

### `nimbus.scm.egressProofTrailer`

- **Type:** boolean · **Default:** `false`
- When on, **Generate Commit Message** appends a `Nimbus-Egress-Proof` trailer:
  the digest of the last-24h egress window plus an Ed25519 signature and public
  key from the gateway's signing keypair, so a reviewer can verify what left
  this machine while the change was authored. Best-effort by design — a missing
  signing key, an older gateway, or a prove failure skips the trailer (with a
  log line) rather than blocking the message.

### `nimbus.egress.showStatusBarBadge`

- **Type:** boolean · **Default:** `true`
- Shows a second status-bar item while connected: the egress ledger row count plus a `$(check)` that means *the ledger head was read successfully* — not a cryptographic verification. Click it to open the Egress view; run **Verify Egress Ledger** for the offline chain check. Set to `false` to hide the badge. Poll cadence follows [`nimbus.statusBarPollMs`](#nimbusstatusbarpollms).

### `nimbus.briefs.showHoverBlame`

- **Type:** boolean · **Default:** `true`
- Hovering a line shows who last changed it, when, the commit subject, and any linked PR or ticket — with a **Why? →** link that opens the full `Why is this here?` brief for that exact line. Backed by `agents.whyPeek`, which is a synchronous git-and-index lookup: it carries no model call, so it is not routed through the pre-flight egress gate. It does fire one IPC request per mouse-rest (after a 150 ms settle, one in flight per file); set to `false` to turn it off. Requires the repo root to be indexed — run `nimbus init` — or the hover finds nothing and stays hidden.

### `nimbus.flags.showHover`

- **Type:** boolean · **Default:** `true`
- Hovering a word that matches a feature-flag key the local index knows shows the flag's verdict (with the stale rules), its environments, when it last changed, and a link to the provider. Only keys the index returned are matched, for the services your repository declares in `nimbus.toml`; the flag list is read once per service per five minutes (`flags.list`) and `flags.show` runs only for a word that matched. Everything shown is provider data, so it is escaped and the hover carries no command links. Reads the local index only, so it is not routed through the pre-flight egress gate. Set to `false` to turn it off; the hover then does no work at all.

### `nimbus.briefs.defaultNamespace`

- **Type:** string · **Default:** `""`
- Prefills the namespace prompt for **Safe to deploy?** (`agents.preflight`), which requires a namespace the extension has no way to derive. It is only a prefill: the prompt still appears and you still confirm it. Nimbus deliberately does not infer the namespace from the branch name or `package.json` — a wrong namespace does not error, it returns a confident `preflight` answer computed for something you never asked about. A namespace you have already typed in this workspace folder takes precedence over this setting.

### `nimbus.connectors.showUnconfigured`

- **Type:** boolean · **Default:** `false`
- Shows services in the **Connectors** view that have
  never been configured. `connector.listStatus` returns every service the Gateway
  knows about, not just the ones you set up — a real Gateway 7.1.0 returned 97, of
  which 74 had never been touched. Those rows carry `healthState:
  "not_configured"` and otherwise look ordinary (`status: "ok"`, a `lastSyncAt`
  that is only the scheduler ticking, zero items), so before this setting existed
  they drew a green tick indistinguishable from a connector that was genuinely
  working. *Authenticate* offers them from its own
  picker either way, so they are hidden by default.
- Turn it on and they are listed **below** every configured connector, labelled
  `not configured` with a hollow icon, so a connector that needs attention is
  never pushed under rows nobody has set up. Nothing is reclassified: a
  connector that has genuinely synced keeps its real status either way, and one
  that is merely empty (`obsidian` with zero items, say) is configured and stays
  visible regardless of this setting.
- The **Connectors** view updates as soon as you change this setting. Select the
  row showing how many connectors are available to open the setting directly.

### `nimbus.branch.showStatusBarItem`

- **Type:** boolean · **Default:** `true`
- Shows the latest CI run for the branch you are on as
  a status-bar item — `$(sync~spin) CI` while it runs, then `$(check)`, `$(error)`
  or `$(circle-slash)` (cancelled). Its tooltip names the run, its conclusion and
  how long ago the run last changed (*updated …*); clicking it opens the **Your Branch** view. It is
  hidden when the branch has no run in the local index, when the remote is not a
  forge Nimbus indexes, and while disconnected. Like the rest of *Your branch* it
  reads only the local index, so it is as fresh as the CI connector's last sync —
  **Sync Branch Now** asks for a fresh one.

### `nimbus.branch.notifyBuildFinished`

- **Type:** boolean · **Default:** `true`
- Notifies when a CI run for the branch you are on
  reaches a final conclusion — passed, failed or cancelled — with *Open run* and,
  on a failure, *Show Your branch*. It fires only for a change the extension saw
  happen: a run that had already finished when the branch was first seen (at
  startup, after a branch switch, after a reconnect) never notifies, and an
  `unknown` conclusion never does. The message says how long ago the run was
  last updated, which can be well before it reached the editor, since a run is
  only seen once its connector has indexed it. Turning
  this off leaves the status-bar item and the view unchanged.

### `nimbus.branch.forgeHosts`

- **Type:** object · **Default:** `{}`
- Maps extra git hosts to the forge they run, for GitHub
  Enterprise or self-hosted GitLab — for example
  `{ "git.example.com": "gitlab" }`. Values are `github`, `gitlab` or
  `bitbucket`; anything else is ignored. `github.com`, `gitlab.com` and
  `bitbucket.org` are recognised without it. A remote on a host neither list
  knows puts **Your Branch** in a *this remote's host isn't a forge Nimbus
  indexes* state with a link here, rather than an error. In an untrusted
  (Restricted Mode) workspace the workspace-level value is ignored, as for
  [`nimbus.socketPath`](#nimbussocketpath).

### `nimbus.approvals.showStatusBarItem`

- **Type:** boolean · **Default:** `true`
- Shows `$(inbox) N waiting` in the status bar while
  outside agents (over MCP, through the agent kit) have proposed writes waiting
  for your approval, and nothing otherwise. Its tooltip lists them, oldest first,
  with when each expires; clicking it lists them (*Show Waiting Approvals*). The
  queue is read on connect, when the window regains focus, when the Gateway says
  the queue changed and just after a proposal is due to lapse, with a poll behind
  them: every minute, or every ten once the Gateway has sent a change. Each
  read reaches no model; the Gateway marks overdue proposals expired as it reads,
  which adds one audit row per proposal, once. Approving stays at the terminal:
  `nimbus approvals <id>`.

### `nimbus.approvals.notify`

- **Type:** boolean · **Default:** `true`
- Shows a notification the first time a new proposal
  is seen, with *Show*. Several new in one read share one notification, and on
  connect one notification summarises what is already waiting. Also toggled by
  *Toggle Approval Notifications* and from the status-bar quick menu. The queue is
  still read in the background with this off while the status-bar item is on; with
  both off it is read only when you run *Show Waiting Approvals*.

### `nimbus.briefing.notify`

- **Type:** boolean · **Default:** `false`
- Shows *Your morning briefing is ready.* when the
  Gateway finishes a briefing, by schedule or by hand, while this window is
  connected; *Show* opens it as *Show Morning Briefing* does. Off by default
  because the Gateway can already raise its own desktop notification for the same
  briefing, and every open window shows its own. The notice carries nothing from
  the briefing. A briefing that finished while the window was closed or
  disconnected is not announced later. The editor never runs a briefing.

### `nimbus.oncall.showStatusBarItem`

- **Type:** boolean · **Default:** `true`
- Shows who is on call in the status bar, read from
  the PagerDuty or Jira Service Management schedules in the local index —
  `$(bell) On call` when you are, otherwise the person on call (or *N on call*),
  and `$(bell-slash) Nobody on call` on a warning background when nobody is on
  call on any indexed schedule (the Gateway's `none_on_call`). Its tooltip lists the shifts, the next one and how fresh each
  source is; clicking it opens the shift handoff. It is read once on connect,
  then every 5 minutes, when the window regains focus (if the last read is over
  a minute old) and when a connector's configuration changes. It is hidden when
  no schedule is indexed, while disconnected, and when the Gateway has no
  on-call view. Only *Nobody on call* takes the warning background; a
  `$(warning)` icon on the text marks a schedule source that is out of date or a
  read that could not be refreshed. A failed read keeps the last good one, marked
  that way, for up to an hour. It reads only the local index and reaches no model.
  *Nimbus: Show Who Is On Call* works with this off.

### `nimbus.context.enabled`

- **Type:** boolean · **Default:** `true`
- Keeps the **Context** view collecting. The view
  follows the active editor on a short debounce and, while it is expanded and the
  Gateway is connected, asks that **local** Gateway two questions on its own — who
  last touched the cursor line (`agents.whyPeek`) and what in the local index looks
  related (`index.searchRanked`) — sending the repository-relative path, the cursor
  line, and the selected text when there is one. Neither call reaches a model, so
  neither raises a pre-flight preview; clicking one of the briefs it offers does,
  exactly as everywhere else. Collapsing the view already stops collection
  entirely; set this to `false` to stop it while the view is open. The view stays
  in the sidebar and says it is off rather than rendering blank.

### `nimbus.codeLens.enabled`

- **Type:** boolean · **Default:** `true`
- Shows an **Ask Nimbus** link above each function, method and constructor in a file on disk; clicking it attaches that function's current text to Ask, exactly as *Attach Selection to Ask* would, and nothing is sent until you press Send. Functions nested inside another function get no link of their own. The links come from the language's document symbols, so a language with no extension providing them shows none. The status-bar menu's *Hide Ask Nimbus lenses* entry (or *Nimbus: Toggle Ask Nimbus Lenses*) flips this setting where its current value comes from — the workspace's settings when they override it, otherwise your user settings. *Nimbus: Attach Enclosing Function to Ask* works whether or not the links are shown.

### `nimbus.diagnostics.showCodeActions`

- **Type:** boolean · **Default:** `true`
- Puts up to three Nimbus actions on the lightbulb for an error or a warning: **Explain this problem**, **Suggest a fix** (shown as a diff you apply yourself — Nimbus never edits your code), and **Find prior occurrences** (a search of the local index for the same error, which reaches no model — offered only when the message normalizes to enough of a query to be worth searching, so some diagnostics show two entries rather than three). `Information` and `Hint` diagnostics are never offered. Where a line carries several diagnostics, exactly one is chosen — highest severity first — so the lightbulb gains at most three entries, never three per diagnostic. The two model-bound actions route through the pre-flight egress gate; all three need a connected Gateway. Set to `false` to turn the lightbulb entries off.

### `nimbus.hitlAlwaysModal`

- **Type:** boolean · **Default:** `false`
- When `true`, out-of-chat human-in-the-loop (HITL) consent renders as a blocking
  **modal** instead of a notification. A notification stays until you answer or
  close it; one you closed is still in the status bar's *pending* count, and
  clicking that asks again. The Gateway waits 2 minutes for an answer.

### `nimbus.logLevel`

- **Type:** `error` | `warn` | `info` | `debug` · **Default:** `info`
- Verbosity of the **Nimbus** output channel. Use `debug` when diagnosing
  connection or streaming issues. Stream errors always log at `error` regardless
  of this setting.

## Example `settings.json`

```jsonc
{
  // Let the extension start the Gateway for me, and pin a specific agent.
  "nimbus.autoStartGateway": true,
  "nimbus.askAgent": "research",
  // Verbose logging while I debug a connection problem.
  "nimbus.logLevel": "debug"
}
```
