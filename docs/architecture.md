# Architecture

`nimbus-vscode` is a **thin client** for [Nimbus](https://github.com/nimbus-agent/Nimbus).
It renders UI and forwards intent; all intelligence lives in a locally-running
Nimbus **Gateway**. The extension never calls a cloud API itself.

```
┌─────────────────────────── VS Code ───────────────────────────┐
│                                                                │
│  Extension host (node, CJS)            Webview (browser, IIFE) │
│  ┌──────────────────────────┐          ┌───────────────────┐   │
│  │ extension.ts             │  postMsg │ chat/webview/     │   │
│  │  ├ chat/                 │◀────────▶│   main.ts         │   │
│  │  ├ connection/           │          │   render.ts       │   │
│  │  ├ hitl/                 │          │   styles.css      │   │
│  │  ├ status-bar/           │          └───────────────────┘   │
│  │  └ real-*.ts adapters ───┼─▶ vscode API                     │
│  └────────────┬─────────────┘                                  │
└───────────────┼────────────────────────────────────────────────┘
                │ JSON-RPC over IPC (@nimbus-dev/client)
                ▼
        Nimbus Gateway (separate process, local machine)
```

## Three load-bearing rules

### 1. IPC-only — one Nimbus dependency

All Gateway interaction goes through the published
[`@nimbus-dev/client`](https://www.npmjs.com/package/@nimbus-dev/client) package
over JSON-RPC IPC. There are **no** direct cloud/network calls and **no** imports
from the Nimbus gateway source. New Gateway capability is surfaced by bumping
`@nimbus-dev/client` and using its typed client — never by reaching into the
gateway.

The committed dependency is always a **published** version (`^x.y.z`), never
`workspace:*` (that only resolves inside the Nimbus monorepo this repo was
extracted from).

### 2. Bundled — no runtime npm dependency

[`esbuild.mjs`](../esbuild.mjs) produces three bundles:

| Entry | Platform | Output | Notes |
| --- | --- | --- | --- |
| `src/extension.ts` | node / CJS | `dist/extension.js` | `target: node18`, minified in prod, `vscode` external. |
| `src/chat/webview/main.ts` | browser / IIFE | `media/webview.js` | `globalName: NimbusWebview`, always minified (ships in the `.vsix`, reloads on every panel open). `styles.css` is copied to `media/webview.css`. |
| `src/context/webview/main.ts` | browser / IIFE | `media/context.js` | `globalName: NimbusContextView`, always minified. The ambient context panel's webview view; its `styles.css` is copied to `media/context.css`. Deliberately does **not** import the chat webview's render module, which would pull marked + DOMPurify into a panel that renders no markdown. |

Every dependency — including `@nimbus-dev/client`, `marked`, and `dompurify` —
is **inlined at build time**. The only thing left external is `vscode`, which the
host provides at runtime. Consequences:

- The published `.vsix` has **no runtime npm dependency**; `@nimbus-dev/client`
  is a build/typecheck-time dependency only.
- `bun run package` uses `vsce package --no-dependencies` because esbuild has
  already inlined everything.

This invariant is **self-verifying**: [`scripts/check-bundle.mjs`](../scripts/check-bundle.mjs)
asserts that `dist/extension.js` externalizes only node builtins + `vscode`, and
CI runs it on every push/PR. If a dependency ever leaked out as a runtime
`require`, the extension would fail to load on a user's machine (no
`node_modules` is shipped) — the guard catches that before release.

### 3. The `vscode` seam

Logic modules depend on the narrow `*Like` interfaces
[`src/vscode-shim.ts`](../src/vscode-shim.ts) declares (e.g. `WorkspaceApi`,
consumed by [`src/settings.ts`](../src/settings.ts)) rather than on the global
`vscode` module. The shim is pure: it imports **nothing** from `vscode` itself —
it is interfaces plus `PROGRESS_LOCATION_NOTIFICATION = 15`, the one enum value a
pure module cannot import.

`import * as vscode from "vscode"` appears in exactly **twelve** files:
`src/extension.ts`, which wires everything together, and the eleven `real-*.ts`
adapters — `branch/real-branch.ts`, `briefs/real-hover.ts`, `chat/real-chat-panel.ts`,
`codelens/real-code-lens.ts`,
`chat-participant/real-participant.ts`, `context/real-context-view.ts`,
`diagnostics/real-provider.ts`, `flags/real-flags-hover.ts`, `lm-tools/real-lm-tools.ts`,
`real-stream-doc.ts`, `scm/real-git.ts`.
**New `vscode` surface goes in an adapter**, and the logic that uses it takes an
interface. Nothing enforces that twelve-file list — it is convention, not a gate.

That is what keeps the logic unit-testable: tests alias `vscode` to a stub
(`test/unit/vscode-stub.ts`, wired in `vitest.config.ts`) and exercise the real
code paths without a running editor — including, where it is worth it, a
`real-*.ts` adapter itself (`test/unit/diagnostics-provider.test.ts`,
`test/unit/briefs-real-hover.test.ts`, `test/unit/scm-real-git.test.ts`). Keep
`src/` and `test/` self-contained.

## Module map

The file-by-file map is [source-map.md](./source-map.md).

| Area | Responsibility |
| --- | --- |
| `src/extension.ts` | Composition root: builds the core objects and calls one function per feature in a fixed order; implements the `EditorHost` seam over `vscode`. |
| `src/activation/` | The wiring, one module per feature: commands, the connection manager, status bar, HITL router, views. Imports no `vscode`. |
| `src/sidebar/` | Activity-bar tree views (Audit, Sessions, Index, Agents, Egress, Workflows) over a shared `tree-view.ts` seam, plus quick-actions. Pure parse/format modules (`audit.ts`, `egress.ts`, `workflows.ts`, …) stay `vscode`-free, over shared helpers in `parse-helpers.ts` (`nodePayload`, which digs a row's payload out of a tree node — remembering that `typeof null === "object"` — and `parseAll`, the filter-map that drops unparseable rows) and one `NOT_CONNECTED_ROW` exported from `tree-view.ts`, so "not connected" cannot come to mean two different things in two panels of the same sidebar. `tree-view.ts`'s `createDataView` is also what `src/connectors/connectors-view.ts` builds on, for the eighth container view, Connectors — Workflows, Connectors and *Your branch* are the views with lazily-loaded children (`loadChildren`), because eager children would cost one round trip per row on every open. |
| `src/workflows/` | The run surface: pure `run.ts` (pre-flight manifest, outcome wording, run report) plus `commands.ts`, which holds the injected seams. The run is gated under the `"workflow"` kind; `workflowCancel` is deliberately **not** gated, since it stops egress rather than causing any. |
| `src/chat/` | Chat controller + panel, the message protocol, session store, and the browser `webview/` bundle (Ask UI, streaming render). Attachments live here too: `attachments.ts` is the pure, `vscode`-free core — the `Attachment` union (`file` / `selection` / `index`), refusal precedence (secret — decided from the path alone, before the assembler reads a byte — then unreadable or empty, then binary, then over budget), the budgets (64,000 characters per attachment and 200,000 per turn; without the turn ceiling, ten attachments at the per-file one would send 640,000), line-boundary clamping, and `buildAttachedContext`, the single traversal that produces both the prompt blocks and the chips from one pass — the property that lets Ask keep recording instead of prompting (see the egress section below). `attachment-paths.ts` converts between the repo-relative paths chips and block headers show and the absolute paths the `vscode` shim reads by, and checks workspace containment. `attachment-cache.ts` is the synchronous read cache behind it: files are primed into the cache when attached and re-primed for every currently-attached file immediately before each send — resolution happens **at send, not at attach**, so a file edited after attaching sends what's on screen now, while a `selection` attachment's text was already captured at attach and is never re-read (a stored range drifts under edits, so the range travels as provenance only). Reuse from the SCM trio is deliberately narrow: `attachments.ts` borrows `isSecretPath` from `src/scm/diff.ts` and nothing else, since the budgeting helpers there are diff-shaped (hunks, `{path, diff}` entries) and mean nothing for a continuous file. |
| `src/chat-participant/` | Chat participant: pure turn handler + the `real-participant.ts` vscode-glue adapter. Citations come from `searchRankedWithRetrieval`, which returns the Gateway's own notes on what the search could not do (keyword-only, an index still backfilling) alongside the hits; those notes are rendered after the citations, and nothing is added when there is nothing to disclose. |
| `src/lm-tools/` | The `nimbus_search` / `nimbus_ask` Language Model tools (`contributes.languageModelTools`): pure `lm-tools.ts` handlers + the `real-lm-tools.ts` vscode-glue adapter. |
| `src/search.ts` | Pure parse/rank helpers behind Search and Find related (`searchRanked` results → Quick Pick items). |
| `src/search-query.ts`, `src/search-history.ts`, `src/search-preview.ts` | The Search picker's pure parts — filter-token parsing, recent/saved queries over a memento, plain-text preview rendering. The preview tab opener is in `src/extension.ts` (`createSearchPreview`). See [*Search: preview, filters and history*](./architecture/search-and-index.md#search-preview-filters-and-history). |
| `src/quick-ask.ts` | Pure quick-ask helpers: context clamping, path redaction, prompt building, reply extraction, plus the one-shot `agentInvoke` options and the empty-reply notice (`oneShotInvokeOptions`, `replyOrNotify`). Shared by quick-ask, ask-about-selection and the chat participant — and, for the one-shot pieces, by the SCM trio, the diagnostic actions and the `nimbus_ask` LM tool, so every one-shot surface sends the same options and reports an empty answer the same way. |
| `src/quick-ask-stream.ts`, `src/real-stream-doc.ts` | Quick Ask's stream: the pure consumer that reads an `askStream` handle into a `StreamWriter`, and the updatable read-only tab behind it, the one top-level `real-*.ts` adapter. See [*Streaming Quick Ask*](./architecture/asking.md#streaming-quick-ask). |
| `src/references.ts`, `src/reference-commands.ts` | *Open Referenced Item*: pure detection of a link or pull-request reference at the cursor, and the resolve / fetch / open flow over injected deps. See [*Open Referenced Item*](./architecture/search-and-index.md#open-referenced-item). |
| `src/agent-kit.ts`, `src/agent-kit-commands.ts` | The agent-kit hint: the pure `.vscode/mcp.json` check and its copy, and the hint and *Check Agent Kit* over injected deps. See [*The agent-kit hint*](./architecture/outside-agents.md#the-agent-kit-hint). |
| `src/quick-ask-edit.ts` | Quick Ask replies as a diff: `captureQuickAsk` (the context sent and the whole-line target a diff replaces, from one snapshot), `splitFirstFence` (a reply's first code block and its prose), `editInstruction` / `editOmission`, and `planEditReply` (diff, or text with a note saying why not). Pure; `src/activation/quick-ask/` executes the plan. |
| `src/quick-ask-presets.ts` | Resolves the configurable quick-ask preset actions (Explain / Fix / Review / Docstring / Write tests), plus the infra-file ops presets (Blast radius / Ownership / Recent changes) prepended to them. |
| `src/connection/` | Connection manager, the troubleshooter, and optional `nimbus start` auto-start. |
| `src/hitl/` | Human-in-the-loop consent: router + modal / toast / details surfaces, and `hitl-typed.ts`, the input box for a type-to-confirm request (the only surface that can answer one). **One surface asks.** A request from a streamed answer can arrive twice: on `subscribeHitl` and as the stream's `hitlBatch` event. Only the router asks; `hitlBatch` just says *Waiting for your approval…*. The router draws the card in the Ask panel only for that panel's own stream (never an `@nimbus` turn's), and waits one turn of the event loop first, because the panel registers its stream only as it reads the stream's first event. When a stream ends or is stopped its open cards settle with no decision, which the Gateway treats as a refusal once its prompt times out. **A question stays until it is answered.** The notification is error-level, the only kind with buttons VS Code does not hide by itself. Closing it answers nothing: the request stays in the *pending* count, and clicking that asks again as a dialog (`askPending`). *View Details* opens the request as a read-only text page and asks again. The first answer counts. The Gateway does not announce that it stopped waiting, so the count drops after its 2 minutes, and a later answer is sent anyway and reported as too late when refused. |
| `src/status-bar/` | The egress badge, plus the status-bar item that renders `summarizeConnectorHealth` (now in `src/connectors/health.ts`, below). |
| `src/connectors/` | The Connectors view (`nimbus.connectorsView`): pure `health.ts` (`summarizeConnectorHealth`, moved here from `src/status-bar/` once it gained a third consumer — the status bar, this view, and the context panel's Sources row all read it), `catalog.ts` (the credential-field catalog, sourced from the pinned client's JSDoc and documented as apt to drift in `docs/connectors.md`), `rows.ts` (status → icon/description/tooltip/`contextValue`, severity-then-id sort), `outcome.ts` (the `ConnectorOutcome` union — the adapter normalising four different RPC failure shapes, two of which mean *denied* rather than *broken*), `interval.ts` (human interval strings ↔ milliseconds) — plus `connector-client.ts` (the `ConnectorClientLike` seam and the outcome adapter) and `connectors-view.ts` (the `createDataView` wrapper with on-expand `loadChildren` for telemetry and health history, the same pattern `src/sidebar/`'s Workflows view established). `commands.ts` is the one file here holding injected `vscode`-shaped deps (`window`, the ops seam), mirroring `src/scm/commands.ts`. None of the twelve `connector*` RPCs takes a prompt or returns a completion, so this surface reaches no model and sits outside the pre-flight gate exactly as `searchRanked` does — see `docs/connectors.md`. |
| `src/audit/` | The audit commands — *Show Approval History…*, *Show Tool Calls…*, *Verify Audit Chain*: pure `approvals.ts`, `tool-calls.ts`, `errors.ts` and `active-file.ts`, plus `commands.ts` over injected deps. Reaches no model, so it sits outside the pre-flight gate; see [*Trust you can see*](./architecture/trust.md). |
| `src/markdown-text.ts` | Third-party text made safe to show: `stripControls`, `jsonText`, the fence rule (`fenceFor`, `fenced`), inline code spans and the one inline Markdown escaper. |
| `src/sessions/` | The Sessions view's commands (rename, pin/unpin, search, export, clear, clear all): pure `text.ts` and `commands.ts` over injected deps, wired in `src/activation/store-commands.ts` with the reset *New Conversation* uses. Reaches no model, so it sits outside the pre-flight gate; see [*Sessions*](./architecture/asking.md#sessions-name-pin-search-export-clear). |
| `src/context/` | The ambient context panel (`nimbus.contextView`), the container's one `WebviewView`. Pure core — `snapshot.ts` (what is on screen, as plain data), `signals.ts` (the sections: problems, git, service, IaC drift, blame, related, connector *Sources*), `offers.ts` (which briefs are satisfiable right now, derived from `BRIEF_CATALOG` so a new brief is offered for free), `debounce.ts` (selection 300 ms / editor 150 ms / diagnostics 500 ms), `controller.ts` (per-signal LRU caching, coalescing and invalidation epochs) and `protocol.ts` (the host↔webview contract **plus** its validation: a webview is untrusted input, so a posted command must pass both a catalog-derived id allowlist and a per-command argument check before any `executeCommand`) — plus `webview/` (the `media/context.js` browser bundle) and `real-context-view.ts`, the only file here touching `vscode`. Its Gateway-backed signals reach no model, so the panel sits outside the pre-flight gate; `test/unit/egress-choke-point.test.ts` fails if that ever changes. |
| `src/approvals/` | The read-only approvals queue. Pure `client.ts` (the `ApprovalsClientLike` seam: `approvalsList` and `approvalsGet` only, and the error classifier that reads the `ERR_*` token from the error's data), `queue-cache.ts` (one list read at a time, as the on-call cache), `item.ts` (the status-bar item), `notify.ts` (which proposals notify), `render.ts` (the pick rows, the detail tab and the command text), `controller.ts` (the reads: the poll, the event, the lapse) and `commands.ts` over injected deps. No `vscode` import, no model: outside the pre-flight gate. See [*The approvals queue, read-only*](./architecture/outside-agents.md#the-approvals-queue-read-only). |
| `src/oncall/` | Who is on call and the shift handoff (Phase 7, PR 1). Pure `now-cache.ts` (`oncall.now` read with a caller-chosen `maxAgeMs`, coalescing, epoch fence, 30 s failure backoff, an unsupported latch, the last good read), `chip.ts` (the chip's text, tooltip and colour, and its controller over `StatusBarItemHandle`), `text.ts` (shared wording), `render-now.ts` (*On call now.md*, and *On call — <service>.md*), `service-cache.ts` (`oncall.now({ service })` per service, sharing `now-cache.ts`'s latch), `service-line.ts` (exact vs loose, and the context panel's line), `handoff-window.ts` (the window picks and input checks) and `render-handoff.ts` (*On-call handoff.md*), plus `commands.ts` over injected deps. No `vscode` import, no model: outside the pre-flight gate. See [*On call from the editor (PR 1)*](./architecture/on-call.md#on-call-from-the-editor-pr-1). |
| `src/incidents/` | The Incidents view (`nimbus.incidentsView`, Phase 7, PR 2). Pure `client.ts` (the `IncidentsClientLike` seam: `incidentList` / `incidentGet` / `incidentTimeline` / `incidentFindings` / `incidentAdvisory` and nothing else), `list.ts` (the two reads merged, one status, rows), `incidents-view.ts` (`createDataView`, the host-held row map, the visible-only refresh), `render-record.ts` / `render-timeline.ts` / `render-findings.ts`, `remediate.ts` (command text, never run) and `errors.ts`, plus `commands.ts` over injected deps. No `vscode`, reaches no model, so outside the pre-flight gate. See [*On call from the editor (PR 2)*](./architecture/on-call.md#on-call-from-the-editor-pr-2). |
| `src/briefing/` | The morning briefing (Phase 8, PR 2). `client.ts` (the `BriefingClientLike` seam: `briefingLatest` / `briefingList` / `briefingGet` / `briefingStatus` and nothing else, the error classifier, and the one latch the four methods share), pure `render.ts` (the extension's header, the freshness lines, the Gateway's Markdown fenced, the no-run messages) and `pick.ts` (the earlier-briefings items), plus `commands.ts` over injected deps. No `vscode`, reaches no model, writes nothing, so outside the pre-flight gate. See [*Your team and your day (PR 2)*](./architecture/team-and-day.md#your-team-and-your-day-pr-2). |
| `src/tour/` | *Show a Tour…* (Phase 8, PR 2). `client.ts` (`TourClientLike`: `tourPlan` only, and the two refusal sentences), pure `render.ts` (the tab, and `commandBlock`, the allowlist a step's command must pass to be shown), plus `commands.ts` over injected deps. No `vscode`, reaches no model, so outside the pre-flight gate. |
| `src/people/` | The people card (Phase 8, PR 2). `client.ts` (`PeopleClientLike`: `peopleGet` and `peopleSearch`), pure `search.ts` (the query check and the matches), pure `person-id.ts` (`isSendablePersonId`), `known-people.ts` (the registry of people met in this window, and `ownershipPeople`), `person-cache.ts` (the cache, misses included) and `render.ts` (the card and its title), plus `commands.ts` over injected deps. No `vscode`, reaches no model, so outside the pre-flight gate. |
| `src/email-shaped.ts` | `isEmailShaped` and `nameOr`: the one e-mail-shape test behind every name, owner and person id the Phase 8 surfaces render or register. See [*Your team and your day (PR 2)*](./architecture/team-and-day.md#your-team-and-your-day-pr-2). |
| `src/security/` | The index secret scan (Phase 6, PR 2). Pure `scope.ts` (the scope pick, and `dropSnippets`, where `context_snippet` is dropped), `findings.ts` (sorting and the findings tab), `locate.ts` (a code finding → its file, via `queryItems`) and `open-finding.ts` (`safeRepoPath` + `realpath` containment); `commands.ts` holds the injected seams. No `vscode` import, no model: outside the pre-flight gate. See [*Before you merge (PR 2)*](./architecture/before-you-merge.md#before-you-merge-pr-2). |
| `src/services/` | The service catalog and deploy checks (Phase 5). Pure `repo-urn.ts` (forge repo → catalog URN, `servicesForRepo`), `owners.ts` (one service's ownership line), `client.ts` (the `ServicesClientLike` seam), `catalog-cache.ts` (one `servicesList({ limit: 1000 })`, 5-minute TTL, a `truncated` note) and `deploy-check.ts` (`DeployCheckCache`, 2-minute TTL, keyed service + branch). No `vscode` import and no model: outside the pre-flight gate. See [*Services and the deploy check*](./architecture/before-you-merge.md#services-and-the-deploy-check). |
| `src/flags/` | Feature flags from the local index. Pure `flags-cache.ts` (`flagsList({ service, limit: 500 })` per declared service, 5-minute TTL), `flag-hover.ts` (the hover's word and segment matching and its text), `render-list.ts` and `commands.ts` (*Show Feature Flags…*); `real-flags-hover.ts` is the only file here touching `vscode`. No model, so outside the pre-flight gate. See [*Know the code you're reading*](./architecture/code-and-cost.md#know-the-code-youre-reading). |
| `src/branch/` | *Your branch* (`nimbus.branchView`, the build status-bar item and its notification). Pure throughout — `remote.ts` (git remote → forge service and repo, plus `nimbus.branch.forgeHosts`), `ci.ts` (a run's conclusion, read from the index), `threads.ts` (review comments → ordered threads), `watcher.ts` (one immutable `BranchState`, coalesced and fenced), `rows.ts` / `branch-view.ts` (with the reviewer rows' host-held person map, see [*Your team and your day (PR 2)*](./architecture/team-and-day.md#your-team-and-your-day-pr-2)), `status-bar.ts`, `notify.ts` (when a finished build is news), `sync-now.ts` and `safety.ts` (only http(s) links, only paths inside the repository); and the review walkthrough — `handled.ts` (local *handled* marks), `walkthrough.ts` (order and stepping), `card.ts` (the hover card's text and links) and `walk-controller.ts` (the active step). `binary-file.ts` reads a file's first 8,000 bytes for a NUL, over node's `fs`, to tell a binary file from a missing one when VS Code refuses to open it. `real-branch.ts` is the only file here touching `vscode`: the step's line decoration, the two-part hover and the read-only thread documents. Every read is a local-index read that reaches no model, so the surface sits outside the pre-flight gate; see [*Your branch*](./architecture/your-branch.md). |
| `src/text-order.ts` | `byCodeUnit`, the one locale-free text order for a `sort`. |
| `src/record.ts` | `isRec`, the first check on a value read from JSON, a file or another program: an object with named fields, not null and not an array. |
| `src/logging.ts` | Output-channel logger. **Never** `console` in `src/` (Biome's `noConsole`). |
| `src/command-failure.ts` | `reportCommandFailure` — what a throw out of a command handler means, in one place: an `EgressCancelled` from the pre-flight preview is a normal outcome and stays silent; anything else is logged *and* surfaced. Shared by the SCM and diagnostics command families, which each held a byte-identical copy, so the two cannot drift into disagreeing about what a cancellation is. |
| `src/html-escape.ts` | `escapeHtml`, the one HTML escaper behind every webview surface — the chat webview, the context panel and the consent-details page. It imports nothing, so all three bundles can inline it; the two webview renderers re-export it rather than keeping a copy each. |
| `src/webview-document.ts` | `renderWebviewDocument`: the HTML shell, and the Content-Security-Policy, that both bundled webviews are served in — nothing loads by default, and the bundle's one script is admitted by a nonce minted per render. The `real-*` adapters supply only their URIs, title and root markup. |
| `src/settings.ts` | Typed accessors over `nimbus.*` configuration. |
| `src/scm/` | Dev-workflow trio (Generate Commit Message, Review Changes, Generate Tests, Generate Docstrings) and Draft Pull Request Description: pure diff/commit-message/review/generate modules plus `pr-description.ts`, `pr-url.ts`, `base-branch.ts`, `template.ts` and `contain-path.ts`, behind a `GitApiLike` seam, plus `commands.ts`, `pr-commands.ts`, `read-regular-file.ts` and `real-git.ts` (see [*The `src/scm/` seam*](./architecture/source-control.md)). |
| `src/egress/` | The pre-flight gate: every agent-bound call routes through `gated-client.ts` (see below). Pure `leak-check.ts` / `preflight.ts`, the `gate.ts` decision table, and the `skip-store.ts` memento wrapper. |
| `src/diagnostics/` | The lightbulb actions on an error or warning diagnostic. Pure core — `normalize.ts` (diagnostic message → index query: prepend the code, strip paths and positions, apply a per-`source` keep/drop policy to quoted tokens, reject anything too short to search on), `context.ts` (diagnostic + document → the payload, ±20 lines clamped by `clampContext`), `prompts.ts`, `actions.ts` (which actions to offer, and the single diagnostic they are offered for — one per lightbulb, by a total order, so several squiggles on a line cannot multiply the entries) — plus `commands.ts` over injected deps and `real-provider.ts`, the only file here touching `vscode`. Every action carries a `command` and no `edit`, and none sets `isPreferred`: selecting one must show a suggestion, and *Auto Fix* must never fire a model call. Explain and fix route through `gated-client.ts` under the `"diagnostic"` kind; prior-occurrences is a `searchRanked` read that reaches no model and is deliberately ungated. The fix reply is spliced back over **whole lines** — `context.ts` expands the diagnostic's range to line boundaries because `prompts.ts` asks the model for whole lines, and the two granularities must agree or a sub-token range (which is what tsserver and ESLint actually report) leaves the rest of the line behind. |
| `src/briefs/` | The built-in agent briefs (the rows of `BRIEF_CATALOG`). Pure core — `catalog.ts` (the briefs as data), `render.ts` (brief → markdown, with text from other services escaped; the chat participant takes only `gapsFooter` from it), `params.ts` (editor context → params, and the one place guaranteeing no **editor-derived** absolute path becomes a parameter — the prompted briefs pass user-typed refs verbatim and rely on the gate's leak warning), `namespace-store.ts` (per-workspace-folder memory of the last preflight namespace), `render-premortem.ts` and `premortem-command.ts` (the pre-mortem, under its own always-prompt kind), `render-oncall.ts` / `oncall-input.ts` / `oncall-command.ts` (the On-call brief: rendered from structure, the pick and the preview's meta, and the gated send with its refusals; it routes through `gateOncallBrief` under the `"brief"` kind), `self-window.ts` / `excellence-input.ts` (the window and scope picks and the preview's meta for the three team-day briefs), `render-standup.ts` / `render-negotiate.ts` / `render-excellence.ts` / `render-self.ts` (their tabs, from structure) and `team-day-commands.ts` (*My standup*, *My contribution record* and *How are our services doing?* over injected deps, through `gateTeamDayBriefs` under the `"brief"` kind) — plus `commands.ts`. The built-in brief commands route through `gated-client.ts` under the `"brief"` egress kind, which prompts and is skippable per workspace; the pre-mortem routes through it under its own `"premortem"` kind, which always prompts. The chat participant's three ops briefs (`agentsCatchup` / `agentsExpert` / `agentsImpact`) route through the same seam but under the `"participant"` kind, which records rather than prompts — a modal must not interrupt a chat turn. Also `peek.ts` / `peek-hover.ts` — the `whyPeek` hover: a pure renderer plus the settle/supersede controller — behind `real-hover.ts`, which alongside `commands.ts` is the only `vscode`-touching code here. `agentsWhyPeek` is deliberately **not** gated: it takes no `timeoutMs`, returns synchronously, and carries no `brief` string or `AgentBriefBase`, so it never reaches a model. `test/unit/egress-choke-point.test.ts` discovers every `agents*` call shape in `src/` and asserts this is the only such exemption. |

## The `src/egress/` choke point

Before anything reaches the agent, it passes through one seam that can render
what would leave — paths already redacted — and refuse to send it. That rendering
is the exact outbound text for every kind but `workflow`, whose preview is a
manifest (see the table). The gate is the point; the transparency is the payoff.

**Twelve** outbound paths route through it — one per `EgressKind` in
`src/egress/preflight.ts`. The **eight where the extension assembles the context**
prompt (seven by default, plus the always-prompt `premortem`), and so does
`compare`, always; the three where the payload is text the user just typed, or is
confirmed by someone else's UI, route and record without a modal. The skippable
prompting kinds are exactly `skippableKind()` in `src/egress/gate.ts`, which is
the authoritative list — this table is a description of it, not a second source
of truth — and `premortem` and `compare` are the only prompting kinds outside it:

| Surface | Kind | Call | Gate behaviour |
| --- | --- | --- | --- |
| Quick Ask | `quickAsk` | `askStream` | **prompts** — extension picks the context (a whole file, when there is no selection). Through `gateCheckedAskStream`, which awaits the check before it starts the stream; see [*Streaming Quick Ask*](./architecture/asking.md#streaming-quick-ask) |
| SCM trio (4 commands) | `scm` | `agentInvoke` | **prompts** — extension picks the context (diffs of up to 100 files) |
| Draft Pull Request Description | `prDescription` | `agentInvoke` | **prompts** — extension picks the context (the branch's diff against a base, its commit messages, the repository's pull-request template). A kind of its own, not `scm`: it sends more than the trio does, so an *Always send here* granted to the trio must not silently cover it. Its commit messages and template are listed in the preview as **inputs** (`EgressMeta.inputs`) — non-file lines after the headline, never elided or counted as files |
| Built-in briefs | `brief` | `agents*` | **prompts** — extension derives the parameters from the editor |
| Workflow run / dry run | `workflow` | `workflowRunStream` | **prompts** — and its preview is a **manifest**, not the literal bytes: the extension sends a workflow name and the Gateway expands the saved steps, so `buildRunManifest` states that in its omissions rather than implying byte-exactness |
| Diagnostic actions (explain, fix) | `diagnostic` | `agentInvoke` | **prompts** — extension assembles the snippet around the squiggle |
| *Your branch* review actions (Suggest a fix, Draft reply) | `review` | `agentInvoke` | **prompts** — extension assembles the thread (third-party text) and the code around it |
| Pre-mortem an Epic | `premortem` | `agentsPremortem` | **always prompts** — see [*Before you merge (PR 2)*](./architecture/before-you-merge.md#before-you-merge-pr-2). Outside `skippableKind()`: no *Always send here*, stored skips ignored |
| Compare Agents… | `compare` | `agentInvoke` | **always prompts** — one preview for the one text every chosen agent receives; see [*Compare agents*](./architecture/agents-and-workflows.md#compare-agents) |
| Ask panel | `ask` | `askStream` | routes and records; no prompt — the user typed it. Attachments (`src/chat/attachments.ts`) widen what actually goes out, but not the exemption's premise: the composer's chips are themselves a standing preview, accurate because `buildAttachedContext` is the one traversal that produces both the sent blocks and the chips, guarded by a test that fails if they could ever diverge. Ask adds no `EgressKind` of its own — and if that property ever fails, Ask must start prompting under a kind of its own rather than keep the exemption |
| `@nimbus` participant (incl. its ops and day briefs) | `participant` | `askStream`, `agents*` | routes and records; no prompt — a modal must not interrupt a chat turn, and a slash-command argument is text the user just typed |
| LM tools (`nimbus_ask`) | `lmTool` | `agentInvoke` | native `prepareInvocation` card, rendered inline by the *calling* chat |

Each prompting kind but two carries its own per-workspace *Always send here* skip
(`SKIP_LABEL` in `gate.ts`); the recording kinds have none, because they never
show a modal to skip. One agent-bound call is deliberately **outside** this
table: `agentsWhyPeek`, the blame hover, which reaches no model —
`test/unit/egress-choke-point.test.ts` asserts it is the only such exemption.

Two mechanisms keep it a guardrail rather than a convention:

1. **By construction.** Each surface gets a wrapper with its `EgressKind` fixed
   at wiring time, so a fifth SCM command inherits the gate rather than
   re-deriving it. The consumer shapes (`ScmClientLike.agentInvoke`,
   `LmToolsClientLike.agentInvoke`, `DiagnosticClientLike.agentInvoke`) take a
   third required `EgressMeta` argument, which documents that intent and makes
   an ungated wiring visible on sight in review. It is not, however, a
   *type-level* guarantee, and was once commented here as if it were: TypeScript
   assigns a function with fewer parameters to one with more, so a raw
   `NimbusClient` satisfies those shapes unchanged. The enforcement is (2).
2. **CI-level.** `test/unit/egress-choke-point.test.ts` asserts that
   `extension.ts` and `src/activation/` never touch
   `.agentInvoke` / `.askStream`, and that those call shapes appear only in
   `gated-client.ts` plus five allowlisted consumer modules, each of which holds
   an injected seam rather than a real client.

Cancelling throws `EgressCancelled`; every catch treats it as a normal outcome
and stays silent, exactly as dismissing a Quick Pick does.

The gate makes **no RPCs**. A pre-flight view describes a payload the extension
already holds, so like the troubleshooter and walkthrough it works while
disconnected. It is the before-the-fact counterpart to the egress ledger.

## The pages

This page has what every surface shares. The design decisions of each surface have pages of their own:

| Page | What it explains |
| --- | --- |
| [Asking](./architecture/asking.md) | Quick Ask as a diff and as a stream, the Ask Nimbus lens, faster attaching, sessions |
| [Search, references and the Index view](./architecture/search-and-index.md) | *Open Referenced Item*, Search's preview, filters and history, the Index view's filters and paging |
| [Outside agents](./architecture/outside-agents.md) | The agent-kit hint and the read-only approvals queue |
| [The `src/scm/` seam](./architecture/source-control.md) | The dev-workflow trio and *Draft Pull Request Description* |
| [The `src/context/` cadence](./architecture/context-panel.md) | What the ambient context panel collects, and when |
| [Your branch](./architecture/your-branch.md) | The branch watcher, the review walkthrough and the review actions |
| [Before you merge](./architecture/before-you-merge.md) | Services and the deploy check, pre-review, IaC drift, the pre-mortem, the secret scan |
| [Know the code, package history and cost](./architecture/code-and-cost.md) | Feature flags and the code briefs, package history, the cost of a service |
| [Trust you can see](./architecture/trust.md) | The live egress ledger, approval history, tool calls, the audit chain, index health |
| [On call and incidents](./architecture/on-call.md) | The on-call chip and handoff, the Incidents view and its tabs, debt, remediation proposals |
| [Shares, extensions, memory and SQL](./architecture/shares-and-lookups.md) | Signed shares, extension registries, memory and tribal knowledge, the Raw SQL panel |
| [Compare agents and workflows](./architecture/agents-and-workflows.md) | Compare agents, workflow authoring, standing approvals, schedules |
| [Your team and your day](./architecture/team-and-day.md) | The team-day briefs, the morning briefing, the tour, the people card, the day briefs in chat |

## Conventions

TypeScript **strict**, **no `any`** (use `unknown` for external data). Biome
([`biome.json`](../biome.json)) enforces `noExplicitAny`, `noConsole` (in `src/`),
`noNonNullAssertion`, and more. Log via the output channel, never `console`.

## Current surface

Each surface is described in full in [surfaces.md](./surfaces.md).

Implemented: **Ask** (streaming chat panel, with a Stop affordance that cancels
an in-flight generation, and file / selection / index-item attachments shown as
sized chips before they are sent), **Search** (Quick Pick over the local index),
**Ask/Search Selection**, **Find related** (pivot from a selection or Index item
to ranked neighbors), **Open Referenced Item** (a link or pull-request reference
at the cursor, opened from the local index), **Quick Ask** (editor quick-ask
streaming over `askStream` into a read-only tab, cancellable); a native `@nimbus` **Chat participant**
in VS Code's built-in Chat view (the ops slash commands `/incident`, `/deploys`,
`/owns`, `/blast`, `#file`/selection context, streaming answers, local-index
citations with the Gateway's own notes when that search was incomplete — the
Copilot three, explain/fix/test, were retired to Quick Ask presets); the
**Language Model tools** `nimbus_search` and `nimbus_ask`, which
let other chat extensions and agents call Nimbus as a tool; a
**dev-workflow trio** over VS Code's built-in git extension — `Generate Commit
Message` (staged diff → SCM input box), `Review Changes` (all local changes →
findings tab), and `Generate Tests` / `Generate Docstrings` (selection → test
buffer / docstring diff), output always a suggestion; a Nimbus sidebar with
Audit (a summary row, approval history, tool calls by session, file or recency,
and a whole-chain verify), Sessions (resume, rename, pin, search, export, clear), Index, Agents, Connectors, a **Workflows** view (saved workflows, each
one's recent runs loaded on expand) with **Run** / **Dry-Run** commands that
stream per-step output and can be cancelled — at the next step boundary, so the
in-flight step always finishes — and an **Egress** ledger viewer (with
Verify-ledger and Prove-window commands) plus an **egress status-bar badge**,
both following the ledger live; a **connection troubleshooter** (state-aware
modal, every read bounded, with the index's health when connected); a **Get Started
walkthrough** (first-run onboarding via the VS Code Walkthroughs API, no RPC);
the **agent-kit hint** and *Check Agent Kit*;
a **Connectors** view (`nimbus.connectorsView`, `src/connectors/`, see
*Module map* above and [connectors.md](./connectors.md)) — one row per
registered connector sorted unhealthy-first, sync telemetry and health-state
history loaded on expand, and nine commands (sync, full re-sync, pause,
resume, configure, re-index, authenticate, add MCP connector, remove)
normalised through one adapter into `applied` / `denied` / `failed` (plus
`unreachable` / `abandoned` for the three consent-gated calls, and `signing-in`
for a browser sign-in that outlasts the request), so a consent
denial is never reported as a failure; the **ambient context panel**
(`nimbus.contextView`, see [*The `src/context/` cadence*](./architecture/context-panel.md)); an **Incidents** view
(`nimbus.incidentsView`, the tenth, after *Your branch*) with record, timeline
and findings tabs and the gated **On-call brief** (see [*On call from the editor
(PR 2)*](./architecture/on-call.md#on-call-from-the-editor-pr-2)); the **morning briefing**, **a tour of the index** and the
**people card**, three ungated local reads (see [*Your team and your day (PR 2)*](./architecture/team-and-day.md#your-team-and-your-day-pr-2)); the
**built-in briefs** and **blame on hover**; the **diagnostic actions** on the
lightbulb; the **"Preview what leaves" pre-flight gate** in front of every
agent-bound call among them (see *The `src/egress/` choke point* above); plus
connection + HITL plumbing and **Restricted Mode** support
(`capabilities.untrustedWorkspaces` = `limited` with `extensionKind: ["ui"]` — in
an untrusted workspace the workspace-level `nimbus.socketPath`,
`nimbus.autoStartGateway` and `nimbus.branch.forgeHosts` settings are ignored, so
a workspace cannot redirect the IPC socket, spawn a process, or remap which
forge a remote's host is read as, and the agent-kit hint and its *Open in
Terminal* are off, since the install writes into the repository).

The **share** surface is built: reading and verifying shares, and creating one on
Gateway 12.13.0 or later (see [*Signed shares*](./architecture/shares-and-lookups.md#signed-shares)).

The **connector** surface is no longer blocked, and is now built — see
**Connectors** above and [connectors.md](./connectors.md). What it still
cannot do is show a registered MCP connector's command line (`commandLine` is
only an input; returning it is a Gateway ask in the roadmap, under *An ask of
the gateway*). The **workflow** family, by contrast, is built for
monitor + run + cancel (`src/workflows/`, above), and authoring
(`workflowSave` / `workflowDelete`) is built too (see [*Workflow authoring*](./architecture/agents-and-workflows.md#workflow-authoring)). See [ROADMAP.md](./ROADMAP.md).
