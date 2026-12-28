# Development

How to build, run, and debug the extension locally. For the architecture behind
these commands see [architecture.md](./architecture.md).

## Prerequisites

- [Bun](https://bun.sh) 1.4 (package manager and script runner; CI pins 1.4.5)
- [Node.js](https://nodejs.org) 22.12+ — the scripts run on it, Vitest included (`bunx` honours
  its `node` shebang): Vitest 5 requires 22.12+, and on Bun's own runtime its jsdom
  environment fails to start
- VS Code 1.95+ (to run the Extension Development Host — matches `engines.vscode` in `package.json`)
- A running [Nimbus Gateway](https://nimbus-agent.dev/user-guide/install/) for manual testing
  (Ask/Search need a Gateway to talk to over IPC)

## Setup

```bash
bun install
```

## The inner loop

| Command | What it does |
| --- | --- |
| `bun run typecheck` | `tsc --noEmit` (strict, no emit) |
| `bun run lint` | `biome check .` (the whole repo — `src/`, `test/`, `scripts/`) |
| `bun run test` | `vitest run` (unit tests). Use this, or `bunx vitest run`, never plain `bun test`: Bun's own runner ignores `vitest.config.ts`'s `vscode` alias and hangs |
| `bun run test:coverage` | tests with V8 coverage |
| `bun run test:ui` | ExTester/Selenium UI suite against a real VS Code — see "UI tests" below |
| `bun run build` | esbuild bundles into `dist/` + `media/` |
| `bun run watch` | `build --watch` — rebuild on save |
| `bun run check-bundle` | assert the bundle keeps `vscode` as its only external (run after `build`) |
| `bun run check-vsix-contents` | assert the `.vsix` ships only allowlisted files (run after `build`) |
| `bun run check-settings-docs` | assert every `nimbus.*` setting is documented, its section opening with the type and default, and that nothing documented has since been removed |
| `bun run clean` | remove build artifacts |
| `bun run package` | produce a `.vsix` via `vsce` (`--no-dependencies`) |

The full pre-PR gate (the same one CI runs) is:

```bash
bun run typecheck && bun run lint && bun run check-settings-docs && \
  bun run test && bun run build && bun run check-bundle && bun run check-vsix-contents
```

The two `check-*` steps that inspect build output must run **after** `build`.

## Run it in VS Code (F5)

1. `bun run build` once (or start `bun run watch` to rebuild continuously).
2. Open this folder in VS Code and press **F5** (or **Run → Start Debugging**).

This launches the **Run Extension** configuration in
[`.vscode/launch.json`](../.vscode/launch.json), which opens an **Extension
Development Host** window with `nimbus-vscode` loaded. Try **Nimbus: Ask** from
the command palette, or right-click a selection → *Ask About Selection* /
*Search Selection*.

- The **watch** task in [`.vscode/tasks.json`](../.vscode/tasks.json) runs
  `bun run watch` in the background so edits to `src/` rebuild without a manual
  step. Reload the Extension Development Host (**Developer: Reload Window**) to
  pick up a rebuild.
- Extension-host logs go to the **Nimbus** output channel
  ([`src/logging.ts`](../src/logging.ts)) — set `nimbus.logLevel` to `debug` for
  the most detail. See [settings.md](./settings.md).
- To judge anything about layout — which views open collapsed, how tall the
  Context view is — launch with a throwaway profile directory
  (`code --extensionDevelopmentPath=. --user-data-dir <empty temp dir> .`).
  `--profile <name>` is not a clean slate: it carries the view state VS Code
  stored on earlier runs, and a stored layout overrides every manifest default.
  The context panel's height checks were misread this way, under `--profile`,
  until a clean `--user-data-dir` settled them.

## UI tests

`bun run test:ui` drives a real VS Code (via [ExTester](https://github.com/redhat-developer/vscode-extension-tester)/Selenium) against a fake Gateway
(`test/ui/fake-gateway.ts`) that records every request, to prove flows against
actual UI rather than a `vscode` stub. Its specs (`test/ui/specs/`) cover
a harness smoke test, the built-in briefs' modal gate and their no-send paths,
the context panel (sections, blame, an offer routed through the gate), Ask
attachments (attach, send, detach), *Show Last Outbound Payload* after a real
gated send, and the Workflows view plus the run and cancel surface.
It needs a desktop session — on headless Linux, run it under `xvfb-run -a bun
run test:ui`. The first run downloads a full copy of VS Code plus a matching
chromedriver (~200 MB, cached into the gitignored `test-resources/`); later
runs reuse the cache. It rebuilds the extension itself before running, so it
always exercises the current `src/`, not a stale `dist/`.

**In CI.** The `ui-test` job in `ci.yml` runs it under `xvfb-run -a` on Ubuntu
and, when a case fails, uploads ExTester's screenshots and VS Code's logs
(the extension's own output channel among them) as the `ui-test-screenshots`
artifact. Three things kept it out of CI until 2026-12-21, and each is a rule
for new specs:

- **Open files with `openFixtureFile`** (`test/ui/helpers/open-file.ts`), never
  `VSBrowser.openResources`: that hands the path to the running editor through
  its command line, which never arrives under Xvfb
  ([redhat-developer/vscode-extension-tester#506](https://github.com/redhat-developer/vscode-extension-tester/issues/506)).
  The helper goes through Quick Open instead.
- **The fake Gateway must answer what the client checks on connect.** The
  extension declares itself an `editor` as its first frame and the client
  refuses an answer without a `kind`; the fake's generic `{}` left every spec
  disconnected, on Windows too, so most specs had been failing on every
  platform. `test/unit/ui-fake-gateway.test.ts` now opens the extension's own
  connection against the fake.
- **Assert on model-bound calls** (`modelBoundMethods()` in
  `test/ui/helpers/gateway.ts`), not on everything recorded: a connected
  extension polls connectors, approvals, on call and more in the background.
  And a spec reading a Nimbus view's rows collapses the container's other
  views first — there are ten, and a squeezed pane draws no rows.

`UI_SPECS=<name> bun run test:ui` runs one spec (`workflows-view`, say).

**What it does not cover:** the `@nimbus` chat participant — including
`/blast`'s basename redaction — because ExTester ships no Chat-view
page object; VS Code's built-in Chat view is reachable only by typing into
it, which the harness's page-objects-only rules can't drive. That surface
stays manual-only (see the `verify-extension` skill) and is proven at the
unit level instead (`test/unit/participant*.test.ts`, `ops-commands.test.ts`).

## Tests

Unit tests live in `test/unit/` and run under Vitest. The `vscode` module is
aliased to a stub (`test/unit/vscode-stub.ts`) in
[`vitest.config.ts`](../vitest.config.ts), so tests exercise the real `src/`
logic without a running editor — this is the payoff of keeping the logic behind
the narrow `*Like` interfaces in [`src/vscode-shim.ts`](../src/vscode-shim.ts)
and confining the real `vscode` import to `src/extension.ts` and the
`real-*.ts` adapters. Because the alias applies to every test, an adapter *can*
be unit-tested too where that is worth it
(`test/unit/diagnostics-provider.test.ts`, `briefs-real-hover.test.ts`,
`scm-real-git.test.ts`). Webview tests run under jsdom.

When adding code:

- Depend on a narrow interface (like `WorkspaceApi`) rather than importing
  `vscode` directly, so the unit can be driven by the stub; put the `vscode`
  call itself in a `real-*.ts` adapter.
- Include tests for behavior changes; keep PRs focused.

## Real-editor checks still open

Shipped surfaces whose real-editor pass left something unchecked are listed on two pages:

- [Real-editor checks still open](./real-editor-checks.md): the surfaces up to the round of
  2026-12-14, from the context panel to the diagnostic actions.
- [Phase 5 and later](./real-editor-checks-since-phase-5.md): the round of 2026-12-15 and what
  came after it, such as services, briefs, incidents and approvals.

## Conventions

TypeScript **strict**, **no `any`** (use `unknown` for external data). Log via
the output channel, never `console` (Biome's `noConsole` fails the lint in
`src/`; it is turned off for `test/` and `scripts/`, where console output is the
interface). The full rule set is in [`biome.json`](../biome.json); the editor is
set up to format with Biome on save via
[`.vscode/settings.json`](../.vscode/settings.json).
