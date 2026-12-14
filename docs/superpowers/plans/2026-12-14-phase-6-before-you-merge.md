# Phase 6 — Before you merge: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy risk in the deploy check, pre-review of the branch's PR, IaC drift in the context panel, a write-warned pre-mortem behind its own always-prompt gate kind, and an on-demand secret scan of the index, on `@nimbus-dev/client` 0.26.0.

**Architecture:** PR 1 is reads only: a risk section in the existing deploy-check renderer, a pure pre-review renderer plus a command that reads the Your-branch watcher, and a new pure `src/iac/` (cache, matcher, renderer) feeding a context-panel signal that the controller now skips on non-Terraform files. PR 2 adds an always-prompt gate category with `effects`/`title` on the preview, a `gatePremortem` seam in `gated-client.ts`, and a new pure `src/security/` (scope, findings, locator) driven by one command module. No new `vscode`-importing file.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` ^0.26.0, Vitest (vscode aliased to `test/unit/vscode-stub.ts`), Biome, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-14-phase-6-before-you-merge-design.md`

## Global Constraints

- Branching: PR 1 is `feat/phase-6-before-merge` (already holds the spec and this plan). PR 2 is `feat/phase-6-premortem-scan`, based on PR 1; rebase with `--onto origin/main <PR 1 tip>` once PR 1 merges.
- TypeScript strict, no `any`, no non-null assertions, `exactOptionalPropertyTypes` (an absent optional is a missing key, never `undefined`), `noUncheckedIndexedAccess`. `bun run typecheck` is the only thing that reports the last two.
- Only `src/extension.ts` and the eleven existing `real-*.ts` adapters import `vscode`; this plan adds none (the count of `vscode`-importing files stays twelve).
- Only `src/egress/gated-client.ts` contains `.agentsPremortem(` — comments included; the choke-point test scans comments. The string `repropose` appears nowhere in `src/`.
- No bare `.sort()` on strings (Sonar S2871): use `codeUnitCompare` from `src/services/repo-urn.ts`. No un-awaited promise inside `try` (S4822).
- Rendering (the spec's *Shared rendering rules*): prose in a document → `escapeInline`; inline code → `inlineCode(oneLine(s))`, never hand-written backticks; notifications and Quick Pick labels → `oneLine(s)`; context-panel rows → the plain string (the webview's `escapeHtml` escapes). Links only via `safeExternalUrl`. Fences via `fenceFor`.
- RPC errors: codes via `jsonRpcErrorCode`; a `-32000` is told apart only by its `ERR_…` token (`rpcErrorToken`, Task 1); an unrecognised `-32000` is never latched. `-32601` latches "unsupported" until reconnect.
- The disconnected message everywhere in this plan is the existing `"Nimbus: not connected to the Gateway."`.
- Control-character regexes use Unicode property escapes with `/u` (`\p{Cc}`, `\p{Cf}`, `\p{Zl}`, `\p{Zp}`), which Biome's `noControlCharactersInRegex` accepts; a literal `\u0000`-style class needs the same `biome-ignore` comment `markdown-text.ts` uses.
- Values the spec pins: pre-review `url` trimmed 1–2,048 chars; review body cap 1,200 chars per note; IaC TTL 5 min, failure backoff 30 s; `epicRef` trimmed 1–1,024 chars, no control chars; pre-mortem `timeoutMs: 120_000`; scan `timeoutMs: 600_000`; locator ±1,000 ms window, `limit: 200`, ≤5 pages per window, ≤50 `queryItems` calls per scan, 4 concurrent; scan tab ≤500 findings.
- Gate kind `"premortem"`: prompts every time, *Send* and *Show full text* only, ignores stored skips, never in `SkippableKind`.
- Pre-mortem params are exactly `{ epicRef }`. Scan params never carry `extended`. `context_snippet` is never shown, logged or kept past the outcome's arrival.
- Command Palette: all five new commands stay visible (each finds its own target or prompts); no `*Focus` clause.
- No new settings.
- Gates per task: `bun run typecheck && bun run lint && bun run test` (never plain `bun test`). The last task of each PR also runs `bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents`.
- Each PR's last task updates `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md`, `docs/development.md` and `README.md`'s feature list for what that PR ships, and no more.
- Commits end with a blank line and the two attribution lines (Co-Authored-By, Claude-Session) from the session.

## Review Focus

1. A Windows workdir stored as `C:\Infra\Prod` must match a file whose real directory is `c:\infra\prod\modules\net`, and `/infra/prod2` must never match a workdir `/infra/prod`. → Task 5 tests.
2. A pre-review run straight after a branch switch must pre-review the **new** branch's PR, not the previous one held by a stale watcher state. → Task 4 test.
3. A TypeScript file must never show an *Infrastructure drift* heading — not *Loading…*, not *Needs the Nimbus Gateway* — connected or disconnected. → Task 6 test.
4. A `rawMeta.file` of `../../etc/passwd`, or a symlink swapped after the scan, must open nothing, while a real `.env` inside the folder opens at the right line. → Task 14 and Task 15 tests.
5. A Gateway reconnect while the pre-mortem preview (or its *Show full text* tab) is open must send through the new client, or say it is not connected — never throw a closed-client error. → Task 10 test.

---

## PR 1 — `feat(branch): deploy risk, pre-review, and IaC drift`

### Task 1: Shared text helpers, `gapsFooter`, and the RPC-error helpers

**Files:**
- Modify: `src/markdown-text.ts` (add `oneLine`), `src/briefs/render.ts:33-36` (`gapsFooter`)
- Create: `src/rpc-errors.ts`
- Test: `test/unit/markdown-text.test.ts`, `test/unit/briefs-render.test.ts` (existing `gapsFooter` cases at lines 50–60 keep passing unchanged), `test/unit/rpc-errors.test.ts`

**Interfaces:**
- Produces:
  - `oneLine(text: string): string` — every run of `\p{Cc}\p{Cf}\p{Zl}\p{Zp}` becomes one space; result trimmed.
  - `gapsFooter(brief: { gaps: readonly { detail: string; remediation?: string }[] }): string` — `""` for none, else `` `\n\n_Data gaps: ${parts.join("; ")}_` `` where a part is `escapeInline(detail)` plus `` ` (${escapeInline(remediation)})` `` when that escaped remediation is non-empty.
  - `rpcErrorToken(e: unknown): string | undefined` — the error's `code` when it is a string starting `ERR_`, else the message's leading `/^(ERR_[A-Z0-9_]+)/` match.
  - `isMethodNotFound(e: unknown): boolean` — `jsonRpcErrorCode(e) === -32601`.
  - `interface UnsupportedLatch { get(method: string): string | undefined; set(method: string, message: string): void; delete(method: string): void; clear(): void }` (`delete` forgets one method; `clear` all, on reconnect) and `createUnsupportedLatch(): UnsupportedLatch` (stores the user-facing message per method).

