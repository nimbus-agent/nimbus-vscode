# Development

How to build, run, and debug the extension locally. For the architecture behind
these commands see [architecture.md](./architecture.md).

## Prerequisites

- [Bun](https://bun.sh) v1.2+ (package manager + test runner)
- [Node.js](https://nodejs.org) 22.12+ — the scripts run on it, Vitest included (`bunx` honours
  its `node` shebang): Vitest 5 requires 22.12+, and on Bun's own runtime its jsdom
  environment fails to start
- VS Code 1.95+ (to run the Extension Development Host — matches `engines.vscode` in `package.json`)
- A running [Nimbus Gateway](https://nimbus-agent.dev/user-guide/install/) for manual testing
  (Ask/Search need a Gateway to talk to over IPC)

## Setup

```bash
bun install
```

## The inner loop

| Command | What it does |
| --- | --- |
| `bun run typecheck` | `tsc --noEmit` (strict, no emit) |
| `bun run lint` | `biome check .` (the whole repo — `src/`, `test/`, `scripts/`) |
| `bun run test` | `vitest run` (unit tests). Use this, or `bunx vitest run`, never plain `bun test`: Bun's own runner ignores `vitest.config.ts`'s `vscode` alias and hangs |
| `bun run test:coverage` | tests with V8 coverage |
| `bun run test:ui` | ExTester/Selenium UI suite against a real VS Code — see "UI tests" below |
| `bun run build` | esbuild bundles into `dist/` + `media/` |
| `bun run watch` | `build --watch` — rebuild on save |
| `bun run check-bundle` | assert the bundle keeps `vscode` as its only external (run after `build`) |
| `bun run check-vsix-contents` | assert the `.vsix` ships only allowlisted files (run after `build`) |
| `bun run check-settings-docs` | assert every `nimbus.*` setting is documented, and that nothing documented has since been removed |
| `bun run clean` | remove build artifacts |
| `bun run package` | produce a `.vsix` via `vsce` (`--no-dependencies`) |

The full pre-PR gate (the same one CI runs) is:

```bash
bun run typecheck && bun run lint && bun run check-settings-docs && \
  bun run test && bun run build && bun run check-bundle && bun run check-vsix-contents
```

The two `check-*` steps that inspect build output must run **after** `build`.

## Run it in VS Code (F5)

1. `bun run build` once (or start `bun run watch` to rebuild continuously).
2. Open this folder in VS Code and press **F5** (or **Run → Start Debugging**).

This launches the **Run Extension** configuration in
[`.vscode/launch.json`](../.vscode/launch.json), which opens an **Extension
Development Host** window with `nimbus-vscode` loaded. Try **Nimbus: Ask** from
the command palette, or right-click a selection → *Ask About Selection* /
*Search Selection*.

- The **watch** task in [`.vscode/tasks.json`](../.vscode/tasks.json) runs
  `bun run watch` in the background so edits to `src/` rebuild without a manual
  step. Reload the Extension Development Host (**Developer: Reload Window**) to
  pick up a rebuild.
- Extension-host logs go to the **Nimbus** output channel
  ([`src/logging.ts`](../src/logging.ts)) — set `nimbus.logLevel` to `debug` for
  the most detail. See [settings.md](./settings.md).
- To judge anything about layout — which views open collapsed, how tall the
  Context view is — launch with a throwaway profile directory
  (`code --extensionDevelopmentPath=. --user-data-dir <empty temp dir> .`).
  `--profile <name>` is not a clean slate: it carries the view state VS Code
  stored on earlier runs, and a stored layout overrides every manifest default.
  The context panel's height checks were misread this way, under `--profile`,
  until a clean `--user-data-dir` settled them.

## UI tests

`bun run test:ui` drives a real VS Code (via [ExTester](https://github.com/redhat-developer/vscode-extension-tester)/Selenium) against a fake Gateway
(`test/ui/fake-gateway.ts`) that records every request, to prove flows against
actual UI rather than a `vscode` stub. Its eight specs (`test/ui/specs/`) cover
a harness smoke test, the built-in briefs' modal gate and their no-send paths,
the context panel (sections, blame, an offer routed through the gate), Ask
attachments (attach, send, detach), *Show Last Outbound Payload* after a real
gated send, and the Workflows view plus the run and cancel surface.
It needs a desktop session — on headless Linux, run it under `xvfb-run -a bun
run test:ui`. The first run downloads a full copy of VS Code plus a matching
chromedriver (~200 MB, cached into the gitignored `test-resources/`); later
runs reuse the cache. It rebuilds the extension itself before running, so it
always exercises the current `src/`, not a stale `dist/`.

**Local-only for now.** CI does not run this suite. ExTester's `openResources`
relies on a CLI "reuse window" handshake that does not reach the
chromedriver-launched VS Code instance on headless Linux under xvfb — a known,
unfixed upstream limitation
([redhat-developer/vscode-extension-tester#506](https://github.com/redhat-developer/vscode-extension-tester/issues/506)).
A follow-up will wire CI back up once a workaround is verified against a real
run.

**What it does not cover:** the `@nimbus` chat participant — including
`/blast`'s basename redaction — because ExTester 8.28.0 ships no Chat-view
page object; VS Code's built-in Chat view is reachable only by typing into
it, which the harness's page-objects-only rules can't drive. That surface
stays manual-only (see the `verify-extension` skill) and is proven at the
unit level instead (`test/unit/participant*.test.ts`, `ops-commands.test.ts`).

## Tests

Unit tests live in `test/unit/` and run under Vitest. The `vscode` module is
aliased to a stub (`test/unit/vscode-stub.ts`) in
[`vitest.config.ts`](../vitest.config.ts), so tests exercise the real `src/`
logic without a running editor — this is the payoff of keeping the logic behind
the narrow `*Like` interfaces in [`src/vscode-shim.ts`](../src/vscode-shim.ts)
and confining the real `vscode` import to `src/extension.ts` and the ten
`real-*.ts` adapters. Because the alias applies to every test, an adapter *can*
be unit-tested too where that is worth it
(`test/unit/diagnostics-provider.test.ts`, `briefs-real-hover.test.ts`,
`scm-real-git.test.ts`). Webview tests run under jsdom.

When adding code:

- Depend on a narrow interface (like `WorkspaceApi`) rather than importing
  `vscode` directly, so the unit can be driven by the stub; put the `vscode`
  call itself in a `real-*.ts` adapter.
- Include tests for behavior changes; keep PRs focused.

## Real-editor checks still open

Shipped surfaces whose real-editor pass left something unchecked. Unit tests
cover the logic; these are the cases only a running editor can answer. Moved
here from the roadmap, which now holds only work that is not built.

The round of 2026-12-14 ran in an Extension Development Host of **Antigravity
IDE** (a VS Code fork), not VS Code itself, against Gateway 12.7.4. Where an
item below says only "VS Code" is unchecked, that is why.

- **Ambient context panel.** The passes of 2026-08-17 and 2026-08-18 against
  Gateway 2.2.0 confirmed the panel's fixes. Not checked in a real editor:
  - multi-root windows;
  - a second repository opened mid-session;
  - focus surviving a re-render;
  - screen-reader announcements;
  - an unindexed repository;
  - commit invalidation;
  - Ctrl+A over a large file;
  - the selected text checked against the egress ledger;
  - Related refreshing on save.

  A profile carrying a layout stored by an earlier version can still show the
  view short. No manifest default can rewrite a stored layout, so the fix there
  is the user's: collapse the other views, or drag the sash. A fresh profile
  opens the view with room for every row, because that is VS Code's own default
  for a webview view placed first in its container.
- **Your branch.** The pass of 2026-12-08 against Gateway 12.3.0, on a
  GitHub fixture PR, drove the view's rows, the build status-bar item and its
  setting, *Sync Branch Now*, the walkthrough (stepping, the highlight, the
  two-part hover, handled marks and their re-opening, the drift note), and
  *Suggest a fix* / *Draft reply* through the `"review"` gate (the modal and
  *Show full text*, cancel, the fix diff, the draft buffer, *Copy and open on
  GitHub*). What it found and fixed is in `docs/architecture.md`. A second pass
  that day drove the build-finished notification, the blame hover yielding on
  the step's line, and a secret, binary and symlinked file refusing. The round
  of 2026-12-14 against Gateway 12.7.4 drove the Phase 1 polish: no draft label
  on a non-draft PR, a handled mark dropping the count, the unsaved-edit drift
  note. A second pass that day converted a draft PR to ready: the draft label
  went after *Sync Branch Now*. On a GitLab remote the view resolves the repo
  and, with no merge request indexed, now says so in GitLab's words; on a
  Bitbucket remote it says no pull request is indexed. Not checked:
  - a GitLab or Bitbucket remote with an indexed merge or pull request;
  - a new reply on the forge re-opening a handled thread.
- **Draft Pull Request Description.** Not checked: whether a GitLab fork's
  merge request link lands on the right target project on a real fork. A
  Bitbucket fork's cross-repository link is a roadmap item, not a check.
- **Quick Ask as a diff.** The round of 2026-12-14 confirmed *Fix* opening a
  diff against the real file and writing nothing, *Fix* on a CRLF file
  diffing only the changed line, *Docstring* with no selection giving a
  whole-file diff that keeps every line of code, *Explain* with no code in its
  reply offering nothing, a custom question whose reply had code offering
  *Show as diff* — and an edit made before the click refusing it ("changed
  while Nimbus was answering") — and an untitled buffer opening the reply as
  text with a note saying why. Nothing here is left unchecked.
- **Ask Nimbus lens.** The round of 2026-12-14 confirmed a click attaching the
  right lines. It also found that `export const f = () => …` gets **no lens**:
  in a file holding two arrow-function consts and one `function`, only the
  `function` had one, so TypeScript reports those consts as variables, not
  functions. Arrow-function components therefore have only *Attach Enclosing
  Function to Ask*, which uses the same symbols and so also misses them. A
  lens for a variable initialised with a function is a roadmap item. Not
  checked: lens refresh on large files.
- **Faster attaching.** The round of 2026-12-14 drove the `@` dropdown, the
  suggested chip and Search's *Attach to Ask*, in Antigravity. Not yet
  checked:
  - the `@` dropdown in VS Code itself (keys, scrolling, focus staying in the
    textarea);
  - dropping files from the Explorer with and without Shift. The result
    decides the hint: reaching the panel without Shift → *Drop files here*;
    only with Shift → *Hold Shift to drop files here*; never → the drop
    handlers and the `dropFiles` message are removed, the finding goes in
    `architecture.md` and a roadmap note is left;
  - the Search *Attach to Ask* button keeping the Quick Pick open, including
    when the click is what creates the Ask panel;
  - the suggested chip after the last editor is closed (it should go);
  - Windows drive-letter case (`c:` against `C:`) in a dropped path, a mention
    and the suggestion;
  - pressing Enter while a newer mention query is still pending;
  - IME composition: Enter commits the composition and does not pick a row.
- **Search preview, filters and history.** The round of 2026-12-14 drove, in
  Antigravity, the filters, the preview following the highlight with the
  picker open, a saved search and *Attach to Ask*. Not yet checked:
  - any of it in VS Code itself;
  - the preview tab closing when the search is hidden, including when a hit
    was accepted (one with an https URL or no source as well as a file);
  - `workbench.editor.enablePreview: false` still yielding a single preview
    tab, and closing it on hide;
  - the Filter round-trip (hide, pick, re-open with the query and seen
    services and types intact) leaving the preview tab alone;
  - when a warning row leads the list, the top hit is not auto-previewed (the
    first active row is the warning, not a result).
- **Index view filters and paging.** The round of 2026-12-14 drove *Load more*
  and *Filter Index…*. Not yet checked:
  - *Load more* keeping expanded service groups expanded, and focus in place;
  - keyboard focus staying on the *Load more* row when it turns into
    *Loading more…*;
  - against a pre-12.3.0 Gateway, whether it honours the `services` / `types`
    / `sinceMs` / `untilMs` filters on `index.queryItems` (if it ignores them
    the view would say *Filtered:* over unfiltered rows);
  - the `Showing the first 100 items` note against a Gateway older than
    12.3.0;
  - Esc at any step of the *Filter Index…* picker keeping the loaded pages;
  - the transient *Failed to load index* row during *Reconnect*, and the view
    returning to page one afterwards.
- **Sessions.** The round of 2026-12-14 drove rename, pin, search, *Clear All*
  keeping a pin, and clear, and chat creating sessions. Export and resume
  could not be judged: Gateway 12.7.4 stores streamed replies empty (see
  `architecture.md`). Not yet checked:
  - renaming or pinning a session created from the CLI shows the Gateway's
    refusal as an info message, in its own words, and refreshes the view;
  - clearing the session the chat panel is on while a reply is streaming stops
    the reply and leaves the panel on a new conversation, with nothing written
    back into the cleared session;
  - clear all during a new chat's first reply; close the panel mid-reply then
    clear — in both, the next turn must start a new session rather than write
    into a cleared one;
  - whether a truncated export (`hasMore`, more than 500 turns) holds the first
    or the latest turns — the *Incomplete* note should then say which.
- **Trust you can see.** The round of 2026-12-14 drove approval history,
  tool calls, *Verify Audit Chain*, the troubleshooter's index health, and the
  Egress view's newest rows and live append, and the status-bar badge moving
  on an append without a refresh. Not yet checked:
  - against an older Gateway that never sends `egress.appended`, the badge
    still polls;
  - *Show Approval History…* listing a decision made by a standing rule;
  - the order the Gateway returns tool-call pages in (newest or oldest
    first), and that a session with more than 100 calls pages through to the
    end rather than stopping at the first page;
  - the *Calls mentioning this file* scope, on a file a tool read, and its
    no-match message;
  - the troubleshooter with an empty index, with a consent request pending,
    and against a wedged Gateway (it should open within about 9 s).
- **Agent-kit hint.** The round of 2026-12-14 confirmed the hint, *Open in
  Terminal* typing the command without running it, and *Check Agent Kit*. Not
  yet checked:
  - the hint not showing again after a reconnect;
  - where *Open in Terminal*'s terminal opens in a remote window;
  - *Not for This Workspace* and *Never* each keeping it away next session;
  - a workspace opened untrusted: no hint until trust is granted, then one;
    and *Check Agent Kit* there reporting with no *Open in Terminal*;
  - *Check Agent Kit* while disconnected, and with a hand-edited (drifted)
    `.vscode/mcp.json`. A broken one ("couldn't be parsed, so Nimbus can't
    tell") and one with comments, a trailing comma and no Nimbus entry (the
    hint, with *Open in Terminal*) were confirmed on 2026-12-14.
- **Open Referenced Item.** The round of 2026-12-14 opened GitHub references,
  ran *Fetch It Now* to an opened item, and opened a cross-repository
  reference in the browser. A second pass on a GitLab remote resolved `!12` in
  a comment and `other-group/sub/proj!7`, offered the forge page for each
  (`…/-/merge_requests/12`, which the editor's own trusted-domain prompt then
  guarded), and treated `!12` in code as negation. Its message said "pull
  request #12"; it now says "merge request !12". A Bitbucket remote offers no
  `!n`, as designed. Not yet checked:
  - an ambiguous reference's Quick Pick.
  Right after startup, `#n` may read *no GitHub or GitLab remote* until the
  git extension finishes scanning the repository; trying again a moment later
  should resolve it.
- **Streaming Quick Ask.** The round of 2026-12-14 confirmed the reply
  streaming into its tab, *Cancel* before and after the first token, an edit
  preset's streaming tab becoming its prose beside the diff (no second
  `Nimbus reply.md`), and that a Quick Ask adds no Sessions row. Not yet
  checked: *Waiting for your approval…* on the notification when a tool call
  needs consent (unreachable on Gateway 12.7.4, whose consent requests never
  reach the editor).
- **Diagnostic actions.** The pass of 2026-08-13 against Gateway 2.2.0
  confirmed three entries on an error (never three per diagnostic), none from
  Auto Fix, and none on a Hint. Not checked: the labelling when two diagnostics
  share a line.
- **Service surfaces (Phase 5).** Not yet driven in a real editor. Check, against
  a Gateway with a populated service catalog:
  - the context panel's *Service* section on a file in a repository that is in
    the catalog (owners line; a declared service's deploy verdict), in one that
    is not (*No service in the catalog*), and with a catalog cut at 1,000
    (the truncation note);
  - the blame hover's second part (`Service: …`), and that text such as
    `**bold** [x](command:…)` in a service id or owner shows literally, not
    as formatting or a link;
  - *Your branch*: the *Deploy check* group expands on demand, stays as it is
    (not collapsed) after *Refresh Your Branch*, opens the check tab from a
    row, and keeps its rows after the catalog expires and refills;
  - *Who owns this?* from a panel row: the preview shows a repo-relative
    path, never an absolute one;
  - *Nimbus: Refresh Services* and a reconnect: the section re-reads, and a
    collapsed *Deploy check* group stays collapsed after a refresh;
  - a Gateway that lacks `services.list` (`-32601`): the section shows one
    plain *This Gateway has no service catalog* row, the hover and *Your
    branch* show no service, and the output channel logs the read once, not
    on every cursor move, until a reconnect or *Refresh Services*.
- **Briefs and flags (Phase 5).** Not yet driven in a real editor. Check, against
  a Gateway with a declared service matching the open repository:
  - *Decisions here* and *What changed lately?* from the palette and the Agents
    view: the pick lists this repository's services first, then the rest, then
    *All services*; the preview names the service as an input and no file;
    Escape sends nothing;
  - *What does this mean?* with a selected word (no prompt), with a multi-line
    selection and with none (the input box, pre-filled with the word at the
    cursor); an empty answer asks for the whole glossary;
  - the flag hover on a key the index knows (verdict, environments, link), on
    `a.flag-key` with the cursor on each segment, on a word that is not a
    flag (nothing), and with `nimbus.flags.showHover` off; a flag title such
    as `**bold** [x](command:…)` shows literally;
  - *Show Feature Flags…* with a service, with *All flags*, and with the
    Gateway down (the not-connected message); a service with more than 500
    flags says so; *Refresh Services* makes the hover re-read.
- **Phase 6, PR 1 (pre-review, deploy risk, IaC drift).** Not yet driven in a
  real editor. Check, against a live Gateway (12.7.4+):
  - *Pre-review* from *Your branch*'s PR row (inline and context menu) and the
    palette, on a branch with an indexed GitHub PR, on one without (the *Sync
    Branch Now* offer), on a closed or merged PR, with no remote, on a detached
    HEAD, and straight after a branch switch;
  - the deploy-check document with `[preflight.risk] fail_at` set and unset,
    and an escalated verdict; the line's `· advisory risk high` and
    `(escalated)` wording;
  - **IaC drift on Windows:** the stored spelling of a real workdir from
    `nimbus connector writes enable iac`; a `.tf` file in it, and in a module
    below it, shows the row; a `.tf` file elsewhere shows nothing; a
    TypeScript file shows no *Infrastructure drift* heading, not even briefly;
    *Show IaC Drift* updates an open panel's row;
  - paste each rendered `nimbus iac` command into PowerShell, `cmd.exe` and a
    POSIX shell and confirm it is the one command, correctly quoted.

- **Phase 6, PR 2 (pre-mortem, secret scan).** Not yet driven in a real editor.
  Check, against a live Gateway (12.7.4+):
  - *Pre-mortem an Epic…* **writes paused watchers**: use a throwaway epic, or
    accept the watchers. The preview names the write first, offers only *Send*
    and *Show full text* (no *Always send here*, even after a skip was stored
    for another kind), and *Show full text* shows `{ epicRef }` and nothing
    else; an unsupported tracker gives a tab saying it is not covered and nothing was
    analysed, and a `-32602` shows the Gateway's message with no Retry;
    cancelling at the preview sends nothing; running it again after a write
    does not send by itself;
  - *Scan the Index for Secrets…*: the modal warns the Gateway pauses; the
    three scopes; on 12.7.4 only the non-cancellable notification appears; the
    Cancel path needs a Gateway that acknowledges before finishing; a result with no findings, and one with
    findings, where no snippet appears anywhere, the tab or the output channel;
  - *Go to Secret Finding…*: a code finding opens at *near line N*, a
    non-code finding opens its link when safe, else says no link; a file moved or deleted since the scan
    refuses; **a real symlink swapped to point outside the workspace after the
    scan, before the click, is refused** (the check runs again at the click);
    a secret-named file does open; nothing appears in the Problems panel.

- **Phase 7, PR 1 (on-call chip, who is on call, shift handoff).** Not yet
  driven in a real editor. Check, against a live Gateway with PagerDuty or JSM
  indexed:
  - the chip: *On call* when you are on call, a name or *N on call* otherwise,
    and *Nobody on call* on a warning background when nobody is on call on any
    indexed schedule — status `none_on_call` (the background clears when the
    rotation fills); hidden while
    disconnected, with no schedule indexed, and against a Gateway without
    `oncall.now`; a `$(warning)` icon, not the background, on a stale source;
    and, with the Gateway stopped, the last good read kept with a *Could not
    refresh* line, then hiding after an hour;
  - the chip's tooltip lists the shifts with wall-clock *until* / *from* times,
    and clicking it opens the handoff;
  - the chip re-reads when the window regains focus after a minute away, and
    when a connector's configuration changes;
  - turning `nimbus.oncall.showStatusBarItem` off hides the chip and stops the
    poll at once, and *Show Who Is On Call* still works;
  - *Show On-call Handoff*, and *Show On-call Handoff for…* with each window
    (24 hours, 3 days, 7 days), *For one service…*, and *Custom…* — a valid
    `-36h` / `yesterday-09:00`, an empty *Until*, and a window the Gateway
    rejects (the box the message names reopens with the message and nothing is
    sent twice); the tab shows incident records, or says they are not part of
    the handoff on an older Gateway;
  - against an older Gateway with no `oncall.now`: no chip, one warning from
    *Show Who Is On Call*, and no further asks until reconnect;
  - against a Gateway with `oncall.now` but no `oncall.handoff`: the chip
    stays; both handoff commands warn once, and after that warn before any
    pick or request until reconnect.

- **Phase 7, PR 2 (the Incidents view, its tabs, the On-call brief).** Not yet
  driven in a real editor. Check, against a live Gateway 12.7.4 or later with
  PagerDuty connected and at least one assembled record:
  - the view: open incidents first, newest first, then *Recently closed (N)*; a
    refresh does not collapse that group; it re-reads about every 5 minutes
    while visible and not while collapsed or hidden; each status row (no
    incident source connected; connected but no records yet; the Gateway
    stopped); a Gateway without `incident.list` shows its message once, until
    reconnect;
  - the record tab, in the editor and in the Markdown preview: the Gateway's
    Markdown stays inside the fence, nothing in it is clickable or fetched; the
    two remediation lines pasted into PowerShell, `cmd.exe` and a POSIX shell,
    each one command, and the listing they run is what the tab promised; a
    record whose trigger item has left the index; a record with no cascade;
  - the timeline tab on a real record (the *may be missing* notes first), and
    the findings tab from a row with a service, from a row without one, from the
    title bar, and with 500 findings;
  - a record the Gateway has pruned since the last load (the not-found message,
    then *Refresh*), and the Gateway restarted between loading and clicking (the
    *connection changed* message, nothing re-sent);
  - the On-call brief from the palette, the Agents view and a PagerDuty row (a
    non-PagerDuty row offers no brief): each pick shape, the preview's text
    (and the `{}` omission), a cancel at the preview that sends nothing, and a
    reconnect during the preview that sends through the new connection;
  - a run with no active incident assigned (information, not an error), a
    service with none, an identity the Gateway cannot resolve (the warning in
    plain text, no CLI flag shown anywhere), a closed incident chosen
    explicitly (accepted), and a slow synthesis completing inside 120 s;
  - the brief tab: freshness first, the service-mapping line against an
    unmapped PagerDuty service, no addresses anywhere, and every link opening
    only if it is http(s).
- **Phase 8, PR 1 (My standup, My contribution record, How are our services
  doing?).** Not yet driven in a real editor. Check, against a live Gateway
  12.7.4 or later:
  - the standup, each window, with `me_person_id` set, with only `git config
    user.email`, and with neither (the refusal's wording, and that the
    Gateway's own message is only in the log); the preview's text and
    omission; *Always send Agent Briefs here* covering all three briefs;
  - the contribution record, each window, resolved and unresolved (including
    with only `me_person_id` set, which 12.7.4 ignores here: the unresolved
    sentence must say so, and the Gateway's `me_person_id` gap must be only in
    the log); the preview's JSON showing no `personId`; a lane that fails (a
    pass never run) reading *could not be measured*, never zero;
  - excellence for a repository service, another declared service, a team from
    the catalog, and all; a service removed from `nimbus.toml` since the
    catalog was read (the reopened pick, the service gone from it); the teams
    list showing no address, and an owner listed only by e-mail counted;
  - a Gateway note that names `--person`, `--service` or `--team` shown once as
    the terminal-option sentence, with each original in the log.
- **Phase 8, PR 2 (the morning briefing, a tour, the people card).** Not yet
  driven in a real editor. Check, against a live Gateway 12.7.4 or later:
  - *Show Morning Briefing* with a run today, a run from yesterday (the
    not-today line), briefing disabled, a demo Gateway, and never run (each
    message's wording); *Show Earlier Briefings…* including a failed run, and a
    run pruned between the list and the click (the pick reopens); the tab in the
    editor and in the Markdown preview — nothing fetched, nothing clickable
    inside the fence;
  - *Show a Tour…* on a Gateway with several roots (the statement holds), with
    no incidents (`oncall` skipped), and each shown command pasted into
    PowerShell, `cmd.exe` and a POSIX shell; on Windows, whether the `why`
    step's command is shown or hidden (an unquoted path is hidden);
  - *Show Person* from a *Your branch* reviewer row and from the palette after
    *Who owns this?* and after a standup; a second click inside 10 minutes
    making no call (the Gateway's log); the time a `people.get` takes on the
    tester's index, recorded in `docs/architecture.md`'s *Your team and your
    day (PR 2)*; no address anywhere on the card or in the log;
  - a reviewer row clicked after a reconnect, before the view reloads, opening
    the pick rather than sending the old id; and a **direct connected →
    connected Gateway swap** (no disconnected state between the two), checking
    whether the reviewer map briefly rebuilds from the old Gateway's reviews
    before the watcher re-reads — unchecked so far.

## Conventions

TypeScript **strict**, **no `any`** (use `unknown` for external data). Log via
the output channel, never `console` (Biome's `noConsole` fails the lint in
`src/`; it is turned off for `test/` and `scripts/`, where console output is the
interface). The full rule set is in [`biome.json`](../biome.json); the editor is
set up to format with Biome on save via
[`.vscode/settings.json`](../.vscode/settings.json).
