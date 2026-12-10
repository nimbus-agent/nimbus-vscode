# Draft Pull Request Description Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command, *Nimbus: Draft Pull Request Description*, drafts a PR title and body for the current branch into an editable buffer, behind its own pre-flight gate kind, then copies it and opens the forge.

**Architecture:** The existing Source Control diff pipeline (`collectDiff`) is generalised to a diff *source*, so a branch range shares its secret/binary/size rules with *Review Changes*. A new pure module builds the prompt and parses the reply; another builds forge URLs. A new command module orchestrates through injected deps, under a new egress kind `"prDescription"`, and `extension.ts` wires it.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), VS Code git extension API, Vitest (`bun run test`), Biome.

**Spec:** `docs/superpowers/specs/2026-12-09-draft-pr-description-design.md` (binding; **(review)**, **(review 2)** and **(owner)** rules are part of it).

## Global Constraints

- `vscode` is imported only by `extension.ts` and `real-*.ts`; new git verbs go in `src/scm/real-git.ts`.
- Model calls only through `src/egress/gated-client.ts` (`test/unit/egress-choke-point.test.ts`).
- New egress kind `"prDescription"`, skip label `"PR Descriptions"` (button reads *Always send PR Descriptions here*), skip key `nimbus.preflight.skip.prDescription`.
- `PR_COMMITS_MAX = 50`, commit message clamp `2_000`, `PR_COMMITS_MAX_CHARS = 12_000`, `PR_TEMPLATE_MAX_CHARS = 8_000`, template read window 32 KiB, URL title clamp `200`, title target ≤ 72 chars.
- Command id `nimbus.draftPrDescription`, title *Draft Pull Request Description*, category Nimbus, icon `$(git-pull-request-create)`; palette-visible; `scm/title` (`scmProvider == git`, `navigation`) and `view/title` of `nimbus.branchView` (`view == nimbus.branchView`, `navigation`).
- Untitled buffer name: `Pull request description.md`.
- Refs passed to git are fully qualified: `refs/remotes/<remote>/<name>`, `refs/heads/<name>`.
- Tests: `bun run test` (never `bun test`); `bun run typecheck` reports `exactOptionalPropertyTypes` errors vitest does not.

## Review Focus

1. A branch that has merged `main` into itself: only the branch's own commits (and merges) may reach the prompt — Task 6 pins it through the `rangeLog` guard test.
2. A host Git extension that ignores `log({ range })`: commits are dropped and the note shown, never all of history sent — Task 6.
3. A renamed secret file (`.env` → `config.txt`) and a symlinked template leading outside the repo: neither is sent — Tasks 3 and 5.
4. The user edits the title in the buffer, then clicks: the URL carries the edited title and the clipboard the edited body — Task 6.
5. A branch or remote crafted to bend the URL (`a/../../x`, `github.com@evil.com`, `Org/Repo` vs `org/repo`): no URL, or the right one — Task 4.

---

### Task 1: Egress — the `"prDescription"` kind and `EgressMeta.inputs`

**Files:**
- Modify: `src/egress/preflight.ts` (EgressKind, EgressPayload/EgressMeta, `headline`, `footerLines`, `render`), `src/egress/gate.ts` (`SKIP_LABEL`, `skippableKind`), `src/egress/skip-store.ts` (`SkippableKind`, `KEYS`)
- Test: `test/unit/egress-preflight.test.ts`, `test/unit/egress-gate.test.ts`, `test/unit/egress-skip-store.test.ts`

**Interfaces:**
- Produces: `EgressKind` includes `"prDescription"`; `SkippableKind` includes it; `EgressPayload.inputs?: readonly string[]` (so `EgressMeta` has it too).

