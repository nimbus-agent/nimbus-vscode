---
name: nimbus-vscode-seams
description: >
  The boundaries and duplicated sites in nimbus-vscode that a change has to
  respect: which `vscode` imports are actually allowed (twelve files, and nothing
  enforces the list), what the egress choke-point test enforces, which test layer
  runs where and what the ExTester UI suite needs to run in CI, the exact 18 files
  that ship in the .vsix and why one directory ships with no guard at all, and
  the five places the Quick Ask preset list is copied.
  Use when asking "does this ship to users", "why didn't my UI test run in CI",
  "what else do I have to update", "can I call the Gateway directly", "where do
  I put a new vscode API call", or when touching .vscodeignore, vitest.config.ts,
  resources/walkthrough/, or a release.
---

# nimbus-vscode — seams, gates, and duplicated sites

`.claude/skills/verify-extension/SKILL.md` is the **procedure**: the seven-command
gate, then drive it in an Extension Development Host. Run that. This file is the
facts behind it — what each gate does not cover, and which sites move together.

## 1. IPC-only: the part that isn't in CLAUDE.md

`CLAUDE.md` and `CONTRIBUTING.md` already state the rule: no monorepo imports, no
`workspace:*`, no direct cloud calls. A fourth is enforced but stated only here
and in `CLAUDE.md`'s non-negotiables — **no raw SQL**: prefer the typed client
method over `querySql`, and `test/unit/no-raw-sql-guard.test.ts` fails on the
string `querySql(` anywhere under `src/`. Two consequences they don't spell out:

- **`@nimbus-dev/client` sits in `devDependencies`, and that is not a bug.**
  `esbuild.mjs` inlines everything except `vscode`, and both `bun run package` and
  `publish.yml` pass `vsce package --no-dependencies`, so no `node_modules` reaches
  a user from either section. `marked` and `dompurify` are in `dependencies` and
  are inlined identically. Do not "fix" this.
- **A missing Gateway capability is a blocked feature, not a workaround.** New
  capability is reached by bumping the pinned `@nimbus-dev/client` (`^0.24.1`
  today — read the pin off `package.json`, not this line) first. This is why
  `CLAUDE.md` records the share surface as *blocked upstream* rather than
  deferred: the pinned client exposes no `share*` RPCs, so the feature cannot be
  written here at all.

`scripts/check-bundle.mjs` is the runtime half — it regex-scans `dist/extension.js`
for `require("…")` and fails on any specifier outside node builtins + `vscode`.
**It is meaningless without a fresh `bun run build` first**: it reads whatever
`dist/` happens to contain, so on a stale `dist/` it reports on the last build.

## 2. The `vscode` boundary: twelve files, not one

Five places used to say the `vscode` API was touched "only through
`src/vscode-shim.ts`" — `CLAUDE.md`, `CONTRIBUTING.md`, `docs/architecture.md`
§3, `docs/development.md` (*Tests*) and `.coderabbit.yaml`'s `src/**/*.ts`
instruction. Taken literally all five were false, and following them sent you
refactoring code that was already correct. **All five were corrected
together** in the quality sweep; if you find a sixth restatement, correct it too
rather than half the set — the remaining copies keep sending the next reader the
same way. (The dated design specs and plans that also carried the old wording
were deleted once their work shipped; git history keeps them, and they are not
live guidance.)

The real shape, which is what the five now say:

- `src/vscode-shim.ts` imports **nothing** from `vscode` — zero occurrences. It is
  `*Like` interfaces plus `PROGRESS_LOCATION_NOTIFICATION = 15` (the concrete enum
  is not importable from a pure module).
- `import * as vscode from "vscode"` appears in exactly **twelve** files:
  `src/extension.ts`, and the eleven `real-*.ts` adapters — `branch/real-branch.ts`,
  `briefs/real-hover.ts`, `codelens/real-code-lens.ts`,
  `chat/real-chat-panel.ts`, `chat-participant/real-participant.ts`,
  `context/real-context-view.ts`, `diagnostics/real-provider.ts`,
  `flags/real-flags-hover.ts`, `lm-tools/real-lm-tools.ts`, `real-stream-doc.ts`,
  `scm/real-git.ts`.
- The useful rule: **logic modules take a narrow `*Like` interface; the `vscode`
  API itself lives in a `real-*.ts` adapter.** New `vscode` surface goes in an
  adapter. Nothing enforces the twelve-file list — it is convention, not a gate,
  so re-derive it (`grep -rl 'from "vscode"' src/`) rather than trusting this
  paragraph's count.
