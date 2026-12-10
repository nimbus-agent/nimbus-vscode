# Draft pull-request description — design

**Date:** 2026-12-09 · **Roadmap:** Phase 1, *A drafted pull-request
description* (`docs/ROADMAP.md`).

## Intent

*Your branch* covers a pull request once it exists: its reviews, its comment
threads, a drafted reply, its CI. Nothing helps open one. Writing the
description is the step people skip or rush, and the extension already holds
everything a good draft needs: the branch's diff against its base, its commit
messages, and the repository's own pull-request template.

This adds one command, **Nimbus: Draft Pull Request Description**. It drafts a
title and body for the current branch into an editable Markdown buffer, then
offers **Copy and open on GitHub** (or GitLab, Bitbucket), which copies the
body and opens the forge's new-pull-request page with the title filled in, or
the existing open pull request when there is one. The model call goes through
the pre-flight gate like every other surface where the extension picks the
content.

The owner chose this item and handed the how to Claude ("do it your way").
Everything below marked **(Claude's call)** is open to correction. A fresh
builder check and two Antigravity reviews were folded in; **(review)** and **(review 2)** mark a
rule that came from them.

## Goals

1. From the palette, the SCM title bar or the *Your branch* view's title bar,
   one command drafts a description for the branch checked out in one
   repository (which one: see *Repository*).
2. The draft is grounded in: the diff from the merge base of the base branch
   and `HEAD` to `HEAD` (what the pull request will contain), the branch's
   commit messages in that range, and the repository's pull-request template
   when it has one. The draft follows the template's headings and keeps its
   checklist lines verbatim, unticked.
3. The result opens in an untitled Markdown buffer: the first line is the
   title, then a blank line, then the body. Nothing is applied, posted or
   pushed.
4. The follow-up action reads the buffer **at click time** (the user may have
   edited it), copies, and opens the forge. Where it cannot open anything
   useful it offers **Copy** only (see *Forge hand-off*).
5. The preview modal shows everything that is sent: the diffed files, and as
   separate, never-elided lines the commit messages (with a count) and the
   template (by its repo-relative path), plus what was left out.

## Non-goals

- **No extra index lookups.** The roadmap phrase "its indexed context" is met
  by the Nimbus agent itself, which answers `agentInvoke` with its own
  retrieval over the local index. The extension adds no `searchRanked` results
  of its own **(Claude's call:** the context panel's Related section showed how
  noisy a raw neighbour list is, and noise pasted into a pull request is worse
  than noise in a sidebar).
- **No fetch, no push.** The base is the branch as the local repository knows
  it. A stale `origin/main` gives a larger diff. The command never runs
  `git fetch` and never pushes.
- **No posting.** The extension never creates or edits a pull request on the
  forge. Copy and open is the hand-off, as for *Draft reply*.
- **Uncommitted work is not described.** The pull request holds commits, so the
  diff is committed history only. When there are staged or unstaged changes,
  the manifest and the result notification say they were not included.
- Not a title-only or commit-message variant, and no auto-run on push.

## Anti-goals

- **A send without the preview.** The call goes through
  `src/egress/gated-client.ts` under a **new kind, `"prDescription"`**, with its
  own skip key and its own *Always send PR descriptions here* **(owner)**. A
  tick given for a staged diff (Source Control) must never silently send a
  whole branch, up to 50 commit messages (possibly other people's) and the
  template. The new kind joins `EgressKind`, `SkippableKind`, the skip-store key
  table, the gate's label table and *Reset Egress Preview Prompts*, like
  `"review"` did; Restricted Mode ignores its skip like every other.
- **Sending what the other SCM commands refuse.** Secret-named files, binary
  files and the size budget apply exactly as in *Review Changes*: one shared
  collection path, not a copy.
- **Reading outside the repository.** The template is read only after a
  `realpath` containment check, so a committed symlink cannot pull in
  `~/.ssh/…` or another repository's `.env` **(review)**.
- **A link that goes somewhere else.** The forge URL is built from validated
  parts and checked after construction, so a crafted remote cannot redirect it
  **(review)**.
- **A draft that invents.** The prompt tells the model to describe only what
  the diff and commits show, and to leave a template section it cannot fill as
  the template has it.

## Constraints

- `vscode` stays in the adapters: new git verbs in `real-git.ts`; clipboard,
  open-external and file reading reach `src/scm/` as injected deps.
- Git extension API at the `engines.vscode` floor (`~1.95.0`): the builder
  confirms `getMergeBase`, `diffBetween(ref1, ref2)`,
  `diffBetween(ref1, ref2, path)` and `getRefs(query)` against the 1.95
  `git.d.ts`. These are **required**: a missing one (`typeof … !== "function"`
  at call time) refuses the command with *"Nimbus: this needs a newer VS Code
  Git extension."*, logging the method name. `log({ range })` (in `git.d.ts`
  since 1.85, builder confirms) is used for the commits, guarded as *Commits*
  says, because an ignored `range` key cannot be detected up front **(review)**.
- Refs passed to git are fully qualified (`refs/remotes/<remote>/<name>`,
  `refs/heads/<name>`), never bare names, so a tag of the same name or a
  leading `-` cannot change what git reads **(review 2)**.
- `exactOptionalPropertyTypes`, no `any`, Biome, as everywhere.
- Command Palette rule: this command needs no row, so it stays visible.

## Approaches considered

1. **Build on the Source Control pipeline (chosen).** Generalise `collectDiff`
   to take a *diff source* (list changed files, diff one file) instead of a
   `DiffScope`, so the working-tree commands and the branch range share
   ordering, secret skipping, the non-textual check and the size budget. Add
   the commits and template to the prompt. Reuse *Draft reply*'s buffer and
   hand-off. Most of it is code that already exists and has been tested.
2. **Commit messages only, no diff.** Cheaper and faster, but the draft can only
   restate the commits. Rejected.
3. **Fill the forge form through the URL** (`?body=`). One click, but a long
   body breaks URL limits and only some forges accept it. Rejected for the
   body; the **title** goes in the URL where the forge supports it, clamped.

## Design

### Repository

In order: the repository whose root is the argument's `rootUri` when invoked
from an `scm/title` button (VS Code passes the clicked `SourceControl`)
**(review)**; the one containing the active file (`repoContaining`); else the
existing `resolveRepo` (one repository, or a Quick Pick).

### Branch, upstream and base

- Branch: `repo.branch()`. Detached HEAD → *"Nimbus: check out a branch to
  draft its pull request."*
- New `repo.upstream(): { remote: string; name: string } | undefined`, read from
  `state.HEAD.upstream`. `upstreamRemote()` stays, so the watcher and
  `extension.ts` are untouched **(review)**. The head side of every forge URL
  is `upstream.name`, never `repo.branch()`: a local branch may track a remote
  branch of another name **(review 2)**.
- Base candidates **(Claude's call, revised by review)**:
  - For every remote, its remote-tracking branches from
    `getRefs({ pattern: "refs/remotes/<remote>/" })` (builder confirms the
    query shape), minus `<remote>/HEAD` and the current branch's own upstream,
    shown as `<remote>/<name>`. The remote and the branch name are kept
    **apart** in the candidate (never re-split on `/`, since branch names
    contain slashes).
  - If no remote yields any (never fetched, or no remote): local branches
    minus the current one.
  - None at all → *"Nimbus: no branch to compare against."*
- Pre-selection, first match, by name only (`vscode.git` exposes no symbolic
  ref target, so `<remote>/HEAD` cannot be followed) **(review)**: the remote
  named `upstream`'s `main`/`master`, then the upstream remote's (else
  `origin`'s) `main`, `master`, `develop`; else the first candidate. The Quick
  Pick is skipped when there is exactly one candidate. Escape sends nothing.
- Merge base: `getMergeBase(<base ref>, "HEAD")`. None → *"Nimbus: <branch>
  shares no history with <base>."*
- `branch` and `base` pass `headerSafe` before they reach the prompt or the
  manifest **(review)**.

### New git verbs (`git-types.ts`, `real-git.ts`)

```ts
interface BranchRef { readonly remote?: string; readonly name: string } // remote absent = local
// on GitRepositoryLike:
remoteBranches(remote: string): Promise<readonly string[]>;      // names without the prefix
localBranches(): Promise<readonly string[]>;
mergeBase(ref: string): Promise<string | undefined>;             // vs HEAD
rangeFiles(mergeBase: string): Promise<readonly ChangedFile[]>;  // diffBetween(mergeBase, "HEAD")
rangeFileDiff(mergeBase: string, path: string): Promise<string>; // diffBetween(mergeBase, "HEAD", path)
rangeLog(mergeBase: string, max: number): Promise<readonly { hash: string; message: string }[]>; // log({ range: `${mergeBase}..HEAD`, maxEntries: max })
upstream(): { remote: string; name: string } | undefined;        // state.HEAD.upstream; upstreamRemote() stays for its callers
```

Names are the builder's to adjust. Paths are repo-relative through
`relativeOrBasename`. For a rename, the **new** path is the file's path and
`ChangedFile` gains `originalPath?: string` from the change's `originalUri`;
`orderFiles` treats the file as secret when **either** path fails
`isSecretPath`, so renaming `.env` to `config.txt` cannot carry its contents
out **(review 2)**. A deleted file is listed and its diff (all removals) goes
through the same budget **(review)**.

### Commits

`rangeLog(mergeBase, PR_COMMITS_MAX + 1)`: git's own `mergeBase..HEAD` range,
the commits reachable from the branch and not from the selected base, so a
branch that has merged `main` into itself does not list the history the base
already has **(review 2)**. A `main` commit newer than the selected base,
merged into the branch, is in that range and is sent (PR #162 review).

- **Guard:** if the merge base's own hash is among the entries, the host
  ignored `range`. The commits are then **dropped**, not sent, and the
  manifest and prompt say *"Commit messages unavailable with this Git
  extension."* The diff is still drafted.
- More than `PR_COMMITS_MAX` entries → the newest `PR_COMMITS_MAX` are kept.
- `PR_COMMITS_MAX = 50`, each message clamped to 2,000 chars, and the whole
  commit block to `PR_COMMITS_MAX_CHARS = 12,000`, newest kept **(review)**.
  Whenever anything is dropped, the note states the **actual** count kept:
  *"Older commits omitted (showing the latest N)."* **(review 2)**.
- Zero commits (merge base = `HEAD`, checked by hash) → *"Nimbus: <branch> has
  no commits ahead of <base>."*

### Shared collection (`commands.ts`)

`collectDiff(repo, scope, skip)` becomes `collectDiff(source, skip)` with
`source = { list(): Promise<readonly ChangedFile[]>; diff(path): Promise<string> }`.
Two one-line adapters keep the existing call sites. *Generate Commit Message*
and *Review Changes* behave as before; their existing tests are the proof.

Commits ahead but `collected.empty` (a commit and its revert, or empty
commits) → *"Nimbus: <branch> changes no files relative to <base>."* It never
falls into the "too large" cascade **(review)**.

### Template lookup

The first that exists, in this order: `.github/pull_request_template.md`,
`.github/PULL_REQUEST_TEMPLATE.md`, `docs/pull_request_template.md`,
`docs/PULL_REQUEST_TEMPLATE.md`, `pull_request_template.md`,
`PULL_REQUEST_TEMPLATE.md`, `.gitlab/merge_request_templates/Default.md`. A
template **directory** is not read **(Claude's call)**.

Read through an injected `readRepoFile(root, relPath)` that **(review)**:
resolves `realpath(root)` and `realpath(join(root, relPath))`, refuses a target
outside the root or one whose resolved relative path fails `isSecretPath`;
opens it and requires a regular file (`fstat().isFile()`, so a directory of
that name is skipped, not an error); reads at most 32 KiB; refuses a NUL byte;
and returns the text clamped to `PR_TEMPLATE_MAX_CHARS = 8,000` at a line
boundary, with a `clamped` flag that adds *"Pull-request template clamped to
8,000 characters."* to the omissions **(review 2)**. The containment check is
extracted from `createReviewCommands`' private `resolve` into a shared pure
helper over an injected `realpath`, used by both **(review 2)**. The template's
path is not put in the prompt, only its contents.

### Prompt (`src/scm/pr-description.ts`, pure)

- `buildPrDescriptionPrompt({ branch, base, diffBlock, commits, commitsOmitted, template? })`.
- Title style **(review)**: Conventional-Commit style when most non-automation
  commit subjects match `^[a-z]+(\([^)]*\))?!?: ` (automation subjects filtered
  as `filterStyleExamples` does); otherwise a plain title. At most 72 chars
  either way.
- Commit messages and the template are quoted as data in fences built with
  `fenceFor`, so text inside them cannot close the block.

### Parsing the reply: `splitDraft(reply)` **(review)**

- In a bounded loop (at most three passes), drop a leading preamble line
  (`Here's…`/`Here is…` ending in `:`) **then** strip an outer fence, where an
  outer fence is line 1 opening N backticks and the last non-empty line
  closing ≥ N, so a code block inside the body survives and
  "preamble + fenced reply" is handled **(review 2)**.
- Title: the first non-empty line, with only a leading `^#\s+` (one `#`) or
  `^Title:\s*` removed.
- A first line that is a `##`-or-deeper heading means the model gave no
  title: the title becomes the branch name, humanised, and that heading stays
  as the body's first line **(review 2)**.
- Body: the rest, trimmed. Empty title and empty body → `NO_REPLY_NOTICE`.
- The buffer is always `title + "\n\n" + body`, so the same split re-parses an
  edited buffer at click time.

### Forge hand-off **(revised by review)**

`ScmCommandDeps.openUntitled` returns a reader of the live buffer
(`Promise<(() => string) | undefined>`), as `ReviewCommandDeps.openUntitled`
does; `extension.ts` wires the same adapter.

Two moments **(review 2)**:

- **When the buffer opens,** the mode is decided once from the state then:
  which row below applies, the button label, the notification text, and the
  target (the PR URL, or the compare target's `{ base, head }`). The watcher is
  not consulted again.
- **At click time,** the handler re-reads the live buffer and re-runs
  `splitDraft`; for a compare target it builds the URL from the **edited**
  title; then it copies and opens. A buffer emptied by the user copies nothing
  and opens nothing, and warns *"Nimbus: the draft is empty."*

The modes:

| Situation | Button | Opens | Copies |
|---|---|---|---|
| An **open** PR for this repo and branch (watcher state `ready`, `repoRoot` equal to the drafted one by `sameFile` and `branch` equal, `pr.state?.toLowerCase()` not one of `closed`, `merged`, `declined`, `superseded`), URL passes `safeExternalUrl` **(review 2)** | *Copy and open pull request #N* (*…the pull request* without a number) | that PR | title, blank line, body |
| Upstream exists, base and upstream on the **same** forge repository, forge recognised | *Copy and open on GitHub/GitLab/Bitbucket* | the compare/new-PR URL | body only where the URL carries the title (GitHub, GitLab); title + body on Bitbucket |
| No upstream (not pushed) | *Copy* | nothing; the notification adds *"Push the branch first — the forge doesn't know it yet."* | title, blank line, body |
| Upstream exists and the base is on a **different** repository of the same forge service and host (a fork) | *Copy and open on GitHub/GitLab/Bitbucket* | the cross-repository URL (below) **(owner)** | as the same-repository row |
| Base and upstream on different hosts or services, no recognised forge, or a **local** base branch (no remote, so no forge to target) **(review 2)** | *Copy* | nothing | title, blank line, body |

The clipboard is never overwritten with an empty string: an empty body copies
the title. If `openExternal` reports failure, warn that the draft is on the
clipboard, as *Draft reply* does.

`prCompareUrl(forge, base, head, title)`, pure **(review)**:

- `forge.host` must match `^[a-z0-9.-]+$` (no `@`, `:`, `/`, whitespace).
- Every `/`-separated segment of **both** repos **and both branch names** must
  be non-empty and not `.`/`..`, and is `encodeURIComponent`-ed, so a branch
  named `a/../../x` cannot walk out of the compare path **(review 2)**.
- On GitHub and Bitbucket both repos must be exactly two segments with no `:`
  (the delimiter their fork syntax uses) **(review 2)**.
- Anything else → no URL (Copy only).
- Query built with `URLSearchParams`; `title` clamped to 200 chars.
- Signature: `prCompareUrl({ base: { forge, branch }, head: { forge, branch }, title })`,
  where each `forge` is the `ForgeRepo` parsed from that side's remote (base:
  the remote the base candidate came from; head: the upstream remote). Same
  `service` and `host` on both sides is required, else no URL.
- Same repository (repos equal **case-insensitively**, since `parseRemote`
  keeps the repo's case **(review 2)**): GitHub
  `/<repo>/compare/<base>...<head>` + `expand=1&title=`; GitLab
  `/<repo>/-/merge_requests/new` + `merge_request[source_branch]`,
  `merge_request[target_branch]`, `merge_request[title]`; Bitbucket
  `/<repo>/pull-requests/new` + `source`, `dest`.
- Cross-repository (a fork) **(owner)**:
  - GitHub: on the **base** repository,
    `/<baseRepo>/compare/<base>...<headOwner>:<headName>:<head>` + `expand=1&title=`,
    where `<headOwner>/<headName>` is the head repo (GitHub repos are exactly
    two segments; anything else → no URL).
  - GitLab: on the **head** (fork) repository,
    `/<headRepo>/-/merge_requests/new` + `merge_request[source_branch]`,
    `merge_request[target_branch]`, `merge_request[title]` **(review 2)**. A cross-project target needs a numeric project id the extension
    does not have, so it relies on GitLab pre-selecting the fork's parent as
    the target project; the result notification says *"check the target
    project"*.
  - Bitbucket: on the head repository, `/<headRepo>/pull-requests/new` +
    `source=<head>` and `dest=<baseRepo>::<base>`. The builder confirms this
    `dest` form against Bitbucket Cloud's documentation; if it cannot be
    confirmed, a Bitbucket fork falls to *Copy* only.
- Branch names are encoded as path segments with their `/` kept.
- After construction, `new URL(result).hostname === forge.host` and
  `safeExternalUrl(result)` must both hold, or no URL.

### Command, menus and manifest

- `nimbus.draftPrDescription`, title *Draft Pull Request Description*, category
  Nimbus, an icon (`$(git-pull-request-create)`). Palette-visible. In
  `scm/title` with `when: scmProvider == git` and in `view/title` of
  `nimbus.branchView` with `when: view == nimbus.branchView`, both
  `navigation` like their neighbours **(review)**.
- Pre-flight kind `"prDescription"`; meta: `action: "Draft PR Description"`; `files` =
  `collectedToFiles(collected, "branch vs <base>")`; omissions =
  `collectedToOmissions` + the commit-window note + *"Uncommitted changes not
  included."* when `changedPathsNow()` or `stagedPathsNow()` is non-empty.
- **New `EgressMeta.inputs?: readonly string[]`** **(review)**: non-file things
  sent, rendered by `preflight.ts` as their own lines after the headline and
  never elided or counted as files. `footerLines` counts an input containing
  `/` as non-bare, so the modal never claims "file names only — no
  directories" beside a template path **(review 2)**. Here: `"<n> commit messages
  (<base>..<branch>)"` and `"pull-request template (<path>)"`. Only this
  command sets it; every other surface renders as before.
- Wiring **(review 2)**: the command lives in its own module with its own deps,
  including an invoker bound to `"prDescription"` at wiring time (the shape
  `ReviewCommandDeps.invoke` has), so `ScmCommandDeps`' `"scm"`-bound client is
  untouched; `openUntitled` here returns the live-buffer reader, wired from
  `extension.ts`'s `realUntitled` as `reviewCommands` is. The untitled file
  name is fixed (`Pull request description.md`), never derived from a branch.
- Order: repo → client check (before any read, as the SCM commands do) →
  branch → base pick → merge base → commits → collect → template → gate →
  invoke → buffer → action.

### Errors

| Case | Message |
|---|---|
| Git extension off / no repository | the existing `resolveRepo` messages |
| Disconnected | *"Nimbus: not connected to Gateway."* (before any git read) |
| A required git verb missing | *"Nimbus: this needs a newer VS Code Git extension."* |
| Detached HEAD | *"Nimbus: check out a branch to draft its pull request."* |
| No base candidates | *"Nimbus: no branch to compare against."* |
| No merge base | *"Nimbus: <branch> shares no history with <base>."* |
| No commits ahead | *"Nimbus: <branch> has no commits ahead of <base>."* |
| Commits but no file changes | *"Nimbus: <branch> changes no files relative to <base>."* |
| Every file excluded | the *Review Changes* cascade, phrased for a description |
| Model reply empty | `NO_REPLY_NOTICE` |

### Testing

- `pr-description.test.ts`: the prompt holds the diff, the fenced commits and
  the template only when given; a commit or template containing a fence cannot
  close it; the commit window (merge base reached, not reached, block clamp);
  the title-style detector; `splitDraft` on plain, fenced, fenced-with-inner-block,
  `# Title`, `Title:`, preamble, `## Summary`-first and empty replies.
- `prCompareUrl`: each forge, same-repository and fork; GitHub fork with a
  head repo of three segments refused; base and head on different hosts
  refused; a branch with `/` and a title with `&`/`#`;
  the title clamp; Bitbucket without a title; refusal of a host with `@` or `:`,
  of a repo with `..` or an empty segment; the post-construction hostname check.
- Template read: a symlink escaping the root is refused; a NUL-byte file is
  refused; a template over the cap is clamped at a line.
- `preflight.ts`: `inputs` render as their own lines, are never elided with six
  or more files, and do not change the file count; absent `inputs` renders
  exactly as today.
- `scm-commands.test.ts` (fakeRepo grows the new verbs):
  - happy path: buffer content, meta files + inputs, kind `"prDescription"`;
  - a skip given for `"scm"` does not skip this command's preview, and its
    own skip does not skip Source Control's;
  - repository from an `scm/title` argument beats the active file;
  - base pre-selection order, local fallback, one-candidate skip, Escape;
  - detached HEAD, no candidates, no merge base, no commits ahead, commits but
    no file changes: each its message, nothing sent;
  - a secret-named file in the range is skipped and named; staged-only and
    unstaged-only changes each add the uncommitted note;
  - the action table, one test per row, each reading an **edited** buffer at
    click time; an existing PR that is merged is ignored; a watcher state for
    another branch is ignored; `openExternal` failure warns;
  - disconnected → error before any git read; a missing git verb → its message.
- `collectDiff` refactor: existing *Generate Commit Message* and *Review
  Changes* tests pass unchanged.
- `real-git` adapter tests (vscode stub): each verb maps to its git-API call; a
  rename maps to the new path; a missing method is reported.
- Manifest test: declared, palette-visible, both menus with icon and `when`.
- Egress choke point unchanged.
- After merge: a real-editor pass against a live Gateway on this repository
  (which has a template), on a branch with no upstream, and on a branch with an
  open PR.

### Docs

`CLAUDE.md` (the SCM trio becomes four; `pr-description.ts` in the layout),
README features, `package.json`'s `nimbus.scm.skipSecretFiles` description and
`docs/settings.md` (it names the commands it covers), `docs/architecture.md`
(the diff-source generalisation, `EgressMeta.inputs`, this command's
decisions), `docs/ROADMAP.md` (remove the item). Delete this spec and its plan once shipped.

## Owner decisions

**(owner)** marks them. 2026-12-09: the command gets its own *Always send here*
key, not Source Control's; forks get the cross-repository link in this work,
not later.

## Left to the builder

- Exact names of the git verbs and the pure modules.
- Exact prompt wording within the rules above.
- Whether `prCompareUrl` lives in `remote.ts` or its own file.
- Whether the Quick Pick shows the merge base's short SHA.