- [ ] **Step 1: Failing tests**
  - preflight: `"renders inputs as their own lines, never elided"` — payload with 7 files and `inputs: ["12 commit messages (origin/main..feat/x)", "pull-request template (.github/pull_request_template.md)"]`: `summarizeEgress` contains both input lines, contains `… and 2 more`, headline says `7 files`.
  - preflight: `"an input with a directory makes the footer relative, not bare"` — files `[{name:"README.md",note:"x"}]`, inputs with `.github/…`: summary contains `RELATIVE_PATH_NOTE`, not `REDACTION_NOTE`.
  - preflight: `"no inputs renders exactly as before"` — an existing fixture's summary is unchanged (snapshot of the string built without `inputs`).
  - gate: `"prDescription prompts and offers its own always-send"` — the modal's items include `Always send PR Descriptions here`; choosing it calls `setSkipped("prDescription")`.
  - gate: `"a Source Control skip does not skip prDescription"` and the reverse.
  - skip-store: the key for `"prDescription"` is `nimbus.preflight.skip.prDescription`; `clearAll` clears it.
- [ ] **Step 2: Run** `bunx vitest run test/unit/egress-preflight.test.ts test/unit/egress-gate.test.ts test/unit/egress-skip-store.test.ts` — Expected: FAIL (type errors surface at typecheck; the new assertions fail).
- [ ] **Step 3: Implement.** Inputs render after the headline and before the file list, each as `  <input>`, outside the `limit` slice. `footerLines`' `bare` is false if any input contains `/` or `\`. Add the kind to every table; *Reset Egress Preview Prompts* needs nothing (it calls `clearAll`).
- [ ] **Step 4: Run** the same command, then `bun run typecheck` and `bun run lint` — Expected: PASS; no type errors (every `Record<SkippableKind, …>` is complete).
- [ ] **Step 5: Commit** `feat(egress): a prDescription gate kind and non-file inputs in the preview`.

### Task 2: Git verbs, renames, and the branch-candidate helper

**Files:**
- Modify: `src/scm/git-types.ts`, `src/scm/real-git.ts`, `src/scm/diff.ts` (`orderFiles`)
- Create: `src/scm/base-branch.ts` (pure)
- Test: `test/unit/scm-real-git.test.ts`, `test/unit/scm-diff.test.ts` (or the file that tests `orderFiles` today), `test/unit/scm-base-branch.test.ts`; update the fake repos in `test/unit/scm-commands.test.ts`, `test/unit/scm-repo-select.test.ts`, `test/unit/branch-watcher.test.ts`, `test/unit/extension.test.ts` (typecheck will list them)

**Interfaces:**
- Produces on `GitRepositoryLike`:
  ```ts
  upstream(): { remote: string; name: string } | undefined;
  remoteBranches(remote: string): Promise<readonly string[]>;   // names without "<remote>/", excluding HEAD
  localBranches(): Promise<readonly string[]>;
  mergeBase(ref: string): Promise<string | undefined>;           // ref fully qualified; vs "HEAD"
  headCommit(): string | undefined;                              // state.HEAD.commit, synchronous like branch()
  rangeFiles(mergeBase: string): Promise<readonly ChangedFile[]>;
  rangeFileDiff(mergeBase: string, path: string): Promise<string>;
  rangeLog(mergeBase: string, max: number): Promise<readonly { hash: string; message: string }[]>;
  ```
  `ChangedFile.originalPath?: string`. `class GitVerbMissing extends Error { constructor(readonly method: string) }` exported from `git-types.ts`, thrown by the adapter when a required raw method is absent.
- Produces in `base-branch.ts`:
  ```ts
  interface BaseCandidate { readonly remote?: string; readonly name: string; readonly label: string; readonly ref: string }
  function baseCandidates(input: { remotes: readonly { remote: string; branches: readonly string[] }[]; local: readonly string[]; current: string; upstream?: { remote: string; name: string } }): BaseCandidate[];
  function preselect(cands: readonly BaseCandidate[], upstreamRemote: string | undefined): BaseCandidate | undefined;
  ```

