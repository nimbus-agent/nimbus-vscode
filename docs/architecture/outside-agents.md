# Outside agents: the agent kit and the approvals queue

Part of [Architecture](../architecture.md).

## The agent-kit hint

Copilot and other agents in VS Code reach Nimbus only through an MCP server
entry, which `nimbus agent install vscode --scope project` writes along with
steering rules — a command most users never learn exists. `src/agent-kit.ts`
checks for it; `src/agent-kit-commands.ts` holds the hint and *Check Agent
Kit*. The decisions:

- **A local file read, not `nimbus agent status --json`.** The CLI is accurate,
  but spawning it on every activation for a hint costs too much. The check reads
  folder 0's `.vscode/mcp.json` once — through `resolveContained` and
  `readRegularFile`, capped at 64 KB, so a symlink out of the folder, a
  non-regular file or an oversized one is *unreadable* — strips the comments
  and trailing commas VS Code allows, and compares `servers.nimbus` with what
  the CLI writes (learned from its `--dry-run` on 12.7.4): command `nimbus` (or
  a path ending in `nimbus` / `nimbus.exe`), args `mcp-server --stdio --agent
  vscode`, a `type` if present of `stdio`. A missing file or entry is *absent*;
  any other entry *drifted*; a broken root or `servers` *unreadable*. The
  steering block in `.github/copilot-instructions.md` is not checked — its hash
  covers content this repo cannot reproduce without reaching into the CLI — so
  the messages point to `nimbus agent status` for it.
- **The extension writes nothing.** *Open in Terminal* opens a terminal named
  `Nimbus` in folder 0 and types the command with `sendText(cmd, false)`: the
  user runs it, and the CLI shows its own diff and asks before writing.
- **When.** Once per session, as a non-modal message, after the first connect
  (so Nimbus is installed), with folder 0 open, in a **trusted** workspace
  (the install writes into the repository), for *absent* or *drifted* only, and
  not dismissed. A workspace that starts untrusted gets the check on
  `onDidGrantWorkspaceTrust`. In a multi-root window the copy names folder 0.
- **Two dismiss flags instead of a setting.** *Not for This Workspace* stores a
  `workspaceState` flag, *Never* a `globalState` one; dismissing the message any
  other way shows it again next session.
- **`Check Agent Kit` always answers.** It ignores the flags and the
  connection, since it reads only a local file; it offers *Open in Terminal*
  alone (the dismiss buttons belong to the unsolicited hint), and in Restricted
  Mode none, saying setting it up is off there.
- **Caveat: the file format may move.** The CLI notes that VS Code's
  documentation says the `.vscode/mcp.json` "Local harness format" is removed
  in **February 2027**. The check follows whatever the CLI writes; when the CLI
  changes, this check changes with it.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4): the hint showed,
  *Open in Terminal* typed the command into a `Nimbus` terminal without running
  it, and *Check Agent Kit* reported the state. Not driven: where the terminal
  opens in a remote window.

## The approvals queue, read-only

Outside agents that talk to Nimbus over MCP can propose a write (a GitHub
comment, a Jira change). It waits in the Gateway's approvals queue until a
person approves it at a terminal, and the agent is usually blocked until then.
The owner's goal was to **notice that something is waiting at all**; reading a
proposal closely comes second.

- **What the Gateway offers.** `approvals.list` (no parameters, oldest first,
  at most 200) and `approvals.get` serve an `editor` connection;
  `approvals.approve` and `approvals.decline` refuse it, and approve accepts
  only a person at a terminal (`--yes` and scripts are refused). The editor
  never names either method, and `test/unit/egress-choke-point-features.test.ts` fails
  if any file under `src/` does.
- **Both reads write, once per proposal.** Before answering, the Gateway marks
  every overdue proposal `expired` and writes an audit row for each. The update
  matches only rows still `proposed`, so a proposal expires once: polling adds
  no rows. The CLI's own reads do the same.
- **Status bar plus a notification (owner's pick).** A status-bar item alone is
  missed; a notification alone leaves no trace. The item (`$(inbox) N waiting`,
  `200+` at the Gateway's cap) shows only while something waits; a notification
  fires once per new proposal. The first read after connecting never notifies
  one by one: it gives one summary of what is already waiting, so a reconnect
  does not bring a storm, and several new proposals in one read share one
  notice. Seen ids live in memory only, so after a reload a proposal still
  waiting earns that one summary line again.
- **Every minute, on connect and on focus.** Faster than the on-call chip's 5
  minutes because an agent is blocked until the owner answers, and the read is
  a small local query. Polling runs while either setting is on: the
  notification needs the reads with the item hidden. With notifications off
  the tracker still observes, so turning them on later replays nothing.
- **`approvals.changed` (client 0.29.0).** The Gateway sends a count and the
  earliest expiry after each queue change, to `cli`, `ui` and `editor` only.
  The editor re-reads on it, debounced 500 ms, and does not trust the count it
  carries: the list is what renders. No version is guessed: the first event on
  a connection proves the Gateway sends them, and only then does the poll slow
  from a minute to ten; a new connection starts fast again. A lapse sends no
  event, so every successful read also schedules one read 1 s after the
  earliest waiting proposal's `expiresAt` (none past six hours; the poll covers
  those), replacing the last schedule. Disconnecting drops both timers.
- **Gateway errors.** A capture error arrives as JSON-RPC `-32001` with its
  `ERR_*` token in the error's `data.code`, never in `code` or the message, so
  `approvalsErrorToken` reads the data first. `ERR_CAPTURE_FORBIDDEN_CLIENT`
  latches like a missing method until reconnect: it cannot change sooner.
- **A finished proposal resolves.** `approvals.get` returns a proposal that is
  no longer waiting, with its `state` (finished rows are kept 90 days); it
  rejects only for an unknown id or a capture that is not an action. So the
  editor checks `state` and the expiry itself: a finished one opens no tab and
  offers no command, says it was answered or expired and reopens the list once.
  Any other error is reported as itself, never as "answered".
- **Command text only.** The tab shows `nimbus approvals <id>` and its
  `--decline` form, only for an id in the Gateway's form (`cap_` plus 32 hex
  digits), so nothing a shell could misread is ever offered. *Copy Approve
  Command* copies it; *Open in Terminal* types it into a `Nimbus` terminal
  without running it (the agent-kit hint's helper), so the person presses Enter
  and answers the Gateway's own prompt. Not offered in Restricted Mode.
- **Agent text is third-party.** `label`, `summary` and `inputLines` are the
  agent's. One line, clamped and with `$(` escaped in the item, the
  notification and the pick; escaped or fenced in the tab; never logged.
  `labelSource` says whether the agent or the agent kit supplied the label,
  never that anyone verified it.
- **Rejected: an Approvals view, and a group in the Audit view.** A view would
  be an eleventh in the container doing what the item and the notification
  already do. Audit is a record of what happened; pending items would blur it,
  and approval history already covers decisions.
- **The quick menu** gains *Show waiting approvals* and a toggle for the
  notifications, as it has one for the lenses. The item setting stays in
  Settings: the item already hides itself when nothing waits.