- [ ] **Step 1: Write the failing tests.** `oneLine("a\nb\u202Ec\u0085d")` is `"a b c d"`; `inlineCode(oneLine("ab`c\nd"))` contains no newline and round-trips the backtick inside a longer fence. `gapsFooter({ gaps: [{ detail: "[x](command:nimbus.evil)", remediation: "run `sync`" }] })` contains `\[x\]` and `(run \`sync\`)` escaped, and no unescaped `](`; a `remediation` of `"  "` adds no `" ()"`; the two existing cases still pass. `rpcErrorToken({ code: "ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT" })` and `rpcErrorToken(new Error("ERR_IAC_DRIFT_UNAVAILABLE: no runner"))` return their tokens; `rpcErrorToken(new Error("boom ERR_X"))` is undefined. A latch returns what was `set`; `delete("a")` forgets `a` only; `clear()` forgets all.
- [ ] **Step 2: Run** `bunx vitest run test/unit/markdown-text.test.ts test/unit/briefs-render.test.ts test/unit/rpc-errors.test.ts` → FAIL.
- [ ] **Step 3: Implement** the three. `gapsFooter`'s change affects every brief and the participant's ops commands; run the full suite to catch fixtures holding Markdown specials.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat: oneLine, an escaping gapsFooter, and RPC error helpers`.

### Task 2: Deploy risk in the deploy check

**Files:**
- Modify: `src/services/deploy-check.ts` (`deployVerdictLine`, `deployCheckMarkdown`, new `deployRiskMarkdown`)
- Test: `test/unit/services-deploy-check.test.ts` — the existing case at line 151 changes: its fixture gains `verdict_escalated: true` and expects `"Deploy check: warn — deploy risk high (escalated)"`.

**Interfaces:**
- Consumes: Task 1 nothing; `DeployRisk` from `@nimbus-dev/client`.
- Produces: `deployRiskMarkdown(risk: DeployRisk | undefined): string`; `deployVerdictLine` and `deployCheckMarkdown` keep their signatures.

- [ ] **Step 1: Write the failing tests.**
  - Line: escalated with a CI gap → `"Deploy check: warn — could not check CI · deploy risk high (escalated)"`; `ok`, zero counts, risk `high` not escalated → `"Deploy check: ok · advisory risk high"`; `warn` with one failing run and risk `elevated` not escalated → `"Deploy check: warn — 1 failing CI run · advisory risk elevated"`; risk `low`, `unknown` or `"weird"` not escalated adds nothing; no `risk` → unchanged from today.
  - Document: heading `"## Deploy risk — advisory"`, or `"## Deploy risk — raised the verdict to warn"` when escalated; `"Level: high. <why>"`; `fail_at: "high"` → `"The verdict changes at: high ([preflight.risk] fail_at)."`, `null` → `"Risk never changes the verdict here."`; factors in order as `"- System state: elevated — <evidence>"`, labels `System state`, `Change velocity`, `On-call coverage`, `Time of week`, an unknown id shown as its own escaped string; `known: false` reads `"couldn't tell"` whatever its level; `risk` absent → `"This Gateway does not report deploy risk."`; an evidence of `[x](command:nimbus.evil)` renders `\[x\]`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/services-deploy-check.test.ts` → FAIL.
- [ ] **Step 3: Implement.** The escalation part keys on `risk?.verdict_escalated === true` (not "zero counts"); the advisory suffix is ` · advisory risk ${level}` for `elevated`/`high` only. `deployCheckMarkdown` appends `deployRiskMarkdown(c.result.risk)` after the three sections for a `result`.
- [ ] **Step 4: Run the full suite** (the panel and *Your branch* render this line) → PASS.
- [ ] **Step 5: Commit** `feat(services): deploy risk — level, why, factors, and whether it escalated`.

### Task 3: The pre-review renderer

**Files:**
- Create: `src/branch/prereview.ts`
- Test: `test/unit/branch-prereview.test.ts`

**Interfaces:**
- Consumes: Task 1 `gapsFooter`, `oneLine`; `inlineCode`, `escapeInline` from `src/markdown-text.ts`; `formatRelativeTime` from `src/sidebar/relative-time.ts`.
- Produces:
  - `type PrereviewTarget = { kind: "ok"; url: string } | { kind: "no-pr" } | { kind: "no-url" }` and `prereviewTarget(pr: RefCandidate | undefined): PrereviewTarget` (url trimmed, 1–2,048 chars).
  - `reviewBodyLines(body: string, max?: number): string[]` — default `max` 1,200; strips `\p{Cc}\p{Cf}\p{Zl}\p{Zp}` per line (keeping line breaks), cuts on a line boundary and ends with `"… (cut)"`, each line `escapeInline`d.
  - `renderPrereview(brief: PrereviewBrief, now: number, safeUrl: (u: string) => string | undefined): string`; title helper `prereviewTitle(brief: PrereviewBrief): string` → `` `Pre-review — PR ${number}.md` `` (no `#`: the opener parses the title into a URI) or `"Pre-review.md"` when `number` is null.