- [ ] **Step 1: Failing tests**
  - real-git: `remoteBranches("origin")` calls `getRefs` with the remote pattern and strips exactly `origin/`, keeping `feat/a/b` intact, dropping `HEAD`; `mergeBase("refs/remotes/origin/main")` calls `getMergeBase("refs/remotes/origin/main","HEAD")`; `rangeFiles` maps `diffBetween(mb,"HEAD")` changes, a rename to `{ path: new, originalPath: old }`; `rangeFileDiff` calls `diffBetween(mb,"HEAD",path)`; `rangeLog` calls `log({ range: "<mb>..HEAD", maxEntries })` and maps `hash`/`message`; `upstream()` reads `state.HEAD.upstream`; `headCommit()` reads `state.HEAD.commit`; `localBranches()` lists local branch names from `getRefs` (heads only); a non-rename change whose `originalUri` equals `uri` gets no `originalPath`; a rename (`renameUri` set, or `originalUri` ≠ `uri`) maps to `{ path: <new>, originalPath: <old> }`; a raw repo without `getMergeBase` makes `mergeBase` reject with `GitVerbMissing` naming it.
  - diff: `"orderFiles treats a rename from a secret path as secret"` — `{ path: "config.txt", originalPath: ".env" }` lands in `omitted` with reason `"secret"` and `path: "config.txt"` (the name the user sees in the range).
  - base-branch: candidates list every remote's branches as `<remote>/<name>` with `ref: refs/remotes/<remote>/<name>`, minus the current branch's upstream; no remote branches at all → local branches minus `current`, `ref: refs/heads/<name>`; `preselect` order: `upstream/main`, `upstream/master`, then `<upstreamRemote ?? "origin">/main`, `/master`, `/develop`, else first.
- [ ] **Step 2: Run** `bunx vitest run test/unit/scm-real-git.test.ts test/unit/scm-base-branch.test.ts` plus the `orderFiles` test file — Expected: FAIL.
- [ ] **Step 3: Implement.** Extend `RawRepository` with optional `getRefs`, `getMergeBase`, `diffBetween`, `state.HEAD.commit`, `RawChange.originalUri`; each verb checks `typeof raw.X === "function"` and throws `GitVerbMissing` otherwise. `getRefs` query: the builder confirms the 1.95 `RefQuery` shape and records it in a comment. Update every fake repo with the new members (empty defaults).
- [ ] **Step 4: Run** the step-2 command, `bun run test`, `bun run typecheck`, `bun run lint` — Expected: all PASS.
- [ ] **Step 5: Commit** `feat(scm): branch-range git verbs, rename-aware secret skipping, base candidates`.

### Task 3: Shared plumbing — diff source, repo resolution, path containment, template reader

**Files:**
- Modify: `src/scm/commands.ts` (`collectDiff`, `resolveRepo`), `src/scm/repo-select.ts`, `src/branch/review-commands.ts` (use the extracted helper)
- Create: `src/scm/contain-path.ts` (pure), `src/scm/template.ts` (pure, over injected fs-like deps)
- Test: `test/unit/scm-contain-path.test.ts`, `test/unit/scm-template.test.ts`, `test/unit/scm-repo-select.test.ts`; existing `scm-commands.test.ts` and `branch-review-commands.test.ts` must pass unchanged

**Interfaces:**
- Produces:
  ```ts
  // commands.ts
  interface DiffSource { list(): Promise<readonly ChangedFile[]>; diff(path: string): Promise<string> }
  function collectDiff(source: DiffSource, skipSecrets: boolean): Promise<CollectedDiff>;
  function scopeSource(repo: GitRepositoryLike, scope: DiffScope): DiffSource;
  export type NothingReviewableReason; export function selectNothingReviewableReason(c: CollectedDiff): NothingReviewableReason; // now exported
  // repo-select.ts
  function resolveRepository(deps: { git(): Promise<GitApiLike | undefined>; window: WindowApi }, prefer?: { root?: string; file?: string }): Promise<GitRepositoryLike | undefined>;
  // contain-path.ts
  type Containment = "ok" | "outside" | "secret" | "unresolved";
  function containPath(realpath: (p: string) => Promise<string | undefined>, root: string, absPath: string): Promise<Containment>;
  // template.ts
  const PR_TEMPLATE_PATHS: readonly string[]; // the spec's seven, in order
  const PR_TEMPLATE_MAX_CHARS = 8_000;
  interface TemplateFs { realpath(p: string): Promise<string | undefined>; readRegularFile(p: string, maxBytes: number): Promise<Uint8Array | "not-file" | undefined> }
  function findTemplate(fs: TemplateFs, root: string): Promise<{ path: string; text: string; clamped: boolean } | undefined>;
  ```

