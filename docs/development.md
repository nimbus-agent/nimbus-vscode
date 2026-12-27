# Development

How to build, run, and debug the extension locally. For the architecture behind
these commands see [architecture.md](./architecture.md).

## Prerequisites

- [Bun](https://bun.sh) 1.4 (package manager and script runner; CI pins 1.4.5)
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
| `bun run check-settings-docs` | assert every `nimbus.*` setting is documented, its section opening with the type and default, and that nothing documented has since been removed |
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
actual UI rather than a `vscode` stub. Its specs (`test/ui/specs/`) cover
a harness smoke test, the built-in briefs' modal gate and their no-send paths,
the context panel (sections, blame, an offer routed through the gate), Ask
attachments (attach, send, detach), *Show Last Outbound Payload* after a real
gated send, and the Workflows view plus the run and cancel surface.
It needs a desktop session — on headless Linux, run it under `xvfb-run -a bun
run test:ui`. The first run downloads a full copy of VS Code plus a matching
chromedriver (~200 MB, cached into the gitignored `test-resources/`); later
runs reuse the cache. It rebuilds the extension itself before running, so it
always exercises the current `src/`, not a stale `dist/`.

**In CI.** The `ui-test` job in `ci.yml` runs it under `xvfb-run -a` on Ubuntu
and, when a case fails, uploads ExTester's screenshots and VS Code's logs
(the extension's own output channel among them) as the `ui-test-screenshots`
artifact. Three things kept it out of CI until 2026-12-21, and each is a rule
for new specs:

- **Open files with `openFixtureFile`** (`test/ui/helpers/open-file.ts`), never
  `VSBrowser.openResources`: that hands the path to the running editor through
  its command line, which never arrives under Xvfb
  ([redhat-developer/vscode-extension-tester#506](https://github.com/redhat-developer/vscode-extension-tester/issues/506)).
  The helper goes through Quick Open instead.
- **The fake Gateway must answer what the client checks on connect.** The
  extension declares itself an `editor` as its first frame and the client
  refuses an answer without a `kind`; the fake's generic `{}` left every spec
  disconnected, on Windows too, so most specs had been failing on every
  platform. `test/unit/ui-fake-gateway.test.ts` now opens the extension's own
  connection against the fake.
- **Assert on model-bound calls** (`modelBoundMethods()` in
  `test/ui/helpers/gateway.ts`), not on everything recorded: a connected
  extension polls connectors, approvals, on call and more in the background.
  And a spec reading a Nimbus view's rows collapses the container's other
  views first — there are ten, and a squeezed pane draws no rows.

`UI_SPECS=<name> bun run test:ui` runs one spec (`workflows-view`, say).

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
and confining the real `vscode` import to `src/extension.ts` and the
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
  right lines and found `export const f = () => …` getting no lens, closed on
  2026-12-20 (`arrow-const.ts`). The round of 2026-12-21 (Antigravity, demo
  Gateway) confirmed: lenses on `const`, `export const`, an `async` arrow and
  a generic `<T,>(x: T) => …` in a `.tsx` file; none on an object, a
  destructuring default, a getter, `useRef<{ focus: () => void }>`'s member,
  an `abstract` or `declare` field or a class expression's arrow field; one
  lens for `const a = () => 1, b = () => 2`; lenses on `handle = () => {}`,
  `@Input() h = async () => {}` and `{ onClick: () => {} }`; *Attach Enclosing
  Function to Ask* inside an async arrow const attaching its three lines; and,
  in a 9,000-line file, lenses at line 4,500 and one appearing on a line typed
  at the end. `const cb = useCallback(() => 2, [])` shows a lens, but it is the
  callback's: TypeScript reports the argument as a function of its own
  (`useCallback() callback`), and the click attaches it, not the `const`. That
  round found an interface's method signature lensed, now fixed (see
  `architecture.md`, *Class fields*); `declare function` still gets one.
  Nothing else is left unchecked.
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

The round of 2026-12-15 drove Phases 5 to 8 in Antigravity against Gateway
12.7.4, with a declared `nimbus-vscode` service (CODEOWNERS owner, `[preflight.risk]
fail_at = "elevated"` and every day marked quiet, so the risk escalates), four
flags from a local Unleash, a briefing run, a Terraform workdir, PR #171 and
#190 checked out, and the separate `nimbus demo` Gateway for on-call and
incidents. It found and fixed seven defects:
- the Egress view read 5,000 rows per call; a busy ledger's reply passed the
  client's 1 MB line limit, and the client then dropped the whole connection,
  so Audit, Sessions, Incidents and the catalog failed together;
- the context panel's *Service* section looked the repository root up as a
  file inside a repository, so it always said the repository was not in the
  catalog;
- the flag hover matched only a flag's full key (`default:codeLens`), never
  the bare name code uses;
- *Related* listed stale index copies of files no longer on disk (removed
  worktrees) as rows that did nothing — 40 of 50 on the tester's index;
- every brief whose label ends in `?` opened as plain text, since `Uri.parse`
  cut the tab name at the `?` and dropped its `.md`;
- a rejected custom handoff window reopened its box without the Gateway's
  reason (the editor does not validate a box's initial value);
- *Go to Secret Finding…* after a scan with no findings opened an empty pick.

- **Service surfaces (Phase 5).** Confirmed: the *Service* section's owners
  line and deploy verdict, the blame hover's `Service:` part, the *Deploy
  check* group (on demand, staying collapsed after *Refresh Your Branch*, its
  row opening the check tab), and *Who owns this?* sending a repo-relative
  path. Not yet checked:
  - a catalog cut at 1,000 (the truncation note), and a repository not in it;
  - markup such as `**bold** [x](command:…)` in a service id or owner showing
    literally;
  - the rows kept while the catalog expires and refills; *Refresh Services* and
    a reconnect re-reading the section;
  - a Gateway without `services.list` (`-32601`).
- **Briefs and flags (Phase 5).** Confirmed: *Decisions here* (the pick, this
  repository's service first; the preview naming the service and no file; a
  sent brief's tab), *What does this mean?* pre-filling the word at the cursor
  and Escape sending nothing, the flag hover on a known name (verdict,
  environments, link) and not on the word's other segment, and *Show Feature
  Flags…* for a service. A second pass that evening confirmed *What changed
  lately?* (the service sent, the tab opening as Markdown), *What does this
  mean?* using a single-line selection without asking and sending `{}` for a
  blank answer (the whole glossary), the hover with `nimbus.flags.showHover`
  off (the flag part goes, blame and service stay), and *Show Feature Flags…*
  with *All flags*. Not yet checked:
  - a flag title holding markup;
  - *Show Feature Flags…* disconnected, and over 500 flags.
- **Phase 6, PR 1 (pre-review, deploy risk, IaC drift).** Confirmed:
  *Pre-review* on PR #171 straight after a branch switch, and on a branch with
  no PR (the *Sync Branch Now* offer); the deploy-check document with
  `fail_at` set and an escalated verdict (`deploy risk elevated (escalated)`,
  *couldn't tell* factors); the *Infrastructure drift* row on a `.tf` file in
  the approved workdir and no heading on a TypeScript file; *Show IaC Drift*,
  its command quoting the path. Every drift check failed with *prepare: the
  prepare tool is unavailable*: the Gateway loads the `iac` tools only at
  start, and `nimbus connector auth iac --enable` ran after it started (a
  Gateway ask in `docs/ROADMAP.md`). After a restart that evening the check
  got past that and failed instead with *prepare: the prepare reply cannot be
  shown* (Terraform 1.17, a hand-edited `local_file`, which Terraform reports
  as deleted outside Terraform; another Gateway ask). The row read *Last check
  failed:* with that reason, and the tab said *unknown*, never zero, for both
  counts. Not yet checked:
  - a drift check that runs, and a `.tf` file in a module below the workdir;
  - *Pre-review* from the PR row, on a detached HEAD and with no remote;
  - *Pre-review This Branch* (Gateway 12.14.0): the pick among several bases, a
    rename, a fork, and a result with co-changes or a size. Confirmed on
    2026-12-22 on the demo Gateway: the offer, the tab against `origin/main`
    with its uncommitted-changes note, and a repository with no indexed pull
    request;
  - the deploy check with `fail_at` unset.
- **Phase 6, PR 2 (pre-mortem, secret scan).** Confirmed: the pre-mortem's
  preview (the write first, *Send* and *Show full text* only), and an epic the
  index does not hold reported as an error with nothing written; *Scan the
  Index for Secrets…* (the pause warning, *Code only*, a result with no
  findings) and *Go to Secret Finding…* after it. A second pass that evening,
  on a real Jira epic the index could not hold, confirmed *Show full text*
  showing `{ "epicRef": "SCRUM-5" }` and nothing else, the confirmation
  continuing as a *Send* / *Cancel* notification beside it, *Cancel* sending
  nothing, and a second run asking again rather than sending. Not yet checked:
  - a pre-mortem that writes paused watchers: no Jira epic can be indexed
    while the Gateway's Jira sync calls Atlassian's removed search endpoint,
    and an epic yields services only through its child issues' linked pull
    requests (both Gateway asks in `docs/ROADMAP.md`);
  - a scan with findings, and every *Go to Secret Finding…* case: a code
    finding at *line N* (Gateway 12.14.0) and at *near line N*, a link, a moved file, a symlink swapped after
    the scan, a secret-named file, nothing in the Problems panel;
  - *Scan This Folder* (Gateway 12.14.0): the pick with several folders, a
    folder that does hold indexed code, a Cancel part-way, and a second scan
    refused while the CLI runs one. Confirmed on 2026-12-22 on the demo
    Gateway: the dialog, a folder with nothing indexed saying so, and *Scan
    Everything* after it.
- **Phase 7, PR 1 (on-call chip, who is on call, shift handoff).** Driven
  against the demo Gateway. Confirmed: the chip reading *On call*, its tooltip
  listing the shifts and the stale schedule with a warning icon, a click
  opening the handoff; the chip hidden with no schedule indexed (the tester's
  own Gateway); *Show On-call Handoff for…* with *Custom…* (`-36h` and an empty
  *Until*), and a window the Gateway rejects reopening *From* with its reason.
  Not yet checked:
  - *Nobody on call*, a name or *N on call*, and a failed refresh;
  - the focus and connector-change re-reads, and the setting turned off;
  - an older Gateway without `oncall.now` or `oncall.handoff`.
- **Phase 7, PR 2 (the Incidents view, its tabs, the On-call brief).** Driven
  against the demo Gateway. Confirmed: the view's open record, the record tab
  (the Gateway's Markdown fenced, the two remediation lines as text), the
  timeline and findings tabs, the On-call brief from the palette on a
  PagerDuty incident (preview, tab, freshness first), and *Reconnect to
  Gateway* moving to a Gateway with no incident source. Not yet checked:
  - *Recently closed (N)*, the 5-minute refresh while visible, a Gateway
    without `incident.list`;
  - a pruned record, and the Gateway restarted between load and click;
  - the brief from the Agents view and a row, the `{}` and service picks, a
    reconnect during the preview, and its three refusals.
- **Phase 8, PR 1 (My standup, My contribution record, How are our services
  doing?).** Confirmed: each brief's pick, preview (the standup's and the
  record's saying the Gateway resolves you; the record's body `{}`, so no
  `personId`) and tab; excellence for this repository's service. On the
  tester's index both briefs resolved through `git config user.email` to a
  person with no GitHub account linked, so they showed no pull requests:
  the GitHub side is a second person record (`asafgolombek`), which is the
  Gateway's identity gap the tabs already state. Not yet checked:
  - `me_person_id` set, and neither identity resolving;
  - excellence for a team and for a service removed since the catalog read;
  - a Gateway note naming `--person`, `--service` or `--team`.
- **Phase 8, PR 2 (the morning briefing, a tour, the people card).** Confirmed:
  *Show Morning Briefing* with a run today, and against a demo Gateway (its
  message); *Show Earlier Briefings…* opening an older run with its not-today
  line; *Show a Tour…* (on Windows both path-carrying steps hidden, as ruled);
  *Show Person* from the palette after *Who owns this?*, from a reviewer row's
  menu and from the pick, with no address on any card; `people.get` timed
  (see `architecture.md`). Not yet checked:
  - a failed and a pruned run, briefing disabled, and never run;
  - a second click inside 10 minutes making no call;
  - a reviewer row clicked after a reconnect, and a direct connected →
    connected swap: `nimbus.socketPath` is read only on connect, so changing
    it does nothing until *Reconnect to Gateway*, which passes through
    *disconnected*.
- **The approvals queue (read-only).** Driven against a real Gateway 12.7.4 on
  2026-12-20. A proposal needs three things: `[mcp_sink]` with `enabled = true`
  and `"action"` in its `kinds` in `nimbus.toml`; a connector whose writes are
  enabled for both doors at a terminal (`nimbus connector writes enable iac
  --wave 4 --workdir <dir>`, then `… --door agent --wave 4 --approve
  iac_terraform_apply`), since without them `describe_actions` lists nothing;
  and an MCP client calling `propose_action` with `actionType` and `summary`
  over `nimbus mcp-server --stdio --agent <label>` (whose `tools/list` does not
  list the capture tools). The demo Gateway refuses both enables
  (`ERR_DEMO_FORBIDDEN`). Confirmed: the item within 25 s of a proposal and one
  notification; *Show* with one waiting going straight to its tab (input
  fenced, both commands as text); *Open in Terminal* typing the command into a
  `Nimbus` terminal without running it; the item going within a minute of a
  decline at the terminal; one summary on connect for two already waiting; the
  quick-menu toggle (off: a new proposal counted with no notification); the
  list with several waiting; a proposal declined while the list was open
  saying it was answered or expired and reopening the list; `$(zap)` in a
  summary shown as text. An `--agent` label allows only lowercase letters,
  digits and hyphens, so a label cannot carry `$(`. Not yet checked:
  - a Gateway without `approvals.list`;
  - the item going after an approval rather than a decline.
- **Who is on call, by service.** Driven against the demo Gateway on
  2026-12-20, from a repository whose remote is a catalog service's, with three
  more services bound to it: one exact by binding, one loose by service name,
  one loose by schedule name, one with no rotation. Confirmed: the line under
  the first three services only (names, *you*, *until*), the two loose lines
  labelled with what they matched, the line opening `On call — <service>.md`
  led by how it matched, *Show Who Is On Call for…* from the palette (this
  repository's services first, *Type a name…*), *No rotation matched* with the
  known names, the binding hint and *Choose Another…*, an incident row with a
  service offering it and opening that service without a pick, the lines going
  on disconnect and coming back on reconnect, and file switches showing the
  lines in about 250–300 ms from the cache. Not yet checked, since the demo has
  none of them:
  - *Nobody on call for…*, a stale source, and *next:*;
  - an incident row without a service offering no entry;
  - no line on a Gateway with no schedule indexed.
- **Signed shares.** Driven against the demo Gateway on 2026-12-21. The demo
  does not refuse the reads, as was expected: it answers with empty lists.
  Confirmed: *Show My Shares* with nothing current, *Show Shares Received*
  with nothing received, and *Verify a Share File* on a JSON file that is not
  a share (a *Not valid* tab with *not a share file*). That round found *Show
  My Shares* naming *Include expired* with no way to reach it when nothing
  was current — the entry lived only in a pick that never opened; the
  message now carries it as a button. Not yet checked, since it needs a share
  on record and no share can be created on 12.7.4 (see the *Gateway asks*
  row): a share opening in its tab; *Verify a Share File* on a real share
  (valid) and on a copy with one character changed (not valid); a received
  share, which needs a paired peer. The owner's real Gateway had none on
  record either (2026-12-21).
- **Share a Session… and record-tab proposals.** Driven in part on 2026-12-22
  against Gateway 12.14.0 on a scratch copy of the owner's data (the demo
  refuses shares). Confirmed: *Transcript*, *Save to a file…* and *1 day*
  bringing up the consent dialog with the right file, *Nothing redacted*, the
  expiry and the preview; *Show full preview* opening its tab; *Don't share*
  ending in *Not shared.* with no file written; and *No sessions to share.*
  once the Gateway had expired the only session. Not yet checked: clicking
  *Share*, which is a person's to click, so also the saved file and *Reveal in
  File Explorer*, the share opening in *Show My Shares* and passing *Verify a
  Share File* (the shares checks above that waited on a share on record); a
  recipe saved as YAML; approving from the full preview's second prompt; the
  modal left open past 120 s (*Not shared.*, nothing answered); a Sessions
  row's entry; and the record tab of an incident with stored, derived and
  unavailable proposals, before and after `nimbus incident remediate`. The UI
  suite drives *Share a Session…* against the fake (approve and cancel, keep
  only).
- **Approvals re-read on `approvals.changed`.** Driven on 2026-12-22 against
  Gateway 12.14.0 on the same scratch copy, with two test proposals made over
  MCP and declined at the terminal. The status-bar item appeared 0.47 s and
  0.49 s after the Gateway answered the proposal, and went 0.47 s and 0.48 s
  after the decline, where the fallback poll is a minute; each proposal raised
  its notification.
- **A tour of the open folder.** Driven on 2026-12-22 against the 12.14.0 demo.
  Confirmed: in the demo's workspace, the two code steps aimed at that folder
  and the `owners` command shown with its Windows path quoted; in a folder
  under no configured root, the refusal and *Show the Whole-Index Tour*, whose
  tab says it is not about the open folder; the path not logged.
- **Browsing extensions.** Driven against the demo Gateway on 2026-12-21:
  *Search Nimbus Extensions…* asks for a query, offers the two places with
  their egress sentences, then says *Extensions are not available on a demo
  Gateway.*; a second run, and *Show Extension Registries*, say so without
  asking anything. Then against the owner's real Gateway 12.7.4 the same day,
  which has no registry of its own: *Show Extension Registries* saying none
  was added and offering `nimbus registry add` to copy, and searches of both
  places answering *No extension matches "github".* — with the *Try "Your
  registries and the public registry"* hint only after the narrower search.
  The public registry held nothing for any query then (`nimbus extension
  search` at the terminal agreed). Tried again later that day, it answered
  `com.nimbus.readwise`: the hits pick, then its tab — two versions, the
  newest scored, the permissions and what that access means fenced, the
  evidence fenced, *No build provenance matches*, the report link, and
  `nimbus extension install com.nimbus.readwise` with no `--registry`, it
  being the public registry. That pass found the quality reading *10000%*: the
  Gateway scores 0–100 and the editor took it for a fraction; it now reads
  *quality 100/100 (7/7)*, as the CLI does. Still unchecked: `--registry` for
  a registry you added, and a verified publisher.
- **Memory and tribal knowledge.** Driven against the demo Gateway on
  2026-12-21: *Show What Nimbus Remembers* says the Gateway keeps no episodic
  memory, twice; *Show Repeated Questions…* shows the status pick on its first
  run, says tribal knowledge is off once a status is picked, and says it again
  on a second run without a pick. Then against the owner's real Gateway 12.7.4
  the same day, with `[memory] episodic = true` and `[tribal] enabled = true`
  set for the check: memory *on*, 90 days, 0 waiting, *Nothing is
  remembered*; after one `nimbus ask --session` turn and 30 quiet minutes, one
  memory, its summary fenced, its session and id, *can be recalled*, and the
  forget lines (a one-turn memory prints the same time twice as its range);
  *Show Repeated Questions…* → *All* saying *No repeated questions.* Not yet
  checked: an address in a summary reading *(an address)*, and tribal counts,
  which need a watched channel with repeated questions.
- **Raw SQL panel.** Driven against the demo Gateway on 2026-12-21, from an
  untitled SQL document: `SELECT count(*) AS n, service FROM item GROUP BY
  service` as a table (the column is `service`; `source` gives SQLite's *no
  such column*, shown escaped); a 700-row recursive query saying *500 of more
  than 500 rows*; `SELECT 1; SELECT 2` refused before any call; `SELECT
  'delete'` refused by the Gateway with the *anywhere* note; `SELECT * FROM
  person` with every `canonical_email` reading *(an address)*; and in
  Restricted Mode the input box opening pre-filled, the newline flattened.
  Nothing is left unchecked.
- **Compare agents.** Driven against the demo Gateway on 2026-12-21:
  *Compare Agents…* pre-filling the question from a selection, the agent pick
  with *Default agent* and two from `nimbus.agents`, and the preview titled
  *Send this to 3 Nimbus agents?*, naming all three, with no *Always send
  here*. The demo has no model, so every agent's section read *Failed: the
  Gateway refused the request.* — each settled on its own. Then against the
  owner's real Gateway 12.7.4 with a local model the same day: three answers
  fenced with their times (1.7–3 s), *Diff Two Answers* asking for one answer
  and then the other and opening a diff, and *Cancel* on the progress saying
  *Stopped waiting…* with no tab. An unknown agent did **not** fail: 12.7.4
  ignores `agent.invoke`'s `agent` — no agent, `oncall` and `no-such-agent`
  each answered from the same prompt (1,008 tokens in, same model) — so on
  that Gateway every column is the default agent, and *Ask*'s
  `nimbus.askAgent` likely does nothing either. On 2026-12-23, against Gateway
  12.14.0 with a local model, *Default agent*, `devops` and `no-such-agent`:
  *Answered by the `devops` agent*, *The Gateway has no agent named
  `no-such-agent`, so its default agent (`nimbus`) answered*, and the sentence
  above the answers naming the two that came from `nimbus`.
- **Workflow authoring.** Driven against the demo Gateway on 2026-12-21:
  *Open Workflow as JSON…* → *New workflow…*, saved from the title-bar button
  (the modal said new, 1 model step); reopened (carrying `basedOnUpdatedAt`),
  changed and saved twice from the same tab (each modal said replace and named
  the schedule; neither was refused as stale); a `prompt:` step refused before
  any call; the same text saved again reading *No changes to save*; *Delete
  Workflow…* from the row's menu emptying the view; and in Restricted Mode a
  saved `.json` file refused and an untitled one saved. Not yet checked: a
  saved workflow run (the demo has no model).
- **Standing approvals.** Driven against the demo Gateway on 2026-12-21, which
  has no rules: the *Standing approvals* and *Suggestions* groups loading on
  expand as *No standing approvals* and *No suggestions*, and *Show Standing
  Approvals…* saying there are none. Then against the owner's real Gateway
  12.7.4 the same day, with one rule the owner approved at the terminal on a
  saved, never-run workflow whose one step adds a GitHub label: *Show
  Standing Approvals…* listing it *live · 0 of 1 actions · expires tomorrow*;
  its tab naming the four input fields as *a fixed value*, no pinned value,
  *This rule has not fired*, and show/pause/revoke/audit lines; revoked at the
  terminal, the pick reading *revoked* and the tab dropping the pause and
  revoke lines; the *Standing approvals* group listing it, revoked. Not yet
  checked: fires (the rule never ran), *Suggestions*, and opening a rule
  revoked between the list and the click.
- **The day briefs in chat.** Not yet driven in a real editor: Antigravity has
  no VS Code Chat view, so `@nimbus` needs VS Code itself. In the Chat view,
  against the demo Gateway, check:
  - `/oncall`, `/oncall <service>` and `/oncall incident <index item id>`
    answering in the turn, after a progress line, with the egress footer;
  - `/standup 3d` and `/excellence service <id> 7d` answering, and
    `/standup 2d` answering with the usage line and no footer;
  - an undeclared service offering *How are our services doing?* as a button;
  - stopping a turn while the brief waits leaving nothing printed after;
  - `/oncall` with no incident assigned reading the palette's sentence, never
    the Gateway's `--service` advice.
- **More of an incident.** Driven against the demo Gateway on 2026-12-21, which
  has one incident with one version, no cleared finding and no cascade: *Show
  an Earlier Timeline…* saying the incident has only one version, *Show Open
  Cascade* saying there is no cascade, and *Show Incident Findings, Cleared
  Too* opening with *No findings*. A real install is needed for an earlier
  version's tab, cleared findings under `## Cleared`, and a real cascade group
  (its tab was driven on 2026-12-23 only on groups built with the Gateway's own ranking code).
  The owner's real install had no
  incident source connected on 2026-12-21 (no PagerDuty, Sentry, Monte Carlo
  or Bigeye; Jira fails to sync), so these need a Gateway that has one.
- **Search in *Show Person*.** Driven against the demo Gateway on 2026-12-23: the
  search box opening at once with nobody met, eight matches by name, the picked
  card, and a search nobody matches, with no query in the log. Not yet checked:
  the search item above people already met, a match on an address, and 25 or
  more matches.
- **Cost of a service.** Driven against the demo Gateway on 2026-12-21.
  Confirmed: the line under `payment-service` reading *Cost (14 days): $3,040 ·
  +20.6% vs the 14 days before* with *latest days provisional* (no icon: the
  panel draws none, see `architecture.md`); the line opening `Cost —
  payment-service.md` with the movers table, the deploys near the spike with
  their pull requests, the gaps and the sources; *Show Cost of a Service…*
  listing this repository's service first, *Type a name…* with `checkout`
  labelled a product, a typo giving *Nimbus has no cost lines for chekout.*
  and *Choose Another…* reopening the pick (it keeps the period already
  chosen), `checkout-web` reading $0.00 (0.0%), and each period; the line
  going on disconnect and coming back on reconnect. On that reconnect the
  demo was re-seeding, its catalog read came back empty and was cached, so
  the Service section read *No service in the catalog* until *Refresh
  Services* — a demo restart, not a case a running Gateway meets. Not yet
  checked: a cold read longer than 2 s leaving the line out until the
  cache's repaint. On the owner's real Gateway 12.7.4, which has no cost data
  imported, *Show Cost of a Service…* for `payment-service` said *no cost
  lines … in the last 14 days or the period before* — `cost.why` answers that
  case with the same `empty` result as a service with no lines, so the editor
  cannot say that nothing was imported, as the CLI does.
  On 2026-12-23, on the demo of Gateway 12.14.0: a rise of 13.5% showed no
  spike; with the earlier total lowered by a test proxy to make it 25%, the
  line read *spike 21 Dec · deploy near it: acme/payments#336 (prod, 21 Dec) ·
  latest days provisional*, preferring the spike day's deploy to one the day
  after, and opened the tab.
- **Incidents as they are assembled.** Driven on 2026-12-23 on the demo of
  Gateway 12.14.0 through a logging proxy that sent `incident.assembled` in the
  Gateway's envelope: three events within half a second gave one re-read about
  500 ms after the last; two while the view was hidden gave none, then one when
  it was shown; hiding and showing it again gave none. The demo itself sent no
  event, because its records were already up to date (`incident.assemble`
  answered `unchanged`), so an event from a real assembly is not yet checked.
- **Package history.** Driven on 2026-12-23 on the demo of Gateway 12.14.0,
  which holds no dependency data, so a proxy answered for `lodash` with the reply
  the Gateway's own code produced (`test/unit/fixtures/deps-audit-history.json`).
  Confirmed: the box pre-filled with `lodash` on its line of a `package.json` and
  empty on a script's line, the whole tab, and `left-pad`, answered by the demo
  itself, giving the *no version history* message. Not yet checked: the editor
  menu entry, and a history from a real index.
- **Schedules, advisory status and incident debt.** Driven against the demo
  Gateway on 2026-12-21, with a query-only workflow saved there for the run by
  `nimbus --demo workflow save f5-weekly --file <steps> --schedule "0 8 * * 1"`
  (a model step cannot be scheduled: `ERR_SCHEDULE_MODEL_STEP`; a query step
  needs `label` and `query: { service, type, select, limit }`) and deleted
  after. Confirmed: the *Schedules* group's row reading `f5-weekly · next Mon
  28 Dec 08:00` and opening `Workflow schedules.md` (a row opens on a real
  mouse click; a synthetic DOM `click()` only selects it); the delete and save
  modals naming `0 8 * * 1 (Asia/Jerusalem)`; with `nimbus --demo incident
  advisory on`, the Incidents view's first row *Advisory mode is on:
  remediation is refused* after a refresh, the record and timeline tabs keeping
  both command lines and adding the sentence, and, after `off`, the next
  timeline tab without it and no view reload; *Show Incident Debt…* for each
  window, all accepted, the demo answering `none` (1 incident scanned, 0 roots)
  with one gap. The gap line showed the Gateway's category code
  (`pr_files_unknown`) before its detail and now shows the detail only, as the
  CLI does. The demo never fires a schedule (its next fire stays in the past),
  which showed the *due now* row.

  The rest, the same day. A **blocked scheduled run**, on the owner's real
  Gateway 12.7.4 with the owner's approval: a workflow of a query step and a
  `jira_comment_add` write step (input `{ "const": … }` bindings, on an issue
  key that does not exist), scheduled `*/5 * * * *` (the Gateway refuses more
  often than every 5 minutes), fired and came back `blocked_on_approval` with no
  write service switched on; the row read `f5-blocked · waiting for you at Post
  a comment` with a warning icon, and the tab the step and `nimbus workflow
  resume <run>`. The tab printed the raw status (`blocked_on_approval`); it now
  reads as words. The run was discarded (`resume <run> --discard`), the workflow
  deleted before its next fire and the Gateway stopped. An **older Gateway**: a
  scratch proxy in front of the demo answering `-32601` for
  `workflow.scheduleList`, `incident.advisory` and `incident.debt` and passing
  the rest — the Schedules group and *Show Workflow Schedules* saying the
  Gateway does not list schedules, no advisory row and no advisory sentence in
  the record tab, debt asking for a window once and then saying the Gateway has
  none, the second run saying so with no pick; each method refused exactly once
  per connection. **Debt with symbols**, against the 12.14.0 demo
  on 2026-12-22: *Last 90 days* listing `refunds.ts`'s three symbols, each with
  2 incidents, their titles and *Last touched 50d ago*, and *Last year*
  `schedule.ts`'s three, 220 days untouched. **Go to Incident Debt Symbol…**, on the
  same demo on 2026-12-23: *Run Show Incident Debt first.* before a result; the
  offer after the tab, its button and pick opening `schedule.ts` at a symbol;
  the command opening `refunds.ts` at `issueRefund`'s declaration after the
  Gateway stopped; and, in a window without those files, no offer and a message.
- **Approvals inside a streamed answer.** Driven on 2026-12-23 with the client's
  `consent.request` stream route built in, against a scratch proxy that played
  `engine.askStream` and named the stream on each request: one approval drawn once
  in the focused Ask panel, answered once, and the reply going on; two at once,
  each answered on its own card; *Stop* clearing the card and the pending count
  with nothing sent. Repeated the
  same day with client 0.33.0 and no proxy, against a Gateway built from `main`
  after 12.15.1, demo-rooted in a scratch folder, whose own planner raised a
  `file.move` approval (only the model behind it was a stand-in): refused and
  approved from the panel's card, and refused from the notification when another
  tab had focus, each asked once. Not yet checked: a tool finishing its work after
  the approval, since the file tool could not start in that relocated folder.
- **The briefing notice.** Driven on 2026-12-23 against the 12.14.0 demo through a
  scratch proxy that sent `briefing.ready` and answered `briefing.latest` and
  `briefing.status`, which the demo refuses: with `nimbus.briefing.notify` off, no
  notice; turned on without a reload, two events in a row raising one notice;
  *Show* opening the briefing's tab; and nothing from the event in the log. Not
  yet checked: the event from a real scheduled run.

## Conventions

TypeScript **strict**, **no `any`** (use `unknown` for external data). Log via
the output channel, never `console` (Biome's `noConsole` fails the lint in
`src/`; it is turned off for `test/` and `scripts/`, where console output is the
interface). The full rule set is in [`biome.json`](../biome.json); the editor is
set up to format with Biome on save via
[`.vscode/settings.json`](../.vscode/settings.json).
