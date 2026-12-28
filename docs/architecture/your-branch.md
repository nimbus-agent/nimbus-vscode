# Your branch

Part of [Architecture](../architecture.md).

The branch watcher (`src/branch/watcher.ts`) turns "the branch I am on" into
one `BranchState` that the view, the status-bar item and the notifier all read.
The decisions it rests on:

- **Local reads only.** A tick is `items.resolve` for the PR and for the latest
  CI run, `index.queryItems` for that run's conclusion, and `items.reviews` for
  the PR's comments — all against the local index. Nothing reaches a forge or a
  model, so none of it is gated, and the data is exactly as fresh as the
  connectors' last sync. Every surface says *checked* (when the extension last
  read the index) or *updated* (the run's own `modified_at`, when it last
  changed), never "now" — and never *synced*, since neither is the time the
  connector synced.
- **Cadence.** A tick runs when the connection changes (which also clears the
  *Gateway too old* / *reviews forbidden* latch and re-baselines the notifier),
  when the git API first resolves or opens a repository, when a repository's
  branch or its chosen remote's fetch URL changes — `onDidChange` fires on every
  working-tree update, so `src/activation/branch-live.ts` compares those two values before
  ticking — on an active-editor change that lands in a different repository
  (or while the watcher is idle), on a `nimbus.branch.*` setting change,
  on *Refresh*, after *Sync Branch Now*, and on a timer: 60 s while the run is
  `running`, 5 min otherwise. Ticks for the same repository and branch coalesce;
  a result for a branch the user has since left is dropped. The watcher
  publishes (`onChange`) only when the state changed (`checkedAt` aside), and
  separately signals every completed tick (`onTick`): the view and the
  status-bar item re-render on that, so their *checked* / *updated* ages move
  even when nothing else did, while the notifier stays on `onChange`. A read
  failure that was not superseded also goes to the connection manager's
  `noteTransportFailure`, like the other polls, so a dead socket reconnects.
- **The build is a push, not a run.** One push starts several workflow runs
  (CI, CodeQL, a CLA check, a title lint), all `ci_run` candidates of the same
  branch, and `items.resolve`'s `match` is just one of them — a real check found
  it was the CLA run on a branch and CodeQL on `main`. So `chooseRun`
  (`src/branch/ci.ts`) reads the branch's candidates in the newest one's
  service — a branch lookup lists at most 5 — one `queryItems` per distinct
  `modified_at` with
  `sinceMs = untilMs` (`limit: 50`) — never one window spanning them, since
  `queryItems` has no repository filter and other repositories' runs in between
  fill the page — matching each candidate's `id` against `indexPrimaryKey` (the
  composite `service:external_id`; `IndexedItem.id` is only the bare external
  id), and keeps the runs on the commit of the newest run that names one
  (`rawMeta.headSha`): on `main` the newest runs were skipped CLA runs a bot's
  PR comment had set off, which must not hide the merge's build. When all 5
  are on that commit the push may have more runs than the lookup listed, so
  the 10 minutes before the oldest are paged through (`limit: 100`, at most 5
  pages) for runs whose `rawMeta.headSha` and `rawMeta.repo` match — the only
  repository filter there is. The build's
  conclusion is the worst among them — `failure`, then `running`, then
  `cancelled`, then `success` — and the run carrying it is the one shown,
  linked and notified about. A conclusion the extension does not recognise
  (`skipped`, `neutral`) is left out unless nothing else is known, which reads
  `unknown`: never final, so never a notification. Without a `headSha` (a
  Gateway or client that predates it) the newest run stands alone. No workflow
  is named: which one is "the build" differs per repository, and a failed CLA
  or lint run is a red push on the forge too. `rawMeta` reaches the editor only
  from `@nimbus-dev/client` 0.24.1: 0.24.0's validator dropped it, so every
  real run read `unknown` while the unit tests, whose fake returned `rawMeta`,
  passed.
- **Draft state is GitHub's, read like a run's conclusion.** `RefCandidate` has
  no draft flag, so `draft.ts` reads the PR's own item with one
  `index.queryItems` at exactly its `modified_at` and takes `rawMeta.draft` —
  only the Gateway's GitHub connector stores it, so the read runs only for a
  GitHub remote. A missing flag is unknown, never *ready*. The watcher caches one
  entry, keyed on the PR's id and `modified_at` (converting a draft updates the
  PR), cleared on reconnect; a failed draft read is logged, not cached, and
  never fails the tick. *draft* is not shown on a closed or merged PR, since
  GitHub keeps the flag on a closed draft.