- [ ] **Step 1: Failing tests**
  - contain-path: inside → `"ok"`; a target resolving under `..` → `"outside"`; resolving to `.env` inside → `"secret"`; realpath undefined → `"unresolved"`.
  - template: picks the first existing path in order; skips a `"not-file"` (directory) and continues; a symlink resolving outside the root is skipped; a template path that is a symlink to `.env` inside the root is skipped (containment `"secret"`); a NUL byte is skipped; 9,000 chars of lines → clamped at a line boundary ≤ 8,000 and `clamped: true`; none → `undefined`. `readRegularFile` is called with `32 * 1024`.
  - resolveRepository: `prefer.root` matching a repo's `rootPath` (by `sameFile`) wins over `prefer.file`; then `repoContaining`; then the existing one/Quick Pick behaviour.
- [ ] **Step 2: Run** `bunx vitest run test/unit/scm-contain-path.test.ts test/unit/scm-template.test.ts test/unit/scm-repo-select.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; move `createReviewCommands`' private `resolve` body into `containPath` and call it there; `createScmCommands`' `resolveRepo(preferFile)` becomes a call to `resolveRepository(deps, { file: preferFile })` with identical messages; `collectDiff` call sites use `scopeSource(repo, "staged" | "all")`.
- [ ] **Step 4: Run** `bun run test`, `bun run typecheck` and `bun run lint` — Expected: PASS, including every existing scm and review-commands test unchanged.
- [ ] **Step 5: Commit** `refactor(scm): diff sources, shared repo resolution and path containment; template reader`.

### Task 4: Forge URLs (`src/scm/pr-url.ts`, pure)

**Files:**
- Create: `src/scm/pr-url.ts`
- Test: `test/unit/scm-pr-url.test.ts`

**Interfaces:**
- Consumes: `ForgeRepo` from `src/branch/remote.ts`; `safeExternalUrl` from `src/branch/safety.ts`.
- Produces:
  ```ts
  const PR_URL_TITLE_MAX = 200;
  interface PrSide { readonly forge: ForgeRepo; readonly branch: string }
  function prCompareUrl(input: { base: PrSide; head: PrSide; title: string }): { url: string; fork: boolean } | undefined;
  ```

- [ ] **Step 1: Failing tests** (exact strings):
  - GitHub same repo, base `main`, head `feat/x`, title `a & b #1` → `https://github.com/o/r/compare/main...feat/x?expand=1&title=a+%26+b+%231`, `fork: false`.
  - GitHub fork, base `up/r`, head `me/r` → `https://github.com/up/r/compare/main...me:r:feat/x?expand=1&title=…`, `fork: true`.
  - GitLab same repo → path `/g/sub/r/-/merge_requests/new`, query keys `merge_request[source_branch]`, `merge_request[target_branch]`, `merge_request[title]`; GitLab fork → on the head repo with the same keys.
  - Bitbucket same repo → `/w/r/pull-requests/new?source=feat%2Fx&dest=main` (no title); fork → on the head repo, `new URL(url).searchParams.get("dest") === "w2/r::main"` (encoded in the string by `URLSearchParams`). Step 3 also records, in a comment, the Bitbucket Cloud reference confirming this `dest` form; if none can be found, a Bitbucket fork returns `undefined` (Copy only) and this test asserts that instead.
  - `Org/Repo` vs `org/repo` → same-repo URL.
  - Refusals → `undefined`: host `github.com@evil.com`; host with `:`; repo segment `..`; branch `a/../../x`; GitHub repo of three segments; repo containing `:` on GitHub; base and head on different hosts; different services.
  - A 300-char title is clamped to 200 in the URL.