- `vitest.config.ts` aliases `vscode` → `test/unit/vscode-stub.ts`, so a
  `real-*.ts` file *can* be unit-tested; `test/unit/diagnostics-provider.test.ts`
  and `test/unit/briefs-real-hover.test.ts` do exactly that.

## 3. The one enforced architectural gate: the egress choke point

`test/unit/egress-choke-point.test.ts` holds the rule for the whole of `src/`;
`test/unit/egress-choke-point-features.test.ts` holds what single features never
send, name or reach. Read both before touching anything agent-bound:

- `.agentInvoke(` / `.askStream(` / `.workflowRunStream(` may appear only in
  `src/egress/gated-client.ts` plus five allowlisted consumers (`ALLOWED`). The
  gated `agents*` calls (`GATED_BRIEF_CALLS`) may appear **only** in
  `gated-client.ts`.
- One test **discovers** `/\.agents[A-Z]\w*\(/` across all of `src/`, so a
  brand-new brief call fails the suite even if nobody edits the list.
  `.agentsWhyPeek(` is the single permitted exemption (it reaches no model).
- **It scans comments too.** Never write a dotted call example with a paren in a
  `src/` comment — write `agents*`.
- The allowlist is honour-system on purpose: the injected seam's extra
  `EgressMeta` parameter does not stop a raw client satisfying it (TS assigns a
  narrower function to a wider one). The assertion carrying the weight is that
  `extension.ts` and `src/activation/` — where the real client is held — never *name*
  `.agentInvoke` / `.askStream` / `.workflowRunStream`, member access included, so
  `client.askStream.bind(client)` cannot slip past.

## 4. Test layers — what CI can and cannot prove

| Layer | Runner / config | Runs in CI? |
| --- | --- | --- |
| `test/unit/**/*.test.ts` | vitest, `vitest.config.ts` | **Yes** — Ubuntu + a lean Windows job |
| `test/ui/**` (8 specs) | mocha via `scripts/run-ui-tests.mjs` + `.mocharc.ui.js` | **Yes** — the `ui-test` job, Ubuntu under Xvfb |

`test/ui` runs in CI under `xvfb-run` (the `ui-test` job), which uploads the
screenshots and VS Code's logs when a case fails. What it needs, each learned
the hard way on 2026-12-21: files opened through `openFixtureFile` (Quick Open),
never `openResources`, whose CLI hand-off never reaches the editor under Xvfb
(`vscode-extension-tester#506`); a fake Gateway that answers what the client
checks on connect (`session.declareKind` must name a `kind`, or nothing
connects — `test/unit/ui-fake-gateway.test.ts` guards it); and assertions on
`modelBoundMethods()`, since a connected extension polls in the background. See
`docs/development.md` → *UI tests*.

**Believe the workflows, not a comment about them.** Three comments once
described CI wiring that did not exist (a UI download cache, a `Build` step
"before `test:ui` there", a `CI/publish-vscode.yml`); all three were removed.
Today `ci.yml`'s `ui-test` job is the only workflow that runs `test:ui`, and it
caches nothing: each run downloads the pinned VS Code afresh.

Four things in `run-ui-tests.mjs` that each cost an afternoon to rediscover:

- **Keep the ExTester JS API (`setupAndRunTests`), never `bunx extest`.** The
  specs read the fake Gateway off `globalThis.__nimbusFakeGateway`; the CLI form
  forks a fresh Node process that can never see it. Already tried and reverted.
- **`rmSync("out")` before `tsc -p tsconfig.ui.json`.** tsc leaves compiled specs
  for deleted/renamed sources behind, and a stale one keeps passing — already
  observed as 13 passing where 12 were expected.
- Settings go in the **generated, gitignored** `out/ui-settings.json`, installed at
  USER scope. Do not resurrect `test/ui/fixture-workspace/.vscode/settings.json`:
  a live socket path in a tracked file dirtied the worktree and once landed a
  personal path in a commit (`177ba5f`), and a workspace-scope value would
  override the user-scope one anyway.
- **`"window.dialogStyle": "custom"`** is written into those settings. ExTester
  already defaults it to `"custom"` (see the `defaultSettings` note beside
  `settingsPath` in `run-ui-tests.mjs`), so
  it is defence against an upstream default change, not something load-bearing
  today — but if it ever stops being set, a modal `showWarningMessage` renders as a
  **native OS dialog** that Selenium cannot see, and every modal-gate spec hangs to
  timeout.

