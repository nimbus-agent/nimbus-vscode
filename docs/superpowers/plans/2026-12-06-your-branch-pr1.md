# Your branch — PR 1 (watcher, view, build state, notification, Sync now) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Your branch" sidebar view and status-bar item that show the current branch's pull request, its review comments (as rows that open their file and line) and its latest CI run, with a notification when a run finishes and an explicit *Sync now*.

**Architecture:** A pure, injected-deps branch watcher in `src/branch/` resolves the branch's PR and CI run from the local index (`itemsResolveRef`, `itemsReviews`, `queryItems`) on branch change, reconnect, refresh and a 60 s / 5 min timer, and publishes one immutable `BranchState`. The view (`createDataView`), the status-bar controller and the notifier are subscribers; `extension.ts` wires them to `vscode` through existing `deps.window` seams, so this PR adds no new `vscode`-importing file.

**Tech Stack:** TypeScript (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), `@nimbus-dev/client` 0.24.0, Vitest (`bun run test`), Biome, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-06-your-branch-design.md` (read it; this plan implements its §1, §2 without the walkthrough, §5, §7, and the review revisions that touch those). PR 2 (walkthrough, hover, handled marks) and PR 3 (model actions, `"review"` gate kind) get their own plans.

## Global Constraints

- IPC only through the typed client; no `querySql(`; no `.agentInvoke` / `.askStream` anywhere in `src/branch/` (this PR makes no model call).
- Automatic reads are local-index reads only. `connectorSync` runs **only** from the *Sync now* command.
- Timer: **60 s** while the latest run's conclusion is `running`, **5 min** otherwise.
- Sync-now completion poll: `connectorStatus` every **2 s**, at most **60 s**, until `status !== "syncing"` or `lastSyncAt` advances.
- CI conclusion read: `queryItems({ services: [svc], types: ["ci_run"], sinceMs: t, untilMs: t, limit: 50 })`, match `candidate.id === item.indexPrimaryKey`, read `rawMeta.conclusion`.
- Final conclusions: `success`, `failure`, `cancelled` only. `running`, `unknown` and a missing conclusion are never final.
- Every third-party `url` opened only if `new URL(url).protocol` is `https:` or `http:`.
- Every `comment.path` rejected if absolute or containing a `..` segment, and must pass `isWithinRoot` (`src/chat/attachment-paths.ts`) before it is opened.
- Settings: `nimbus.branch.showStatusBarItem` (boolean, `true`), `nimbus.branch.notifyBuildFinished` (boolean, `true`), `nimbus.branch.forgeHosts` (object, `{}`), the last in `capabilities.untrustedWorkspaces.restrictedConfigurations`.
- Service ids (verified in gateway `connectors/*-sync.ts`): `github`, `gitlab`, `bitbucket`, CI `github_actions`; PR `metadata.repo` on GitHub is `owner/name`.
- No hand edits to `CHANGELOG.md`. Commit titles are Conventional Commits.

## Review Focus

1. **A branch with several remotes** (fork workflow: `origin` = fork, `upstream` = canonical) — the PR lives in the canonical repo; the branch's upstream remote must win over `origin`. → Task 1 test `prefers the branch's upstream remote over origin`.
2. **Switching branch while a tick is in flight** — the slow result for the old branch must not overwrite the new branch's state. → Task 5 test `drops a result for a branch the user has left`.
3. **Startup with a build already finished, or a branch switch onto one** — must not notify. → Task 6 tests `no notification for the first state seen` and `baseline resets on branch change`.
4. **A Gateway older than Phase 8.5** (`-32601` from `items.resolve`) — one clear state, polling stops until reconnect, no log spam every 5 min. → Task 5 test `stops polling on method-not-found until reconnect`.
5. **A reviewer comment whose `path` is `../../.ssh/id_rsa` or whose `url` is `file:///…` / `command:…`** — never opened. → Task 7 tests `refuses a path outside the repo` and `refuses a non-http url`.

---

## File map

| File | Responsibility |
| --- | --- |
| `src/branch/remote.ts` (new) | `parseRemote`, `chooseRemote` — remote URL → `{ service, repo }` |
| `src/scm/git-types.ts`, `src/scm/real-git.ts` (modify) | expose remotes and the branch's upstream remote |
| `src/branch/threads.ts` (new) | review comments → ordered threads |
| `src/branch/ci.ts` (new) | CI candidate → conclusion |
| `src/branch/state.ts` (new) | `BranchState` and related types only |
| `src/branch/watcher.ts` (new) | the tick, cadence, fencing, failure states, subscribers |
| `src/branch/notify.ts` (new) | run transitions → notification decision |
| `src/branch/status-bar.ts` (new) | `BranchState` → status-bar render + controller |
| `src/branch/safety.ts` (new) | `safeExternalUrl`, `safeRepoPath` |
| `src/branch/rows.ts`, `src/branch/branch-view.ts` (new) | `BranchState` → `SidebarItem[]`; the view |
| `src/branch/sync-now.ts` (new) | services to sync, sync, wait for completion |
| `src/settings.ts`, `package.json`, `docs/settings.md`, `src/extension.ts`, `CLAUDE.md`, `docs/architecture.md` (modify) | wiring, manifest, docs |

Tests: one `test/unit/branch-<module>.test.ts` per new module, plus the existing `scm-real-git.test.ts`, `manifest-capabilities.test.ts` and a new `manifest-branch.test.ts`.

---

### Task 1: Remote → forge and repo (after Task 2's `RemoteLike` type)

**Files:** Create `src/branch/remote.ts`; Test `test/unit/branch-remote.test.ts`

**Interfaces:**
- Produces:
  - `export type ForgeService = "github" | "gitlab" | "bitbucket";`
  - `export interface ForgeRepo { readonly service: ForgeService; readonly repo: string; readonly host: string }`
  - `export function parseRemote(url: string, forgeHosts: Readonly<Record<string, unknown>>): ForgeRepo | undefined`
  - `chooseRemote` takes `RemoteLike`, which **Task 2 declares in `src/scm/git-types.ts`** (so `src/scm` never imports from `src/branch`). Do Task 2's type addition first, then this task.
  - `export function chooseRemote(remotes: readonly RemoteLike[], upstreamRemote: string | undefined): RemoteLike | undefined`

- [ ] **Step 1: Write the failing tests**

```ts
test.each([
  ["git@github.com:acme/api.git", { service: "github", repo: "acme/api", host: "github.com" }],
  ["https://github.com/acme/api", { service: "github", repo: "acme/api", host: "github.com" }],
  ["ssh://git@github.com/acme/api.git", { service: "github", repo: "acme/api", host: "github.com" }],
  ["https://gitlab.com/grp/sub/proj.git", { service: "gitlab", repo: "grp/sub/proj", host: "gitlab.com" }],
  ["git@bitbucket.org:ws/repo.git", { service: "bitbucket", repo: "ws/repo", host: "bitbucket.org" }],
  ["https://user:tok@github.com/acme/api.git", { service: "github", repo: "acme/api", host: "github.com" }],
])("parseRemote(%s)", (url, want) => expect(parseRemote(url, {})).toEqual(want));

test("an unknown host is undefined unless forgeHosts maps it", () => {
  expect(parseRemote("git@git.corp.example:team/svc.git", {})).toBeUndefined();
  expect(parseRemote("git@git.corp.example:team/svc.git", { "git.corp.example": "gitlab" }))
    .toEqual({ service: "gitlab", repo: "team/svc", host: "git.corp.example" });
});
test("a forgeHosts value that is not a known service is ignored", () =>
  expect(parseRemote("git@x.example:a/b.git", { "x.example": "svn" })).toBeUndefined());
test("a local path or garbage is undefined", () => {
  expect(parseRemote("/srv/git/repo.git", {})).toBeUndefined();
  expect(parseRemote("", {})).toBeUndefined();
});
test("prefers the branch's upstream remote over origin", () => {
  const r = [{ name: "origin", fetchUrl: "a" }, { name: "upstream", fetchUrl: "b" }];
  expect(chooseRemote(r, "upstream")?.name).toBe("upstream");
});
test("falls back to origin, then the first remote with a fetchUrl", () => {
  expect(chooseRemote([{ name: "x", fetchUrl: "1" }, { name: "origin", fetchUrl: "2" }], undefined)?.name).toBe("origin");
  expect(chooseRemote([{ name: "x", fetchUrl: undefined }, { name: "y", fetchUrl: "2" }], undefined)?.name).toBe("y");
  expect(chooseRemote([], undefined)).toBeUndefined();
});
```

- [ ] **Step 2: Run to verify they fail** — `bunx vitest run test/unit/branch-remote.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** `parseRemote` and `chooseRemote`. Host matching is case-insensitive; strip credentials, a trailing `.git` and trailing `/`; built-in hosts `github.com`, `gitlab.com`, `bitbucket.org`; `forgeHosts` entries override built-ins. The repo is the full path after the host (GitLab subgroups kept). Do not read gateway source to confirm the GitLab/Bitbucket repo forms (CLAUDE.md: the gateway is reached only through the typed client); Task 11's live pass confirms them, and a mismatch there shows as *No pull request indexed*.
- [ ] **Step 4: Run to verify they pass.**
- [ ] **Step 5: Commit** — `feat(branch): map a git remote to its forge and repo`

### Task 2: Git seam exposes remotes and the upstream remote

**Files:** Modify `src/scm/git-types.ts`, `src/scm/real-git.ts`; Test `test/unit/scm-real-git.test.ts`; update every test double implementing `GitRepositoryLike` (find them with `rg "changedPathsNow" test/`).

**Interfaces:**
- Produces, in `src/scm/git-types.ts`: `export interface RemoteLike { readonly name: string; readonly fetchUrl: string | undefined }`, and on `GitRepositoryLike`: `remotes(): readonly RemoteLike[]` and `upstreamRemote(): string | undefined` — both read off already-materialised state, no subprocess. **Run this task before Task 1.**

- [ ] **Step 1: Write failing tests** in `scm-real-git.test.ts`: a raw repo whose `state.remotes` is `[{ name: "origin", fetchUrl: "git@github.com:a/b.git" }]` and `state.HEAD.upstream = { remote: "origin", name: "main" }` adapts to `remotes()` → `[{ name: "origin", fetchUrl: "git@github.com:a/b.git" }]` and `upstreamRemote()` → `"origin"`; a raw repo with no `remotes` and no `upstream` → `[]` and `undefined`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/scm-real-git.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Add to `RawRepository.state`: `remotes?: Array<{ name: string; fetchUrl?: string }>` and `HEAD?: { name?: string; upstream?: { remote: string; name: string } }`.
- [ ] **Step 4: Run** `bun run test` and `bun run typecheck` → both pass (the test doubles now implement the two methods).
- [ ] **Step 5: Commit** — `feat(scm): expose a repository's remotes and its branch's upstream remote`

### Task 3: Review comments → ordered threads

**Files:** Create `src/branch/threads.ts`; Test `test/unit/branch-threads.test.ts`

**Interfaces:**
- Consumes: `ReviewEntry` from `@nimbus-dev/client`.
- Produces:
  - `export interface ReviewThread { readonly key: string; readonly root: ReviewEntry; readonly replies: readonly ReviewEntry[]; readonly path: string | null; readonly line: number | null; readonly lastActivityAt: number }`
  - `export function buildThreads(comments: readonly ReviewEntry[]): ReviewThread[]` — `key` is the root's `id`.

- [ ] **Step 1: Write failing tests** (build entries with a small `entry({ id, inReplyTo, path, line, modifiedAt })` helper):
  - `a reply to a reply nests under the root` — c (→ b) and b (→ a) both appear in a's `replies`, oldest first.
  - `an orphan reply becomes its own thread` — `inReplyTo: "missing"` → its own root.
  - `a cycle terminates` — a → b, b → a: two entries in total across the result, no hang.
  - `orders by path then line, line-less last, ties oldest first` — inputs `b.ts:5`, `a.ts:9`, `a.ts:2`, `(null)`, `a.ts:2 (newer)` → `a.ts:2, a.ts:2 (newer), a.ts:9, b.ts:5, null`.
  - `lastActivityAt is the newest modifiedAt in the thread`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `buildThreads`. Walk `inReplyTo` with a visited set; an entry whose chain loops or leaves the set becomes a root.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(branch): group review comments into ordered threads`

### Task 4: CI candidate → conclusion

**Files:** Create `src/branch/ci.ts`; Test `test/unit/branch-ci.test.ts`

**Interfaces:**
- Consumes: `RefCandidate`, `IndexedItem` from `@nimbus-dev/client` (`QueryItemsParams` / `QueryItemsResult` are **not** exported from the package entrypoint).
- Produces:
  - `export type CiConclusion = "success" | "failure" | "cancelled" | "running" | "unknown";`
  - `export function isFinal(c: CiConclusion): boolean`
  - `export interface CiQueryLike { queryItems(p: { services?: string[]; types?: string[]; sinceMs?: number; untilMs?: number; limit?: number }): Promise<{ items: IndexedItem[] }> }` (structural; the real `NimbusClient` satisfies it)
  - `export async function readConclusion(client: CiQueryLike, run: RefCandidate): Promise<CiConclusion>`

- [ ] **Step 1: Write failing tests:**
  - `queries one service, one type, the candidate's exact time, limit 50` — asserts the params equal `{ services: [run.service], types: ["ci_run"], sinceMs: run.modified_at, untilMs: run.modified_at, limit: 50 }`.
  - `matches on indexPrimaryKey, not id` — an item with `id: run.id` but a different `indexPrimaryKey` is ignored; the one with `indexPrimaryKey: run.id` and `rawMeta: { conclusion: "failure" }` yields `"failure"`.
  - `an unrecognised or missing conclusion is "unknown"` (`rawMeta: { conclusion: "skipped" }`, no `rawMeta`, no match).
  - `isFinal` is true for exactly `success`, `failure`, `cancelled`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(branch): read a CI run's conclusion from the index`

### Task 5: The branch watcher

**Files:** Create `src/branch/state.ts`, `src/branch/watcher.ts`; Test `test/unit/branch-watcher.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4; `GitRepositoryLike`, `repoContaining` (`src/scm/repo-select.ts`).
- Produces (`state.ts`):

```ts
export type BranchIdle =
  | { kind: "no-repo" } | { kind: "detached" } | { kind: "no-remote" }
  | { kind: "unknown-host"; host: string } | { kind: "disconnected" }
  | { kind: "gateway-too-old" } | { kind: "reviews-forbidden" };
export interface BranchRun { readonly candidate: RefCandidate; readonly conclusion: CiConclusion }
export interface BranchReviews { readonly reviews: readonly ReviewEntry[]; readonly reviewsTruncated: boolean; readonly threads: readonly ReviewThread[]; readonly truncated: boolean }
export type BranchState =
  | { kind: "idle"; reason: BranchIdle; checkedAt: number }
  | { kind: "ready"; repoRoot: string; branch: string; forge: ForgeRepo;
      pr: RefCandidate | undefined; run: BranchRun | undefined;
      reviews: BranchReviews | undefined; error: string | undefined; checkedAt: number };
```

- Produces (`watcher.ts`):

```ts
export interface BranchClientLike extends CiQueryLike {
  itemsResolveRef(p: ItemsResolveRefParams): Promise<ItemsResolveRefResult>;
  itemsReviews(id: string): Promise<ItemsReviewsResult>;
}
export interface BranchWatcherDeps {
  client(): BranchClientLike | undefined;          // undefined ⇒ disconnected
  repositories(): readonly GitRepositoryLike[];   // extension.ts caches the resolved GitApiLike; [] until it resolves
  activeFileName(): string | undefined;           // undefined for untitled/virtual/no editor
  forgeHosts(): Readonly<Record<string, unknown>>;
  now(): number;
  setTimer(fn: () => void, ms: number): { dispose(): void };
  log: { debug(m: string): void; warn(m: string): void };
}
export interface BranchWatcher {
  current(): BranchState;
  onChange(l: (s: BranchState) => void): { dispose(): void };
  tick(): Promise<void>;                           // coalesced only for the SAME (repoRoot, branch); a tick for a different target starts at once and supersedes the older one via a generation fence
  reset(): void;                                   // on reconnect: clears too-old/forbidden latch
  dispose(): void;
}
export const RUNNING_POLL_MS = 60_000;
export const IDLE_POLL_MS = 300_000;
export function createBranchWatcher(deps: BranchWatcherDeps): BranchWatcher
```

- [ ] **Step 1: Write failing tests** (fake client, fake repos, fake timer that records `ms` and can fire):
  - `resolves the PR by branch, repo and service, and the run with no service` — asserts the two `itemsResolveRef` calls' params.
  - `loads reviews only when the PR's modified_at changed` — two ticks with the same PR: `itemsReviews` called once.
  - `keeps the last resolved repository when the active file is untitled` — first tick with a file in repo B, then `activeFileName` → `undefined` with two repos: state still names repo B.
  - `idle reasons` — detached HEAD → `detached`; no remotes → `no-remote`; unknown host → `unknown-host` with host; no client → `disconnected`.
  - `drops a result for a branch the user has left` — tick 1 starts on `a` with a deferred `itemsResolveRef`; branch becomes `b`; tick 2 completes; tick 1 completes last → state names `b`.
  - `stops polling on method-not-found until reconnect` — `itemsResolveRef` rejects `{ code: -32601 }` → `gateway-too-old`, no timer re-armed, one `warn`; `reset()` then `tick()` calls the client again.
  - `reviews forbidden` — `itemsReviews` rejects with a message containing `ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT` → `reviews-forbidden`.
  - `a transient error keeps the last good PR and run and sets error` — the next tick's rejection leaves `pr`/`run` and sets `error`.
  - `re-arms 60 s while running, 5 min otherwise`.
  - `onChange fires only when the state changed` (compare ignoring `checkedAt`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Detect `-32601` by `(e as { code?: unknown }).code === -32601` or a message containing `Method not found`. A tick records the `(repoRoot, branch)` it started for and discards its result if that no longer matches `current` inputs when it finishes.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** — `feat(branch): watch the current branch's PR, reviews and CI run`

### Task 6: Build-finished notification decision

**Files:** Create `src/branch/notify.ts`; Test `test/unit/branch-notify.test.ts`

**Interfaces:**
- Consumes: `BranchState`, `isFinal`.
- Produces:
  - `export interface BuildNotice { readonly ok: boolean; readonly message: string; readonly runUrl: string | undefined }`
  - `export function createBuildNotifier(now: () => number): { observe(s: BranchState): BuildNotice | undefined }`

- [ ] **Step 1: Write failing tests:**
  - `no notification for the first state seen` (already `failure`).
  - `running → success notifies once` with `ok: true`; observing the same state again → `undefined`.
  - `a new run id seen already final notifies`.
  - `unknown never notifies` (running → unknown).
  - `baseline resets on branch change` and `on repository change` (new branch already `failure` → `undefined`).
  - Message copy, exact: success → `` `Build passed on ${branch}: ${title} · synced ${age}` ``; failure → `` `Build failed on ${branch}: ${title} · synced ${age}` ``; cancelled → `` `Build cancelled on ${branch}: ${title} · synced ${age}` ``. `age` is `formatRelativeTime(now(), candidate.modified_at)` (`src/sidebar/relative-time.ts`), which already ends in `ago` or reads `just now`.
- [ ] **Step 2–4:** run → FAIL, implement, run → PASS. A reconnect is handled by the caller calling a fresh `createBuildNotifier` (Task 9).
- [ ] **Step 5: Commit** — `feat(branch): decide when a finished build is worth a notification`

### Task 7: Safety helpers

**Files:** Create `src/branch/safety.ts`; Test `test/unit/branch-safety.test.ts`

**Interfaces:**
- Produces: `export function safeExternalUrl(raw: string | null | undefined): string | undefined` and `export function safeRepoPath(repoRoot: string, path: string | null): string | undefined` (absolute path inside the repo, or `undefined`).

- [ ] **Step 1: Write failing tests:** `refuses a non-http url` — `file:///etc/passwd`, `command:nimbus.x`, `vscode://x`, `javascript:alert(1)`, `/tmp/x`, `null` → `undefined`; `https://github.com/a/b/pull/1` passes. `refuses a path outside the repo` — `../../.ssh/id_rsa`, `/etc/passwd`, `C:\\x`, `a/../../b` → `undefined`; `src/a.ts` → joined absolute path (use `path.join` and assert with `path.join` so it holds on Windows).
- [ ] **Step 2–4:** FAIL → implement (reuse `isWithinRoot` from `src/chat/attachment-paths.ts`) → PASS.
- [ ] **Step 5: Commit** — `feat(branch): refuse unsafe review paths and urls`

### Task 8: Rows, view and status bar

**Files:** Create `src/branch/rows.ts`, `src/branch/branch-view.ts`, `src/branch/status-bar.ts`; Tests `test/unit/branch-rows.test.ts`, `test/unit/branch-status-bar.test.ts`

**Interfaces:**
- Consumes: `BranchState`, `ReviewThread`, `safeExternalUrl`, `safeRepoPath`, `createDataView`, `SidebarItem`, `StatusBarItemHandle`, `formatRelativeTime`.
- Produces:
  - `export function branchRows(s: BranchState, now: number): SidebarItem[]`
  - `export function createBranchView(deps: { connection: SidebarConnection; watcher: Pick<BranchWatcher, "current"> ; now?: () => number }): SidebarView`
  - `export function formatBuildStatus(s: BranchState, show: boolean, now: number): { text: string; tooltip: string; command: string } | undefined`
  - `export function createBuildStatusBarController(item: StatusBarItemHandle, now?: () => number): { update(s: BranchState, show: boolean): void; dispose(): void }`
  - Commands used by rows (registered in Task 9): `nimbus.branch.openUrl` (arg: url string), `nimbus.branch.openComment` (args: absolute path, 1-based line or `null`), `nimbus.branch.syncNow`, `nimbus.refreshBranch`; the unknown-host row runs `workbench.action.openSettings` with `"nimbus.branch.forgeHosts"`.

- [ ] **Step 1: Write failing tests** (`branch-rows.test.ts`), one per row shape from spec §2:
  - PR row: label `` `#${number} ${title}` ``, description `` `${state} · checked ${age}` ``, command `nimbus.branch.openUrl` with the URL — and **no command** when `safeExternalUrl` refuses it.
  - Run row: icon `loading~spin` / `pass` / `error` / `circle-slash` / `question` for running / success / failure / cancelled / unknown; label `` `CI: ${title}` ``.
  - Reviews row: `` `${name} ✓ approved` `` etc., one per reviewer, each reviewer's **latest** review by `modifiedAt`; `reviewsTruncated` adds `(newest 100)`.
  - Comments group: `` `Comments (${n})` ``, children grouped by path then a `Conversation` group; a thread row's label `` `L${line} ${author}: "${firstLine(body, 60)}"` ``, `authorName: null` → `unknown reviewer`, `body: null` → `(no text)`; command `nimbus.branch.openComment` with `safeRepoPath(...)`; a refused path (`thread.path !== null` and `safeRepoPath` is `undefined`) → no command and tooltip `Path is outside this repository — not opened`. A conversation thread (`path === null`) is **not** a refusal: its command is `nimbus.branch.openUrl` when `safeExternalUrl(root.url)` passes, otherwise none, and it gets no refusal tooltip. `truncated` adds a row `Showing the newest 500 comments`.
  - No PR: row `No pull request indexed for ${branch}` + a `Sync now` row (`nimbus.branch.syncNow`) + tooltip naming the 20-PR / sync-interval caveat.
  - Each idle reason has one row with the exact copy: `no-repo` → `Open a folder with a git repository`; `detached` → `Detached HEAD — check out a branch`; `no-remote` → `This repository has no remote`; `unknown-host` → `` `${host} isn't a forge Nimbus indexes` `` (command opens the setting); `gateway-too-old` → `This Gateway is too old for Your branch — update Nimbus`; `reviews-forbidden` → `The Gateway refused review reads — reconnect to declare the editor`; `disconnected` → no rows (so `viewsWelcome` shows).
  - `error` on a ready state adds a top row `` `Couldn't refresh: ${error}` `` with icon `warning`.
- [ ] **Step 2: Write failing tests** (`branch-status-bar.test.ts`): hidden when `show` is false, when idle, or when `run` is undefined; text `$(sync~spin) CI` / `$(check) CI` / `$(error) CI` / `$(circle-slash) CI` / `$(question) CI`; tooltip `` `${title} · ${conclusion} · synced ${age}` `` (`age` = `formatRelativeTime(now, candidate.modified_at)`) plus a line `Click to open Your branch`; command `nimbus.branchView.focus`.
- [ ] **Step 3: Run** both → FAIL. **Step 4: Implement**; `createBranchView` is a `createDataView` whose `loadData` returns `branchRows(watcher.current(), now())`. **Step 5: Run** → PASS.
- [ ] **Step 6: Commit** — `feat(branch): render Your branch rows and the build status-bar item`

### Task 9: Sync now

**Files:** Create `src/branch/sync-now.ts`; Test `test/unit/branch-sync-now.test.ts`

**Interfaces:**
- Consumes: `ConnectorOps` (`src/connectors/connector-client.ts`), `ConnectorOutcome`, `BranchState`.
- Produces:
  - `export function servicesToSync(s: BranchState, configured: readonly string[]): string[]`
  - `export async function syncNow(deps: { ops: Pick<ConnectorOps, "sync" | "detail">; services: readonly string[]; now(): number; sleep(ms: number): Promise<void> }): Promise<{ outcomes: Array<{ service: string; outcome: ConnectorOutcome }>; stillRunning: string[] }>`
  - `export const SYNC_POLL_MS = 2_000; export const SYNC_WAIT_MS = 60_000;`

- [ ] **Step 1: Write failing tests:**
  - `syncs the PR's and the run's services, deduplicated` (`github` + `github_actions`).
  - `adds the forge's CI companion when no run is known and it is configured` — `github` with `configured: ["github", "github_actions"]` → both; not configured → `["github"]`. GitLab → `["gitlab"]` only.
  - `waits until no longer syncing or lastSyncAt advances` — `detail` returns `syncing` twice then `ok`: three polls, `stillRunning` empty.
  - `gives up after 60 s and reports the service as still running`.
  - `a non-applied outcome is reported and not waited on` (`denied`, `failed`, `unreachable`).
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** — `feat(branch): sync the branch's connectors now and wait for them`

### Task 10: Wiring, manifest, settings and docs

**Files:** Modify `src/settings.ts`, `src/extension.ts`, `src/vscode-shim.ts`, `test/unit/vscode-stub.ts`, `package.json`, `docs/settings.md`, `README.md` (settings table), `test/unit/manifest-capabilities.test.ts`, `test/unit/extension.test.ts` (the tree-view registration list gains `nimbus.branchView` after `nimbus.connectorsView`), `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md`; Create `test/unit/manifest-branch.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces: `Settings.branchShowStatusBarItem(): boolean`, `Settings.branchNotifyBuildFinished(): boolean`, `Settings.branchForgeHosts(): Record<string, unknown>`.

- [ ] **Step 1: Write failing manifest tests** (`manifest-branch.test.ts`): view `nimbus.branchView` named `Your Branch` in the `nimbus` container; a `viewsWelcome` for it `when: "!nimbus.connected"`; commands `nimbus.branch.syncNow` (title `Sync Branch Now` — `Sync Now` is taken by `nimbus.syncConnector`) and `nimbus.refreshBranch` (title `Refresh Your Branch`), palette-visible, with `view/title` entries on `nimbus.branchView`; `nimbus.branch.openUrl` and `nimbus.branch.openComment` hidden (`"when": "false"`); the three settings with their defaults. Add `nimbus.branchView` to `VIEW_IDS` and `nimbus.branch.forgeHosts` to the `restrictedConfigurations` expectation in `manifest-capabilities.test.ts`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/manifest-branch.test.ts test/unit/manifest-capabilities.test.ts` → FAIL.
- [ ] **Step 3: Implement the manifest and settings** (`package.json` contributions, `src/settings.ts`, `docs/settings.md` **and `README.md`'s settings table** entries for all three — `check-settings-docs` checks both). Place the view after `nimbus.connectorsView`.
- [ ] **Step 4: Wire `extension.ts`:** `gitApi` is an async getter (`() => Promise<GitApiLike | undefined>`). Resolve it once, as `real-context-view.ts`'s `wireGit` does (with a disposal guard), cache the result, and pass `repositories: () => cached?.repositories() ?? []`; tick once it resolves. Attach each repository's `onDidChange` (and re-attach on `onDidOpenRepository`), but tick only when that repository's `branch()` or its chosen remote's `fetchUrl` changed — `onDidChange` fires on every working-tree update. Create the watcher with `client: () => nimbus()` (connected only), and `activeFileName` from the active editor when its scheme is `file`. Add `onDidChangeActiveTextEditor` to `WindowApi` in `vscode-shim.ts` (the stub already has it) → `tick()`. For `nimbus.branch.openComment`, add an injected `ActivateDeps.openAtLine?: (absPath: string, line: number | null) => Promise<void>` whose real default (in `activate`, via `vscode.window.showTextDocument`) clamps the 1-based line to the document's last line, selects it and reveals it centered — following `openUntitled` / `openDiff`; tests pass a fake. On connection state → `watcher.reset(); watcher.tick()` and a fresh `createBuildNotifier`; on `onDidChangeActiveTextEditor` → `tick()`. Subscribers: `branchView.refresh()`, the build status-bar controller (`createStatusBarItem(2, 98)`), and the notifier → `showInformationMessage` (success) / `showWarningMessage` (failure, cancelled) with *Open run* (`safeExternalUrl` then `openExternal`) and, on failure, *Show Your branch* (`nimbus.branchView.focus`), gated on `settings.branchNotifyBuildFinished()`. Register `nimbus.branch.openUrl` (refuse with a warning when `safeExternalUrl` is `undefined`), `nimbus.branch.openComment` (open the document, reveal the line clamped to the document's last line, select it), `nimbus.refreshBranch`, and `nimbus.branch.syncNow` (under `withProgress` titled `Syncing ${services}…`, report each non-applied outcome with the Connectors view's wording, then `watcher.tick()`; when `stillRunning` is non-empty, say `` `${names} still syncing — Your branch will update when it finishes` ``). On `onDidChangeConfiguration` affecting `nimbus.branch`: call `buildStatusBar.update(watcher.current(), settings.branchShowStatusBarItem())` (the watcher fires only on a state change) and `watcher.tick()` (for `forgeHosts`). Build `servicesToSync`'s `configured` list from `connectorOps.list()` filtered with `!isUnconfigured(c)` (`src/connectors/rows.ts`) — `connectorListStatus` returns every known service, so unfiltered it would always include `github_actions`. `showInformationMessage` takes a required `opts` argument (`{}`). Push every disposable onto `ctx.subscriptions`.
- [ ] **Step 5: Docs.** `CLAUDE.md`: add *Your branch* to the surface list and `src/branch/` to Layout (the "eight" `vscode` importers and the `EgressKind` "eight" are **unchanged** in this PR). `docs/architecture.md`: a short *Your branch* section recording the watcher's cadence, local-only reads, the `indexPrimaryKey` conclusion read, and the no-auto-sync ruling. `docs/ROADMAP.md`: mark nothing shipped yet (that happens on release); leave as is unless a statement there is now false.
- [ ] **Step 6: Run the full local gate** — `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` → all pass.
- [ ] **Step 7: Commit** — `feat(branch): wire the Your branch view, build status and Sync now`

### Task 11: Real-editor pass

No UI spec in this PR — a deliberate deviation from the spec's *Delivery* line, recorded in the PR description: the fixture workspace has no git remote, and teaching `test/ui/fake-gateway.ts` `items.*` plus faking a remote would test the fake. The F5 pass is the check.

- [ ] **Step 1:** Run the `verify-extension` skill against a live Gateway (≥ the Phase 8.5 build) on a repository with an open PR that has review comments and a CI run. Check: the PR, run and comment rows are right; a comment row opens its file and line; *Sync now* syncs and the view updates; the status-bar item matches the run; pushing a commit produces a *running* state and, after the build ends and a sync, exactly one notification; switching branch resets without a notification; an untitled editor keeps the branch; disconnect shows the welcome.
- [ ] **Step 2:** Record what was checked and what was not in `docs/development.md` → *Real-editor checks still open*.
- [ ] **Step 3: Commit** — `docs(development): record the Your branch real-editor pass`