- [ ] **Step 2: Run** `bunx vitest run test/unit/scm-pr-url.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** with `URLSearchParams`; branch segments encoded one by one and joined with `/`; after building, require `new URL(url).hostname === forge.host` (the side the URL is built on) and `safeExternalUrl(url) !== undefined`.
- [ ] **Step 4: Run** the same command, `bun run typecheck`, `bun run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(scm): forge compare URLs for a drafted pull request, forks included`.

### Task 5: Prompt and reply (`src/scm/pr-description.ts`, pure)

**Files:**
- Create: `src/scm/pr-description.ts`
- Test: `test/unit/scm-pr-description.test.ts`

**Interfaces:**
- Consumes: `fenceFor`, `headerSafe` from `src/branch/review-context.ts`; `filterStyleExamples` from `src/scm/commit-message.ts`.
- Produces:
  ```ts
  const PR_COMMITS_MAX = 50, PR_COMMIT_MAX_CHARS = 2_000, PR_COMMITS_MAX_CHARS = 12_000;
  interface CommitWindow { readonly messages: readonly string[]; readonly note?: string; readonly unavailable: boolean }
  function commitWindow(entries: readonly { hash: string; message: string }[], mergeBase: string): CommitWindow;
  function usesConventionalCommits(messages: readonly string[]): boolean;
  function buildPrDescriptionPrompt(input: { branch: string; base: string; diffBlock: string; commits: CommitWindow; template?: string }): string;
  interface Draft { readonly title: string; readonly body: string }
  function splitDraft(reply: string, branch: string): Draft | undefined;  // undefined = nothing usable
  function draftText(d: Draft): string; // `${title}\n\n${body}` (just title when body empty)
  ```

- [ ] **Step 1: Failing tests**
  - `commitWindow`: entries containing the merge-base hash → `{ messages: [], unavailable: true, note: "Commit messages unavailable with this Git extension." }`; 51 entries → 50 kept, note `"Older commits omitted (showing the latest 50)."`; a 3,000-char message clamped to 2,000; ten 2,000-char messages → kept newest-first until 12,000, note states the actual count kept.
  - `usesConventionalCommits`: 3 of 4 non-automation subjects `feat(x): …` → true; mostly plain → false; `chore(release): 1.0` ignored as automation (what `filterStyleExamples` already drops).
  - prompt: contains `headerSafe(branch)`/`headerSafe(base)`, the diff block, every kept message inside a fence; a message containing ```` ``` ```` cannot close its fence (`fenceFor` picks a longer one); template text appears only when given; a template containing ```` ``` ```` cannot close its fence; the template's path never appears; `commits.note` (e.g. the unavailable note) appears in the prompt; Conventional style instruction present iff detected.
  - `splitDraft`: plain `Title\n\nBody` ; `# Title` ; `Title: X` ; `Here's a PR description:\n\n```markdown\n# T\n\nBody with\n```ts\ncode\n```\n```` → title `T`, body keeps the inner block; `## Summary\n…` first → title from branch `feat/add-thing` = `Add thing`, body starts with `## Summary`; whitespace-only → `undefined`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/scm-pr-description.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Branch humanising: last `/` segment, `-`/`_` → space, first letter upper-cased.
- [ ] **Step 4: Run** the same command, `bun run typecheck`, `bun run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(scm): the pull-request description prompt and reply parsing`.

### Task 6: The command (`src/scm/pr-commands.ts`)