- **No automatic sync.** `connectorSync` runs only from *Sync Branch Now*. It
  resolves when a sync *starts*, so the command polls `connectorStatus` every
  2 s, for at most 60 s, until the connector stops syncing or its `lastSyncAt`
  advances (when the baseline `connectorStatus` read failed there is nothing to
  compare against, so only the status counts), then ticks; past the bound it ticks anyway and says which
  connectors are still syncing. Which connectors: the PR's and the run's,
  deduplicated, plus the forge's CI companion (`github` → `github_actions`)
  when no run has been seen and that companion is configured — configured
  meaning not `not_configured`, since `connectorListStatus` lists every known
  service.
- **Third-party data.** PR, run and comment URLs open only when they parse as
  `http:` or `https:`; a comment's path opens only when it is relative, has no
  `..` and resolves inside the repository (`src/branch/safety.ts`). `openUrl`
  re-parses the link it is handed. The walkthrough's commands take only a
  thread key, looked up in the current snapshot, so no command trusts a path or
  URL from its arguments. The notifier ignores a
  state carrying a read error, so a failed first read never becomes the
  baseline that makes the next good read announce an old run.

- **Which repository.** The one containing the active file (`repoContaining`).
  When focus moves to an untitled, virtual or diff editor the watcher keeps the
  last repository it resolved, since `repoContaining` cannot choose among
  several without a file. The first repository is the fallback only when none
  has been resolved yet (at startup, or while the active file sits outside
  every repository) or the remembered one has since closed; either can happen
  with an editor open.
- **An older Gateway is a state, not an error.** A `-32601` from `items.resolve`
  or `items.reviews` (a Gateway before Phase 8.5) latches *this Gateway is too
  old for Your branch*, and `ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT` (a connection
  that did not declare `editor`) its own state; the watcher stops polling until
  the next reconnect clears the latch.
- **Threads, not comments.** An entry with no `inReplyTo` is a thread root; a
  reply follows its chain up to the root, and replies nest in the card, not as
  rows. A reply whose parent is outside the returned window (the newest 500)
  roots a thread of its own, and a chain that loops makes the starting entry its
  own root, so nothing is dropped. A comment carries no link to the review it
  belongs to and the client gives no current-user identity, so a row names its
  author, never "you", and shows no verdict: verdicts appear once, on the
  *Reviews* row, as each reviewer's latest review.

**What it does not do, and the shapes it rejected.** It never posts a reply or
resolves a thread: no Gateway call writes to a forge for the editor (that waits
on the Gateway's platform layer, roadmap *N19*), and the owner chose *draft and
hand off* over integrating the GitHub Pull Requests extension. It cannot know
whether the forge marked a thread resolved (the Gateway does not record it;
GitHub exposes it only over GraphQL), so the local mark is *handled* and never
claims more. CI is a run's overall conclusion only; the index holds no step
progress. On a branch with no indexed PR it does not call `itemsFetch`, which
needs a URL the branch does not have; *Sync Branch Now* is the remedy. Two other
shapes were weighed and rejected: putting the whole surface inside the ambient
context panel (the walkthrough would work only while the panel is open, the
panel is per-file while this is per-PR, and every action would cross the
webview allowlist), and native comment threads through the Comments API (every
comment would show twice beside the GitHub Pull Requests extension, and its
reply box implies posting). A host-side watcher was needed either way, because
the panel collects nothing while hidden and the build notification must not
depend on it.

## The review walkthrough

*Next* / *Previous Review Comment* step through the PR's review threads in the
editor: the file opens, the line is selected and highlighted, and a hover card
shows the thread. The decisions:

- **A two-part hover.** One `MarkdownString` has one trust level, and the card
  mixes reviewer text — untrusted, third-party — with command links. So
  everything a reviewer wrote (names, paths, bodies, replies) goes into an
  untrusted part through `appendText`, which escapes it: a body carrying
  `[x](command:…)` renders as text, never a link. The actions part holds only
  links built from constants plus the thread key, and is trusted for exactly
  the walkthrough's commands (`isTrusted: { enabledCommands }`), with HTML off.
- **Handled is local.** *Mark handled* writes to `workspaceState`, keyed by
  service, PR and thread root; it is never sent anywhere and never claims the
  forge's resolved state — the word is *handled*. The mark stores the thread's
  entry ids (root and replies) and its last activity, both as **the clicked
  surface last showed it**: the walkthrough's card or fallback document, or the
  view's rows (`shown.ts`, looked up on the host by key — a card link carries no
  ids, since a forged partial list would hide a reply). The palette names no
  surface, so it takes whichever of the two showed the thread with the later
  activity: a reply already read in the tree must not re-open the thread the
  moment it is marked. Any entry not in that
  set re-opens the thread, shown as *new reply since you handled it*, however
  late the index picks it up and whatever its timestamp says — including one
  that lands between the card rendering and the click. A snapshot from a PR that
  is no longer current marks nothing. A deleted entry does not re-open. Marks
  stored before the id set existed hold only the last activity and keep the
  timestamp rule (newer re-opens); they are written back as the bare number
  they were, since every mark and unmark rewrites the PR's whole map. A stored
  entry that does not parse — an empty or over-long id list included — is
  dropped, so that thread reads as unmarked.
