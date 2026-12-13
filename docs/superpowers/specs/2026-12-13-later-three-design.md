# Three small Part 1 items: the agent-kit hint, the reference pivot, and a streaming Quick Ask

This covers the three cheap items from `docs/ROADMAP.md` → *Later (Part 1)* that the owner chose to
finish Part 1 with. They are independent of each other and ship in one PR.

## A. The agent-kit hint

**Why.** Copilot and other agents in this editor can reach Nimbus only through an MCP server
entry. `nimbus agent install vscode --scope project` writes that entry, and steering rules beside
it. Most users never learn that the command exists.

**What the CLI writes.** This was learned from the CLI's own `--dry-run` on 12.7.4. The extension
never runs the install, and the dry run itself writes nothing.

- `.vscode/mcp.json`:

  ```json
  { "servers": { "nimbus": { "type": "stdio", "command": "nimbus",
    "args": ["mcp-server", "--stdio", "--agent", "vscode"] } } }
  ```

- `.github/copilot-instructions.md`: a block between `<!-- >>> nimbus agent kit vscode v1 sha256:… >>> -->` and
  `<!-- <<< nimbus agent kit vscode <<< -->`.

**Check.** A pure `agentKitState(mcpJsonText: string | undefined): "absent" | "drifted" | "ok" | "unreadable"`.

- **absent:** there is no file, or it has no `servers.nimbus`.
- **ok:** `servers.nimbus.command` is `nimbus`, or a path whose basename is `nimbus` or
  `nimbus.exe`, compared case-insensitively. Its `args` equal `["mcp-server", "--stdio", "--agent", "vscode"]`.
  A `type` that is present must be `stdio`.
- **drifted:** a `servers.nimbus` entry exists and is not ok.
- **unreadable:** the file is not JSON with comments. Comments (`//` and `/* */` outside strings) and
  trailing commas are stripped first, because VS Code's `mcp.json` allows both.

Only `mcp.json` is checked. The steering block's hash covers content this repo cannot reproduce
without reaching into the CLI. For that, the message points to `nimbus agent status`.

**When the hint shows.** Once per workspace, as a non-modal information message, when all of these
hold:

- the Gateway is connected, so Nimbus is installed;
- workspace folder 0 exists;
- the workspace is **trusted**, because the install writes into the repository;
- the state is `absent` or `drifted`;
- the user has not dismissed it, neither for this workspace nor globally.

The check runs once, after the first connect of the session. It reads the file at most once.

**Copy.**

- **absent:** *Nimbus isn't set up for this workspace's agents (Copilot and others reach it through
  `.vscode/mcp.json`). "nimbus agent install vscode --scope project" adds it, and shows every change
  before writing.*
- **drifted:** *This workspace's Nimbus entry in `.vscode/mcp.json` differs from what
  "nimbus agent install vscode" writes. Re-running it shows the difference before changing anything.*

**Buttons.**

- *Open in Terminal* creates a terminal named `Nimbus` in folder 0 and types the command without
  pressing Enter (`sendText(cmd, false)`). The user reads it and runs it. The CLI then shows its diff
  and asks for `yes`.
- *Not for This Workspace* stores a `workspaceState` flag.
- *Never* stores a `globalState` flag.

Dismissing the message any other way shows it again next session.

**Command.** `nimbus.checkAgentKit`, *Check Agent Kit*, is always available in the palette. It reports
the state whatever the flags are:

- **ok:** *Nimbus is set up for this workspace's agents. "nimbus agent status" checks the steering
  rules too.*
- **absent, drifted:** the copy above, with the same buttons.
- **unreadable:** *`.vscode/mcp.json` couldn't be parsed, so Nimbus can't tell whether its entry is
  there.*
- **no folder open:** *Open a folder first.*

**Settings.** None. The two dismiss flags replace a setting.

**Caveat, recorded in architecture.md.** The CLI notes that VS Code's documentation says the
`.vscode/mcp.json` "Local harness format" is removed in February 2027. The check follows whatever
the CLI writes. When the CLI changes, this check changes with it.

## B. The reference pivot

**Why.** A commit trailer (`Refs: #142`), a code comment (`// see https://github.com/o/r/pull/142`)
or a TODO with a build link names something the local index probably already holds. Opening it in
the browser leaves the editor and skips what Nimbus knows.

**Command.** `nimbus.openReference`, *Open Referenced Item*. It is in the editor context menu and in
the palette, with `editorIsOpen`. It acts on the selection, or else on the reference under the
cursor.

**Recognised.** These are detected by a pure `findReferenceAt(lineText, character)`:

- **An `http(s)` URL.** The span runs to whitespace or `)`, `]`, `>`, `"`, `'` or a backtick. Trailing
  `.`, `,`, `;` and `:` are trimmed. It is resolved with `itemsResolveUrl(url)`.
- **`#<n>` or `GH-<n>`.** It is resolved with `itemsResolveRef({ number, service, repo, type: "pr" })`,
  where `service` and `repo` come from the active file's repository remote (`src/branch/remote.ts`,
  including `nimbus.branch.forgeHosts`).
- **`!<n>`, for a GitLab remote only.** It is resolved the same way.
- **`owner/repo#<n>`.** It is resolved the same way with that `repo` and the remote's `service`. The
  remote must be GitHub or GitLab, so that the service is known.

A `#<n>` that is part of a word (`abc#1`) or a CSS colour (`#fff`) is not a reference. The number
must be a positive integer below 10⁹.

**Results.**