- [ ] **Step 1: Write the failing tests.** `prereviewTarget(undefined)` → `no-pr`; a `url: null` or a 2,049-char url → `no-url`; `"  https://x/pr/1 "` → `ok` with the trimmed url. Header: `"#142 Fix pay"` with `repo · open`, no `#` part when `number` is null, no state when `state` is null, linked only when `safeUrl` accepts; `filesCovered: false` → `"the index holds no file list for this PR, so co-change cannot be judged"`; `filesTruncated` with `apiFileCount: 412` says the list was cut at 412, and without `apiFileCount` says only that it was cut. `reviewTerms` render as `` `term` × N reviews``. Size line `"N lines changed; larger than P% of C comparable PRs (median M)"`, absent when `size` is null. Co-change sentence `` "In 5 of 8 merged PRs that changed `api/`, `docs/api.md` also changed" `` with at most 3 examples and the caveat `"correlation in merged history, never a rule"`; empty → `"No co-change pattern met the bar (at least 4 comparable PRs, 60% support)."`; example dates omitted when `mergedAtMs` is null. `reviewNotes: null` → `"This forge's reviews are not indexed (pre-review reads them on GitHub only)."`; `[]` → `"None of your indexed reviews bear on this PR."`. A body with `![x](https://evil/img.png)`, a `\u202E` and 5,000 chars comes back escaped (no unescaped `![`), stripped and cut with `"… (cut)"`. Gaps through `gapsFooter`; footer counts and `"generated <relative>"`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Body lines are a block quote (`> ` prefix per line). Code spans for `area`, `companion` and terms via `inlineCode(oneLine(…))`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(branch): render a pre-review brief, review text escaped and capped`.

### Task 4: The pre-review command and the PR row's action

**Files:**
- Create: `src/branch/prereview-commands.ts`
- Modify: `src/branch/rows.ts` (`prRows`: the PR row gains `contextValue: "nimbus.branch.pr"`; export `idleText(reason: Exclude<BranchIdle, { kind: "disconnected" }>): string`, the label `idleRows` already uses — `disconnected` has no label there and is handled as disconnected instead), `src/extension.ts` (register `nimbus.preReview`, one `UnsupportedLatch` for the connection cleared on reconnect beside the catalog cache), `package.json` (command `nimbus.preReview`, title "Pre-review Your Branch's Pull Request", category Nimbus, icon `$(checklist)`; `view/item/context` entries with `"when": "view == nimbus.branchView && viewItem == nimbus.branch.pr"`, one with `group: "inline"` and one in the menu)
- Test: `test/unit/branch-prereview-commands.test.ts`, `test/unit/branch-rows.test.ts` (PR row's `contextValue`), `test/unit/manifest-branch.test.ts`

**Interfaces:**
- Consumes: Task 1 latch, `rpcErrorToken`, `isMethodNotFound`; Task 3 `prereviewTarget`, `renderPrereview`, `prereviewTitle`.
- Produces: `runPreReview(deps: PreReviewDeps): Promise<void>` with `interface PreReviewDeps { client(): { prreviewRun(p: PrreviewRunParams): Promise<PrreviewRunResult> } | undefined; watcher: { tick(): Promise<void>; current(): BranchState }; latch: UnsupportedLatch; withProgress<T>(title: string, body: () => Promise<T>): Promise<T>; open(title: string, content: string): Promise<void>; info(msg: string, ...items: string[]): Thenable<string | undefined>; error(msg: string, ...items: string[]): Thenable<string | undefined>; syncNow(): Promise<void>; now(): number; safeUrl(u: string): string | undefined }`. The registered handler takes no parameters (VS Code's tree-item argument is dropped).

- [ ] **Step 1: Write the failing tests.**
  - `watcher.tick()` is awaited **before** `current()` is read: a fake whose state changes from branch `a` (PR #1) to branch `b` (PR #2) inside `tick()` sends PR #2's url.
  - Disconnected → `"Nimbus: not connected to the Gateway."` and no call — checked both before and after `tick()`, and an `idle` state whose reason is `disconnected` counts as disconnected. `idle` → `` `Nimbus: no branch to pre-review — ${idleText(reason)}.` ``. `ready` with no PR → ``"No pull request is indexed for `feat/x` yet. Pre-review needs the pull request to be open and synced."`` with item `"Sync Branch Now"`; choosing it calls `syncNow`. `no-url` → `"The indexed pull request has no usable URL."`. Exactly `{ url }` is sent, under the title `"Pre-reviewing #142…"`.
  - `-32602` → `"The Gateway couldn't find this pull request in its index: ERR_PREREVIEW_UNRESOLVED: not_indexed"` with `"Sync Branch Now"`; `-32000` + `ERR_PREREVIEW_FORBIDDEN_CLIENT` → `"This Gateway does not serve pre-review to the editor — update the Nimbus Gateway."`, latched (a second run makes no call); `-32601` → `"This Gateway has no pre-review."`, latched; an unknown `-32000` → its message with `"Retry"`, not latched.
  - Manifest: `nimbus.preReview` has no `commandPalette` `when`, appears inline and in the menu on `view == nimbus.branchView && viewItem == nimbus.branch.pr`, and no `*Focus` clause anywhere.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Messages go through `oneLine`.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(branch): Pre-review the branch's pull request`.

### Task 5: IaC drift — cache, matcher, renderer

**Files:**
- Create: `src/iac/terraform.ts`, `src/iac/match.ts`, `src/iac/drift-cache.ts`, `src/iac/render.ts`
- Modify: `src/quick-ask-presets.ts:64-66` (use `isTerraformFile`)
- Test: `test/unit/iac-match.test.ts`, `test/unit/iac-drift-cache.test.ts`, `test/unit/iac-render.test.ts`; `test/unit/quick-ask-presets.test.ts` unchanged and passing