- **Show handled is workspace state, not a setting.** It is a view toggle, kept
  per workspace like the marks and mirrored to the `nimbus.branch.showingHandled`
  context key for the title-bar button.
- **No keybindings.** The commands are in the palette and the view; a default
  chord would collide with someone's, and is the user's to add.
- **No HEAD-SHA drift check.** A comment's line is from the PR's version of the
  file; `RefCandidate` carries no head SHA to compare against the checkout. The
  card says the line may have moved when the line was clamped, the buffer is
  dirty, or the file has staged or unstaged changes. The review actions' payload
  carries the same note on the same conditions — an unsaved edit is read off
  `workspace.textDocuments` (`dirty.ts`: `file`-scheme documents only, never a
  `git:` or diff side), never the disk — except the clamp, which the code
  excerpt reports for itself.
- **Conversation threads open as read-only source.** A thread with no file (or
  whose path is refused, or missing from the checkout) opens as a read-only
  plain-text document (`Review thread.txt`), never markdown — no rendered
  preview and no markdown link provider over a reviewer's words, a deliberate
  departure from the design's wording for the same trust reason as the hover —
  plus a Quick Pick of the card's actions.
- **Bots get their own group, last.** A thread whose root author is a
  `<name>[bot]` account (CodeRabbit, Sonar, Dependabot) goes into a *Bots* group
  after the people's file groups and *Conversation*, its row naming the file
  since it left the file group, and the walkthrough reaches the bots only after
  every person's thread. Nothing is hidden or uncounted: a bot's inline note can
  be a real finding, and the count, the marks and *Next* all still include it.
  A person's reply does not move a bot's thread; only the root author counts.
- **The blame hover yields.** Exactly where the review card answers — the
  active step's line — the blame peek makes no call; on any other line, or once
  the step moves on or is cleared (a branch or PR change, or the thread leaving
  the index), blame answers as before. Closing the step's editor drops only the
  highlight, not the step: reopen the file and the card is still on that line.

## The review actions

*Suggest a fix* and *Draft reply* (`src/branch/review-context.ts` for the
payload, `review-commands.ts` for the commands) are the one place *Your branch*
reaches a model, under the gate's `"review"` kind with one skip key for both.
The decisions:

- **The thread is quoted, never obeyed.** The PR title and the thread go in one
  block introduced as third-party text, fenced with backticks one longer than
  the longest run inside it, so a reviewer's own fence cannot close it. Paths
  that land in a header have their control characters flattened.
- **12,000 characters a thread, newest replies kept.** Over the budget, the root
  and the newest replies that fit stay, and a note between them counts the
  older ones dropped; a root longer than the budget is cut and every reply
  dropped. A reply answers the latest point, so that is what survives.
- **A fix replaces eleven whole lines.** The comment line and five either side
  are sent as their own block — "the lines to replace" — inside forty-one lines
  of context, and the reply is spliced over exactly those lines. A reviewer's
  point rarely fits one line; letting the model rewrite all forty-one invites
  unrelated edits. The model is never asked to count lines inside the context.
- **A fix needs a line anchor.** Only a thread on a line of a path inside the
  repository (`stepAnchor` → `line`), and not an `isSecretPath` one, offers
  *Suggest a fix* on its card and its row (`contextValue` gains `.fixable`);
  the palette refuses anything else with a message. A file-level or
  conversation thread can still be answered with *Draft reply*.
- **Nothing a reviewer names is read unchecked.** Every read goes through
  `stepAnchor` (`safeRepoPath`); a refused path is never read and never named
  in a prompt or the manifest. An `isSecretPath` file is never read for a
  payload (*Suggest a fix* refuses; *Draft reply* sends the path only, and the
  preview says *possible secret · code not sent*); a file containing a NUL is
  treated as binary the same way. VS Code will not open a binary file as text,
  so a NUL check on the text never sees one in a real editor: when the editor
  refuses a file, its first 8,000 bytes are read from disk for a NUL (git's
  own test), and the step, the refusal and the preview say *binary* rather
  than *not in your checkout* or *could not be read*. `safeRepoPath` checks the path as written, so
  before any read both the file and the repository root are resolved through
  `realpath`: a symlink leading out of the repository is refused, and the
  resolved path is checked with `isSecretPath` too.