The fake Gateway is itself covered by the unit suite —
`test/unit/ui-fake-gateway.test.ts` speaks real NDJSON to it over a real socket.
That is how the harness stays honest while its own suite sits outside CI.

**Ambient-types footnote:** `@types/mocha` reaches the program transitively via
`vscode-extension-tester`'s `.d.ts` (despite `types: ["node"]`), so `describe` /
`it` typecheck *everywhere*, including `test/unit/`. Vitest runs with globals off,
so a unit test missing `import { describe } from "vitest"` typechecks clean and
fails only under `bun run test`.

## 5. What ships in the .vsix — 18 files, six of them prose

`.vscodeignore` is an **allowlist** (`**`, then `!` re-includes), because vsce's
denylist default fails open — every new top-level directory silently joins the
artifact, and this repo shipped 140 such files before the inversion.

The payload today (`vsce listFiles`, PackageManager.None):

```
package.json  icon.png  README.md  CHANGELOG.md  LICENSE  SECURITY.md
dist/extension.js  media/webview.js  media/webview.css
media/context.js  media/context.css  resources/nimbus.svg
resources/walkthrough/{welcome,connect,ask,search,quick-ask,explore}.md
```

**Six of the eighteen are `resources/walkthrough/*.md`** — user-facing onboarding
copy, wired to `contributes.walkthroughs[].steps[].media.markdown` in
`package.json` and rendered in the Get Started walkthrough. They sit next to
`docs/` in a file tree and read like internal notes, so they are routinely missed
when a feature's docs change. It has already happened: `296c852` corrected four
preset-enumeration sites and `fbc259e` had to come back for the walkthrough.

**How much the second guard actually catches.** `scripts/check-vsix-contents.mjs`
enforces the payload from the other side, so a new **top-level** path is two edits:
a `!` line in `.vscodeignore` *and* an entry in `ALLOWED_FILES`. But
`ALLOWED_DIRS = ["dist/", "media/", "resources/"]` is matched with `startsWith`
(line 31), and `.vscodeignore` already carries `!resources/**` — so **a new file
dropped anywhere under `resources/` ships to users with zero edits and zero guard
failures.** That is exactly the walkthrough directory. Its only presence check is
the `missing` list (six entries: `dist/extension.js`, `media/webview.js`,
`media/webview.css`, `media/context.js`, `media/context.css`, `package.json`),
there so an empty payload cannot satisfy an allowlist trivially — it covers every
build output but `dist/extension.js.map`, which production never emits. What it
does **not** cover is anything under `resources/`: the guard cannot tell you a
walkthrough markdown file went *missing*: delete or rename one and it simply
stops shipping, silently, leaving a broken walkthrough step. Nothing validates
that the `media.markdown` paths in `package.json` resolve. Only `quick-ask.md`
has any content guard at all (§6).

Also: `**/*.map` is the **last** line of `.vscodeignore`, but it does **not**
keep source maps out. vsce does not apply last-match-wins: a file matching any
`!` re-include ships, so `!dist/**` and `!media/**` re-include
`dist/extension.js.map` and the webview maps (probed: 18 files become 19 the
moment a map exists). Released artifacts carry none only because CI and
`publish.yml` build in production mode, which emits no maps. A local
`bun run package` after `bun run watch` or a `NODE_ENV=development` build ships
them, and `check-vsix-contents` cannot notice — `dist/` and `media/` are
allowlisted wholesale.

## 6. `DEFAULT_QUICK_ASK_PRESETS` — one list, five copies

SSoT: `DEFAULT_QUICK_ASK_PRESETS` in `src/quick-ask-presets.ts`. Pinned by the
`test.each` in `test/unit/quick-ask-presets.test.ts` across five sites — find each
one by its anchor, not by a line number, since every one of these has moved:

| Site | Anchor the test requires | Ships to users? |
| --- | --- | --- |
| `package.json` settings description | `Empty uses the built-in defaults (` | **Yes** — the VS Code Settings UI |
| `README.md` (Chat-participant bullet) | `live as **Quick Ask presets**` | **Yes** — Marketplace / Open VSX listing |
| `docs/settings.md` (`nimbus.quickAsk.presets`) | `Empty shows the built-in defaults (` | No |
| `docs/architecture.md` (module map row) | `Resolves the configurable quick-ask preset actions (` | No |
| `resources/walkthrough/quick-ask.md` | `then pick a preset (` | **Yes** — in the .vsix |

Plus a sixth assertion over the copy-this-block jsonc in `docs/settings.md`.

Three things to know before touching the list:

