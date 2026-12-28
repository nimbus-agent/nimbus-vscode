# The `src/scm/` seam

Part of [Architecture](../architecture.md).

The dev-workflow trio follows the same seam discipline as [rule 3](../architecture.md#3-the-vscode-seam), scoped
to VS Code's *built-in* git extension instead of `vscode` itself.

[`git-types.ts`](../../src/scm/git-types.ts) defines the narrow structural
interface the rest of `src/scm/` programs against — `GitApiLike` /
`GitRepositoryLike`: `changedFiles` and `fileDiff` (subprocess reads, scoped
`staged`/`all`, used by the SCM trio), `untrackedPaths`, `log`, `branch`, and
`onDidChange`, plus the SCM input box. Two more verbs, `changedPathsNow` and
`stagedPathsNow`, read the git extension's already-materialised working-tree
and index state instead of shelling out — called on every debounce tick by
`gitSummaryFor` in `src/context/real-context-view/git.ts`, which unions both
(either alone made the ambient context panel's changed-file count fall as a
file was staged) before handing the panel's `git` signal
(`src/context/signals.ts`) an already-computed list to render.
`repo-select.ts`, `diff.ts`,
`commit-message.ts`, `review.ts`, and `generate.ts` are pure functions over
those types — repository selection, diff ordering/budgeting/truncation,
commit-message prompting/sanitizing, review coverage, and test/docstring
prompting/extraction. `commands.ts` wires the four commands over an injected
`ScmCommandDeps` (a `git()` accessor, the client, `window`, settings), the same
dependency-injection shape used elsewhere in the extension.

[`real-git.ts`](../../src/scm/real-git.ts) is the **only** file that touches the
git extension's actual API (`vscode.extensions.getExtension("vscode.git")`) —
untyped on our side. Resolving the API itself (`getExtension`/`activate`/
`getAPI`) is guarded and degrades to "git unavailable" rather than throwing;
a shape mismatch discovered later, per-repository call (e.g. a `RawChange`
missing `.uri.fsPath`) is not caught here — `commands.ts` catches it, at the
per-command level, alongside its other failure modes. It mirrors
`chat-participant/real-participant.ts`: the pure modules carry the logic. Unlike
that adapter it is measured for coverage — `test/unit/scm-real-git.test.ts`
drives it through the `vscode` stub, standing in a fake git extension.

Diffs are always fetched **per file**: `collectDiff` lists changed files via
`changedFiles(scope)`, then calls `fileDiff(scope, path)` once per path. Paths
always come from git's own listing, never by parsing a `diff --git` header out
of a combined diff — there is no unified-diff parser anywhere in `src/scm/`.
Output is always a suggestion (the SCM input box, an untitled buffer, a
read-only tab, or a diff view); the extension never writes to disk and never
applies a `WorkspaceEdit`.

A Markdown report opens in VS Code's own preview (`readonlyJsonOpener` in
`src/activation/editor-tabs.ts`). `previewSafe` first breaks every image and HTML
tag with an invisible character, because the preview would otherwise load a remote
image quoted in a report. The preview is locked, so it never follows the editor to
another Markdown document. Text that is about to be sent or approved, and text meant
to be copied, is opened with `"source"`, which the opener never changes or renders.

Text from another service can carry bidirectional and control characters that change
how a line reads. `stripControls` (`src/markdown-text.ts`) turns each run into one
space. It keeps tabs, line breaks, visible Arabic and Syriac signs, and a joiner
between two visible characters outside ASCII, which Persian and Hindi words and joined
emoji need. Renderers fence such text with `fenced`, which strips it first, and
`previewSafe` strips every rendered report once more. JSON (`jsonText`) and the question
of an approval request (`showControls`) write these characters as `\uXXXX` escapes
instead: a record stays exact, and what hides in a question shows. Code that a diff or a suggested fix writes back into a file is left exact.

The text of a report lives in memory only. After a window reload VS Code brings
the tabs back without it, so `closeLostReports` (`src/activation/lost-reports.ts`)
closes them when the extension starts. A rendered preview tab carries no document
address, so the titles opened since the last start are kept in `workspaceState`
to recognise it.

## Draft Pull Request Description