- **The diff is checked against the file.** As with the diagnostic *Suggest a
  fix*, the file is read before the request and again after the reply, and a
  change in between refuses the diff. A context that had to be truncated
  refuses too, since the region to replace might have been cut. The reply must
  carry a fenced block, closed by a fence at least as long as its opener (so a
  fence inside the code does not end it); prose alone opens no diff. The block
  is always spliced over the region — never treated as a whole-file rewrite,
  since the model never saw the whole file. In a CRLF file
  the reply is converted to CRLF, including the `\r` the replaced region ends
  with.
- **Draft and hand off.** The draft opens as an untitled Markdown buffer named
  for the reviewer, and *Copy and open on GitHub* (the label follows the
  forge) copies it and opens the comment, or the PR, only if the link is
  http(s). Nothing is posted by the extension.
- **A model call may take two minutes.** `@nimbus-dev/client`'s transport
  gives up on any request after 30 s, and `agentInvoke` then took no timeout of
  its own, so a slow model reply failed even though the Gateway was fine: a cold
  local model sits near that line, and the Gateway's cloud fallback took 94 s.
  The one knob is `requestTimeoutMs` for the whole connection, so
  `openEditorClient` sets it (#153): 120 s at first, now 135 s, so that the
  Gateway's refusal of an unanswered 120 s approval prompt arrives before the
  client gives up. The cost is that a Gateway that hangs,
  rather than closes, makes any request take that long to fail. A second
  connection only for model calls was rejected as more lifecycle code to work
  around a missing option; the clean fix is a per-call timeout in the client
  (which `agentInvoke` now takes, as `timeoutMs`).

## The real-editor pass

*Your branch* was driven end to end on 2026-12-08 in an Extension Development
Host (Antigravity IDE 1.107, a fresh profile) against Gateway 12.3.0 and a
throwaway fixture PR (#148, since closed). It confirmed `rawMeta.conclusion` on
real `ci_run` items, the view and the status-bar item, *Sync Branch Now*,
stepping, the hover card's trust split (an injected `command:` link and HTML in
a reviewer's body stayed text), the file-less thread's read-only document and
Quick Pick, handled marks and their re-opening, the drift note on an unsaved
edit, the `"review"` gate's modal and *Show full text*, a cancel sending
nothing, the fix diff leaving the file untouched, and the draft's *Copy and
open* copying the edited text. It found, and #152 / #153 fixed:

- **A relabelled row lost its expansion.** Without a `TreeItem.id`, VS Code
  keys a row by its label and position, and *Comments (N of M left)* changes
  with every mark, so marking a thread collapsed the group. `SidebarItem`
  gained an optional `id`, forwarded by `toTreeItem`; every *Your branch* group
  and thread row carries a stable one.
- **The build said its state twice.** The Gateway's run title already ends
  ` — success`; `runTitle` drops a trailing ` — <run state>` (only known state
  words, so any other dash in a title stays).
- **A bot row previewed `<!-- … -->`.** The preview is now the first line with
  text past any HTML comments.
- **The 30 s timeout** above.

A second pass the same day, on a fixture PR (#156) with threads on a
secret-named file, a binary file, a file the local checkout turned into a
symlink leading out of the repository, and an old indexed line, drove the rest:
the build-finished notification (a run seen *running*, then final), the blame
hover yielding on the step's line only and answering there again once the step
moved on, and all three refusals (no code from any of the three files reached
a payload). It found three more, fixed in #157: the running title's
` (in_progress)` suffix, which `runTitle` now drops too; the notification
repeating the title's state; and a binary file described as missing or
unreadable (the `looksBinary` read above).

Still not driven: a GitLab or Bitbucket remote with an indexed merge or pull
request, so their `metadata.repo` forms are unconfirmed against a live index.

The Phase 1 polish (the draft label, handled marks as entry-id sets, the
unsaved-edit drift note) was driven on 2026-12-14 against Gateway 12.7.4: a
non-draft PR showed no draft label, marking a thread handled took the count
from *5 of 5 left* to *4 of 5*, and an unsaved edit put *may have moved* on the
walkthrough card. Two shapes were rejected for it: asking for `draft` on
`RefCandidate` (a client release for one word), and tightening the handled
timestamp rule instead of storing ids (the client exposes no per-entry index
time, and no timestamp closes the render-to-click race). A second pass
that day converted a draft to ready. Not driven: a new reply re-opening a handled
thread.