**Files:**
- Create: `src/scm/pr-commands.ts`
- Test: `test/unit/scm-pr-commands.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5 (`GatedAgentInvoke` type from `src/egress/gated-client.ts`, `collectDiff`, `collectedToFiles`, `collectedToOmissions`, `resolveRepository`, `baseCandidates`, `preselect`, `findTemplate`, `prCompareUrl`, `commitWindow`, `buildPrDescriptionPrompt`, `splitDraft`, `draftText`), `parseRemote` from `src/branch/remote.ts` (each side's remote is found by **exact name** in `repo.remotes()`; a missing remote or empty `fetchUrl` → Copy only — never `chooseRemote`, which falls back to `origin`), `sameFile`, `BranchState`.
- Produces:
  ```ts
  interface PrCommandDeps {
    git(): Promise<GitApiLike | undefined>;
    invoke(): GatedAgentInvoke<unknown> | undefined;   // bound to "prDescription"; undefined = disconnected
    agent(): string;
    skipSecretFiles(): boolean;
    forgeHosts(): Readonly<Record<string, unknown>>;
    branchState(): BranchState;
    templateFs: TemplateFs;
    activeFile(): string | undefined;
    openUntitled(opts: { fileName: string; content: string }): Promise<(() => string) | undefined>;
    copy(text: string): Promise<void>;
    openExternal(url: string): Promise<boolean>;
    window: WindowApi;
    log: Logger;
  }
  function createPrCommands(deps: PrCommandDeps): { draftPrDescription(arg?: unknown): Promise<void> };
  ```
  `arg` is read only as `{ rootUri: { fsPath: string } }` when it has exactly that shape (an `scm/title` click); anything else is ignored.

- [ ] **Step 1: Failing tests** (a fake repo with the Task 2 verbs, a recording `invoke`):
  - happy path: buffer `Pull request description.md` holds `draftText`; `invoke` got meta `action: "Draft PR Description"`, files noted `branch vs origin/main`, `inputs` `["3 commit messages (origin/main..feat/x)", "pull-request template (.github/pull_request_template.md)"]`.
  - an `scm/title` arg's root beats the active file's repo.
  - one candidate → no Quick Pick; several → Quick Pick with `preselect`'s pick first (`picked`); Escape → nothing invoked.
  - disconnected → *"Nimbus: not connected to Gateway."* and no git verb called; `GitVerbMissing` → *"Nimbus: this needs a newer VS Code Git extension."*
  - detached HEAD; no candidates; `mergeBase` undefined; merge base equal to `headCommit()`; commits but `rangeFiles` empty: each its spec message, nothing invoked.
  - `rangeLog` returning the merge-base hash → commits dropped, the omission note present, still invoked.
  - a merged-in-`main` branch: `rangeLog` is called with exactly `(mergeBase, 51)` and its entries are the only commits sent (the range is git's, not ours).
  - a `.env`→`config.txt` rename in the range is named under skipped secrets and its diff absent from the prompt.
  - staged-only and unstaged-only working changes each add *"Uncommitted changes not included."*
  - template clamped → its omission note.
  - `commitWindow` unavailable → no commit entry in `inputs`, the unavailable note in omissions.
  - `branch`/`base` with a bidi-override character reach `inputs` and file notes only through `headerSafe`.
  - the uncommitted note appears in the omissions **and** in the result notification text.
  - local `feat/x` tracking `origin/feat-x-remote`: the compare URL's head is `feat-x-remote`.
  - every range file excluded (one secret, one binary) → *"Nimbus: nothing to describe — one or more changed files were skipped as possibly secret-bearing."* (the shared cascade, prefixed "nothing to describe — "), nothing invoked.
  - action rows (each with the buffer **edited** to `New title\n\nNew body` before the click): open PR → label `Copy and open pull request #7`, copies `New title\n\nNew body`, opens the PR URL; merged PR state `MERGED` → ignored; watcher state for another branch → ignored; an open PR with no number → label `Copy and open the pull request`; an open PR whose URL fails `safeExternalUrl` → falls to the compare row; GitLab fork → notification includes *"check the target project"*; buffer edited to a title only on GitHub → copies the title (never an empty string); same-repo GitHub → label `Copy and open on GitHub`, URL title `New+title`, copies `New body`; fork GitHub → URL on the base repo; no upstream → label `Copy`, message includes *"Push the branch first — the forge doesn't know it yet."*; local base → `Copy`; Bitbucket same repo → copies title and body; buffer emptied → *"Nimbus: the draft is empty."*, nothing copied; `openExternal` false → warning that the draft is on the clipboard.
