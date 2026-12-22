# scripts/

Build/maintenance helpers invoked via `package.json` scripts. Plain Node ESM
(`.mjs`) — they run under both `node` and `bun`. They use only the Node standard
library, except `check-vsix-contents.mjs`, which reuses the `@vscode/vsce`
devDependency so it asks the packager itself what would ship rather than
re-implementing `.vscodeignore` resolution.

`secret-health.ts` is the one exception to the `.mjs` convention: it is run by a
workflow, not by a `package.json` script, and it carries real decision logic with
boundary conditions, so it is TypeScript with a unit-test file
(`test/unit/secret-health.test.ts`). It is still dependency-free, so the workflow
runs it with `bun scripts/secret-health.ts` and no `bun install`.

Nothing here ships in the `.vsix` — `.vscodeignore` is an allowlist and does not
re-include `scripts/`.

| Script | npm script | What it does |
| --- | --- | --- |
| `clean.mjs` | `bun run clean` | Remove build artifacts (`dist/`, `media/webview.*`, `media/context.*`) and the UI-test harness output (`out/`, `test-resources/`). It lists targets one by one, so every new `esbuild.mjs` output needs a line — one that is missing survives a clean. |
| `check-bundle.mjs` | `bun run check-bundle` | Assert two of the three bundles (`dist/extension.js`, `media/webview.js` — `media/context.js` is covered by `check-vsix-contents.mjs` instead) exist and the extension bundle keeps `vscode` as its only external require — i.e. `@nimbus-dev/client` and all other deps are inlined, so the `.vsix` has no runtime npm dependency. Run after `bun run build`; CI runs it too. |
| `check-vsix-contents.mjs` | `bun run check-vsix-contents` | Assert the `.vsix` contains only the bundles, runtime assets and marketplace docs — an allowlist, so a new top-level directory cannot silently ship. Complements the allowlist form of `.vscodeignore`. Run after `bun run build`; CI runs it too. |
| `check-settings-docs.mjs` | `bun run check-settings-docs` | Assert every `nimbus.*` configuration setting in `package.json` is documented in `docs/settings.md` and the README settings table — and, in the other direction, that neither documents a setting `package.json` no longer contributes, so a rename cannot leave a stale half behind. Each `docs/settings.md` section must open with a `- **Type:** … · **Default:** …` bullet; whether the values in it are right, ranges and prose are unchecked. CI runs it too. |
| `run-ui-tests.mjs` | `bun run test:ui` | Build the extension, compile the UI specs, start the fake Gateway (`test/ui/fake-gateway.ts`), and run the ExTester/Selenium suite against it in a real VS Code — see [`docs/development.md`](../docs/development.md#ui-tests). CI runs it in the `ui-test` job under Xvfb; `UI_SPECS=<name>` runs one spec. |
| `secret-health.ts` | — (run by `.github/workflows/secret-health.yml`) | Turn the two weekly publish-token probes into a verdict per credential, keeping "the marketplace rejected this token" (fails the job) apart from "this token still works and expires on a known date" (warns until 14 days out). Renders the sectioned issue body + the run annotations. |

See [`docs/architecture.md`](../docs/architecture.md) for why the bundling
invariant that `check-bundle.mjs` guards is load-bearing.
