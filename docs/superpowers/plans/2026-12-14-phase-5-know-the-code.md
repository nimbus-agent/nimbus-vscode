# Phase 5 — Know the code you're reading: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** File → service → owner, the fast deploy check, four new gated briefs and feature flags in code, on `@nimbus-dev/client` 0.26.0.

**Architecture:** A new pure `src/services/` (URN matching, owner wording, three TTL caches behind a `ServicesClientLike` seam) feeds a new context-panel signal, an untrusted second part on the blame hover, and a lazily-loaded *Your branch* group. The briefs extend the existing catalog → gate → render pipeline with three new `BriefContext`s. Flags get their own `src/flags/` with one `real-*.ts` adapter.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` ^0.26.0, Vitest (vscode aliased to `test/unit/vscode-stub.ts`), Biome, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-14-phase-5-know-the-code-design.md`

## Global Constraints

- Branching: PR 2 is branch `feat/phase-5-services`, based on `chore/client-0.26` (PR 1, which pins `"@nimbus-dev/client": "^0.26.0"`). PR 3 is `feat/phase-5-briefs-flags`, based on PR 2. Rebase with `--onto origin/main <old base tip>` as each lower PR merges.
- TypeScript strict, no `any`, no non-null assertions, `exactOptionalPropertyTypes` (an absent optional is a missing key, never `undefined`), `noUncheckedIndexedAccess`.
- Only `src/extension.ts` and `real-*.ts` adapters import `vscode`. New adapter in this plan: `src/flags/real-flags-hover.ts` (twelve `vscode`-importing files afterwards; update CLAUDE.md's count).
- Only `src/egress/gated-client.ts` calls `.agentsX(` for a gated brief; `test/unit/egress-choke-point.test.ts`'s `GATED_BRIEF_CALLS` must list every one.
- No bare `.sort()` on strings (Sonar S2871): use the code-unit comparator `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`. No un-awaited promise inside `try` (S4822).
- Values from the catalog, CODEOWNERS or a flag provider are **untrusted**: never inside a trusted `MarkdownString`; escape with `escapeInline` from `src/markdown-text.ts`; links only via `safeExternalUrl`.
- `service` ids sent to the gateway: 1–64 characters, no control characters. Glossary `term`: 1–64, single line, no control characters.
- `deployPreflight` and `flagsList({ service })` only for `declared: true` services.
- TTLs: catalog 5 min, deploy check 2 min, flags 5 min. Failures not cached, except `-32602`, cached for the TTL as "not configured".
- Command Palette: a row-only command gets `"when": "false"`; one that can prompt stays visible; never a `*Focus` clause (use `editorIsOpen`).
- Gates per task: `bun run typecheck && bun run lint && bun run test`; before each PR also `bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents`. Never plain `bun test`.
- Commits end with the two attribution lines (Co-Authored-By, Claude-Session) from the session.

## Review Focus

1. A repo URN whose case differs from the catalog's (`github:Acme/Pay` vs `github:acme/pay`) still matches; a GitLab subgroup URN matches exactly, not by prefix (`gitlab:g/sub/r` ≠ `gitlab:g/sub`). → Task 1 tests.
2. A `codeowners` state other than `found`/`none` never reads as unowned. → Task 1 tests.
3. A catalog value carrying `[x](command:nimbus.foo)` renders as text in both hovers. → Tasks 4 and 10 tests.
4. `deploy.preflight` with `verdict: "warn"` and zero counts renders the risk line, never a dangling "warn —". → Task 2 test.
5. The *Your branch* tree renders its other groups while the deploy check is pending or failing. → Task 5 test.

---

## PR 2 — `feat(services): file → service → owner and the fast deploy check`

### Task 1: Service matching and owner wording

**Files:**
- Create: `src/services/repo-urn.ts`, `src/services/owners.ts`
- Test: `test/unit/services-repo-urn.test.ts`, `test/unit/services-owners.test.ts`

**Interfaces:**
- Produces: `repoUrn(forge: ForgeRepo): string`; `servicesForRepo(services: readonly ServiceView[], urn: string): ServiceView[]` (declared first, then id, code-unit order); `codeUnitCompare(a: string, b: string): number` (exported from `repo-urn.ts`, reused everywhere this plan sorts); `ownersLine(s: ServiceView): string`; `ownerSummary(services: readonly ServiceView[]): string | undefined` (first service's line plus ` · +N more`, undefined for none).

- [ ] **Step 1: Write the failing tests.** `repoUrn({ service: "github", repo: "acme/pay", host: "github.com" })` is `"github:acme/pay"`. `servicesForRepo` matches `github:Acme/Pay` against a service listing `github:acme/pay`; does not match `gitlab:g/sub` for repo `gitlab:g/sub/r`; orders `[{id:"b",declared:true},{id:"a",declared:false},{id:"c",declared:true}]` as `b, c, a`. `ownersLine` for owners `[{value:"team-payments",source:"CODEOWNERS"}]` is `"pay — owners: team-payments (CODEOWNERS)"`; with no owners and `codeowners` `"found"` or `"none"` it ends `"no owner recorded"`; with `"fetch failed"`, `"not fetched"`, `"unsupported provider"` it ends `` `owner unknown — CODEOWNERS ${state}` `` and the test asserts none of the five outputs contains `"unowned"`. `ownerSummary` of three services ends `" · +2 more"`.
- [ ] **Step 2: Run them to verify they fail.** `bunx vitest run test/unit/services-repo-urn.test.ts test/unit/services-owners.test.ts` → FAIL (modules missing).
- [ ] **Step 3: Implement** the two modules. Pure; import `ServiceView` from `@nimbus-dev/client`, `ForgeRepo` from `../branch/remote.js`.
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Commit** `feat(services): match a repo to its catalog services and word their owners`.

### Task 2: The catalog cache and the deploy check

**Files:**
- Create: `src/services/client.ts` (the seam), `src/services/catalog-cache.ts`, `src/services/deploy-check.ts`
- Test: `test/unit/services-catalog-cache.test.ts`, `test/unit/services-deploy-check.test.ts`

**Interfaces:**
- Produces:
  - `interface ServicesClientLike { servicesList(p?: ServicesListParams): Promise<ServicesListResult>; deployPreflight(p: DeployPreflightParams): Promise<DeployPreflightResult>; flagsList(p?: FlagsListParams): Promise<FlagsListResult>; flagsShow(key: string): Promise<FlagsShowResult>; }`
  - `createCatalogCache(deps: { client(): ServicesClientLike | undefined; now(): number; log: Logger }): CatalogCache` with `get(): Promise<CatalogResult>` (**never rejects**), `peek(): CatalogRead | undefined` (synchronous, no fetch, undefined if stale or never read), `clear(): void`, and `onDidFill(listener: () => void): DisposableLike` (fired after a successful read, so views that peeked a cold cache can refresh). `type CatalogRead = { services: readonly ServiceView[]; truncated: boolean }` (`truncated` = `matched > services.length`); `type CatalogResult = { kind: "ok"; read: CatalogRead } | { kind: "disconnected" } | { kind: "failed"; message: string }`. One in-flight read is shared; a failure is not cached.
  - `createDeployCheckCache(deps: same shape): DeployCheckCache` with `get(service: ServiceView, branch: string): Promise<DeployCheck>`, `invalidate(branch?: string): void`, `clear(): void`. `type DeployCheck = { kind: "result"; result: DeployPreflightResult } | { kind: "not-configured" } | { kind: "not-declared" } | { kind: "failed"; message: string }`.
  - `deployVerdictLine(c: DeployCheck): string | undefined` and `deployCheckMarkdown(service: string, branch: string, c: DeployCheck, safeUrl: (u: string) => string | undefined): string`.
  - `isInvalidParams(e: unknown): boolean`: `jsonRpcErrorCode(e) === -32602`, using `jsonRpcErrorCode` exported by `@nimbus-dev/client` (a gateway refusal is a `JsonRpcError`; `IpcResponseError` is the client's response-validation error and has no code). Never match on message text.

- [ ] **Step 1: Write the failing tests.**
  - Catalog: two concurrent `get()`s make one `servicesList({ limit: 1000 })` call; a second `get()` within 5 min makes none; after 5 min one more; a rejected read resolves `{ kind: "failed" }`, is not cached, and `get()` never rejects; no client → `{ kind: "disconnected" }` with no call; `clear()` forces a call; `truncated` is true when `matched: 3` and two services; `peek()` is undefined before the first read and after expiry; `onDidFill` fires once per successful read.
  - Deploy check: a `declared: false` service returns `{ kind: "not-declared" }` with no call; `targetRef` is the branch; coalescing and the 2-minute TTL; a `-32602` rejection becomes `not-configured` and is cached; any other rejection is `failed` and not cached; `invalidate("main")` drops only `main`'s entries.
  - `deployVerdictLine` (the checks are snake_case: `active_p1_incidents`, `failing_ci_runs`, `merge_conflicts`): all counts zero and `verdict: "ok"` → `"Deploy check: ok"`; counts 1/2/1 → `"Deploy check: warn — 1 open P1 incident · 2 failing CI runs · 1 merge conflict"`; any check whose `gap` is non-null adds `"could not check <what>"` whatever its count; `verdict: "warn"`, zero counts, `risk.level: "high"` → `"Deploy check: warn — deploy risk high"`; `verdict: "warn"`, zero counts, no `risk` (an older gateway) → `"Deploy check: warn"`; `not-configured` → `"Deploy check: not configured for this service"`; `not-declared` → undefined; `failed` → `"Deploy check: couldn't run"`.
  - `deployCheckMarkdown` lists each finding's title, with a link only when `safeUrl` returns one; a `javascript:` URL renders as plain text.
- [ ] **Step 2: Run them to verify they fail.**
- [ ] **Step 3: Implement.** Mirror the coalescing/TTL shape of an existing cache if one fits (`src/connection/` or `src/context/controller.ts`'s LRU); keep `now()` injected.
- [ ] **Step 4: Run the tests** → PASS.
- [ ] **Step 5: Commit** `feat(services): catalog and deploy-check caches`.

### Task 3: The context panel's *Service* signal

**Files:**
- Modify: `src/context/signals.ts` (`SignalId` + `SECTION_TITLES` + `SIGNAL_CATALOG`, after `git`), `src/context/real-context-view.ts` (wire the new deps), `src/extension.ts` (construct the caches once, pass them)
- Create: `src/context/service-signal.ts`
- Test: `test/unit/context-service-signal.test.ts`; update any test asserting the signal catalog's ids or order

**Interfaces:**
- Consumes: Task 1, Task 2.
- Produces: `SignalDeps.services?: { catalog: CatalogCache; deploy: DeployCheckCache; repoUrn(repoRoot: string): Promise<string | undefined> }`; `serviceSection(snapshot, deps): Promise<SignalSection>`; `SignalId` gains `"service"`, title `"Service"`.

- [ ] **Step 1: Write the failing tests.** (The repo root is `snapshot.git?.repoRoot`.) No file → empty section, no calls. `repoUrn` undefined → one row `"No service in the catalog for this repository"`. Two matched services → two rows labelled by `ownersLine`; the declared one's `detail` is its `deployVerdictLine` for `snapshot.git.branch`; a catalog-only one makes no deploy call. Six matches → five rows plus `"+1 more"`; five **declared** matches → only the first three get a deploy check (the spec's cap). A `truncated` catalog adds a last row `"The service list was cut at 1,000; this repository's service may be missing"`. Each service row's action runs `nimbus.brief.ownership` with **no** args (the command itself lands in Task 6, in the same PR; this test asserts the action, not its execution). A catalog result of `failed` → section `transient: true`; `disconnected` → the controller's usual disconnected placeholder (the signal is `needsGateway`). `SIGNAL_CATALOG`'s `service` entry has `needsGateway: true` and `cacheKey()` returning `undefined` for every snapshot.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `repoUrn` in extension.ts reuses the `forgeFor` body already used by `createOpenReference` (factor it into one local function both use), then `repoUrn(forge)`. The row action is a host-side `command` action as in `row-actions.ts`.
- [ ] **Step 4: Run the full suite** (the catalog change can break context tests) → PASS.
- [ ] **Step 5: Commit** `feat(context): a Service section — the file's services, owners and deploy check`.

### Task 4: The service line on the blame hover

**Files:**
- Modify: `src/briefs/peek-hover.ts`, `src/briefs/real-hover.ts`, `src/extension.ts` (pass `serviceLine`)
- Test: `test/unit/briefs-peek-hover.test.ts` and `test/unit/briefs-real-hover.test.ts` (both exist; their assertions on `provide`'s string return change to the new shape)

**Interfaces:**
- Consumes: Task 1 `ownerSummary`, Task 2 `CatalogCache.peek()`.
- Produces: `PeekHoverDeps.serviceLine?(absPath: string): string | undefined`; `PeekHover.provide` returns `{ trusted: string; untrusted?: string } | undefined` instead of `string | undefined`.

- [ ] **Step 1: Write the failing tests.** With `serviceLine` returning `"Service: pay · owners: x"`, `provide` returns it as `untrusted`, and `trusted` is exactly what it returned before. `serviceLine` receives the raw absolute path, not the relativised ref. A line holding `[x](command:nimbus.evil)` comes back escaped (`escapeInline`), so the rendered string contains `\[x\]`. With the hover disabled, or peek failing, `serviceLine` is not called.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** In `real-hover.ts`, return `new vscode.Hover([trustedMd, untrustedMd])` where only the first has `isTrusted = true`, and `new vscode.Hover(trustedMd)` when there is no untrusted part. In extension.ts, `serviceLine` resolves the repo URN **synchronously** from the already-held `branchGit` (`GitApiLike`) reference: `repoContaining` + `chooseRemote` + `parseRemote` + `repoUrn`, so it works with the context panel closed. It then reads `catalog.peek()` and returns `` `Service: ${ownerSummary(matches)}` `` or undefined. On a cold cache it calls `void catalog.get()` (which never rejects), so the next hover has it.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): name the file's service and owners on the blame hover`.

### Task 5: The *Deploy check* group in *Your branch*

**Files:**
- Modify: `src/sidebar/tree-view.ts` (`SidebarItem.expanded?: true` → `collapsibleState` 2), `src/branch/branch-view.ts`, `src/branch/rows.ts`, `src/extension.ts` (command, refresh and *Sync Branch Now* invalidation), `package.json` (command `nimbus.branch.openDeployCheck`, title "Open Deploy Check", `commandPalette` `"when": "false"`)
- Test: `test/unit/branch-rows.test.ts` (covers `branchRows` and `createBranchView`), `test/unit/sidebar-views.test.ts` (covers `toTreeItem` and `createDataView`)

**Interfaces:**
- Consumes: Task 2 (`DeployCheckCache`, `deployVerdictLine`, `deployCheckMarkdown`), Task 1 (`servicesForRepo`, `repoUrn`).
- Produces: `createBranchView` gains optional `deployCheck?: { declaredServices(state): readonly ServiceView[] | undefined; check(service, branch): Promise<DeployCheck> }`, where `declaredServices` is **synchronous** (it reads `catalog.peek()` and the state's `forge`): undefined means "unknown yet", `[]` means "none". A group row `{ id: "nimbus.branch.deployCheck", label: "Deploy check", children: [], collapsible: true, expanded: true }` is inserted right after the build row (`runRow`), before Reviews and Comments, only when the state is `ready` and `declaredServices` returns a non-empty list — so, as the spec says, no declared service means no group. On a cold catalog (undefined), extension.ts calls `void catalog.get()` and refreshes the view from `catalog.onDidFill`. The group's children come from `loadChildren`: one row per declared service, at most 3, label = service id, description = `deployVerdictLine` minus its `"Deploy check: "` prefix, command `nimbus.branch.openDeployCheck` with `[serviceId, branch]`. `loadChildren` **must return `element.children ?? []` for every other element**: `createDataView` routes every non-root expansion through it, and Reviews/Comments/threads have eager children.

- [ ] **Step 1: Write the failing tests.** `expanded: true` gives `collapsibleState` 2 on a collapsible row and leaves a leaf at 0 (`!collapsible ? 0 : expanded ? 2 : 1`). The view's `getChildren()` for the root resolves without calling `check`. The group sits right after the build row. Expanding it calls `check` once per declared service (at most 3); a `check` that rejects yields one row `"Couldn't run the deploy check"` rather than a rejected `getChildren`. Expanding Reviews or a comments group still returns its eager children. No group for an `idle` state, for `declaredServices` returning `[]`, or for undefined (cold). The command's argument check refuses anything but two strings.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `nimbus.branch.openDeployCheck` re-reads the check through the cache (never trusts the row's verdict), then opens `Deploy check — <service>.md` read-only with `deployCheckMarkdown`. Refresh and *Sync Branch Now* call `deploy.invalidate(branch)`.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(branch): a Deploy check group, loaded on expand`.

### Task 6: The *Who owns this?* brief

**Files:**
- Modify: `src/briefs/catalog.ts` (`BriefId` + `"ownership"`, `BriefContext` + `"repoFile"`, row `gatedBrief("ownership", "Who owns this?", "organization", "repoFile")`; `needsEditor` true for `repoFile`), `src/context/offers.ts` (`repoFile` → bare offer when `snapshot.path` is defined), `src/context/protocol.ts` (bare-only for `nimbus.brief.ownership`: `TAKES_EDITOR_TARGET` must not include it — derive it from `context === "file" || "fileAndLine"`, not `needsEditor`), `src/egress/gated-client.ts` (`RawBriefClient.agentsOwnership`, `GatedBriefs.ownership`), `test/unit/egress-choke-point.test.ts` (`".agentsOwnership("`), `src/briefs/render.ts` (`renderOwnership`), `src/briefs/commands.ts` (`ownership()`, `BriefCommandDeps.repoRelative(fileName): Promise<string | undefined>`), `src/extension.ts`, `package.json` (command, `commandPalette` `editorIsOpen`, `editor/context` beside ghost)
- Test: `test/unit/briefs-catalog.test.ts`, `test/unit/manifest-briefs.test.ts`, `test/unit/context-offers.test.ts`, `test/unit/context-protocol.test.ts`, `test/unit/briefs-commands.test.ts`, `test/unit/briefs-render.test.ts`

**Interfaces:**
- Produces: `GatedBriefs.ownership: GatedBrief<OwnershipParams, OwnershipBrief>`; `renderOwnership(brief: OwnershipBrief): string`; `BriefCommands.ownership(): Promise<void>`.

- Existing tests that change with this task: `test/unit/briefs-catalog.test.ts` (hard-coded id lists), `test/unit/context-offers.test.ts` and `test/unit/context-protocol.test.ts` (they assert `TAKES_EDITOR_TARGET` equals the `needsEditor` set; that equality no longer holds, so assert it against `context === "file" || "fileAndLine"` instead), `test/unit/manifest-briefs.test.ts` (every `needsEditor` brief's `editor/context` entry must use `"when": "editorTextFocus"`).
- Rendering notes: `brief.service` is `{ id, owners? } | { ambiguous: string[] } | null` and `brief.codeowners` has several arms (`found`, `no_match`, `fetch_failed`, …); render every arm, and never word a non-`found`/`no_match` arm as unowned. Do not write a literal `.agentsX(` anywhere in `src/` outside `gated-client.ts`, comments included: the choke-point test scans comments.
- [ ] **Step 1: Write the failing tests.** The command sends `{ path: "src/pay.ts" }` when `repoRelative` resolves `"src/pay.ts"` for a workspace-relative `"pkg/src/pay.ts"`, and falls back to `toRelativeRef` when it resolves undefined; with no editor it shows the open-a-file message and sends nothing. The manifest names that path with `BRIEF_FILE_NOTE`. The offer for a snapshot with a path has no `args`; `validateInbound` accepts `{ type: "run", command: "nimbus.brief.ownership" }` and rejects it with an EditorTarget arg. `renderOwnership` shows the target, the service's owners, the CODEOWNERS answer when present, coverage, and the gaps footer; a `null` target says the path resolved to nothing in the index. The choke-point test passes with the new call listed and fails if it is removed (check by running it once with the entry deleted, then restore).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** `repoRelative` in extension.ts uses the git API's `repoContaining` plus a slash-normalised relative path; outside a repo it resolves undefined.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): Who owns this? — the ownership brief, repo-relative`.

### Task 7: Refresh, reconnect, and docs for PR 2

**Files:**
- Modify: `src/extension.ts` (`nimbus.refreshServices`: clears the catalog and deploy-check caches (Task 11 adds the flags cache), refreshes the panel and *Your branch*; clear the caches on every reconnect, beside the existing resubscribe), `package.json` (the command, palette-visible), `CLAUDE.md` (surface list: Service section, hover line, Deploy check group, ownership brief; layout: `src/services/`), `docs/architecture.md` (the spec's decisions: catalog not brief for the ambient owner, uncached signal, two-part hover, declared-only gateway calls, `-32602` caching), `docs/ROADMAP.md` (remove *File → service → owner* and *The fast deploy check* from Phase 5), `docs/development.md` (F5 checks to run for these surfaces, under the real-editor-checks section)
- Test: an extension test that reconnect clears the catalog (one extra `servicesList` after a reconnect)

- [ ] **Step 1: Write the failing test** for reconnect and the refresh command.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run all gates** including build, bundle, settings-docs, package and vsix → PASS.
- [ ] **Step 5: Commit** `feat(services): Refresh Services, clear on reconnect; docs`.

---

## PR 3 — `feat(briefs): decisions, glossary, changelog, and feature flags in code`

### Task 8: *Decisions here* and *What changed lately?* (the `service` context)

**Files:**
- Modify: `src/briefs/catalog.ts` (`"decisions"`, `"changelog"`; `BriefContext` + `"service"`; labels from the spec, icons `law` and `history`), `src/context/offers.ts` (`service` → bare), `src/context/protocol.ts` (`parseServiceArg`: plain `{ service }`, 1–64, no control chars; optional one), `src/egress/gated-client.ts` (+2), `test/unit/egress-choke-point.test.ts` (+2), `src/briefs/render.ts` (`renderDecisions`, `renderChangelog`), `src/briefs/commands.ts` (`decisions(arg?)`, `changelog(arg?)`, a shared `pickService()`; deps gain `services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>` and `window.showQuickPick`, with the test harness in `test/unit/briefs-commands.test.ts` extended to match), `src/extension.ts` (the `register` handlers validate their incoming arg with `parseServiceArg` exported from `protocol.ts`, as `nimbus.brief.preflight` does with `parsePreflightPrefill`), `package.json` (two commands, palette-visible, no editor menu)
- Test: the same six test files as Task 6

**Interfaces:**
- Produces: `GatedBriefs.decisions`, `GatedBriefs.changelog`; `renderDecisions(brief: DecisionsBrief, now: number): string`; `renderChangelog(brief: ChangelogBrief, now: number): string`.

- [ ] **Step 1: Write the failing tests.** With an arg, no picker and `{ service: "pay" }` is sent. Without one, the Quick Pick lists the repo's services first, then the rest (no duplicates), then *All services*; picking *All services* sends `{}`; Escape sends nothing. The manifest has `files: []` and `inputs` naming `service: pay` (or `service: all`). `parseServiceArg` rejects a 65-character id and one with `\n`. `renderChangelog` shows the four lanes with their pre-cap counts (e.g. "3 merged PRs (showing 2)") and says so when a lane is empty; `renderDecisions` lists entries and the stats line.
- [ ] **Step 2–4:** Run → FAIL, implement, run the full suite → PASS.
- [ ] **Step 5: Commit** `feat(briefs): Decisions here and What changed lately?, per service`.

### Task 9: *What does this mean?* (the `term` context)

**Files:**
- Modify: `src/briefs/catalog.ts` (`"glossary"`, `BriefContext` + `"term"`, icon `book`), `src/context/offers.ts` (prefilled `[{ term }]` when `snapshot.selection` qualifies, else bare), `src/context/protocol.ts` (`parseTermArg`), `src/egress/gated-client.ts` (+1), `test/unit/egress-choke-point.test.ts` (+1), `src/briefs/render.ts` (`renderGlossary`), `src/briefs/commands.ts` (`glossary(arg?)`; deps gain `wordAtCursor(): string | undefined`), `src/extension.ts` (the handler validates its arg with `parseTermArg` from `protocol.ts`), `package.json` (command palette-visible with no `when`, since it can prompt; `editor/context` with `editorHasSelection`)
- Test: the same six test files

**Interfaces:**
- Produces: `isGlossaryTerm(s: string): boolean` (exported from `src/briefs/params.ts`, used by commands and offers); `GatedBriefs.glossary`; `renderGlossary(brief: GlossaryBrief): string`.

- [ ] **Step 1: Write the failing tests.** `isGlossaryTerm`: `"idempotency key"` true; `""`, a 65-char string, `"a\nb"`, a string with `\u0007` false. Selection `"  ledger  "` sends `{ term: "ledger" }` with no prompt. A two-line selection opens the input box prefilled with `wordAtCursor()`. Empty submit sends `{}`; Escape sends nothing. The manifest's `inputs` names `term: ledger`, or `term: (whole glossary)`. `renderGlossary` handles `mode` `term`, `miss` (lists `suggestions`) and `list`.
- [ ] **Step 2–4:** Run → FAIL, implement, run the full suite → PASS.
- [ ] **Step 5: Commit** `feat(briefs): What does this mean? — the glossary brief`.

### Task 10: The flag hover

**Files:**
- Create: `src/flags/flags-cache.ts`, `src/flags/flag-hover.ts` (pure: word widening, lookup, render, settle and supersede like `peek-hover.ts`), `src/flags/real-flags-hover.ts` (the adapter: `registerHoverProvider({ scheme: "file" })`, untrusted `MarkdownString`)
- Modify: `src/extension.ts`, `package.json` (setting `nimbus.flags.showHover`, boolean, default `true`, description), `docs/settings.md` (a `### \`nimbus.flags.showHover\`` heading), `README.md` (its settings-table row; `check-settings-docs` needs both), `src/settings.ts`
- Test: `test/unit/flags-cache.test.ts`, `test/unit/flags-hover.test.ts`

**Interfaces:**
- Consumes: Task 2 `ServicesClientLike`, `CatalogCache`; Task 1 `servicesForRepo`.
- Produces: `createFlagsCache(deps): FlagsCache` with `forServices(ids: readonly string[]): Promise<ReadonlyMap<string, readonly FlagView[]>>` and `clear()`; `widenWord(line: string, character: number): { word: string; start: number; end: number } | undefined` (identifier chars plus `-`, `.`, `:`); `renderFlag(view: FlagView, detail: FlagDetail | undefined, now: number, safeUrl): string` (all fields escaped).

- [ ] **Step 1: Write the failing tests.** Cache: one `flagsList({ service, limit: 500 })` per service per TTL; a `note` result → empty map, cached; `-32602` → empty, cached; other errors not cached; a key two providers share maps to both views. Hover: a miss returns undefined with no `flagsShow`; one match calls `flagsShow("launchdarkly:new-checkout")` and renders verdict, rules, environments and relative `updatedAt`; two matches render both with no `flagsShow`; a title holding `[x](command:nimbus.evil)` comes out escaped; `envStates` `{ prod: true, staging: "off" }` renders per environment and `{ prod: { on: true } }` is omitted; setting off → no work at all; a repo with no declared service → one catalog read, no `flagsList`.
- [ ] **Step 2–4:** Run → FAIL, implement, run the full suite → PASS. Document `nimbus.flags.showHover` in both `docs/settings.md` and `README.md` so `check-settings-docs` passes.
- [ ] **Step 5: Commit** `feat(flags): a hover on a flag key the index knows`.

### Task 11: *Show Feature Flags…* and docs for PR 3

**Files:**
- Create: `src/flags/commands.ts` (`showFlags` over injected deps), `src/flags/render-list.ts` (`renderFlagList(service: string | undefined, result: FlagsListResult, now: number, safeUrl): string`)
- Modify: `src/extension.ts`, `package.json` (`nimbus.showFlags`, "Show Feature Flags…", palette-visible), `CLAUDE.md` (surface list, layout `src/flags/`, the vscode-import count → twelve), `docs/architecture.md`, `docs/ROADMAP.md` (remove the rest of Phase 5), `docs/development.md` (F5 checks), refresh and reconnect also clear the flags cache
- Test: `test/unit/flags-commands.test.ts`, `test/unit/flags-render-list.test.ts`

- [ ] **Step 1: Write the failing tests.** The picker always offers *All flags* (calls `flagsList({ limit: 500 })` with no service), even with an empty catalog. The tab shows the report's counts, stale flags first, then the rest; with `matched: 900` it says only 500 of 900 are shown, in the gateway's order (provider, then key), so stale rows may be fewer than the report's count; a `note` is shown verbatim (escaped). Disconnected → the not-connected message and no call.
- [ ] **Step 2–4:** Run → FAIL, implement, run all gates (build, bundle, settings-docs, package, vsix) → PASS.
- [ ] **Step 5: Commit** `feat(flags): Show Feature Flags; docs`.

---

## After both PRs

The F5 pass in the spec's *Testing* section, against a live Gateway with a declared service matching the open repo. Then retire this plan and the spec, after moving their decisions to `docs/architecture.md`.