- [ ] **Step 2: Run** `bunx vitest run test/unit/scm-pr-commands.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** in the spec's order (repo → client → branch → candidates/pick → merge base → head check → commits → collect → template → invoke → buffer → mode → notification → click). Wrap the body like `contain` in `commands.ts` so a throw becomes `reportCommandFailure`, except `GitVerbMissing`, which gets its own message. Every message, label and note string is the spec's.
- [ ] **Step 4: Run** the same command, `bun run test`, `bun run typecheck`, `bun run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(scm): Draft Pull Request Description`.

### Task 7: Wiring, manifest and docs

**Files:**
- Modify: `src/extension.ts`, `package.json`, `README.md`, `CLAUDE.md`, `docs/architecture.md`, `docs/settings.md`, `docs/ROADMAP.md`
- Test: `test/unit/extension.test.ts`, new `test/unit/manifest-pr-description.test.ts`; `test/unit/helpers/manifest.ts` gains `"scm/title"` in its `menus` type and a `scmTitle` export

**Interfaces:**
- Consumes: `createPrCommands` (Task 6), `gateRawAgentInvoke(client, egressGate, "prDescription", runWithProgress)`.

- [ ] **Step 1: Failing tests**
  - manifest: `nimbus.draftPrDescription` declared with the title, category and icon; not hidden in `commandPalette`; present in `scm/title` with `when: "scmProvider == git"`, `group: "navigation"`, and in `view/title` with `when: "view == nimbus.branchView"`, `group: "navigation"`; the `nimbus.scm.skipSecretFiles` description names *Draft Pull Request Description*.
  - extension: executing `nimbus.draftPrDescription` against the test harness's fake git and client shows the gate modal offering `Always send PR Descriptions here`; choosing it writes `nimbus.preflight.skip.prDescription = true` to `ctx.workspaceState`, and the call proceeds to open an untitled buffer; with `nimbus.preflight.skip.scm` already true, the modal still appears.
- [ ] **Step 2: Run** `bunx vitest run test/unit/manifest-pr-description.test.ts test/unit/extension.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Register the command; deps from `gitApi`, `nimbus()`, `settings.askAgent()`, `settings.scmSkipSecretFiles()`, the forge-hosts setting the watcher uses (Restricted Mode rules unchanged), `branchWatcher.current()`, a `templateFs` over node `fs/promises` (`realpath`; `open`→`fstat().isFile()`→`read` ≤ maxBytes), the active editor's `file` path, `realUntitled` (injected opener wrapped to return `undefined`, as `reviewCommands` does), `writeClipboard`, the `openExternal` that returns a boolean. Update `docs/settings.md` and the README settings row for `skipSecretFiles`; `CLAUDE.md` (the SCM trio paragraph gains the command; the layout line gains `pr-description.ts`, `pr-url.ts`, `pr-commands.ts`, `base-branch.ts`, `template.ts`, `contain-path.ts`); README features; `docs/architecture.md` (diff sources, `EgressMeta.inputs`, the `"prDescription"` kind and why it is separate, the commit-range guard, the URL rules); `docs/ROADMAP.md` (remove *A drafted pull-request description*).
- [ ] **Step 4: Run** the full gate: `bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` — Expected: all pass.
- [ ] **Step 5: Commit** `feat: wire Draft Pull Request Description; docs`.

After merge: the real-editor pass the spec lists (this repo with its template; a branch with no upstream; a branch with an open PR; a fork remote), then retire the spec and this plan into `docs/architecture.md`.