`collectDiff` takes a **`DiffSource`** (`list()` + `diff(path)`), not a repo and
a scope: `scopeSource(repo, scope)` keeps the trio on the working tree and
index, and the pull-request command passes a branch range — `rangeFiles` /
`rangeFileDiff` over `diffBetween(mergeBase, "HEAD")`. Repository choice is
`resolveRepository` in `repo-select.ts`, shared by both command modules: the
`scm/title` argument's root, then the repository holding the active file, then
the only one or a Quick Pick. `base-branch.ts` offers every remote's branches
(minus the branch's own upstream), falling back to local ones, and pre-selects
by name — `upstream/main`/`master`, then the upstream remote's
`main`/`master`/`develop`, then `origin`'s — since the git API exposes no
symbolic-ref target to follow `<remote>/HEAD`. The `origin` step matters for a
branch pushed to a fork remote that holds nothing else: without it the first
ref `getRefs` returned was pre-selected, often a feature branch.

Decisions worth keeping:

- **Commits come from git's own range**, `rangeLog(mergeBase, 51)` over
  `log({ range: "<mergeBase>..HEAD" })`: the commits reachable from the
  branch and not from the selected base. A branch that merged `main` into
  itself does not list the history the base already has — but a `main`
  commit newer than the selected base, merged in, is in that range and is
  sent like any of the branch's own. The VS Code 1.95 git extension ignores
  `maxEntries` when a `range` is given, so the whole range is read and
  `commitWindow` caps what is sent; the API offers no bounded range query to
  use instead. A git extension that ignores `range`
  returns plain history; the guard is the merge base's hash appearing among
  the entries, and then **no** commit is sent (*"Commit messages unavailable
  with this Git extension."*) rather than `main`'s history.
- **A rename is secret if either name is.** `ChangedFile.originalPath` carries
  the old path — for the branch range and for the trio's staged and working-tree
  listings alike — so renaming `.env` to `config.txt` cannot carry its contents
  out, as long as git reports it as a rename.
- **The template is read behind `containPath`** (`contain-path.ts`, extracted
  from the review actions' symlink check): a committed symlink named
  `pull_request_template.md` that leads out of the repository, or to a secret
  file inside it, is never read. The path read is the one the check resolved,
  never the link again, and the link is re-resolved after the read: a symlink
  retargeted in between is discarded. The read itself is an `fstat`-checked
  regular file, opened non-blocking (a FIFO cannot hang it) and, where the
  platform has it, `O_NOFOLLOW`; 32 KiB at most, refused on a NUL byte, clamped
  to 8,000 characters at a line boundary.
- **The revision is pinned.** `HEAD` is read once before the base pick; if it
  or the branch has moved by the time the diff, commits and template are
  collected, nothing is sent (*"the branch changed while drafting"*).
- **The hand-off is decided once and read twice.** Before the request is
  sent, the button is fixed from the drafted branch's state, so a checkout
  while the model works cannot retarget it: an open PR the watcher knows for this
  repository and branch (*Copy and open pull request #N*), else a compare link
  (*Copy and open on GitHub/GitLab/Bitbucket*), else *Copy* — with *"Push the
  branch first"* when there is no upstream. At the click, the live buffer is
  re-read, so the copied text and the URL's title are what the user edited.
- **`prCompareUrl` trusts nothing from a remote.** The host must match
  `^[a-z0-9.-]+$`; every segment of both repos and both branches must be
  non-empty and not `.`/`..`, and is encoded; GitHub and Bitbucket repos are
  exactly `owner/name` with no `:`; the result's hostname is checked again
  and it passes `safeExternalUrl`. The head is the **upstream's** name, which
  can differ from the local branch's.
  The URL reaches `openExternal` as the **string** built, not through
  `Uri.parse`: parsing decodes the query and the opener re-encodes it without
  `&` or `+`, which cut a title like *Fix a & b* at the ampersand.
- **Forks.** GitHub opens on the base repository with
  `<owner>:<name>:<branch>` as the head. GitLab opens on the fork, since a
  cross-project target needs a numeric project id the extension does not
  have. Every GitLab link — a fork's or not — says to check the target
  project, since a fork's new-request page may default to its parent.
  Bitbucket's
  cross-repository `dest` form could not be confirmed (2026-12-09), so a
  Bitbucket fork gets *Copy* only.

What it deliberately does not do:

- **No index lookups of its own.** "Its indexed context" is the Nimbus agent's
  own retrieval behind `agentInvoke`; the extension adds no `searchRanked`
  neighbours, since the context panel's Related section showed how noisy a raw
  neighbour list is, and noise pasted into a pull request is worse.
- **No fetch, no push, no posting.** The base is the branch as the local
  repository knows it — a stale `origin/main` gives a larger diff — and the
  hand-off is copy-and-open, as for *Draft reply*.
- **Uncommitted work is not described**: a pull request holds commits. The
  preview and the result notification say when there were local changes.
- **Its own gate kind** (owner, 2026-12-09): a tick given for a staged diff in
  Source Control must never silently send a whole branch, up to 50 commit
  messages — possibly other people's — and the template.

Rejected: commit messages without the diff (the draft could only restate
them), and the body in the URL (`?body=`), which breaks URL limits and only
some forges accept — the **title** goes in the URL where the forge takes it.

Known limits, judged minor at review:

- A rename git does not detect (`diff.renames=false`, or a heavy edit) is a
  delete plus an add, so the new file's contents are sent even if the old
  name was secret; a detected rename's diff is the whole file, spending
  budget.
- The commit guard relies on a date-ordered log; a future-dated ancestor
  could defeat it.
- A title over 200 characters is cut in the URL while the clipboard holds only
  the body.
- *Save As* closes the untitled draft; the button then copies the text as of
  the save.
- The preview does not say that a commit message was clamped at 2,000
  characters, nor why a template was skipped.

### The real-editor pass

Driven 2026-12-10 on `main` 64bf10e against Gateway 12.3.0, over CDP in a
throwaway profile, on a fixture worktree whose remotes and tracking refs were
faked with `git update-ref` — nothing was pushed. `workbench.externalBrowser`
pointed at a script logging its arguments, so the exact string `openExternal`
received was captured. Passed: the preview listing the commit and template
inputs; a branch with no upstream (*Copy*, *Push the branch first*); an
`origin` compare link with the body alone on the clipboard; the title
`Fix a & b #1 C++` arriving as `title=Fix+a+%26+b+%231+C%2B%2B`, and an edit
to the buffer reaching both URL and clipboard; an open PR (*Copy and open pull
request #161*, full draft copied); a GitHub fork with a different repository
name (`main...owner:repo:branch`); a GitLab fork (a new merge request on the
fork, with the target-project note — gitlab.com also raises the editor's own
trusted-domain prompt); *Always send* skipping the next preview; and a
checkout while the model worked leaving the button on the drafted branch. It
found one defect, the fork-remote pre-selection above. Not driven: a
Bitbucket remote, and whether GitHub's three-part fork head resolves on a real
fork. Nor, in the round of 2026-12-14, whether a GitLab fork's merge request
lands on the right target project; and a Bitbucket fork stays *Copy* only, no
documented cross-repository `dest` form having been found when re-checked that
day.