- **found:** open the item the way an Index row opens: `openSource` with the candidate's `url`. An
  item without a URL shows its title and service in an information message.
- **ambiguous:** a Quick Pick of the candidates, titled by `title · service · type`. A `truncated`
  result adds a non-selectable row, *More matches than shown — narrow the reference.*
- **not found, for a URL:**
  - not indexed and `fetchable`: *That item isn't in the local index.* with a button *Fetch It Now*.
    The button calls `itemsFetch(url)`, which is an outbound request the Gateway records in the
    egress ledger, so the button says so in its tooltip-free detail: the message adds *Fetching
    asks the service for this one item; the Gateway records it in the egress ledger.* After
    `indexed`, the item is resolved again and opened. Every other `itemsFetch` status gets one
    plain sentence.
  - `unresolvable_url`, or not fetchable: *That item isn't in the local index.* with a button
    *Open in Browser*, which calls `openExternal` and only for http(s).
- **not found, for a number:** *No pull request #<n> in the local index for <repo>.* with *Open in
  Browser* when the forge URL can be built. That covers GitHub and GitLab, using `pr-url.ts`'s host
  rules.
- **No reference at the cursor:** *Put the cursor on a pull request, issue or build reference.*

**Gate.** None of these reaches a model. `itemsFetch` leaves the machine, but only at the user's
explicit click, and it is ledgered. That is the same standing as *Sync Branch Now*.

## C. Streaming, cancellable Quick Ask

**Finding.** `agentInvoke({ stream: true })` streams over `agent.chunk` notifications, but the pinned
client exposes no typed way to read them. The call still only resolves with the whole reply. So
`agentInvoke` does **not** cover a streaming Quick Ask. `askStream` does: it is typed, takes
`agent`, yields `token` events, and has `cancel()`. **Quick Ask moves to `askStream`.**

**Gate.** Quick Ask keeps its modal preview, because the extension chooses the content. A new
`gateCheckedAskStream` in `src/egress/gated-client.ts` awaits `gate.check(kind, input, meta)` before
it starts the stream. The kind is unchanged, so *Always send here* still applies. A cancel at the
gate starts nothing. `test/unit/egress-choke-point.test.ts` still permits `.askStream(` in that file
only.

**Display.**

- The reply streams into the same read-only reply tab that Quick Ask opens today, through a document
  provider that can update. A new `real-*.ts` adapter fires `onDidChange` for the reply's URI at
  most every 100 ms while tokens arrive. The tab opens on the first token, with `preserveFocus`.
- A notification, *Nimbus is answering…*, is cancellable. Cancel calls the handle's `cancel()`. The
  tab then keeps the text so far and appends *— stopped —*.
- An `error` event appends `— error: <message> —` and shows the error the way Quick Ask does today.

**Edit presets** (*Fix*, *Docstring*, and any `"edit": true` preset):

- The text streams into the reply tab as above.
- The diff is still built only at `done`, from the whole reply, with today's rules, including the
  re-read of the file by path and the refusals.
- A cancelled or failed edit reply opens no diff.
- *Show as diff* for other replies is offered at `done`, as today.

**Sessions.** `askStream` takes no `sessionId` here, so each Quick Ask is its own Gateway session, as
it is today with `agentInvoke`, which also takes none. Whether a Quick Ask now appears in the
Sessions view where it did not before is an F5 check. If it does, that is documented rather than
hidden.

**What does not change.** The presets, the prompts, the payload, the context clamp, and the reply
tab's title.

## Common rules

- **Not connected.** The two new commands say *Nimbus: not connected to the Gateway.* before doing
  anything that needs the Gateway. *Check Agent Kit* reads only the local file, so it runs while
  disconnected.
- **Errors.** `-32601` reads *Nimbus: this Gateway can't <verb> — update Nimbus.* Any other error reads
  *Nimbus: couldn't <verb>: <message>.* and logs at warn. `noteTransportFailure` is called only for a
  non-`JsonRpcError`.
- **`vscode` imports.** The terminal and the streaming document provider live in `real-*.ts` adapters
  or in `extension.ts`. The pure modules are `src/agent-kit.ts`, `src/references.ts` and the Quick Ask
  stream consumer. CLAUDE.md's count of files that import `vscode` is updated when an adapter is
  added.

## Approaches considered

- **Running `nimbus agent status --json` from the extension** to check the kit. It is accurate, but
  it spawns a process on every activation for a hint. It was rejected in favour of a local file read.
  The command message names it.
- **A DocumentLinkProvider or hover for references.** These are always on and decorate every `#1` in
  every file. An explicit command is predictable, and a lens or hover can follow if the command gets
  used.
- **Streaming Quick Ask through `agentInvoke({ stream: true })`.** The pinned client cannot read
  those chunks, and the non-negotiable rule forbids reaching past it. `askStream` was chosen.

## Docs

- CLAUDE.md: the Quick Ask description (now streams, cancellable), the reference pivot, and the
  agent-kit hint and command.
- `docs/architecture.md`: the decisions above.
- README.
- `docs/ROADMAP.md`: remove the three *Later* bullets.
- `docs/development.md` real-editor checks:
  - the hint shows once, both buttons, and the untrusted workspace;
  - the pivot on a GitHub URL, `#n`, `owner/repo#n` and a GitLab `!n`, with *Fetch It Now*;
  - Quick Ask streaming, Cancel, an edit preset's diff after streaming, and whether Quick Ask now
    appears in Sessions.
- This spec and its plan are deleted once the work ships and their content has moved.