**Interfaces:**
- Consumes: Task 1 latch, `rpcErrorToken`, `oneLine`.
- Produces:
  - `isTerraformFile(fileName: string, languageId: string): boolean` (`terraform`, `.tf`, `.tfvars`, case-insensitive name).
  - `normalizeDir(p: string, platform: string): string | undefined` — `\`→`/`, trailing `/` dropped, lower-cased when `platform === "win32"`; undefined unless absolute (`/…` or `x:/…`).
  - `matchWorkdir(dir: string, findings: readonly IacDriftFinding[], platform: string): { finding: IacDriftFinding; exact: boolean } | undefined` — exact first, else the longest proper ancestor.
  - `interface IacClientLike { iacDriftLatest(): Promise<IacDriftLatestResult> }`; `type IacDriftRead = { kind: "ok"; findings: readonly IacDriftFinding[] } | { kind: "disconnected" } | { kind: "unsupported"; message: string } | { kind: "failed"; message: string }`; `createIacDriftCache(deps: { client(): IacClientLike | undefined; now(): number; log: Logger; latch: UnsupportedLatch }): IacDriftCache` with `get(opts?: { fresh: true }): Promise<IacDriftRead>` (never rejects) and `clear(): void`.
  - `iacRowLabel(f: IacDriftFinding, exact: boolean, now: number): string`; `isCopyableWorkdir(workdir: string): boolean` (the template quotes once: `` `--workdir "${workdir}"` ``); `renderIacDrift(read: IacDriftRead, now: number): string`.

- [ ] **Step 1: Write the failing tests.**
  - Match (win32): workdir `C:\Infra\Prod` matches dir `c:/infra/prod` exactly and `c:\infra\prod\modules\net` as an ancestor; `C:/Infra/Prod` the same; two workdirs `/i` and `/i/prod` → `/i/prod/x` matches `/i/prod`; `/infra/prod2` does not match `/infra/prod`; a relative workdir `infra` is ignored; on linux `/Infra` does not match `/infra`.
  - Cache: two concurrent `get()` make one call; within 5 min none; after, one; `{ fresh: true }` always calls, bypassing both the TTL and the 30 s failure backoff (but not a latched `unsupported`); a rejection → `failed`, not cached, and no non-fresh call for 30 s; `-32601` → `unsupported` `"This Gateway has no IaC drift."`; `-32000` + `ERR_IAC_DRIFT_OWNER_ONLY` → `unsupported` `"This Gateway does not serve IaC drift to the editor — update the Nimbus Gateway."`; + `ERR_IAC_DRIFT_UNAVAILABLE` → `unsupported` `"This Gateway has no IaC drift runner."`; all three latched until `clear()`, which calls `latch.delete("iac.driftLatest")` only (a latched `prreview.run` survives it); an unknown `-32000` → `failed`, not latched; no client → `disconnected`.
  - Row (with `age = formatRelativeTime(now, checkedAt)`): `drift` 3/2 → `` `Drift: 3 objects changed outside Terraform · checked ${age} · an apply would make 2 changes` ``; `driftCount: null` → `"Drift: count unknown"`; `clean` → `"No drift · checked …"`; `failed` with `reason` and `observedDriftCount: 4` → `"Last check failed: <reason> · last seen drift: 4"`; no reason → no `": "`; `busy` likewise; an unknown status `"queued"` → `` `queued · checked ${age}` ``; an ancestor match appends `` " · in approved workdir <wd>" ``.
  - `isCopyableWorkdir` is true for `/srv/infra` (rendered `--workdir "/srv/infra"`, quoted once) and false for each of `"`, `` ` ``, `$`, `!`, `%`, `\n`, `\r`, `\u0085`, a trailing `\`, and any `\\` (a UNC path such as `\\server\share` — inside a POSIX shell's double quotes `\\` reads as one `\`).
  - Tab: per finding the workdir via `inlineCode`, `startedBy` `schedule` → `"a schedule"`, `owner_cli` → `"you, at the terminal"`, `"robot"` → `robot` escaped; `lines` inside a `fenceFor` fence; commands `nimbus iac drift --workdir "<wd>"` always and `nimbus iac accept-drift --workdir "<wd>"` only for `drift`, each in `inlineCode`, followed by `"you confirm by typing at the terminal; the editor cannot."`; an unsafe workdir gets `"quote the path by hand"` instead; empty → the spec's *No drift check has run…* text; `unsupported` → its message.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Backoff and epoch fence as `src/services/catalog-cache.ts` does.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(iac): latest drift — cache, workdir matching, rendering`.

### Task 6: The *Infrastructure drift* panel section

**Files:**
- Modify: `src/context/snapshot.ts` (`EditorInput.fileDir?: string`, `ContextSnapshot.fileDir: string | undefined`, never rendered), `src/context/signals.ts` (`SignalId` + `"iac"`, `SECTION_TITLES.iac = "Infrastructure drift"`, `SignalSpec.applies?`, `SignalDeps.iac?`, catalog entry after `service`), `src/context/controller.ts` (skip a spec whose `applies` is false; stamp `suppressWhenEmpty` on the disconnected placeholder of a spec marked so), `src/context/protocol.ts` (`ROW_COMMAND_IDS.showIacDrift = "nimbus.showIacDrift"`), `src/context/real-context-view.ts` (set `fileDir` from the document's `fsPath` dirname when building the snapshot; `registerContextView`'s deps gain optional `iac?: IacDriftCache`, forwarded into `signalDeps` as `...(deps.iac === undefined ? {} : { iac: { cache: deps.iac, realDir: <its existing realpath-or-undefined>, platform: process.platform } })`)
- Create: `src/context/iac-signal.ts`
- Test: `test/unit/context-signals-iac.test.ts`, `test/unit/context-controller.test.ts`, `test/unit/context-snapshot.test.ts`, `test/unit/context-protocol.test.ts` (any assertion listing `ROW_COMMAND_IDS` or signal ids), `test/unit/context-signals.test.ts` (lines ~131–158 change: the catalog's ids become `["problems", "git", "service", "iac", "blame", "related", "connectors"]`, and `iac` joins the `needsGateway` set; its `collect(snap, noDeps)` call must resolve to an empty suppressed section), `test/unit/context-real-view.test.ts` (unchanged: `iac` is optional)

**Interfaces:**
- Consumes: Task 5.
- Produces: `SignalSpec.applies?: (snapshot: ContextSnapshot) => boolean`; `SignalSpec.suppressWhenEmpty?: true`; `SignalDeps.iac?: { cache: IacDriftCache; realDir(dir: string): Promise<string | undefined>; platform: string }`; `iacSection(snapshot: ContextSnapshot, deps: SignalDeps): Promise<SignalSection>`. The `iac` spec: `needsGateway: true`, `suppressWhenEmpty: true`, `applies: (s) => s.path !== undefined && isTerraformFile(s.path, s.languageId ?? "")`, `cacheKey: () => undefined`.

- [ ] **Step 1: Write the failing tests.**
  - Controller: with a `.ts` snapshot, connected and disconnected, the posted sections contain **no** `iac` entry at all (no loading, no `NEEDS_GATEWAY`) and `iac`'s collect is never called; with a `.tf` snapshot while disconnected, the `iac` placeholder carries `suppressWhenEmpty: true`; on `refresh()` the replayed snapshot's `fileDir` is what `realDir` receives.
  - Snapshot: `fileDir` passes through `buildSnapshot`, and is undefined for a non-`file` scheme.
  - Section: a `.tf` file whose real dir matches → one row labelled by `iacRowLabel`, action `{ kind: "command", id: "nimbus.showIacDrift" }`; no match, empty findings, `failed`, `unsupported` → `rows: []` with `suppressWhenEmpty: true`; `disconnected`, or `deps.iac` absent → `transient: true`, empty rows, `suppressWhenEmpty: true`. The controller's disconnected placeholder adds the flag as `...(spec.suppressWhenEmpty === true ? { suppressWhenEmpty: true } : {})` (an absent key, never `undefined`).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(context): Infrastructure drift for a Terraform file in an approved workdir`.

### Task 7: *Show IaC Drift*, wiring, and PR 1 docs

**Files:**
- Create: `src/iac/commands.ts`
- Modify: `src/extension.ts` (one `IacDriftCache`, cleared on reconnect with the latch; passed as `iac` to `registerContextView(...)`; `nimbus.showIacDrift` registered; the panel's `recollect()` after the read), `package.json` (`nimbus.showIacDrift`, "Show IaC Drift", palette-visible), `CLAUDE.md` (surface list: deploy risk, pre-review, the drift section and command; layout: `src/iac/`, `src/rpc-errors.ts`), `docs/architecture.md` (the spec's decisions for these three: structured pre-review render and why not the Gateway's markdown, the escalation keyed on `verdict_escalated`, `applies` and `fileDir`, the workdir normalisation, the `ERR_` token rule), `docs/ROADMAP.md` (remove *Pre-review* and *Deploy-risk block* from Phase 6, update their capability-table rows to ✅; record as a Gateway ask: pre-review before the PR is indexed; *IaC drift* row ✅), `docs/development.md` (the F5 checks for PR 1's surfaces under *Real-editor checks still open*), `README.md` (feature bullets)
- Test: `test/unit/iac-commands.test.ts`, `test/unit/manifest-command-palette.test.ts` (unchanged, passing)

**Interfaces:**
- Consumes: Task 5, Task 6.
- Produces: `showIacDrift(deps: { cache: IacDriftCache; open(title: string, content: string): Promise<void>; error(msg: string, ...items: string[]): Thenable<string | undefined>; recollect(): void; now(): number }): Promise<void>` — reads with `{ fresh: true }`; `ok` or `unsupported` → opens `IaC drift.md`, then `recollect()`; `disconnected` → `"Nimbus: not connected to the Gateway."`, nothing opened; `failed` → `oneLine(message)` with `"Retry"`, which runs `showIacDrift` again.

- [ ] **Step 1: Write the failing tests.** The command reads fresh, opens `"IaC drift.md"` with `renderIacDrift`'s output, and calls `recollect` once after `open`; `disconnected` shows the not-connected message and neither opens nor recollects; `failed` shows the message with `"Retry"`, and choosing it reads again; an `unsupported` read opens the tab with its message. An extension test: a reconnect makes the next panel collection call `iacDriftLatest` again and forgets a latched `unsupported`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.**
- [ ] **Step 4: Run all gates:** `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents` → all pass.
- [ ] **Step 5: Commit** `feat(iac): Show IaC Drift; docs for PR 1`.

---

## PR 2 — `feat: pre-mortem and the index secret scan`

### Task 8: Verify the locator's assumptions on a live Gateway

No code ships from this task; it decides whether Task 14 is built.

**This task writes to the owner's Gateway, so it does not run without the owner's say-so.** Run against the owner's everyday Gateway, it would index a scratch repository holding a token-shaped fixture (the index and the next syncs carry it until it is removed), write a `security.scan_completed` audit row, and pause the whole Gateway for the scan. Before Step 1, the controller **asks the owner** and offers two ways: a disposable Gateway with its own data directory (preferred; nothing of the owner's is touched), or the owner's Gateway with the clean-up in Step 5. If the owner declines, or neither is available, record *not run* and take Task 14's FAIL branch — that is a valid outcome, not a blocked plan.