- **`resolvePresets` replaces; it does not merge** (`src/quick-ask-presets.ts`).
  A non-array, or a list whose every entry is invalid, falls back to the defaults —
  but a list with even one valid entry replaces them **wholesale**. That is why
  `docs/settings.md` offers a full five-entry starter block: anyone who copies a
  stale four-entry block permanently loses the fifth default, with nothing to tell
  them. Adding a default means editing that block too.
- **The guard's strength is per-label, not per-file.** The anchor proves the
  *sentence* still exists, but the label check is `src.includes(label)` over the
  **whole file**. So whether a dropped label is caught depends on
  the label: outside the enumeration sentence, `Write tests` occurs **0** times in
  `package.json` and **0** in `docs/architecture.md` (dropping it there really does
  fail), while `Explain` occurs **4** times in `package.json` (dropping it there
  passes silently). `resources/walkthrough/quick-ask.md` is the only fully tight
  site — 0 other occurrences of any label. Read the sentences; a green run does not
  mean all five are intact.
- The site list is itself an allowlist and has gone stale once already — see §5.

Two adjacent facts: the ops presets (`Blast radius` / `Ownership` /
`Recent changes`, via `filePresetsFor`) are prepended **on infra files only** and
cannot then be configured away — Terraform, Dockerfiles, Compose files,
`.github/workflows/*.yml`, `.gitlab-ci.yml`, or YAML that looks like Kubernetes/Helm; `filePresetsFor` returns `[]` for anything
else (`filePresetsFor` in `src/quick-ask-presets.ts`, wired at the `opsPresets`
call in `src/activation/quick-ask/stream.ts`). And `bun run check-settings-docs` catches **none** of
this — for each `nimbus.*` property it asserts only that a
`### \`nimbus.x\`` section exists in `docs/settings.md`, opening with a
`- **Type:** … · **Default:** …` bullet, and a `| \`nimbus.x\` |`
row exists in `README.md` — and, since the quality sweep, that no `### \`nimbus.x\``
heading or README row names a setting `package.json` does **not** contribute, so a
rename can no longer leave a stale half behind. Presence and shape,
never **content**: whether the stated default is right, the default in the README table, the range in `docs/settings.md`,
and every word of prose are unchecked.

## 7. Coverage exclusions live in two files, and drift is now gated

`coverage.exclude` in `vitest.config.ts` and `sonar.coverage.exclusions` in
`sonar-project.properties` are independent lists. A file must be in **both** to
leave both denominators. One divergence exists, deliberately, named with a
reason in `test/unit/coverage-exclusions.test.ts` — which fails on any other, in
either direction:

- `src/chat/webview/main.ts` — excluded in Sonar, deliberately measured by vitest
  under jsdom.
- `src/briefs/real-hover.ts` and `src/scm/real-git.ts` are in **neither** list —
  both are measured by both tools, each through a test of its own
  (`test/unit/briefs-real-hover.test.ts`, `test/unit/scm-real-git.test.ts`).
  `real-git.ts` used to be a second divergence (vitest-only, so Sonar scored it
  0.0%); it earned its number with that test rather than a second exclusion.

