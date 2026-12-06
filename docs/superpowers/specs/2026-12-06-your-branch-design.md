# Your branch: PR comments and CI from the editor — design

> Working document (see CLAUDE.md, *Design specs and implementation plans*):
> deleted once this ships, after its durable content moves to
> `docs/architecture.md` and `docs/ROADMAP.md` (the CHANGELOG is Release
> Please's, written from PR titles — never hand-edited).
>
> Agreed with the owner 2026-12-06. Grounded in gateway `main` `28ddc7cef` and
> `@nimbus-dev/client` 0.24.0 (this extension's pin).

## Intent

The owner leaves VS Code mostly to **read the review comments on their pull
request**, and secondarily to **watch CI**. This phase removes both trips:

1. **Comment walkthrough.** A *Next comment* button steps through the comments
   on the current branch's pull request. Each step opens the file at the
   comment's line, shows the comment and its replies there, and offers a
   suggested fix (a diff) and a drafted reply. Replying and resolving happen on
   the forge: the extension drafts and hands off.
2. **Build state.** The current branch's latest CI run in the status bar, and a
   notification when a run finishes — at the Gateway's normal sync pace, plus a
   *Sync now* button for when the user wants it sooner.

It is Phase 1's *Your branch* and *Reviews you received* in
[`docs/ROADMAP.md`](../../ROADMAP.md), now exact rather than best-effort since
Nimbus Phase 8.5 shipped.

## Goals

- From any file, the user can walk every review comment on their branch's open
  PR, landing on the code each one is about.
- Each comment offers *Suggest a fix* (a diff the user applies) and *Draft
  reply* (text the user posts), both behind the pre-flight gate.
- The user can mark a thread *handled* locally so the walkthrough skips it.
- The branch's latest build state is visible at a glance and announced when it
  finishes, with no step the user must remember to take.
- Everything says how old it is.

## Non-goals

- **Posting a reply or resolving a thread.** No Gateway call writes to a forge
  for the editor; that waits on gateway Phase 19 (roadmap *Phase N19*). The
  owner chose *draft and hand off* over integrating the GitHub Pull Requests
  extension.
- **Knowing whether a thread is resolved on the forge.** The Gateway does not
  record it (GitHub exposes it only over GraphQL). The *handled* mark is local
  and never claims otherwise.
- **Step-level CI progress.** The index holds a run's overall conclusion only.
- **Extra syncs on the user's behalf.** Owner ruling: the notification arrives
  at the Gateway's pace; only an explicit *Sync now* triggers a sync.
- **`itemsFetch` on a lookup miss.** It takes a URL, and a branch with no indexed
  PR has no URL to give it. *Sync now* is the remedy instead. (This retires the
  roadmap's open question about gating `itemsFetch`, for this phase.)
- **Native comment threads (Comments API).** Rejected — see *Approaches*.
- **Pre-review brief, approvals queue.** Not typed by the client (roadmap Part 2).

## Anti-goals (would make this a failure even if it works)

- Implying a comment is resolved, or a build is current, when the extension
  cannot know it.
- Rendering reviewer text as trusted markup — it is third-party content.
- A model call that bypasses the pre-flight gate, or an applied edit.
- A background loop that makes network requests the user did not ask for. All
  automatic reads are local-index reads.

## Constraints (from the code and the Gateway)

- **IPC through the typed client only.** Methods used: `itemsResolveRef`,
  `itemsReviews`, `queryItems`, `connectorSync`, `agentInvoke` (through
  `src/egress/gated-client.ts` only).
- **`itemsResolveRef` needs `repo` and, for a PR, `service`.** The Gateway
  matches `metadata.repo` exactly and the PR's repo form is host-specific. For a
  `ci_run`, `service` is optional (any-service query).
- **A CI candidate carries no state.** `items.resolve` returns `id, service,
  type, title, url, modified_at, branch` for a `ci_run` — not its conclusion.
  The canonical `conclusion` (`success | failure | cancelled | running |
  unknown`, gateway `connectors/ci-run-meta.ts`) lives in the item's metadata.
  It is read with `queryItems({ services: [svc], types: ["ci_run"], sinceMs: t,
  untilMs: t, limit: 50 })` where `t` is the candidate's `modified_at`, then
  matching the candidate's `id` against `indexPrimaryKey` (the composite
  `service:external_id`; `IndexedItem.id` is the bare external id) and reading
  `rawMeta.conclusion`. **Builder must verify** that
  `rawMeta` carries the canonical keys; if not, fall back to showing the title
  (which embeds the conclusion for GitHub Actions) and record a client/gateway
  ask: return `conclusion` from `items.resolve` for a `ci_run`.
- **Reviews bounds** (`itemsReviews`): newest 100 reviews (`reviewsTruncated`)
  and newest 500 comments (`truncated`), oldest first; only the owner's 20 most
  recently updated open PRs per forge are refreshed; a new comment can take a
  sync interval or more to appear. Comment `line` refers to the PR's version of
  the file and may be `null`.
- **The context panel collects nothing while hidden**, so the CI notification
  cannot live there. It needs a host-side watcher.
- **`vscode` import discipline:** new `vscode` surface goes in a `real-*.ts`
  adapter. This phase adds one (`src/branch/real-branch.ts`), making nine
  importing files; CLAUDE.md's count is updated with it.
- **The egress gate.** A new kind adds to `EgressKind`; CLAUDE.md's "eight"
  becomes nine, and `test/unit/egress-choke-point.test.ts` keeps the rule that
  only `gated-client.ts` touches `agentInvoke`.
- **Hover trust.** The blame hover sets `isTrusted = true` because every byte is
  built from typed fields. This hover embeds reviewer text, so it must **not**:
  use `isTrusted: { enabledCommands: [...] }` with only this feature's commands,
  `supportHtml` off, and the comment body escaped (rendered as plain text, not
  markdown).

## Approaches considered

All three share a **host-side branch watcher**, because the build notification
must work while the context panel is hidden.

- **A. A "Your branch" sidebar view plus a hover card at the line** —
  **chosen.** A tree view lists the PR, verdicts and comments by file; *Next* /
  *Previous* steps through it, opening the file, highlighting the line and
  showing a hover card with the comment and action links. Fits the existing
  `createDataView` views (Workflows, Connectors) and the blame hover's command
  link; works whether or not the panel is open. Cost: a ninth sidebar view.
- **B. Everything inside the context panel** — no new view, but the walkthrough
  works only while the panel is open, the panel is per-file while this is
  per-PR, and every action crosses the webview allowlist. Rejected.
- **C. Native read-only comment threads (Comments API)** — most familiar look,
  but duplicates every comment when the GitHub Pull Requests extension is
  installed, collides with the *no second PR viewer* non-goal, and its reply box
  implies posting. Rejected.

## Design

### 1. Branch watcher (`src/branch/`, pure, plus the adapter)

- **Which repository:** the one containing the active editor, via
  `repoContaining` (as the context panel does); with no editor, the first.
- **Forge and repo from the remote.** The `upstream` of the current branch, else
  `origin`, else the first remote. `GitApiLike` gains the remotes'
  `fetchUrl` (read off `repository.state.remotes` in `real-git.ts`). A pure
  `parseRemote(url)` maps SSH and HTTPS forms to `{ service, repo }`:
  `github.com` → `github`, `owner/name`; `gitlab.com` → `gitlab`, full group
  path; `bitbucket.org` → `bitbucket`, `workspace/repo`. A setting
  `nimbus.branch.forgeHosts` (object, host → `github | gitlab | bitbucket`)
  covers GitHub Enterprise and self-hosted GitLab. **Builder must verify** each
  connector's `metadata.repo` form and the exact `service` ids against the
  gateway before trusting this table. An unrecognised host yields a clear
  "this remote's host isn't a forge Nimbus indexes" state, not an error.
- **What it reads, each tick:** `itemsResolveRef({ branch, repo, service,
  type: "pr" })` → the PR (`match`, open first); `itemsResolveRef({ branch,
  repo, type: "ci_run" })` → the latest run, then its conclusion (see
  *Constraints*); `itemsReviews(pr.id)` only when the PR's `modified_at`
  changed or the view asks.
- **When:** on activation once connected, on branch change, on reconnect, on
  *Refresh*, after *Sync now* finishes (see §5), and on a timer — 60 s while the
  latest run is `running`, 5 min otherwise. Every tick is local-index reads
  only. Detached HEAD → idle with a stated reason.
- **Output:** one immutable `BranchState` (repo, branch, PR or why none, run
  and conclusion or why none, reviews if loaded, `checkedAt`) published to
  subscribers: the view, the status-bar item, the notifier, the panel row.
- **Coalesced and fenced** like the context panel's controller: a tick in
  flight is not doubled, and a result for a branch the user has since left is
  dropped.

### 2. "Your branch" view (`nimbus.branchView`)

A `createDataView` tree in the Nimbus container:

```
Your branch: feat/login-retry                        [Sync now] [Refresh]
├─ #142 Retry login on 503 · open · checked 2m ago     → opens the PR
├─ ✗ CI: build (failure) · 4m ago                      → opens the run
├─ Reviews: alice ✓ approved · bob ✎ changes requested
└─ Comments (5 of 7 left)                [Next comment] [Show handled]
   ├─ src/auth/login.ts
   │  ├─ L42 bob: "This retries forever on 401…" (2 replies)
   │  └─ L88 alice: "nit: name this backoffMs"
   ├─ src/auth/retry.ts
   │  └─ L10 bob: "Why not reuse withRetry?"
   └─ Conversation
      └─ bob: "Can you add a test for the 503 path?"
```

- **Threads, not comments:** an entry with `inReplyTo: null` is a thread root;
  replies nest under it in the hover, not as tree rows. A reply whose
  `inReplyTo` names another reply is followed up the chain to its root. A reply
  whose parent is not in the returned window (the newest 500) becomes a root of
  its own, so nothing is dropped. *(Designer's call.)*
- **Names, not "you"; no verdict on a comment.** The client gives no current
  user identity, and a comment carries no link to the review it belongs to
  (`state` is `null` on comments), so a comment shows its author's name and age
  only. Verdicts appear once, on the *Reviews* row, as each reviewer's latest
  review. *(Designer's call, from the anti-goal of never implying what the
  extension cannot know.)*
- **Which PR and run.** The PR is `itemsResolveRef`'s `match`: the gateway
  orders an open PR first, then newest. With no open PR the view shows the
  newest one with its state (`merged`, `closed`) in the row. The CI run is
  `match` too, which the gateway orders newest first
  (`index/resolve-by-ref.ts`). *(Verified against the gateway; the extension
  does not re-sort.)*
- **Order:** by file path, then line ascending; line-less comments last under
  *Conversation*. Within ties, oldest first.
- **Handled threads** are hidden unless *Show handled* is on, and counted.
- **Empty and failure states say why**, each with one action: no remote /
  unrecognised host (open settings), no PR indexed for this branch (*Sync now*,
  with the freshness caveat), PR not among the refreshed 20 (stated), Gateway
  disconnected, truncated lists (`showing newest 500 comments`).
- Clicking a thread row is the same as stepping to it.

### 3. Walkthrough step

`nimbus.branch.nextComment` / `previousComment` (palette-visible; they act on the
current branch's state, so they need no row; default keybindings left to the
builder, avoiding conflicts) and `nimbus.branch.goToComment` (hidden from the
palette — needs a row):

1. Open `repoRoot/path` (a missing file says so and still shows the comment).
2. Reveal and select the line; a whole-line decoration marks it until the next
   step or the editor changes.
3. Show the hover card at that position (`editor.action.showHover`), served by a
   hover provider that answers only for the active step's file and line:

   ```
   bob · 3h ago · src/auth/login.ts L42
   > This retries forever on 401…          (escaped, plain text)
     ↳ carol: "401 shouldn't retry, right?"
     ↳ bob: "Right — only 503."
   Line is from the PR's version; it may have moved.
   Suggest a fix · Draft reply · Mark handled · Open on GitHub · Next →
   ```
4. Line `null`: open the file at the top (path known) or show the card as a
   notification-free read-only document (conversation comment), with the same
   actions minus *Suggest a fix* when there is no code anchor.

The drift note shows when the file has uncommitted changes or the local `HEAD`
is not the PR's head (if the PR item exposes a head SHA — builder to check);
otherwise it is omitted.

### 4. Actions

- **Suggest a fix** — `agentInvoke` through the gate, kind `"review"`. Payload:
  the thread text (attributed), the repo-relative path, and the code around the
  line expanded to **whole lines** (reuse `src/diagnostics/context.ts`'s splice
  approach and `prompts.ts`'s whole-lines instruction). The reply is spliced into
  a diff against the real file — never an applied edit. Reviewer text is
  third-party content entering a prompt; the output is only ever a suggestion,
  and the gate's preview shows it verbatim.
- **Draft reply** — `agentInvoke` through the gate, kind `"review"`. Payload,
  and so the preview: the PR title, the whole thread (attributed), the
  repo-relative path and the same whole-lines code excerpt as *Suggest a fix*
  when the thread is on a line; a conversation comment sends no code. Nothing
  from other threads or files. *(Designer's call: the minimum a useful reply
  needs.)* Output in an
  untitled Markdown buffer, with *Copy and open on GitHub* (clipboard + open the
  comment's `url`).
- **Mark handled / unhandled** — local, `workspaceState`, keyed by service + PR
  id + thread-root id, storing **when** it was marked. Never sent anywhere.
  **A new reply re-opens it** (owner ruling 2026-12-06): when any entry in the
  thread has a `modifiedAt` later than the mark, the mark no longer applies, the
  thread counts as left again, and its row and hover say *new reply since you
  handled it*. Quietly skipping a live conversation is the failure that matters
  most, since the extension cannot see the forge's resolved state.
- **Open on GitHub** (label follows the service) — opens the comment's `url`, or
  the PR's.
- **Gate:** one skip key covers both model actions (as `"diagnostic"` does).
  The preview is a modal manifest, like Quick Ask and the diagnostic actions,
  since the extension chooses the content.

### 5. Build state and notification

- **Status-bar item** (`nimbus.branch.showStatusBarItem`, default `true`):
  `$(sync~spin) CI`, `$(check) CI`, `$(error) CI`, `$(circle-slash) CI`
  (cancelled); hidden when there is no run or no forge. Tooltip: workflow name,
  conclusion, age of the data, *Sync now*. Click focuses the view.
- **Notification** (`nimbus.branch.notifyBuildFinished`, default `true`): when
  the watcher sees a run for the current branch go from `running` to a final
  conclusion, or a run id it has not seen appear already final after the watcher
  started. Never for the first state seen at startup or after a branch switch.
  Actions: *Open run*; on failure also *Show Your branch*. The message says when
  the data was synced ("finished · seen 3m after sync").
- **Sync now** — `connectorSync` for the CI run's service and the PR's service
  (deduplicated), reusing the Connectors view's sync path and its outcome
  wording. When no run has been seen yet, the CI service comes from the forge's
  companion connector if it is configured (`github` → `github_actions`; GitLab
  pipelines live under `gitlab`). `connectorSync` resolves when the sync
  *starts*, not when it ends, and no event marks the end: so the extension polls
  `connectorStatus` for each service (every 2 s, at most 60 s) until it is no
  longer `syncing` or `lastSyncAt` advances, then ticks the watcher. Past the
  bound it ticks anyway and says the sync is still running. Never automatic. Not gated (reaches no model;
  same as the Connectors view's sync).

### 6. Context panel row

When the watcher has a PR, the panel gains one local row —
`PR #142 · 5 comments left · CI ✗` — whose click focuses the view. It reads
`BranchState`, makes no call of its own, and is suppressed when there is no PR
(`suppressWhenEmpty`). (Needs `SignalRow` to carry a command; the roadmap's
*Context-panel rows that act* item covers that seam.) **Optional for the first
release** — builder may defer it.

### 7. Settings

`nimbus.branch.showStatusBarItem` (bool, `true`), `nimbus.branch.notifyBuildFinished`
(bool, `true`), `nimbus.branch.forgeHosts` (object, `{}`). All three in
`docs/settings.md` (`check-settings-docs` enforces it). In an untrusted
workspace, `forgeHosts` at workspace level is ignored, like `socketPath`.

## Revisions from the design review (Antigravity, 2026-12-06)

Binding on the plan; each was checked against the code.

**Security — reviewer data is untrusted, all of it.**

- **Paths.** Every `comment.path` is rejected if absolute or containing `..`,
  and the resolved path must pass `isWithinRoot(repoRoot, …)`
  (`src/chat/attachment-paths.ts`) before it is opened or read; a rejected path
  is treated as a missing file. A path matching `isSecretPath`
  (`src/scm/diff.ts`) is opened but **no code from it is sent** — the model
  actions say *possible secret · code not sent*, as attachments do.
- **URLs.** Every PR, run and comment `url` is parsed with `new URL()` and opened
  with `openExternal` only for `https:` or `http:`; anything else is refused
  with a message. The existing `createSourceOpener` (which accepts any scheme
  and bare paths) is not reused for these.
- **Hover.** `new vscode.Hover([untrusted, actions])`: the first
  `MarkdownString` is untrusted (`isTrusted` false) and every third-party field
  — author name, path, body, replies — goes in through `appendText()`; the
  second holds only static links, `isTrusted: { enabledCommands: [...] }`. Hover
  commands take no third-party argument: only the thread's opaque key, looked up
  in the current `BranchState`.
- **Prompts.** Thread text is clamped (12,000 chars per thread, cut at an entry
  boundary, with an omission note) and fenced in the prompt as quoted
  third-party text, not instructions. The `"review"` kind is added to
  `EgressKind` **and** `SkippableKind`, `KEYS` (`skip-store.ts`), `SKIP_LABEL`
  and `skippableKind()` (`gate.ts`) — `check` silently returns `"send"` for a
  kind it does not know — with a unit test that `check("review", …)` prompts.
  *Always send here* stays available, as for the diagnostic actions: the output
  is only ever a suggestion. *(Designer's call.)* Model calls go through a
  `GatedAgentInvoke` function, so the choke-point test's allowlist is not
  widened.
- **Restricted Mode.** `nimbus.branch.forgeHosts` joins
  `capabilities.untrustedWorkspaces.restrictedConfigurations` in `package.json`,
  pinned in `test/unit/manifest-capabilities.test.ts`.

**Corrections to how the code works.**

- **Which repository.** `repoContaining` returns `undefined` with several repos
  and no file. The watcher keeps the **last repository it resolved** when focus
  moves to an untitled, virtual or diff editor, and falls back to the first
  repository only at startup with no editor.
- **Git seam.** `GitRepositoryLike` and `real-git.ts`'s `RawRepository.state`
  gain the remotes (`name`, `fetchUrl`), the branch's upstream remote name and
  the `HEAD` commit.
- **Reused helpers.** `buildDiagnosticContext` redacts the path to a basename;
  the review actions share only the whole-line offset and splice helpers and
  send the repo-relative path as this design says.
- **Walkthrough state survives focus changes.** The active step (the position in
  the thread list) is independent of the editor; only the line decoration clears
  when its editor closes, on the next step, or on a branch change — so opening a
  diff or a draft keeps *Next* and *Mark handled* working. The branch hover
  answers only for the active step's file and line; while it does, the blame
  hover yields on that exact line so the two do not stack. Other providers'
  hovers may still appear; accepted.
- **Where actions live off a code line.** A conversation comment (no path or
  no line) opens a read-only Markdown preview of the thread, and its actions are
  offered as a Quick Pick (*Draft reply · Mark handled · Open on GitHub ·
  Next*) — a read-only document cannot run `command:` links. A drafted reply
  opens in an untitled Markdown buffer **and** a notification with *Copy and
  open on GitHub*.

**Missing cases now in scope.**

- **Older Gateway.** `-32601` from `items.resolve` / `items.reviews` (a Gateway
  before Phase 8.5) is detected once per connection: the view shows *this
  Gateway is too old for Your branch* and the watcher stops polling until
  reconnect. `ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT` shows its own state (the
  connection did not declare `editor`).
- **Disconnected.** `nimbus.branchView` gets a `viewsWelcome` entry for
  `!nimbus.connected` and joins `manifest-capabilities.test.ts`'s view list.
- **Notifications.** The baseline resets on branch change, repository change
  and reconnect. Only `success`, `failure` and `cancelled` are final —
  `unknown` or a missing conclusion never raises a notification.
- **Thread data.** Chain walking keeps a visited set (cyclic `inReplyTo` makes a
  root of the cycle's entry). `authorName: null` reads *unknown reviewer*,
  `body: null` *(no text)*. A comment line beyond the local file's end is
  clamped to the last line, and the drift note is shown.
- **Context-panel row.** Clickable rows need the panel's command allowlist
  (`src/context/protocol.ts`) widened and must not sit inside the
  `aria-live` signals region; this is why the row is optional for the first
  release and may be deferred to the roadmap's *Context-panel rows that act*.

## Delivery

Three PRs, each shippable:

1. **Watcher + view + build status + notification + Sync now.** The
   comments appear as rows that open their file and line (no hover yet).
2. **Walkthrough:** next/previous, the line decoration, the hover card, and
   *handled* marks.
3. **Model actions:** *Suggest a fix* and *Draft reply* under the new `"review"`
   gate kind.

Each PR: unit tests for the pure parts (remote parsing, ordering, threading,
notification transitions, payload building), the fake Gateway in
`test/ui/fake-gateway.ts` taught `items.resolve` / `items.reviews`, and a
real-editor (F5) pass against a live Gateway before it is called done — the
workflow surface and connectors both shipped broken without one.

## Left to the builder

- Module split inside `src/branch/` and the exact `BranchState` shape.
- Keybindings for next/previous (or none).
- Tree icons and wording beyond what is quoted above.
- Whether the context-panel row ships in PR 1 or later.
- The verifications flagged above: `rawMeta.conclusion` on `queryItems`, each
  connector's `metadata.repo` form and service id, and whether the PR item
  exposes a head SHA.