**Files:**
- Modify: this plan (record the result under Task 14) — nothing else in the repo. The probe script lives in the session scratchpad.

- [ ] **Step 1: Set up** (only after the owner agreed, on the Gateway they chose). A Gateway 12.7.4+ running, with the filesystem connector indexing a scratch repository that holds one file `secrets-fixture.ts` containing `export function fixture(): string { return "ghp_0123456789abcdefghijklmnopqrstuvwxyz"; }` on its third line (a GitHub-token-shaped string, `ghp_` plus 36 characters, no real secret). Run `nimbus connector sync filesystem` and wait for it to finish.
- [ ] **Step 2: Run the probe** — a Node ESM script using `@nimbus-dev/client` from this repo's `node_modules`: `NimbusClient.open({ socketPath, kind: "editor", requestTimeoutMs: 120_000 })`; `const h = await c.securityScan({ service: "filesystem" }, { timeoutMs: 600_000 }); const o = await h.done;` For each finding with `type === "code_symbol"`: `queryItems({ services: [f.service], types: ["code_symbol"], sinceMs: f.modified_at_ms - 1000, untilMs: f.modified_at_ms + 1000, limit: 200 })`, following `nextCursor` up to 5 pages; print, per finding, whether an item with `indexPrimaryKey === \`${f.service}:${f.external_id}\`` came back, `typeof` its `rawMeta.file`, `rawMeta.repoRoot`, `rawMeta.excerptStartLine`, and `item.modifiedAt - f.modified_at_ms`. Print nothing from `context_snippet`.
- [ ] **Step 3: Apply the decision rule.** **PASS** when the fixture's finding is matched, `file` and `repoRoot` are strings, `excerptStartLine` is a positive integer, `|modifiedAt − modified_at_ms| ≤ 1000`, and `repoRoot` + `file` names the fixture file. **FAIL** otherwise — then Task 14 is replaced by its *FAIL branch* below. *Not run* is treated as FAIL.
- [ ] **Step 4: Record** the result (*PASS*, *FAIL*, or *not run — owner declined / no Gateway*), the Gateway version and the observed `modifiedAt` delta as one line under Task 14's heading in this plan, and commit `docs: Phase 6 plan — locator probe result`.
- [ ] **Step 5: Clean up** (owner's Gateway only): remove the scratch repository from the filesystem connector's roots, delete the scratch directory, and re-sync, so the fixture leaves the index; the audit row stays, as audit rows do, and the record says so. With a disposable Gateway, stop it and delete its data directory.

### Task 9: The always-prompt gate category, `effects` and `title`

**Files:**
- Modify: `src/egress/preflight.ts` (`EgressKind` + `"premortem"`; `EgressPayload`/`EgressMeta` gain `effects?: readonly string[]` and `title?: string`; `egressTitle` returns `p.title` when present; `summarizeEgress` and `renderFullEgress` put `effects` first under `"This will also:"`, never elided), `src/egress/gate.ts` (a third category: `ALWAYS_PROMPT_KINDS = new Set<EgressKind>(["premortem"])` — prompts with `[SEND, SHOW_FULL]` trusted or not, never reads or writes the skip store; `askAfterFullText`'s message becomes ``Send ${action} to the Nimbus agent? This writes on the Gateway. (${n} characters)`` when `effects` is non-empty)
- Test: `test/unit/egress-premortem-kind.test.ts`, `test/unit/egress-preflight.test.ts`, `test/unit/egress-gate.test.ts` (existing title assertions unchanged)

**Interfaces:**
- Produces: the widened `EgressMeta`; `SkippableKind` unchanged.

- [ ] **Step 1: Write the failing tests.** For `"premortem"`: trusted → the modal's items are exactly `["Send", "Show full text"]`; with `skips.isSkipped` stubbed `true` it still prompts and `setSkipped` is never called; untrusted → the same two items; Esc → `cancel`. `egressTitle` with `title: "Pre-mortem PROJ-1? This writes on the Gateway."` returns it, and without `title` returns `"Send this to the Nimbus agent?"`. `summarizeEgress` with 7 files and one effect starts with `"This will also:"` and the effect, which survives the file elision; `renderFullEgress` puts it first. After *Show full text*, the non-modal message contains `"This writes on the Gateway."` and offers only *Send* and *Cancel*. A `"brief"` payload's behaviour is unchanged.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(egress): an always-prompt kind, with effects and a title on the preview`.

### Task 10: The `gatePremortem` seam

**Files:**
- Modify: `src/egress/gated-client.ts` (`RawPremortemClient`, `GatedPremortem`, `gatePremortem`), `test/unit/egress-choke-point.test.ts` (`GATED_BRIEF_CALLS` + `".agentsPremortem("`; a new test: no file under `src/` contains `repropose`)
- Test: `test/unit/egress-gated-client.test.ts`

**Interfaces:**
- Produces: `interface RawPremortemClient { agentsPremortem(p: PremortemParams, o?: { timeoutMs?: number }): Promise<PremortemBrief> }`; `type GatedPremortem = (epicRef: string, meta: EgressMeta, progressTitle: string) => Promise<PremortemBrief>`; `gatePremortem(getClient: () => RawPremortemClient | undefined, gate: EgressGate, withProgress?: ProgressRunner): GatedPremortem`. `PREMORTEM_TIMEOUT_MS = 120_000` exported.

- [ ] **Step 1: Write the failing tests.** The gate is checked with kind `"premortem"` and prompt `JSON.stringify({ epicRef: "PROJ-1" }, null, 2)`; the client receives exactly `{ epicRef: "PROJ-1" }` and `{ timeoutMs: 120000 }`; `getClient` is called only **after** `check` resolves `send` (a fake that returns client A before and client B after sees B called); `getClient` returning undefined after *Send* throws `GatewayNotConnected`; `cancel` throws `EgressCancelled` and calls nothing. The choke-point test fails with the new entry removed (run once, restore).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(egress): gate the pre-mortem, with a lazy client and exactly { epicRef }`.

### Task 11: The pre-mortem renderer

**Files:**
- Create: `src/briefs/render-premortem.ts`
- Test: `test/unit/briefs-render-premortem.test.ts`

**Interfaces:**
- Consumes: Task 1 `gapsFooter`, `oneLine`.
- Produces: `renderPremortem(brief: PremortemBrief, now: number): string`.

- [ ] **Step 1: Write the failing tests.** Section order: *What was written*, epic, services, risks, comparable epics, themes, gaps. Watchers grouped under `"Created now (paused)"`, `"Already there"`, `"Not re-created — you deleted these before"`, an unknown state under its own escaped heading; each `service · riskKind` with the `watcherId` via `inlineCode(oneLine(…))`; none → `"No watchers were proposed"` plus `"because no affected service was found"` when `services` is empty; then ``"Watchers are listed, paused and resumed at the terminal (`nimbus watch list`)."``. `epic: null` → `"Pre-mortem does not cover this tracker — only Jira epics and Linear projects. Nothing was analysed."`; `tracker: "linear"` → `"(Linear project)"`. Risk labels `Cycle time`, `Size overrun`, `Review drag`, `Incident coupling`, `Abandonment`, an unknown kind as its string; `value: null` → `"not enough comparable history to say"`; `expectationOnly` → `"(an expectation for a young epic, not a comparison)"`; no risks → `"No risks — the cohort is empty or no service was found."`. Cohort footer `"scanned N; oldest resolved <date>"`, no date part when `oldestResolvedAtMs` is null. Theme confidence `0.734` → `"73%"`. A title `[x](command:nimbus.evil)` renders `\[x\]`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): render a pre-mortem, what it wrote first`.

### Task 12: The pre-mortem command

**Files:**
- Create: `src/briefs/premortem-command.ts`
- Modify: `src/briefs/params.ts` (`validateEpicRef`), `src/extension.ts` (build `gatePremortem` with the live-client getter; register `nimbus.premortem`; the latch from Task 4), `package.json` (`nimbus.premortem`, "Pre-mortem an Epic…", palette-visible, no menus)
- Test: `test/unit/briefs-premortem-command.test.ts`, `test/unit/briefs-params.test.ts`, `test/unit/manifest-briefs.test.ts` (the command is not in any menu and not in `BRIEF_CATALOG`)

**Interfaces:**
- Consumes: Task 9 meta fields, Task 10 `GatedPremortem`, Task 11 `renderPremortem`, Task 1 latch.
- Produces: `validateEpicRef(raw: string): { ok: true; epicRef: string } | { ok: false; reason: string }`; `runPremortem(deps: PremortemDeps): Promise<void>` with `interface PremortemDeps { gated: GatedPremortem; connected(): boolean; latch: UnsupportedLatch; input(opts: { prompt: string; value: string; validateInput(v: string): string | undefined }): Thenable<string | undefined>; memento: { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> }; open(title: string, content: string): Promise<void>; error(msg: string, ...items: string[]): Thenable<string | undefined>; now(): number }`. Memento key `"nimbus.premortem.lastEpicRef"`.

- [ ] **Step 1: Write the failing tests.** `validateEpicRef`: `"  PROJ-1 "` → ok `"PROJ-1"`; `""`, `"   "`, 1,025 chars, `"a\nb"`, `"a\u0007"` → not ok. The box is prefilled with the stored ref, or `""`; Escape sends nothing. The meta has `action: "Pre-mortem"`, `files: []`, `inputs: ["epic: PROJ-1"]`, `title: "Pre-mortem PROJ-1? This writes on the Gateway."`, `effects` = the spec's write sentence, `omissions` = the synthesis sentence. The ref is stored only after a successful send. Following `briefs/commands.ts`'s `afterSend` split, only `deps.gated(...)` sits inside the error handler: a throw from `memento.update` or `open` after a successful send is logged, never answered with Retry, so a UI failure cannot re-send a call that writes (test: `open` rejecting → no second `gated` call, no Retry). Errors per the spec's table: `EgressCancelled` silent; `GatewayNotConnected` → not-connected, no Retry; `-32601` → `"This Gateway has no pre-mortem agent"`, latched, and the next run shows it **before** `input` is called; `-32602` and `AgentBriefError` → their message, no Retry; `AgentTimeoutError` → `"The pre-mortem did not answer within 2 minutes. The Gateway may already have created its paused watchers; running it again shows them as already present."` with Retry, which re-runs the whole flow (a second `gated` call, preview included); other → message with Retry. The tab is `` `Pre-mortem — ${oneLine(epicRef)}.md` ``.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): Pre-mortem an Epic — write-warned, every time`.

### Task 13: Scan scope and the findings tab

**Files:**
- Create: `src/security/scope.ts`, `src/security/findings.ts`
- Test: `test/unit/security-scope.test.ts`, `test/unit/security-findings.test.ts`

**Interfaces:**
- Consumes: Task 1 `oneLine`; `codeUnitCompare`.
- Produces:
  - `type ScanScope = { kind: "code" } | { kind: "source"; service: string; items: number } | { kind: "all" }`; `scopeParams(s: ScanScope): SecurityScanParams` (`{ service: "filesystem" }` / `{ service }` / `{}`); `scopeLabel(s: ScanScope): string` (`"code (filesystem)"` / the service / `"everything indexed"`); `sourceScopes(rows: readonly ConnectorSyncStatus[]): ScanScope[]` (only `lastSyncAt !== null || itemCount > 0`, by `serviceId`).
  - `type ScanFinding = Omit<SecurityFinding, "context_snippet">`; `dropSnippets(findings: readonly SecurityFinding[]): ScanFinding[]` — copies the named fields only, so an unknown pass-through key is dropped too.
  - `type FindingLocation = { kind: "code"; repoRoot: string; file: string; startLine: number } | { kind: "unknown"; reason: "not-looked-up" | "changed" | "no-metadata" | "unsupported" } | { kind: "none" }` (`startLine` one-based, as indexed).
  - `type LocatedFinding = { finding: ScanFinding; location: FindingLocation; openable: boolean }`; `sortFindings(rows: readonly LocatedFinding[]): LocatedFinding[]`; `SCAN_SHOWN_MAX = 500`; `renderScan(r: { scope: ScanScope; outcome: Omit<SecurityScanOutcome, "findings">; rows: readonly LocatedFinding[]; now: number; safeUrl(u: string): string | undefined }): string`; `scanTitle(scope: ScanScope): string` → `` `Secret scan — ${scopeLabel(scope)}.md` ``.

- [ ] **Step 1: Write the failing tests.** `{ kind: "unknown", reason: "unsupported" }` renders `"location unknown — this Gateway does not return it"`. `scopeParams` per kind, and no `extended` key ever. `sourceScopes` drops a row with `lastSyncAt: null, itemCount: 0`. `dropSnippets` output has no `context_snippet` and no unknown key (a sentinel `"SNIPPET-SENTINEL"` in both is absent from `JSON.stringify`). Sort: `private_key`, `api_key`, `token`, other; within, openable first, then service, then title. Tab: header has scope, scanned-at, items, findings, duration, `"partial"` only when `cancelled`, the index-not-working-tree sentence and `"Nimbus recorded this scan in its audit log."`; a finding shows `match_redacted` via `inlineCode(oneLine(…))` (a value `"ab\n`cd"` stays on one line), a code location as `` `src/a.ts` near line 12 `` with the approximate-line note once, a non-code `url` linked only via `safeUrl` else `"no link"`, blame as author, 7-char sha and date with no e-mail, the fingerprint with the `allowlist_fingerprints` hint; 501 rows → 500 shown and `"1 more not shown — scan a narrower source"`; footer with `muted_count` and each `skipped_connectors` entry; zero findings → `"No likely secrets in code (filesystem)."` plus the same footer. Locations: `not-looked-up` → `"location not looked up (more than the editor resolves per scan)"`, `changed` → `"location unknown — the item has changed since it was scanned"`, `no-metadata` → `"location unknown"`; a code location with `openable: false` adds `"(not in this window)"`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(security): scan scope and the findings tab`.

### Task 14: Locating and opening a finding

*Probe result (Task 8):* PASS — Gateway 12.7.4, 2026-12-14, owner's Gateway with a temporary fixture; modifiedAt delta 0 ms; `excerptStartLine` is where the indexed excerpt starts (1 for a top-of-file excerpt), so the line is `excerptStartLine` + the match's line offset inside the excerpt (`body_preview` begins `<relPath>\n`, so newlines before `match_offset` − 1). The filesystem connector does not delete an item when its file is removed: the fixture's item was overwritten with token-free text and remains as a stale symbol; one `security.scan_completed` audit row stays.

**Files:**
- Create: `src/security/locate.ts`, `src/security/open-finding.ts`
- Test: `test/unit/security-locate.test.ts`, `test/unit/security-open-finding.test.ts`

**Interfaces:**
- Consumes: Task 13 types; `safeRepoPath` (`src/branch/safety.ts`), `resolveContained` (`src/scm/contain-path.ts`), `lineFromIndex` (`src/context/row-actions.ts`).
- Produces:
  - `interface LocateClientLike { queryItems(p: QueryItemsParams): Promise<QueryItemsResult> }`; `locateFindings(findings: readonly ScanFinding[], client: LocateClientLike, limits?: { maxCalls: number; concurrency: number; pageLimit: number; maxPages: number; windowMs: number }): Promise<FindingLocation[]>` (index-aligned with `findings`; defaults 50, 4, 200, 5, 1000; never rejects — a failed call leaves its findings `unknown`/`not-looked-up`).
  - `resolveFindingFile(loc: Extract<FindingLocation, { kind: "code" }>, folders: readonly string[], realpath: (p: string) => Promise<string | undefined>): Promise<{ target: string; line: number } | undefined>` — `safeRepoPath`, then `resolveContained` per folder accepting `ok` **or** `secret` with a `target`; `line` is `lineFromIndex(startLine)`.

- [ ] **Step 1: Write the failing tests.** Locate: non-code findings → `none` with no call; two code findings with the same `modified_at_ms` → one window, one call with `services: [service]`, `types: ["code_symbol"]`, `sinceMs: m - 1000`, `untilMs: m + 1000`, `limit: 200`; a match on `indexPrimaryKey === "filesystem:<external_id>"` → `code` with the item's `rawMeta`; a missing or mistyped `rawMeta` field → `no-metadata`; no match after 5 pages → `changed`; 60 distinct windows → 50 calls, the rest `not-looked-up`; never more than 4 calls in flight. Open: `file: "../../etc/passwd"` and `file: "/etc/passwd"` → undefined with `realpath` never called; a `.env` inside the folder → its target (not refused); a path whose `realpath` lands outside every folder → undefined; `startLine: 12` → `line: 11`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(security): locate a code finding through the index, and open it safely`.

*FAIL branch (Task 8 failed or was not run):* skip this task entirely — create neither file. Task 15 then gives every code finding `{ kind: "unknown", reason: "unsupported" }` (Task 13 renders it `"location unknown — this Gateway does not return it"`), *Go to a Finding…* lists only URL items, and Task 16 adds the Gateway ask: *`security.scan` returns each code finding's absolute line (the Gateway already computes it for blame)*.

### Task 15: The scan command and *Go to Secret Finding…*

**Files:**
- Create: `src/security/commands.ts`
- Modify: `src/extension.ts` (register both; the progress runners; the latch from Task 4), `package.json` (`nimbus.scanSecrets` "Scan the Index for Secrets…", `nimbus.goToSecretFinding` "Go to Secret Finding…", both palette-visible, no menus)
- Test: `test/unit/security-commands.test.ts`, `test/unit/manifest-security.test.ts`

**Interfaces:**
- Consumes: Tasks 13 and 14 (or the FAIL branch).
- Produces: `SCAN_TIMEOUT_MS = 600_000`; `doneAlreadySettled(done: Promise<unknown>, macrotask: () => Promise<void>): Promise<boolean>`; `createSecretScan(deps: SecretScanDeps): { scan(): Promise<void>; goTo(): Promise<void> }` holding the last record in memory. `SecretScanDeps` carries: `client()` (with `securityScan`, `connectorListStatus`, `queryItems`), `latch`, `modal(message: string, detail: string, ...items: string[]): Thenable<string | undefined>`, `pick<T>(items: readonly PickItem<T>[], opts: { placeHolder: string }): Thenable<PickItem<T> | undefined>` where `PickItem<T> = QuickPickItemLike & { value?: T }` and a separator is `{ label, kind: QUICK_PICK_SEPARATOR }` with `QUICK_PICK_SEPARATOR = -1` (`vscode.QuickPickItemKind.Separator`, numeric, as `QuickPickItemLike.kind` already is in `vscode-shim.ts`), so `window.showQuickPick` is passed straight through, `withProgress(title, body(report))`, `withCancellableProgress(title, body(token, report))`, `open(title, content)`, `info(msg, ...items)`, `error(msg, ...items)`, `openFileAt(path, line)`, `openExternal(url)`, `folders()`, `realpath`, `safeUrl`, `now()`, `log`.

- [ ] **Step 1: Write the failing tests.**
  - Before the modal: disconnected → the not-connected message; latched `-32601` → `"This Gateway has no secret scan"`, no modal. A second `scan()` while one runs → `"A scan is already running."`, and the lock is released after success, a `SecurityScanError`, a timeout and a cancel.
  - The modal's title and detail are the spec's text; items `"Scan Code Only"`, `"Choose a Source…"`, `"Scan Everything"` map to `{ service: "filesystem" }`, the picked source, `{}`; a failed `connectorListStatus` offers only code and everything.
  - `securityScan` gets `{ onProgress, timeoutMs: 600000 }`; progress reports `"N of M items"`.
  - `doneAlreadySettled`: a resolved `done` → true; a pending one → false. When true, no cancellable progress opens; when false, a second, cancellable one titled `"Scanning <scope> for secrets — Cancel stops the scan."` opens, and cancel → `handle.cancel()`; `true` → the tab marked partial; `false` → `"The scan had already finished."`.
  - After `done`: on the 12.7.4 path the same non-cancellable notification reports `"Looking up file locations…"`; on the cancellable path (a notification cannot become non-cancellable) that one closes when `done` settles and a fresh non-cancellable `withProgress("Looking up file locations…")` runs the lookup. Then the tab opens by itself, and a message offers only `"Go to a Finding…"`.
  - Timeout → the spec's 10-minute message. Connection closed → `"The connection to the Gateway closed during the scan."`. `SecurityScanError` → `"The scan failed: <message>"`.
  - `log` receives counts only: a sentinel in `context_snippet` and in `match_redacted` never appears in any log call.
  - `goTo()` with no scan → `"Run Scan the Index for Secrets first."`; openable items come first, then a separator, then the rest with their reason in `detail`; picking an openable code finding re-runs `resolveFindingFile` at the click (a `realpath` changed since the scan now returns outside → nothing opens, a message says why) and opens `target` at the zero-based line; a non-openable pick shows its reason and opens nothing; a URL item calls `openExternal` with the `safeUrl` result.
  - Manifest: both commands palette-visible, no menus, no `*Focus`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** `doneAlreadySettled` races `done.then(() => true, () => true)` against `macrotask().then(() => false)`; extension.ts passes `() => new Promise((r) => setTimeout(r, 0))`.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(security): Scan the Index for Secrets, and Go to Secret Finding`.

### Task 16: PR 2 docs and gates

**Files:**
- Modify: `CLAUDE.md` (surface list: Pre-mortem and the scan; the pre-flight gate paragraph: the `"premortem"` kind and the always-prompt category, `effects`/`title`; layout: `src/security/`, `src/briefs/render-premortem.ts`, `premortem-command.ts`), `docs/architecture.md` (the gate category and why no *Always send*; `effects` over `omissions`; the lazy client; never `services`/`repropose`; the scan's modal, 10-minute timeout, the settled-`done` detection and why it was kept; the locator, or the FAIL branch's Gateway ask; why `context_snippet` is dropped; why secret files open here), `docs/ROADMAP.md` (remove *Pre-mortem* and *Security scan* from Phase 6, and Phase 6 itself; record as Gateway asks: a scan scoped to a repository, a cancellable scan at 12.7.4, and — if Task 8 failed — the absolute line), `docs/development.md` (PR 2's F5 checks), `README.md` (feature bullets)

- [ ] **Step 1: Update the docs** as listed.
- [ ] **Step 2: Run all gates:** `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents` → all pass.
- [ ] **Step 3: Commit** `docs: Phase 6 PR 2 — pre-mortem and the secret scan`.

---

## After both PRs

The F5 pass in the spec's *Testing* section against a live Gateway 12.7.4+. Then retire this plan and the spec after their decisions are in `docs/architecture.md`.
