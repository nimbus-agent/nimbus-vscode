# Nimbus VS Code — Documentation

Reference docs for the `nimbus-vscode` extension. For a high-level overview see
the top-level [README](../README.md); for the contributor quickstart see
[CONTRIBUTING](../CONTRIBUTING.md).

| Doc | For | Covers |
| --- | --- | --- |
| [architecture.md](./architecture.md) | Contributors | The IPC-only seam, the esbuild bundling model and why it's load-bearing, the Webview boundary, the `vscode-shim` test seam, the module map, the egress choke point, the SCM seam, and the context panel's cadence — the design decisions, and the rejected alternatives, that outlive the specs they came from. The entry page holds what every surface shares; [`architecture/`](./architecture/) has a page per subject. |
| [surfaces.md](./surfaces.md) | Contributors | What each surface does, its limits and the rules it keeps. |
| [source-map.md](./source-map.md) | Contributors | Where each part of the extension, its tests, scripts and workflows lives. |
| [connectors.md](./connectors.md) | Users & contributors | The Connectors view — rows, telemetry, health history, the nine mutations and their concurrency guards, the credential catalog's drift risk, and how a built-in connector is set up. |
| [development.md](./development.md) | Contributors | Clone → build → run in an Extension Development Host (F5), watch mode, debugging, and how the test suite stubs `vscode`. |
| [real-editor-checks.md](./real-editor-checks.md) | Contributors | What a real editor has not confirmed yet: the surfaces up to the round of 2026-12-14. |
| [real-editor-checks-since-phase-5.md](./real-editor-checks-since-phase-5.md) | Contributors | The same from the round of 2026-12-15 (Phase 5) on. |
| [settings.md](./settings.md) | Users & contributors | Every `nimbus.*` setting, its default, and when to change it. |
| [releasing.md](./releasing.md) | Maintainers | The tag-driven publish flow, required secrets, and how to recover a failed release. |
| [ROADMAP.md](./ROADMAP.md) | Contributors & maintainers | Only what is not built yet: a coverage map of the gateway's capabilities, then three parts by what each item waits on — nothing new, a `@nimbus-dev/client` release, or gateway work (in the gateway's own phase order). |

> [CLAUDE.md](../CLAUDE.md) holds only the rules to know before any change, and
> links here. When a fact lives in `package.json`, `biome.json`, or a
> workflow, the docs link to it instead of copying it.