Sonar's gate blocks via `sonar.qualitygate.wait=true`, but the whole analysis step
is `if: env.SONAR_TOKEN != ''` — so **a green Sonar check does not prove a scan
ran.** (The 80%-on-new-code figure comes from a comment in `vitest.config.ts`, not
from SonarCloud's own configuration; treat it as the local intent.)

## 8. Release: the PR title, the tag identity, and one dated credential

Full runbook is `docs/releasing.md`. The parts that bite:

- `pr-title-lint.yml` (amannn/action-semantic-pull-request) fails a
  non-Conventional PR title — and the title is what release-please reads.
- **The tag identity matters more than the tag.** `release-please.yml` mints a
  "Nimbus Release Bot" App token (org secrets `RELEASE_BOT_CLIENT_ID` /
  `RELEASE_BOT_PRIVATE_KEY`) precisely because a tag pushed by `GITHUB_TOKEN`
  **does not fire `publish.yml`**. If a release PR merges and nothing publishes,
  check that first.
- `publish.yml` stamps the version from the tag (`npm pkg set version`), re-runs
  the same pre-build gates CI runs, and packages `nimbus-<version>.vsix`.
- **`VSCE_PAT` and `OVSX_PAT` are still repository secrets**, not `release`
  environment secrets — every workflow on this repo can read them. The
  `environment: release` declaration plus its `main` + `v*` branch policy narrows
  who can *deploy*, not who can *read*. Closing it means deleting the repo-scoped
  copies (`docs/releasing.md:41-55`).
- **`VSCE_PAT` has a declared expiry of `2027-12-20`** (`scripts/secret-health.ts:62`; regenerated 2026-12-20, previously `2026-09-20`, then `2026-12-15`).
  `secret-health.yml` (Mondays 09:00 UTC) warns from 90 days out and escalates to a
  **job failure plus a filed issue at 14 days — i.e. from 2026-12-01**
  (`EXPIRY_CRITICAL_DAYS = 14`, `severityOf` → `hard`). That map is a **mirror**;
  the source of truth is `scripts/release/credential-registry.ts` in
  `nimbus-agent/Nimbus`. Update the registry first, the mirror second. Drift can
  only cause a spurious warning — a live probe is never softened by a date.
- The GitLab warm-standby mirror (`.gitlab-ci.yml`) runs on a `node:` image
  with Bun npm-installed on top, not on `oven/bun`, whose only `node` is a
  fallback symlink to Bun: `bunx vitest run` honours vitest's `node` shebang,
  and on the Bun runtime Vitest 5's jsdom environment fails to start (every
  `@vitest-environment jsdom` file dies with an `EventTarget` error). Two things
  there are load-bearing for biome's `vcs.useIgnoreFile: true`: git, which ships
  with the `node:` image (without it biome scans `node_modules`), and the
  `.bun-cache/` entry in `.gitignore` — the job's `BUN_INSTALL_CACHE_DIR` has to
  sit inside the project for GitLab to cache it, and without the entry
  `bun run lint` checks every cached package (reproduced: over 7,000 files and
  some 40,000 errors, where the repo itself is a few hundred files).

## Coupled sites — change one, change all

- New shippable **top-level** file → `.vscodeignore` **and**
  `scripts/check-vsix-contents.mjs`. Under `resources/`, neither — see §5.
- New CI gate → `.github/workflows/ci.yml` **and** `.gitlab-ci.yml`, whose
  `build-test` job re-lists the same seven `bun run` gates in order and whose own
  header says it is kept in sync with `package.json` scripts, **and**
  `.github/workflows/publish.yml`, which re-runs the same gates before packaging
  so a release cannot publish what a PR would have been blocked for. The gate is
  also spelled out by hand in `CONTRIBUTING.md`, `docs/development.md`, the PR
  template and the `verify-extension` skill.
- New `nimbus.*` setting → `package.json` **and** `docs/settings.md` (`###`
  heading) **and** the `README.md` table row (`check-settings-docs` enforces all
  three).
- New default Quick Ask preset → `src/quick-ask-presets.ts` **and** all five sites
  in §6 **and** the jsonc starter block.
- New coverage exclusion → `vitest.config.ts` **and** `sonar-project.properties`;
  one without the other reds `test/unit/coverage-exclusions.test.ts` unless you
  record the reason in its `KNOWN_DIVERGENCES` (§7).
- New `esbuild.mjs` output (`outfile` or a copied asset) → `scripts/clean.mjs`'s
  `targets` **and**, if it must be present in the `.vsix`, the `missing` list in
  `scripts/check-vsix-contents.mjs`. `media/context.*` was missing from `clean.mjs`
  from `0.18.0` through `0.21.0` — nothing fails, the stale artifact just survives
  a clean.
- New contributed command / view / LM tool → `package.json` **and** the matching
  `test/unit/manifest-*.test.ts`, which pin the manifest against the source SSoT
  (`BRIEF_CATALOG`, `DIAGNOSTIC_COMMANDS`, …).
- A new `pull_request_target` workflow, or a checkout step added to `cla.yml` →
  `test/unit/pull-request-target-workflows.test.ts` fails, on purpose. `cla.yml` is
  the only workflow allowed that trigger: it runs with a write-capable token
  (`actions`/`pull-requests`/`statuses: write`) even for fork PRs, and is safe only
  because it checks out nothing. (The Dependabot lockfile-sync workflow, which did
  check out a PR's tree, was deleted along with Dependabot.)
- Any new agent-bound call → route it through `src/egress/gated-client.ts`. Do not
  widen `ALLOWED` in `egress-choke-point.test.ts`.

## Running the gates

`.claude/settings.json` pre-approves `bun run test|typecheck|lint|build|check-bundle|check-settings-docs`
and `bunx vitest run`. It does **not** cover `check-vsix-contents`, `test:ui` or
`package` — those prompt. Worth knowing before you assume a run stalled.
