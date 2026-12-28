# Nimbus VS Code Extension — Claude Code Context

## What this is

`nimbus-vscode` is the VS Code / Open VSX extension for [Nimbus](https://github.com/nimbus-agent/Nimbus), a local-first AI agent framework. It is a **thin client**: it talks to a locally-running Nimbus Gateway over JSON-RPC IPC via the published `@nimbus-dev/client` package and never calls cloud APIs itself.

Extracted from the Nimbus monorepo (`packages/vscode-extension`) on 2026-06-22 so it can release independently of the Gateway.

## Architecture (load-bearing)

- **IPC-only.** All Gateway interaction goes through `@nimbus-dev/client` (published to npm). There are no direct cloud/network calls and **no imports from the Nimbus gateway source** — the only Nimbus dependency is `@nimbus-dev/client`.
- **Bundled.** `esbuild.mjs` produces **three** bundles into `dist/` + `media/`, with only `vscode` external: `src/extension.ts` (node CJS), and the two webview entries `src/chat/webview/main.ts` and `src/context/webview/main.ts` (browser IIFE), each with its `styles.css` copied alongside. Every one of the three needs a line in `scripts/clean.mjs` too. The published `.vsix` therefore has **no runtime npm dependency** on `@nimbus-dev/client` — it's inlined at build time; the dep is build/typecheck-time only.

## Commands

```bash
bun install
bun run typecheck     # tsc --noEmit (strict)
bun run lint          # biome check . (whole repo)
bun run test          # bunx vitest run, on Node.js 22.12+. Never plain `bun test`: Bun's runner ignores the vscode alias and hangs
bun run test:coverage # the same suite with V8 coverage → coverage/lcov.info (what sonar.yml uploads)
bun run test:ui       # ExTester/Selenium UI suite against a real VS Code (needs a desktop session, or xvfb-run on Linux)
bun run build         # esbuild bundles
bun run watch         # esbuild bundles, rebuild on save
bun run check-bundle  # assert vscode is the bundle's only external (run after build)
bun run check-vsix-contents  # assert the .vsix ships only allowlisted files (run after build)
bun run check-settings-docs  # assert settings and their docs agree, both directions
bun run package       # .vsix via vsce (--no-dependencies; esbuild already inlined deps)
bun run clean         # remove build output, compiled UI specs and ExTester's downloads
```

## Surfaces

One line each. What each one does, its limits and its rules are in [docs/surfaces.md](docs/surfaces.md); the design decisions are in [docs/architecture.md](docs/architecture.md) and its pages in `docs/architecture/`. Read the surface's section before you change it.

- **Ask** (chat panel, attachments, the Ask Nimbus CodeLens) and the **`@nimbus`** Chat participant
- **Search**, Ask/Search Selection, Find related, Open Referenced Item
- **Quick Ask**, diagnostic actions, blame on hover, feature flags
- **Briefs**: the built-in ones, standup, contribution record, service health, decisions, changelog, glossary, pre-mortem, on call
- **Reads**: morning briefing, tour of the index, people card, cost of a service, package history, secret scan, memory, repeated questions, signed shares, extension registries, raw SQL
- **Git work**: commit message, review, generate tests and docstrings, pull request description, *Your branch*, pre-review, deploy check, IaC drift
- **Sidebar views**: Context, Audit, Egress, Agents, Index, Connectors, Your Branch, Incidents, Sessions, Workflows
- **Outside agents and automation**: approvals queue (read-only), standing approvals and schedules (read-only), running and authoring workflows, Compare Agents, the Language Model tools, the agent-kit hint
- **Around them**: the pre-flight gate, egress badge, connection troubleshooter, walkthrough, status-bar quick menu, Restricted Mode

## Rules that cross surfaces

- **Model calls go through the pre-flight gate.** `src/egress/gated-client.ts` is the only file in `src/` that may touch `.agentInvoke` / `.askStream` (`test/unit/egress-choke-point.test.ts`).
- **Some writes stay at the terminal.** Where [docs/surfaces.md](docs/surfaces.md) says so, no file under `src/` names the method (`test/unit/egress-choke-point-features.test.ts`).
- **Gateway text is third-party data.** Escape or fence it, and check its URLs with `safeExternalUrl` before opening them.
- **No e-mail-shaped name, display name or owner is shown** (`src/email-shaped.ts`).

## Layout

`src/extension.ts` is the composition root, `src/activation/` the wiring, and each feature has its own `src/<name>/` folder. Unit tests are in `test/unit/`, the UI suite in `test/ui/`. The file-by-file map is in [docs/source-map.md](docs/source-map.md).

## CI

- `ci.yml` runs typecheck, lint, check-settings-docs, test, build, check-bundle and check-vsix-contents on Ubuntu, a lean Windows job, and the `ui-test` job.
- A green `sonar.yml` does not prove a scan ran: the scan step is skipped when `SONAR_TOKEN` is absent.
- `cla.yml` is the only `pull_request_target` workflow, and it must never check out code (`test/unit/pull-request-target-workflows.test.ts`).

## Conventions / non-negotiables

- TypeScript **strict**; **no `any`** (use `unknown` for external data). Biome enforces this (`noExplicitAny`, `noConsole` in `src/`, `noNonNullAssertion`, …) — see `biome.json`. Log via the output channel (`logging.ts`), never `console`.
- `tsconfig.json` also sets `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`: an optional property must be an **absent key**, not a key holding `undefined`, and an index read is `T | undefined`. Both bite in tests, and `bun run typecheck` is the only thing that reports them — vitest does not typecheck.
- The committed `@nimbus-dev/client` dependency is always a **published** version (`^x.y.z`), never `workspace:*` (that only resolves inside the monorepo).
- Don't reach into the Nimbus gateway. New Gateway capability is surfaced by bumping `@nimbus-dev/client` and using its typed IPC client.
- **Dependencies are updated in periodic bulk maintenance PRs**, not by a bot — Dependabot version updates are retired (its security *alerts* stay on). `CONTRIBUTING.md` → *Updating dependencies* lists what a range bump does not cover: `bun.lock` travels with `package.json`, `@nimbus-dev/client` moves only in its own PR, `vitest` and `@vitest/coverage-v8` move together, `@types/vscode` stays on the `engines.vscode` floor (`~1.95.0`), a UI-test harness bump is checked by CI's `ui-test` job, and Bun is pinned in the workflows and `.gitlab-ci.yml` together.
- **No raw SQL — except the user's own.** Every extension feature reaches the index through the client's typed methods, never its schema, which the Gateway may change at any release. The one exception is the *Raw SQL panel*, where the user writes the SQL: `querySql(` appears only in `src/sql/client.ts`, and only `src/sql/commands.ts` imports that file — `test/unit/no-raw-sql-guard.test.ts` checks both. Do not build a feature on it.
- Keep `src/` and `test/` self-contained. Logic modules program against the narrow `*Like` interfaces declared in `vscode-shim.ts` — which itself imports **nothing** from `vscode` — and the real `vscode` module is imported by exactly **twelve** files: `src/extension.ts` plus the eleven `real-*.ts` adapters (`src/flags/real-flags-hover.ts` the newest). New `vscode` surface goes in an adapter, never into a logic module. (This is convention, not a gate; nothing fails if you break it.)
- **Command Palette visibility.** Hide a command (`"when": "false"` under `menus.commandPalette`) only when it cannot work without the tree row or diagnostic it was invoked on — `openIndexItem`, `attachIndexItemToAsk`, the diagnostic actions. A command that can prompt for its target stays visible (`runWorkflow`, the connector commands): invoked from the palette or a keybinding it falls back to a Quick Pick rather than silently doing nothing. Never gate a palette entry on keyboard focus — a `*Focus` clause evaluates false while the palette itself has focus; use `editorIsOpen` (`test/unit/manifest-command-palette.test.ts` enforces that half).
- **Design specs and implementation plans are working documents.** Once the work ships they are deleted (git history keeps them), after their durable content moves to its real home: design decisions and rejected alternatives to `docs/architecture.md` or its page in `docs/architecture/` (or `docs/connectors.md`), what did not ship to `docs/ROADMAP.md`, contributor rules here or in `CONTRIBUTING.md`. A source comment that needs one cites it as `git show <sha>:<path>`, never as a live path.

## Releasing

1. Releases are automated with **Release Please**. Land PRs with Conventional-Commit titles (the repo squash-merges, so the PR title is the commit `release-please.yml` reads); it keeps a standing release PR that bumps `package.json` and writes `CHANGELOG.md`. Never hand-edit the CHANGELOG or tag by hand.
2. Merging that release PR creates the `vX.Y.Z` tag, and `publish.yml` publishes to the VS Code Marketplace and Open VSX and attaches the `.vsix` to the GitHub Release.

Secrets, the `release` environment, recovery and the manual fallback are in [docs/releasing.md](docs/releasing.md).

## Requires (runtime)

A running Nimbus Gateway. See <https://nimbus-agent.dev/user-guide/install/>.
