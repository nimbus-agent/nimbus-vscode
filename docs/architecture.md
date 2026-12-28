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
| `src/search-query.ts`, `src/search-history.ts`, `src/search-preview.ts` | The Search picker's pure parts — filter-token parsing, recent/saved queries over a memento, plain-text preview rendering. The preview tab opener is in `src/extension.ts` (`createSearchPreview`). See *Search: preview, filters and history*. |
| `src/quick-ask.ts` | Pure quick-ask helpers: context clamping, path redaction, prompt building, reply extraction, plus the one-shot `agentInvoke` options and the empty-reply notice (`oneShotInvokeOptions`, `replyOrNotify`). Shared by quick-ask, ask-about-selection and the chat participant — and, for the one-shot pieces, by the SCM trio, the diagnostic actions and the `nimbus_ask` LM tool, so every one-shot surface sends the same options and reports an empty answer the same way. |
| `src/quick-ask-stream.ts`, `src/real-stream-doc.ts` | Quick Ask's stream: the pure consumer that reads an `askStream` handle into a `StreamWriter`, and the updatable read-only tab behind it, the one top-level `real-*.ts` adapter. See *Streaming Quick Ask*. |
| `src/references.ts`, `src/reference-commands.ts` | *Open Referenced Item*: pure detection of a link or pull-request reference at the cursor, and the resolve / fetch / open flow over injected deps. See *Open Referenced Item*. |
| `src/agent-kit.ts`, `src/agent-kit-commands.ts` | The agent-kit hint: the pure `.vscode/mcp.json` check and its copy, and the hint and *Check Agent Kit* over injected deps. See *The agent-kit hint*. |
| `src/quick-ask-edit.ts` | Quick Ask replies as a diff: `captureQuickAsk` (the context sent and the whole-line target a diff replaces, from one snapshot), `splitFirstFence` (a reply's first code block and its prose), `editInstruction` / `editOmission`, and `planEditReply` (diff, or text with a note saying why not). Pure; `src/activation/quick-ask/` executes the plan. |
| `src/quick-ask-presets.ts` | Resolves the configurable quick-ask preset actions (Explain / Fix / Review / Docstring / Write tests), plus the infra-file ops presets (Blast radius / Ownership / Recent changes) prepended to them. |
| `src/connection/` | Connection manager, the troubleshooter, and optional `nimbus start` auto-start. |
| `src/hitl/` | Human-in-the-loop consent: router + modal / toast / details surfaces, and `hitl-typed.ts`, the input box for a type-to-confirm request (the only surface that can answer one). **One surface asks.** A request from a streamed answer can arrive twice: on `subscribeHitl` and as the stream's `hitlBatch` event. Only the router asks; `hitlBatch` just says *Waiting for your approval…*. The router draws the card in the Ask panel only for that panel's own stream (never an `@nimbus` turn's), and waits one turn of the event loop first, because the panel registers its stream only as it reads the stream's first event. When a stream ends or is stopped its open cards settle with no decision, which the Gateway treats as a refusal once its prompt times out. **A question stays until it is answered.** The notification is error-level, the only kind with buttons VS Code does not hide by itself. Closing it answers nothing: the request stays in the *pending* count, and clicking that asks again as a dialog (`askPending`). *View Details* opens the request as a read-only text page and asks again. The first answer counts. The Gateway does not announce that it stopped waiting, so the count drops after its 2 minutes, and a later answer is sent anyway and reported as too late when refused. |
| `src/status-bar/` | The egress badge, plus the status-bar item that renders `summarizeConnectorHealth` (now in `src/connectors/health.ts`, below). |
| `src/connectors/` | The Connectors view (`nimbus.connectorsView`): pure `health.ts` (`summarizeConnectorHealth`, moved here from `src/status-bar/` once it gained a third consumer — the status bar, this view, and the context panel's Sources row all read it), `catalog.ts` (the credential-field catalog, sourced from the pinned client's JSDoc and documented as apt to drift in `docs/connectors.md`), `rows.ts` (status → icon/description/tooltip/`contextValue`, severity-then-id sort), `outcome.ts` (the `ConnectorOutcome` union — the adapter normalising four different RPC failure shapes, two of which mean *denied* rather than *broken*), `interval.ts` (human interval strings ↔ milliseconds) — plus `connector-client.ts` (the `ConnectorClientLike` seam and the outcome adapter) and `connectors-view.ts` (the `createDataView` wrapper with on-expand `loadChildren` for telemetry and health history, the same pattern `src/sidebar/`'s Workflows view established). `commands.ts` is the one file here holding injected `vscode`-shaped deps (`window`, the ops seam), mirroring `src/scm/commands.ts`. None of the twelve `connector*` RPCs takes a prompt or returns a completion, so this surface reaches no model and sits outside the pre-flight gate exactly as `searchRanked` does — see `docs/connectors.md`. |
| `src/audit/` | The audit commands — *Show Approval History…*, *Show Tool Calls…*, *Verify Audit Chain*: pure `approvals.ts`, `tool-calls.ts`, `errors.ts` and `active-file.ts`, plus `commands.ts` over injected deps. Reaches no model, so it sits outside the pre-flight gate; see *Trust you can see* below. |
| `src/markdown-text.ts` | Third-party text made safe to show: `stripControls`, `jsonText`, the fence rule (`fenceFor`, `fenced`), inline code spans and the one inline Markdown escaper. |
| `src/sessions/` | The Sessions view's commands (rename, pin/unpin, search, export, clear, clear all): pure `text.ts` and `commands.ts` over injected deps, wired in `src/activation/store-commands.ts` with the reset *New Conversation* uses. Reaches no model, so it sits outside the pre-flight gate; see *Sessions* below. |
| `src/context/` | The ambient context panel (`nimbus.contextView`), the container's one `WebviewView`. Pure core — `snapshot.ts` (what is on screen, as plain data), `signals.ts` (the sections: problems, git, service, IaC drift, blame, related, connector *Sources*), `offers.ts` (which briefs are satisfiable right now, derived from `BRIEF_CATALOG` so a new brief is offered for free), `debounce.ts` (selection 300 ms / editor 150 ms / diagnostics 500 ms), `controller.ts` (per-signal LRU caching, coalescing and invalidation epochs) and `protocol.ts` (the host↔webview contract **plus** its validation: a webview is untrusted input, so a posted command must pass both a catalog-derived id allowlist and a per-command argument check before any `executeCommand`) — plus `webview/` (the `media/context.js` browser bundle) and `real-context-view.ts`, the only file here touching `vscode`. Its Gateway-backed signals reach no model, so the panel sits outside the pre-flight gate; `test/unit/egress-choke-point.test.ts` fails if that ever changes. |
| `src/approvals/` | The read-only approvals queue. Pure `client.ts` (the `ApprovalsClientLike` seam: `approvalsList` and `approvalsGet` only, and the error classifier that reads the `ERR_*` token from the error's data), `queue-cache.ts` (one list read at a time, as the on-call cache), `item.ts` (the status-bar item), `notify.ts` (which proposals notify), `render.ts` (the pick rows, the detail tab and the command text), `controller.ts` (the reads: the poll, the event, the lapse) and `commands.ts` over injected deps. No `vscode` import, no model: outside the pre-flight gate. See *The approvals queue, read-only*. |
| `src/oncall/` | Who is on call and the shift handoff (Phase 7, PR 1). Pure `now-cache.ts` (`oncall.now` read with a caller-chosen `maxAgeMs`, coalescing, epoch fence, 30 s failure backoff, an unsupported latch, the last good read), `chip.ts` (the chip's text, tooltip and colour, and its controller over `StatusBarItemHandle`), `text.ts` (shared wording), `render-now.ts` (*On call now.md*, and *On call — <service>.md*), `service-cache.ts` (`oncall.now({ service })` per service, sharing `now-cache.ts`'s latch), `service-line.ts` (exact vs loose, and the context panel's line), `handoff-window.ts` (the window picks and input checks) and `render-handoff.ts` (*On-call handoff.md*), plus `commands.ts` over injected deps. No `vscode` import, no model: outside the pre-flight gate. See *On call from the editor (PR 1)*. |
| `src/incidents/` | The Incidents view (`nimbus.incidentsView`, Phase 7, PR 2). Pure `client.ts` (the `IncidentsClientLike` seam: `incidentList` / `incidentGet` / `incidentTimeline` / `incidentFindings` / `incidentAdvisory` and nothing else), `list.ts` (the two reads merged, one status, rows), `incidents-view.ts` (`createDataView`, the host-held row map, the visible-only refresh), `render-record.ts` / `render-timeline.ts` / `render-findings.ts`, `remediate.ts` (command text, never run) and `errors.ts`, plus `commands.ts` over injected deps. No `vscode`, reaches no model, so outside the pre-flight gate. See *On call from the editor (PR 2)*. |
| `src/briefing/` | The morning briefing (Phase 8, PR 2). `client.ts` (the `BriefingClientLike` seam: `briefingLatest` / `briefingList` / `briefingGet` / `briefingStatus` and nothing else, the error classifier, and the one latch the four methods share), pure `render.ts` (the extension's header, the freshness lines, the Gateway's Markdown fenced, the no-run messages) and `pick.ts` (the earlier-briefings items), plus `commands.ts` over injected deps. No `vscode`, reaches no model, writes nothing, so outside the pre-flight gate. See *Your team and your day (PR 2)*. |
| `src/tour/` | *Show a Tour…* (Phase 8, PR 2). `client.ts` (`TourClientLike`: `tourPlan` only, and the two refusal sentences), pure `render.ts` (the tab, and `commandBlock`, the allowlist a step's command must pass to be shown), plus `commands.ts` over injected deps. No `vscode`, reaches no model, so outside the pre-flight gate. |
| `src/people/` | The people card (Phase 8, PR 2). `client.ts` (`PeopleClientLike`: `peopleGet` and `peopleSearch`), pure `search.ts` (the query check and the matches), pure `person-id.ts` (`isSendablePersonId`), `known-people.ts` (the registry of people met in this window, and `ownershipPeople`), `person-cache.ts` (the cache, misses included) and `render.ts` (the card and its title), plus `commands.ts` over injected deps. No `vscode`, reaches no model, so outside the pre-flight gate. |
| `src/email-shaped.ts` | `isEmailShaped` and `nameOr`: the one e-mail-shape test behind every name, owner and person id the Phase 8 surfaces render or register. See *Your team and your day (PR 2)*. |
| `src/security/` | The index secret scan (Phase 6, PR 2). Pure `scope.ts` (the scope pick, and `dropSnippets`, where `context_snippet` is dropped), `findings.ts` (sorting and the findings tab), `locate.ts` (a code finding → its file, via `queryItems`) and `open-finding.ts` (`safeRepoPath` + `realpath` containment); `commands.ts` holds the injected seams. No `vscode` import, no model: outside the pre-flight gate. See *Before you merge (PR 2)*. |
| `src/services/` | The service catalog and deploy checks (Phase 5). Pure `repo-urn.ts` (forge repo → catalog URN, `servicesForRepo`), `owners.ts` (one service's ownership line), `client.ts` (the `ServicesClientLike` seam), `catalog-cache.ts` (one `servicesList({ limit: 1000 })`, 5-minute TTL, a `truncated` note) and `deploy-check.ts` (`DeployCheckCache`, 2-minute TTL, keyed service + branch). No `vscode` import and no model: outside the pre-flight gate. See *Services and the deploy check*. |
| `src/flags/` | Feature flags from the local index. Pure `flags-cache.ts` (`flagsList({ service, limit: 500 })` per declared service, 5-minute TTL), `flag-hover.ts` (the hover's word and segment matching and its text), `render-list.ts` and `commands.ts` (*Show Feature Flags…*); `real-flags-hover.ts` is the only file here touching `vscode`. No model, so outside the pre-flight gate. See *Know the code you're reading*. |
| `src/branch/` | *Your branch* (`nimbus.branchView`, the build status-bar item and its notification). Pure throughout — `remote.ts` (git remote → forge service and repo, plus `nimbus.branch.forgeHosts`), `ci.ts` (a run's conclusion, read from the index), `threads.ts` (review comments → ordered threads), `watcher.ts` (one immutable `BranchState`, coalesced and fenced), `rows.ts` / `branch-view.ts` (with the reviewer rows' host-held person map, see *Your team and your day (PR 2)*), `status-bar.ts`, `notify.ts` (when a finished build is news), `sync-now.ts` and `safety.ts` (only http(s) links, only paths inside the repository); and the review walkthrough — `handled.ts` (local *handled* marks), `walkthrough.ts` (order and stepping), `card.ts` (the hover card's text and links) and `walk-controller.ts` (the active step). `binary-file.ts` reads a file's first 8,000 bytes for a NUL, over node's `fs`, to tell a binary file from a missing one when VS Code refuses to open it. `real-branch.ts` is the only file here touching `vscode`: the step's line decoration, the two-part hover and the read-only thread documents. Every read is a local-index read that reaches no model, so the surface sits outside the pre-flight gate; see *Your branch* below. |
| `src/text-order.ts` | `byCodeUnit`, the one locale-free text order for a `sort`. |
| `src/record.ts` | `isRec`, the first check on a value read from JSON, a file or another program: an object with named fields, not null and not an array. |
| `src/logging.ts` | Output-channel logger. **Never** `console` in `src/` (Biome's `noConsole`). |
| `src/command-failure.ts` | `reportCommandFailure` — what a throw out of a command handler means, in one place: an `EgressCancelled` from the pre-flight preview is a normal outcome and stays silent; anything else is logged *and* surfaced. Shared by the SCM and diagnostics command families, which each held a byte-identical copy, so the two cannot drift into disagreeing about what a cancellation is. |
| `src/html-escape.ts` | `escapeHtml`, the one HTML escaper behind every webview surface — the chat webview, the context panel and the consent-details page. It imports nothing, so all three bundles can inline it; the two webview renderers re-export it rather than keeping a copy each. |
| `src/webview-document.ts` | `renderWebviewDocument`: the HTML shell, and the Content-Security-Policy, that both bundled webviews are served in — nothing loads by default, and the bundle's one script is admitted by a nonce minted per render. The `real-*` adapters supply only their URIs, title and root markup. |
| `src/settings.ts` | Typed accessors over `nimbus.*` configuration. |
| `src/scm/` | Dev-workflow trio (Generate Commit Message, Review Changes, Generate Tests, Generate Docstrings) and Draft Pull Request Description: pure diff/commit-message/review/generate modules plus `pr-description.ts`, `pr-url.ts`, `base-branch.ts`, `template.ts` and `contain-path.ts`, behind a `GitApiLike` seam, plus `commands.ts`, `pr-commands.ts`, `read-regular-file.ts` and `real-git.ts` (see below). |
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
| Quick Ask | `quickAsk` | `askStream` | **prompts** — extension picks the context (a whole file, when there is no selection). Through `gateCheckedAskStream`, which awaits the check before it starts the stream; see *Streaming Quick Ask* |
| SCM trio (4 commands) | `scm` | `agentInvoke` | **prompts** — extension picks the context (diffs of up to 100 files) |
| Draft Pull Request Description | `prDescription` | `agentInvoke` | **prompts** — extension picks the context (the branch's diff against a base, its commit messages, the repository's pull-request template). A kind of its own, not `scm`: it sends more than the trio does, so an *Always send here* granted to the trio must not silently cover it. Its commit messages and template are listed in the preview as **inputs** (`EgressMeta.inputs`) — non-file lines after the headline, never elided or counted as files |
| Built-in briefs | `brief` | `agents*` | **prompts** — extension derives the parameters from the editor |
| Workflow run / dry run | `workflow` | `workflowRunStream` | **prompts** — and its preview is a **manifest**, not the literal bytes: the extension sends a workflow name and the Gateway expands the saved steps, so `buildRunManifest` states that in its omissions rather than implying byte-exactness |
| Diagnostic actions (explain, fix) | `diagnostic` | `agentInvoke` | **prompts** — extension assembles the snippet around the squiggle |
| *Your branch* review actions (Suggest a fix, Draft reply) | `review` | `agentInvoke` | **prompts** — extension assembles the thread (third-party text) and the code around it |
| Pre-mortem an Epic | `premortem` | `agentsPremortem` | **always prompts** — see *Before you merge (PR 2)*. Outside `skippableKind()`: no *Always send here*, stored skips ignored |
| Compare Agents… | `compare` | `agentInvoke` | **always prompts** — one preview for the one text every chosen agent receives; see *Compare agents* |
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

## Quick Ask as a diff

An edit preset — *Fix*, *Docstring*, or a preset with `"edit": true` — opens
its reply as a diff against the real file; any other reply that carries a code
block offers *Show as diff*. Both were asked for: edit presets alone would leave
a free-form question without a diff, and the offer alone would turn every
example snippet into a misleading one. The decisions:

- **Captured once, after the input box.** The command keeps the document when
  it starts but reads its text and selection only when the question is final,
  so an edit made while the picker or input box was open is what is sent — and
  what the diff is checked against.
- **Whole lines.** A selection is widened to whole lines — terminator excluded,
  a selection ending at column 0 not counting that line — and those lines are
  what is sent for every preset, so the prompt and the splice cover the same
  text. The egress preview names the range (`line 2`, `lines 3–7`) rather than
  "selected code", since the widening can send text the user did not select. A
  whole-file target excludes one trailing terminator, so a splice keeps the
  final newline.
- **No target, no diff.** A document that is not a file on disk, blank code, or
  context clamped at 50,000 characters has no target: a clamped selection's
  reply would be spliced over an un-sent tail. An edit preset then sends no
  edit instruction and says why; *Show as diff* is simply not offered.
- **Re-read by path, at the moment it matters.** The open document is found by
  path (`workspace.textDocuments`, `sameFile`), never through the focused
  editor: after the reply, again after the prose tab opens (an awaited open the
  user can edit through), before *Show as diff* is offered, and again at its
  click. Any change since the capture refuses the diff with a note; a diff that
  fails to open leaves the whole reply as text.
- **Shared lines.** `isWholeFileRewrite` — also behind *Suggest a fix* and
  *Generate Docstrings* — treats a long outside line as an echo of the file
  only when the reply holds it more often than the selection does, so two
  functions sharing `const result = compute();` no longer turn a fix to one of
  them into a whole-file diff. What slips past: a whole-file reply that also
  edits the selection's own copy of that line, when no other outside line is
  repeated.
- **A line-anchored fence.** `splitFirstFence` takes the first line opening
  three or more backticks and closes it only on a line of at least as many, the
  rule `fencedBlock` uses; `extractCode` is not used, because with no fence it
  returns the whole reply — exactly the case that must not become a diff.
  Trailing *empty* lines are dropped from the code, since the target excludes
  the terminator, and a target likewise ends on its last line that is not
  empty. A whitespace-only line is content to both — it is kept, and diffs as
  any other line would.
- **CRLF.** The code's line endings are converted to the file's before the
  splice, so a CRLF file does not diff as every line changed.
- **Prose has a home.** Unlike *Suggest a fix*, the edit instruction does not
  say "no prose": what the reply says outside its code block opens in the
  usual tab, before the diff so the diff keeps focus.
- **Docstring keeps the code.** Its prompt asks for the code back with the
  docstring added; a reply holding only the comment would otherwise be spliced
  over the function and delete it.
- **The offer never blocks.** *Show as diff* is a non-modal notification the
  command does not await, and its assumption — that the first code block
  replaces the whole selection or file — is in the message itself, since a
  non-modal message renders no `detail`.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4, an Extension
  Development Host): *Fix* on a selection opened a diff against the real file
  and wrote nothing to it. Not driven: *Show as diff* on a non-edit preset, a
  CRLF file, an untitled buffer (`docs/development.md`).

## Streaming Quick Ask

Quick Ask's reply streams into its read-only tab and can be cancelled. The
decisions:

- **`askStream`, not `agentInvoke({ stream: true })`.** The latter streams over
  `agent.chunk` notifications, but the pinned client exposes no typed way to
  read them — the call still resolves only with the whole reply — and the
  non-negotiable forbids reaching past the typed client. `askStream` is typed,
  takes `agent`, yields `token` events and can be cancelled, so Quick Ask moved
  to it.
- **Still a modal preview.** The extension chooses Quick Ask's content, so it
  keeps prompting under the unchanged `quickAsk` kind and its *Always send
  here*. `gateCheckedAskStream` in `src/egress/gated-client.ts` awaits
  `gate.check` first and only then resolves the **live** client, so a reconnect
  while the modal is open sends through the new connection, a cancel at the
  preview starts nothing, and no client left at all throws
  `GatewayNotConnected`. The consumer receives that function, never a client,
  so `.askStream(` stays inside `gated-client.ts` and the choke-point allowlist
  did not widen.
- **Progress after the gate.** *Nimbus is answering…* starts only once the
  preview has cleared, so it never sits over a modal still asking whether to
  send. A `hitlBatch` event sets it to *Waiting for your approval…* (the
  request itself still reaches the HITL router); `subTaskProgress` is ignored.
- **Cancel.** An `AbortController` passed as the stream's `signal`, plus the
  handle's `cancel()`, because the client honours the signal only once the
  Gateway has named the stream. A synchronous flag, read before every event and
  again after the stream ends, makes any later `token` or `done` a no-op — no
  diff and no *Show as diff*, even for a Cancel that lands while the tab is
  opening. *— stopped —* is appended only to a tab that had opened; a cancel
  before the first token opens nothing.
- **One tab.** The tab opens once, on the first token (or at `done` for a reply
  that arrives whole, and not at all for an empty one, which gets the usual
  no-reply notice), beside the editor and without taking focus, behind a single
  `opening` promise every later write awaits. `src/real-stream-doc.ts` — a
  content provider on its own scheme, keyed by a sequence number rather than
  the title, its URI built with `Uri.from` (never `Uri.parse`, which cuts a
  title at `?` or `#` and drops the tab's `.md`; the brief and audit tabs
  follow the same rule) — fires `onDidChange` at most every 100 ms, and the
  throttle is flushed on `done`, cancel and error. For an edit preset the
  streaming tab *is* the reply tab: at `done` its content is replaced by the
  prose (or the whole reply, when the plan refuses or the diff fails) instead
  of a second `Nimbus reply.md`.
- **The diff waits for `done`.** It is built from the whole reply with the rules
  of *Quick Ask as a diff* above, re-read by path included; a cancelled or
  failed reply opens none.
- **Errors arrive as events.** An `error` event carries a `code`, not a
  `JsonRpcError`: `transport_closed` is reported to the connection manager, a
  `stream_start_failed` naming method-not-found or `-32601` gets the
  update-Nimbus copy, anything else reads *couldn't answer*. *— error: … —* is
  appended only to an open tab.
- **Sessions.** `askStream` takes no `sessionId` here, so each Quick Ask is its
  own Gateway session, as it was with `agentInvoke`. The real-editor pass of
  2026-12-14 found that it adds no row to the Sessions view (see
  `docs/development.md`).
- **The real-editor pass** (2026-12-14, Gateway 12.7.4): the reply streamed
  into its tab, and *Cancel* stopped it both before the first token and
  mid-stream. *Waiting for your approval…* could not be reached: this
  Gateway's consent requests do not reach the editor, an upstream fault.

## Open Referenced Item

`nimbus.openReference` turns a link or pull-request reference in a comment, a
commit message or a TODO into the item the local index already holds, instead
of a trip to the browser. `src/references.ts` detects; `src/reference-commands.ts`
resolves and opens. The decisions:

- **An explicit command, not a link provider or hover.** A
  `DocumentLinkProvider` or hover is always on and would decorate every `#1` in
  every file; a command is predictable. A lens or hover can follow if the
  command gets used.
- **What counts as a reference.** An http(s) URL first, so a `#12` inside a URL
  belongs to the URL (trailing `.,;:` trimmed, and a `)` only when unbalanced).
  Then, by forge: `#n`, `GH-n` and `owner/repo#n` on GitHub; `!n` and
  `group/sub/repo!n` on GitLab, where `#n` is an issue this lookup cannot
  resolve. `#`, `!` and `GH-` need a non-word character or the line start before
  them, `#` must not follow `/` or `.`, the number is positive, below 10⁹ and
  has no leading zero (ruling out `#000000`), and a hex-colour-shaped number is
  refused in CSS, SCSS, Less, HTML and SVG. `!n` counts only on a comment line or
  in a commit message, Markdown or plain text, since in code it is negation. A
  single-line selection is parsed whole; a multi-line one is no reference.
- **The forge is the file's remote.** `service` and `repo` come from the active
  file's repository remote, parsed as *Your branch* parses it
  (`src/branch/remote.ts`, `nimbus.branch.forgeHosts` included), through the git
  API awaited at the call rather than *Your branch*'s cached handle. A numeric
  reference with no GitHub or GitLab remote says so. Right after startup that
  can read as *no remote* until the git extension finishes scanning.
- **Opening is `safeExternalUrl` + `openExternal`, never `openSource`.** An
  indexed item's URL is third-party data, and `openSource` accepts any scheme
  and opens local files. Anything not http(s) is refused with a warning.
- **Ambiguous** results are a Quick Pick; a truncated one says *more matches than
  shown*, and a truncated one with no candidates at all says *too many matches*.
- **Fetch It Now.** An unindexed URL the Gateway reports as fetchable offers
  `itemsFetch` under a *Fetching…* progress notification; the message says the
  Gateway asks the service for that one item and records it in the egress
  ledger. After `indexed` the URL is resolved again and opened; every other
  status gets one plain sentence, and an error — a forbidden-client refusal
  included — reads *couldn't fetch that item* with the Gateway's own message.
  Otherwise *Open in Browser* — for a number, the forge
  page built by `forgeItemUrl` in `src/scm/pr-url.ts` from the compare link's
  host and path rules (GitHub and GitLab only).
- **A found PR with no link opens the forge page.** Gateway 12.7.4 indexes
  placeholder PRs — title `PR #172`, `url` null — and *no link to open* was
  the answer for a PR in the user's own repository (found in the F5 round of
  2026-12-14). A number resolves only in a repository the remote or the
  reference itself names, so its `forgeItemUrl` page is opened instead, through
  the same `safeExternalUrl` check. A URL lookup that finds a linkless item
  still says so: there is no repository to build a page from.
- **Ungated.** Nothing reaches a model. `itemsFetch` leaves the machine, but
  only on the user's click and ledgered by the Gateway — the standing of *Sync
  Branch Now*.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) opened indexed
  references, ran *Fetch It Now* to an opened item, and opened a cross-repository
  reference's forge page through *Open in Browser*. It found the linkless-PR
  case above.

## The agent-kit hint

Copilot and other agents in VS Code reach Nimbus only through an MCP server
entry, which `nimbus agent install vscode --scope project` writes along with
steering rules — a command most users never learn exists. `src/agent-kit.ts`
checks for it; `src/agent-kit-commands.ts` holds the hint and *Check Agent
Kit*. The decisions:

- **A local file read, not `nimbus agent status --json`.** The CLI is accurate,
  but spawning it on every activation for a hint costs too much. The check reads
  folder 0's `.vscode/mcp.json` once — through `resolveContained` and
  `readRegularFile`, capped at 64 KB, so a symlink out of the folder, a
  non-regular file or an oversized one is *unreadable* — strips the comments
  and trailing commas VS Code allows, and compares `servers.nimbus` with what
  the CLI writes (learned from its `--dry-run` on 12.7.4): command `nimbus` (or
  a path ending in `nimbus` / `nimbus.exe`), args `mcp-server --stdio --agent
  vscode`, a `type` if present of `stdio`. A missing file or entry is *absent*;
  any other entry *drifted*; a broken root or `servers` *unreadable*. The
  steering block in `.github/copilot-instructions.md` is not checked — its hash
  covers content this repo cannot reproduce without reaching into the CLI — so
  the messages point to `nimbus agent status` for it.
- **The extension writes nothing.** *Open in Terminal* opens a terminal named
  `Nimbus` in folder 0 and types the command with `sendText(cmd, false)`: the
  user runs it, and the CLI shows its own diff and asks before writing.
- **When.** Once per session, as a non-modal message, after the first connect
  (so Nimbus is installed), with folder 0 open, in a **trusted** workspace
  (the install writes into the repository), for *absent* or *drifted* only, and
  not dismissed. A workspace that starts untrusted gets the check on
  `onDidGrantWorkspaceTrust`. In a multi-root window the copy names folder 0.
- **Two dismiss flags instead of a setting.** *Not for This Workspace* stores a
  `workspaceState` flag, *Never* a `globalState` one; dismissing the message any
  other way shows it again next session.
- **`Check Agent Kit` always answers.** It ignores the flags and the
  connection, since it reads only a local file; it offers *Open in Terminal*
  alone (the dismiss buttons belong to the unsolicited hint), and in Restricted
  Mode none, saying setting it up is off there.
- **Caveat: the file format may move.** The CLI notes that VS Code's
  documentation says the `.vscode/mcp.json` "Local harness format" is removed
  in **February 2027**. The check follows whatever the CLI writes; when the CLI
  changes, this check changes with it.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4): the hint showed,
  *Open in Terminal* typed the command into a `Nimbus` terminal without running
  it, and *Check Agent Kit* reported the state. Not driven: where the terminal
  opens in a remote window.

## The Ask Nimbus lens

A CodeLens above each function attaches it to Ask, and *Attach Enclosing
Function to Ask* does the same from the cursor. Both produce the `selection`
attachment *Attach Selection to Ask* does, through one shared helper in
`src/activation/`, so the three cannot drift on path or one-based lines. The
decisions:

- **Document symbols, not a parser.** Ranges come from
  `vscode.executeDocumentSymbolProvider`, so every language with an installed
  symbol provider is covered and nothing is bundled; a language without one
  gets no lens. A per-language parser was rejected: fewer languages, a bigger
  bundle, grammars to maintain.
- **Function, Method, Constructor — not nested.** A candidate inside another
  candidate's range is dropped, geometrically and inclusively (of two identical
  ranges one is kept). The geometric rule is what lets the flat
  `SymbolInformation[]` shape, which has no parentage, agree with the
  `DocumentSymbol` tree. After it no two candidates share a start line, so one
  lens per candidate is one per line.
- **Arrow-function consts, from the symbol's own text.** TypeScript reports
  `const f = () => {}` as a Variable or Constant, so in a JavaScript or
  TypeScript document such a symbol becomes a function candidate when
  `arrow-const.ts` judges its text a function. The text is the symbol's exact
  range, with characters, never whole lines: with several declarators on a
  line (`const a = 1, b = () => {}`) each declarator's range starts at its own
  name, and whole lines would judge `b` by `a`'s text. The scan has two
  phases, both capped at 2,000 characters: find the initialiser's `=` at
  bracket depth 0 (`<>` counted, since a type annotation can hold
  `<T = string>` or `(a: number) => void`), then judge only what starts right
  after it — `function`, an identifier then `=>`, or an optional
  type-parameter list and a parameter list followed by `=>` or by `:`, a
  return type and `=>`. It never looks for "the first `=>`", which a type
  annotation, a constraint or a parameter default can each hold earlier. In a
  `.jsx`/`.tsx` document a type-parameter list counts only as `<T,>` or
  `<T extends X>`, the forms TSX requires, so a JSX element is not read as
  one. A binding element of a destructuring (`const { a = () => {} } = o`,
  whose range is `a = () => {}`) is not a declaration: the text before it,
  back to its `const`/`let`/`var`, holds an unclosed `{` or `[`. Rejected:
  asking TypeScript for each variable's type (a request per variable on every
  refresh) and a lens on every multi-line variable (objects and arrays).
  Not covered: wrapped functions (`useCallback(() => …)`) and parenthesised
  casts (`((x) => x) as T`).
- **Class fields.** TypeScript reports a class property as a `Property`, and
  a type member the same way: it walks a call's type arguments, an
  `as`/`satisfies` type and a class expression's members, all of which come
  back as `Property` children of a variable, and `h: () => void` starts exactly
  like `h: () => {}`. So only a class body hands its children the context that
  lets a `Property` (or `Field`) be a function: by the arrow-const scanner,
  unless `abstract` or `declare` is among its modifiers (decorators removed;
  a field *named* `abstract` is not one). An object-literal member with a
  function value needs no rule: TypeScript already reports it as a `Method`.
  A first version also gave `Property` members after a value's `=` or `:` a
  lens; the final review found it lensed only type members
  (`useRef<{ focus: () => void }>`), and it was dropped. A flat provider
  carries no parents, so no field gets a lens there. A class expression's
  arrow fields get none (confirmed in a real editor, 2026-12-21). A TypeScript
  interface's method signatures arrive as `Method` and got a lens, a
  signature with nothing to ask about; the real-editor pass of 2026-12-21 found
  it, and an `Interface` parent now lenses none of its members — in JavaScript
  and TypeScript only, since a Java or C# interface method can have a body.
  `declare function f(): void` still gets one: it arrives as a plain
  `Function`, and telling it from a real one would mean reading its text.
- **The lens carries an address; the click re-resolves.** A lens drawn before an
  edit can be clicked after it. The click re-fetches symbols and re-matches on
  `(container, name, kind)`: a candidate overlapping the recorded range (nearest
  start, ties to the earlier), else one that is unique in the file (the function
  moved), else nothing — and says so. The container is what stops a deleted
  `A.init` re-matching `B.init` elsewhere, so it is the full ancestor path
  (`One.A`, never just `A`) and, for a flat provider's results — which VS Code
  also hands over merged, with empty `children` — the provider's own
  `containerName`. A text read before the symbol lookup must equal one after
  it, or the click refuses: the public symbol command carries no document
  version, and ranges from after an edit would slice the text from before. The file is read before the symbols,
  so a deleted file reports the read failure rather than a missing function.
  A live range re-read at send was rejected for the reason `selection` is a
  snapshot: a stored range drifts under edits.
- **Lenses ignore connection state.** A lens that came and went with the Gateway
  would shift every line below it. A click while disconnected gets Ask's usual
  message.
- **The toggle writes where the value comes from.** *Hide Ask Nimbus lenses* in
  the status-bar menu writes the negated value at the workspace level when the
  workspace overrides it, else the user level, so a workspace override cannot
  make it a silent no-op. Never a folder: the setting is window-scoped, VS Code
  refuses a folder-level write for one, and a resource-scoped `inspect()` in a
  single-folder workspace can report the workspace value as a folder value —
  which is how the first version, reading scoped to the active file, would
  have thrown on exactly the override it exists for.
- **No new outbound path.** Attaching sends nothing; Send is Ask's, which
  records rather than prompts because its chips show exactly what is sent.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4): a lens click attached
  the right function's lines.

## Faster attaching

Four entry points into Ask — the `@` dropdown, the suggested chip for the
active file, *Attach to Ask* on a Search result, and a drop from the Explorer —
all end in the same `ctl.attach({kind: "file" | "index", …})` the Quick Pick
calls. The shared host logic is `src/chat/attach-entry.ts` (over injected deps,
no `vscode`), with the pure trigger/ranking in `mention.ts` and the drop-URI
parser and checks in `drop.ts`. The decisions:

- **Mention keys are resolved host-side, against the latest `seq`.** The webview
  holds a row's label and an opaque `m<seq>:<n>` key, never a path or item id.
  The host keeps the candidate set of the latest *posted* result set only, so a
  key from the set currently on screen still attaches while a newer query is in
  flight, but a key from a superseded set, or a malformed one (`/^m\d+:\d+$/`),
  attaches nothing — the context panel's `<section>:<index>` pattern. The webview additionally drops
  results older than the last one rendered. Two other shapes were rejected:
  `@` opening the existing Quick Pick (it steals focus mid-sentence), and
  shipping the whole file list to the webview once to filter there (it goes
  stale, still needs a round trip for index hits, and puts every workspace path
  into the webview).
- **`attachFilePath` is the picker's path too.** Its `realpath` containment (root
  and target, so a symlink leading out of the workspace is refused) and the
  secret rule (a link is refused when the secret-shapedness of its own name and
  its target's differ, in either direction) now serve the Quick Pick as well, rather than each entry point
  carrying its own copy.
- **Duplicates are a no-op.** A `file` with the same path or an `index` item with
  the same `itemId` is not attached twice, from every entry point including the
  picker. Selections are never deduplicated: two snapshots of a range can differ.
- **Single root.** Mentions, the suggestion and drops all scope to folder 0
  (`workspaceFolders?.[0]`). With no folder open the file sources offer nothing.
  Multi-root is a roadmap question, not an accident.
- **No file watcher: a 30 s TTL on the 5,000-file list.** A watcher would run
  for the whole session to serve a dropdown opened a few times; a stale list for
  at most 30 s was judged the cheaper error. The cap is 5,000 files, 8 file
  rows and 5 index rows; the index is asked only from a 2-character query, and
  the webview debounces ~120 ms.
- **`reset` keeps the suggestion chip.** Like `#attach-mount`, `#suggest-mount`
  is host-owned: the host posts the new conversation's suggestion *before* it
  posts `reset` (`leaveConversation` → `onAttachmentsChanged`, then `reset`), so
  clearing it on `reset` would erase the fresh one. `reset` does close the
  dropdown, and fences off every mention query posted so far, so a late answer
  cannot render into the new conversation.
- **The first row starts highlighted.** The spec had none highlighted, so
  Enter did nothing until ↓ was pressed; the F5 round of 2026-12-14 found that
  reads as broken, and most mention menus preselect. Enter or Tab now takes the
  first row at once; Esc closes the list, after which Enter is a newline.
- **Enter during IME composition is left to the composition**, so confirming a
  candidate never also picks a dropdown row.
- **Drag handlers act only on uri-list drags.** `dragover`/`drop` call
  `preventDefault` only when the drag carries `text/uri-list` or
  `application/vnd.code.uri-list`; a plain-text drag into the textarea still
  works. A uri-list drop is prevented on the whole footer, textarea included, or
  the browser would paste the URI text.
- **The drop is the one place the webview sends something path-like**, so the
  host treats it as untrusted, in order and touching the disk last: at most 20
  entries and 2,048 characters each; strict URI parse; scheme `file` with an
  **empty authority** (a UNC `file://host/share` is refused before any
  filesystem call, so a drop cannot make Windows reach out over SMB); lexically
  inside folder 0; then `attachFilePath`'s realpath and secret checks; a
  directory is skipped. Skips are counted and reported in one message.
  **Whether a drop needs Shift** is not settled: web sources disagree on whether
  an Explorer drag reaches a webview panel without it, so it is decided in the
  real-editor round (see `docs/development.md`) and the hint text follows.
- **No new outbound path.** Attaching sends nothing; Send is Ask's own, under its
  recording, and nothing here calls `agentInvoke` or `askStream`.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove the `@` dropdown,
  the suggested chip and Search's *Attach to Ask*, and found the unhighlighted
  first row above. The drop from the Explorer was not driven, so the Shift
  question is still open.

## Search: preview, filters and history

The decisions, in the order a query meets them (the design is
`git show 67f132c:docs/superpowers/specs/2026-12-13-search-preview-filters-design.md`). Two
read-only RPCs are called, `searchRanked` and, for the Service… facet,
`connectorListStatus`; nothing reaches a model.

- **Tokens, not widgets.** `service:`, `type:` (aliases `s:` and `t:`), `since:`
  and `until:` are read out of the box by `search-query.ts`: a value is a bare
  word or a double-quoted phrase, a key is matched case-insensitively against an
  own-property table (so `constructor:` is just a word). `since:` takes a
  duration (`7d`, `2w`, `3m`, `12h`) or a local `YYYY-MM-DD`; `until:` a date,
  through end of day, local time. A malformed token is dropped and reported in a
  warning row rather than sent; `until:` before `since:` drops both. An empty
  value (`service:`) is ignored. Tokens keep Search one text box that history
  can store as a plain string and the Filter button can edit with `withToken`.
- **Plain mode.** Only `nimbus.search` is in `search` mode. Search Selection,
  Find related and the diagnostic *Find prior occurrences* run in `plain` mode,
  where the box is words whatever it holds: a selection containing `since:7d`
  must not turn into a filter. Plain mode has no Filter or Save button and
  records no history, but does preview.
- **A query holding only a malformed token** (`since:soon`) shows the warning
  row and runs no search: with the token dropped there is nothing to search by,
  and an unfiltered query would be a different question. Deliberate.
- **Filter button.** Hides the picker, asks for service, type and time through
  further Quick Picks (offering the services and types the session's results
  have shown, carried across the round trip), writes the answer back into the
  box via `withToken`, and re-opens. The hide is flagged so it does not close
  the preview — unless the Gateway has gone by the time it re-opens, when the
  re-open is refused and the preview is closed with it. Service… waits at most
  3 s for `connectorListStatus` (no quick input is on screen meanwhile), then
  offers only the services seen.
- **History.** `search-history.ts` over `globalState` (`nimbus.search.recent`,
  max 20; `nimbus.search.saved`, max 50), case-insensitive de-duplication,
  re-read from the memento on every call so another window's write is seen. A
  query is recorded only on use of a result (accept, or *Attach to Ask*), in
  search mode, at 2 or more trimmed characters. The empty box lists Saved then
  Recent; accepting a row runs it in place, unless the box already holds typed
  text, when Enter runs that instead (a still-selected history row is stale).
  Saving past 50 says
  `Nimbus: 50 saved searches is the limit — remove one first.`; `Nimbus: Clear
  Search History` clears recent only (saved is the user's deliberate keep), after
  a modal confirmation whose count is the Recent rows the picker lists (recent
  searches not also saved).
- **Preview is one URI, in the active group.** A single
  `nimbus-search-preview:/Search preview.txt` document (scheme via
  `uniqueScheme`), opened as a preview tab with `preserveFocus` so the Quick Pick
  keeps the keyboard, and repainted by firing `onDidChange` for each highlight,
  so browsing hits never accumulates tabs. Debounced 150 ms after the highlight.
  `.txt` plain text: the content is index data and is never rendered as Markdown
  or HTML, and `renderSearchPreview` strips control characters and shows a URL
  only if `safeExternalUrl` accepts it. The preview toggle is `globalState`
  `nimbus.search.preview`. Rejected: a tab per item (it litters tabs when
  preview editors are off, and a key holding `?` or `#` truncates in
  `Uri.parse`), a second webview kept in step with the Quick Pick for plain
  text, and opening beside, which re-lays out the window on every search.
- **Closing.** The tab closes whenever the picker hides — Esc, focus loss, or
  an accepted hit — except for the Filter round trip. Leaving it for VS Code's
  preview-tab rule to replace was rejected: a hit with an https URL or no source
  opens no editor, so nothing would replace it. `close` touches only an unpinned
  tab that is still a preview, or any unpinned tab of its URI when
  `workbench.editor.enablePreview` is `false` (VS Code then ignores
  `preview: true`, so the tab is never a preview): a tab the user pinned or
  promoted is still repainted by the next highlight (same URI) but never closed
  by the picker. The opener waits for an in-flight
  open before closing, so closing the search right after highlighting still
  closes the tab.
- **`pickKind`.** The picker's rows are a union discriminated by `pickKind`
  (`result`, `history`, `separator`, status). The name is deliberate:
  `QuickPickItem.kind` is numeric (separators), so the discriminator could not
  be `kind`. The Attach Context picker's discriminator was renamed to `pickKind`
  in the same change for the same reason.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove the filter tokens
  and button, the preview following the highlight with the picker still open,
  a saved search and *Attach to Ask*.

## Index view: filters and paging

`src/sidebar/index-view.ts` (state) and `src/sidebar/index.ts` (rows and the
query mapping), both pure; the `queryItems` call is `createIndexPageLoader` in
`src/activation/index-page-loader.ts`. One RPC, `queryItems`, plus the connector list the Filter
picker already reads; nothing reaches a model, so the view sits outside the
egress gate.

- **The filter is a token string in Search's grammar** (`service:github type:pr
  since:7d`), not a set of fields. That lets *Filter Index…* reuse Search's
  facet picker (`chooseFilter`, with `{ noun: "index" }` changing only its
  wording) and lets both surfaces describe a filter identically
  (`describeFilters`). Free text and malformed tokens in it are ignored; the
  view is "filtered" exactly when `describeFilters` is non-empty, and
  `toIndexQuery` maps `service`/`itemType` to one-element `services`/`types`
  arrays, absent keys absent. A filter that describes the same as the current
  one is a no-op — so Esc anywhere in the picker keeps the loaded pages. It
  lives for the window; a filter forgotten on reload is less surprising than a
  view that silently stays narrowed, and a first row always says it is on.
- **Generations.** Every reset — first render, *Refresh*, a changed filter, any
  connection-state change — starts a generation: pages, cursor and any
  in-flight *Load more* are dropped, and the filter is parsed **once** into a
  frozen query, so `since:7d` sends the same `sinceMs` on page five as on page
  one. A page resolving for an old generation is discarded, a *Load more*
  coalesces only within its own generation, and an old one finishing never
  clears a newer one's guard.
- **Connection reset.** `createDataView` takes an optional `onConnectionChange`
  hook, run **before** it fires its refresh, so the view resets (and reports
  `hasMore: false`) before re-rendering. A disconnected view never keeps a
  stale cursor or a stale `nimbus.indexHasMore`, and a reconnect — possibly to
  an older Gateway — starts from page one. A reconnect can briefly show the
  *Failed to load index* row while the new client comes up.
- **Stop rules.** "Has more" is `hasMore === true` *and* a `nextCursor`.
  Paging also stops when a page adds no new item or hands back the cursor it
  was sent, so a misbehaving Gateway cannot leave *Load more* forever. Items
  are de-duplicated by id, first-seen copy kept (it is already on screen);
  keyset paging can skip an item re-modified between pages, and the view
  promises no snapshot — *Refresh* re-reads.
- **The older-Gateway note** (`Showing the first 100 items`) is decided on
  page one only, by the **raw** row count the Gateway returned — not the count
  after parsing and de-duplication, which a few malformed rows would push under
  the limit — and only when `hasMore` is absent, which is how a pre-12.3.0
  Gateway answers (it ignores `cursor` too). (Defensive: the pinned client
  rejects a malformed page outright, so today `rawCount` equals the parsed
  count.)
- **Context keys.** `nimbus.indexFiltered` and `nimbus.indexHasMore` start
  `false` at activation and follow the view's `onState`, changed only when the
  value changes. They gate the *Clear Index Filter* title button and the
  palette entries for Clear and *Load More Index Items*. Service-group and leaf
  rows carry stable ids (`index:svc:<service>`, `index:item:<id>`), so a *Load
  more* keeps expansion and focus.
- **Rejected:** the filter shown only as `TreeView.description`, which cannot
  be clicked where a first row can; and Next/Previous pages, since a tree is
  for scanning.
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove *Load more* and
  *Filter Index…*.

## Sessions: name, pin, search, export, clear

`src/sessions/` — pure `text.ts` (title validation, the one error mapper
`describeSessionError`, search picks, the export Markdown) and `commands.ts`
(the seven commands over injected deps); the rows are `src/sidebar/sessions.ts`
and the wiring is `src/activation/store-commands.ts`. Six RPCs — `sessionList`, `sessionSetTitle`,
`sessionSetPinned`, `sessionRecall` (`topK: 8`), `getSessionTranscript`
(`limit: 500`) and `sessionClear` — all on the Gateway's own session store.
None is a completion or an agent call, so none goes through the egress gate,
for the same reason `searchRanked` does not.

- **Refusals are not predicted.** The Gateway lets the editor rename or pin
  only the sessions its own connection created, so a session started from the
  CLI or the desktop is read-only here. Nothing in `SessionListEntry` says who
  created a session, and the pinned client documents neither the code nor the
  wording of that refusal (only a connection-*kind* check, which the editor's
  `kind: "editor"` passes). Hiding the commands on rows we guess are foreign
  would hide ones that work; so every row offers every command, and a refusal
  — any `JsonRpcError` other than method-not-found (`-32601`, *update Nimbus*)
  and search warming up (`-32021`) — is shown as the Gateway's own message,
  framed as a refusal (`the Gateway refused to <action> this session: …`),
  never as a failure and never with a reason we made up. A refusal also
  refreshes the view, since "not found" means the row is stale. A transport
  failure is the only warning, and the only case logged and reported to the
  connection manager.
- **Export is fenced Markdown in an untitled buffer.** Nothing is written
  until the user saves it, so there is no path handling and no save dialog.
  The buffer is named `session-<short id>.md`, never after the title, because
  a `?` or `#` in a title would truncate the `untitled:` URI. Each turn's text
  sits inside a fenced block one backtick longer than its own longest backtick
  run, so a turn cannot forge a `## You` boundary or inject a link, an image or
  raw HTML into the preview. The title, the one piece of user text outside a
  fence, is backslash-escaped instead: every inline Markdown special
  (`` \ ` * _ [ ] < > ! # ``) and a leading `-`, `+` or ordered-list `.`, so
  an `<img …>` or `[x](…)` in a title shows as text. `hasMore` adds an *Incomplete* note under the
  header; whether a truncated transcript holds the first or the latest turns is
  undocumented, so the note says only that the Gateway holds more.
- **Clearing the current session resets first.** When *Clear Session…* (or
  *Clear All Sessions…*, for a current session that is not pinned) clears the
  session the chat panel is on, it first runs the same reset as *New
  Conversation* — stopping any in-flight reply, clearing the agent override and
  the attachments — and only then calls `sessionClear`, so no late reply writes
  back into a cleared session. With the panel closed it only clears the stored
  session id; it never opens the panel to reset it. The reset is one helper
  shared with *New Conversation*: `newConversation` awaits the reply's cancel,
  which rejects on a severed connection, so a rejection is logged and the
  reset run again (the reply is already dropped, so the second pass has nothing
  to cancel) rather than leaving the cleared session current.
  **The extension mints the session id.** Gateway 12.7.4 answers a streamed
  Ask with `done.sessionId` `""` and records a session only for an id the
  client passes, so a chat that waited for the Gateway to assign one never had
  a session at all: the Sessions view stayed empty and resume had nothing to
  resume (found in the F5 round of 2026-12-14). `createChatController` now
  sends every turn with a session id — the stored one, or for a conversation's
  first turn a fresh `randomUUID()` (`newSessionId`, injectable for tests) —
  and stores a minted id as soon as the request is out. That write is issued
  synchronously and not awaited: `start()` must not suspend between taking the
  stream and consuming it, or a *Stop* in that gap would leave it reading a
  stream it no longer owns, and a later `clear()` or `set()` from *New
  Conversation* or a resume is issued after it and so wins. A failed write is
  logged, not shown — it costs the session link, not the reply. A non-empty
  `done.sessionId` still replaces it, for a Gateway that does assign one.
  Every turn's end fires `onTurnEnded`, which refreshes the Sessions view: a
  turn can create a session, and nothing else tells the view. The
  first turn's id is therefore current before its reply lands; a clear while
  a reply is streaming with nothing current (or, for *Clear All*, a current id
  the list does not hold) still resets too, for the moment before the id is
  stored. And closing the chat panel stops a
  reply in flight, since a reply nobody can see must not later rewrite the
  stored session. Opening the session the panel already shows — a row, or a
  search hit — only reveals the panel, because a resume would cancel a reply
  in flight there.
- **Search drops `tool` chunks.** Session memory, which `sessionRecall`
  searches, also holds tool chunks; they never appear in the chat a hit would
  open, and they can carry raw tool output. Hits are cleaned before they reach
  a Quick Pick — control characters stripped, `$(` neutralised so a hit cannot
  render as an icon — and accepting one opens the session in the chat panel and
  reveals it (*Open Session* now reveals an already-open panel too).
- **Pinned first, client-side.** Rows sort pinned sessions first by `pinnedAt`,
  then the Gateway's order, so an older ordering cannot bury a pin; the palette
  Quick Pick uses the same labels and order. Every command can prompt for its
  target, so all seven stay palette-visible while connected.
- **Rejected:** a session detail webview (a second webview for five buttons),
  a save dialog for export (more surface, no gain), and filtering the
  transcript client-side for search (`sessionRecall` is the Gateway's semantic
  search, and transcripts are paged).
- **The real-editor pass** (2026-12-14, Gateway 12.7.4) drove rename, pin,
  search, *Clear All* keeping a pin, and clear, and found that a chat made no
  session (the minted id above). It also found that the Gateway stores a
  streamed reply empty: `done.reply` is `""` and `getSessionTranscript` returns
  no turns, so *Export Session Transcript* says the session is empty and a
  resumed session shows *No messages to show* rather than a blank
  conversation. That is upstream; the extension only says so.

## The `src/scm/` seam

The dev-workflow trio follows the same seam discipline as rule 3 above, scoped
to VS Code's *built-in* git extension instead of `vscode` itself.

[`git-types.ts`](../src/scm/git-types.ts) defines the narrow structural
interface the rest of `src/scm/` programs against — `GitApiLike` /
`GitRepositoryLike`: `changedFiles` and `fileDiff` (subprocess reads, scoped
`staged`/`all`, used by the SCM trio), `untrackedPaths`, `log`, `branch`, and
`onDidChange`, plus the SCM input box. Two more verbs, `changedPathsNow` and
`stagedPathsNow`, read the git extension's already-materialised working-tree
and index state instead of shelling out — called on every debounce tick by
`gitSummaryFor` in `src/context/real-context-view/git.ts`, which unions both
(either alone made the ambient context panel's changed-file count fall as a
file was staged) before handing the panel's `git` signal
(`src/context/signals.ts`) an already-computed list to render.
`repo-select.ts`, `diff.ts`,
`commit-message.ts`, `review.ts`, and `generate.ts` are pure functions over
those types — repository selection, diff ordering/budgeting/truncation,
commit-message prompting/sanitizing, review coverage, and test/docstring
prompting/extraction. `commands.ts` wires the four commands over an injected
`ScmCommandDeps` (a `git()` accessor, the client, `window`, settings), the same
dependency-injection shape used elsewhere in the extension.

[`real-git.ts`](../src/scm/real-git.ts) is the **only** file that touches the
git extension's actual API (`vscode.extensions.getExtension("vscode.git")`) —
untyped on our side. Resolving the API itself (`getExtension`/`activate`/
`getAPI`) is guarded and degrades to "git unavailable" rather than throwing;
a shape mismatch discovered later, per-repository call (e.g. a `RawChange`
missing `.uri.fsPath`) is not caught here — `commands.ts` catches it, at the
per-command level, alongside its other failure modes. It mirrors
`chat-participant/real-participant.ts`: the pure modules carry the logic. Unlike
that adapter it is measured for coverage — `test/unit/scm-real-git.test.ts`
drives it through the `vscode` stub, standing in a fake git extension.

Diffs are always fetched **per file**: `collectDiff` lists changed files via
`changedFiles(scope)`, then calls `fileDiff(scope, path)` once per path. Paths
always come from git's own listing, never by parsing a `diff --git` header out
of a combined diff — there is no unified-diff parser anywhere in `src/scm/`.
Output is always a suggestion (the SCM input box, an untitled buffer, a
read-only tab, or a diff view); the extension never writes to disk and never
applies a `WorkspaceEdit`.

A Markdown report opens in VS Code's own preview (`readonlyJsonOpener` in
`src/activation/editor-tabs.ts`). `previewSafe` first breaks every image and HTML
tag with an invisible character, because the preview would otherwise load a remote
image quoted in a report. The preview is locked, so it never follows the editor to
another Markdown document. Text that is about to be sent or approved, and text meant
to be copied, is opened with `"source"`, which the opener never changes or renders.

Text from another service can carry bidirectional and control characters that change
how a line reads. `stripControls` (`src/markdown-text.ts`) turns each run into one
space. It keeps tabs, line breaks, visible Arabic and Syriac signs, and a joiner
between two visible characters outside ASCII, which Persian and Hindi words and joined
emoji need. Renderers fence such text with `fenced`, which strips it first, and
`previewSafe` strips every rendered report once more. JSON (`jsonText`) and the question
of an approval request (`showControls`) write these characters as `\uXXXX` escapes
instead: a record stays exact, and what hides in a question shows. Code that a diff or a suggested fix writes back into a file is left exact.

The text of a report lives in memory only. After a window reload VS Code brings
the tabs back without it, so `closeLostReports` (`src/activation/lost-reports.ts`)
closes them when the extension starts. A rendered preview tab carries no document
address, so the titles opened since the last start are kept in `workspaceState`
to recognise it.

### Draft Pull Request Description

`collectDiff` takes a **`DiffSource`** (`list()` + `diff(path)`), not a repo and
a scope: `scopeSource(repo, scope)` keeps the trio on the working tree and
index, and the pull-request command passes a branch range — `rangeFiles` /
`rangeFileDiff` over `diffBetween(mergeBase, "HEAD")`. Repository choice is
`resolveRepository` in `repo-select.ts`, shared by both command modules: the
`scm/title` argument's root, then the repository holding the active file, then
the only one or a Quick Pick. `base-branch.ts` offers every remote's branches
(minus the branch's own upstream), falling back to local ones, and pre-selects
by name — `upstream/main`/`master`, then the upstream remote's
`main`/`master`/`develop`, then `origin`'s — since the git API exposes no
symbolic-ref target to follow `<remote>/HEAD`. The `origin` step matters for a
branch pushed to a fork remote that holds nothing else: without it the first
ref `getRefs` returned was pre-selected, often a feature branch.

Decisions worth keeping:

- **Commits come from git's own range**, `rangeLog(mergeBase, 51)` over
  `log({ range: "<mergeBase>..HEAD" })`: the commits reachable from the
  branch and not from the selected base. A branch that merged `main` into
  itself does not list the history the base already has — but a `main`
  commit newer than the selected base, merged in, is in that range and is
  sent like any of the branch's own. The VS Code 1.95 git extension ignores
  `maxEntries` when a `range` is given, so the whole range is read and
  `commitWindow` caps what is sent; the API offers no bounded range query to
  use instead. A git extension that ignores `range`
  returns plain history; the guard is the merge base's hash appearing among
  the entries, and then **no** commit is sent (*"Commit messages unavailable
  with this Git extension."*) rather than `main`'s history.
- **A rename is secret if either name is.** `ChangedFile.originalPath` carries
  the old path — for the branch range and for the trio's staged and working-tree
  listings alike — so renaming `.env` to `config.txt` cannot carry its contents
  out, as long as git reports it as a rename.
- **The template is read behind `containPath`** (`contain-path.ts`, extracted
  from the review actions' symlink check): a committed symlink named
  `pull_request_template.md` that leads out of the repository, or to a secret
  file inside it, is never read. The path read is the one the check resolved,
  never the link again, and the link is re-resolved after the read: a symlink
  retargeted in between is discarded. The read itself is an `fstat`-checked
  regular file, opened non-blocking (a FIFO cannot hang it) and, where the
  platform has it, `O_NOFOLLOW`; 32 KiB at most, refused on a NUL byte, clamped
  to 8,000 characters at a line boundary.
- **The revision is pinned.** `HEAD` is read once before the base pick; if it
  or the branch has moved by the time the diff, commits and template are
  collected, nothing is sent (*"the branch changed while drafting"*).
- **The hand-off is decided once and read twice.** Before the request is
  sent, the button is fixed from the drafted branch's state, so a checkout
  while the model works cannot retarget it: an open PR the watcher knows for this
  repository and branch (*Copy and open pull request #N*), else a compare link
  (*Copy and open on GitHub/GitLab/Bitbucket*), else *Copy* — with *"Push the
  branch first"* when there is no upstream. At the click, the live buffer is
  re-read, so the copied text and the URL's title are what the user edited.
- **`prCompareUrl` trusts nothing from a remote.** The host must match
  `^[a-z0-9.-]+$`; every segment of both repos and both branches must be
  non-empty and not `.`/`..`, and is encoded; GitHub and Bitbucket repos are
  exactly `owner/name` with no `:`; the result's hostname is checked again
  and it passes `safeExternalUrl`. The head is the **upstream's** name, which
  can differ from the local branch's.
  The URL reaches `openExternal` as the **string** built, not through
  `Uri.parse`: parsing decodes the query and the opener re-encodes it without
  `&` or `+`, which cut a title like *Fix a & b* at the ampersand.
- **Forks.** GitHub opens on the base repository with
  `<owner>:<name>:<branch>` as the head. GitLab opens on the fork, since a
  cross-project target needs a numeric project id the extension does not
  have. Every GitLab link — a fork's or not — says to check the target
  project, since a fork's new-request page may default to its parent.
  Bitbucket's
  cross-repository `dest` form could not be confirmed (2026-12-09), so a
  Bitbucket fork gets *Copy* only.

What it deliberately does not do:

- **No index lookups of its own.** "Its indexed context" is the Nimbus agent's
  own retrieval behind `agentInvoke`; the extension adds no `searchRanked`
  neighbours, since the context panel's Related section showed how noisy a raw
  neighbour list is, and noise pasted into a pull request is worse.
- **No fetch, no push, no posting.** The base is the branch as the local
  repository knows it — a stale `origin/main` gives a larger diff — and the
  hand-off is copy-and-open, as for *Draft reply*.
- **Uncommitted work is not described**: a pull request holds commits. The
  preview and the result notification say when there were local changes.
- **Its own gate kind** (owner, 2026-12-09): a tick given for a staged diff in
  Source Control must never silently send a whole branch, up to 50 commit
  messages — possibly other people's — and the template.

Rejected: commit messages without the diff (the draft could only restate
them), and the body in the URL (`?body=`), which breaks URL limits and only
some forges accept — the **title** goes in the URL where the forge takes it.

Known limits, judged minor at review:

- A rename git does not detect (`diff.renames=false`, or a heavy edit) is a
  delete plus an add, so the new file's contents are sent even if the old
  name was secret; a detected rename's diff is the whole file, spending
  budget.
- The commit guard relies on a date-ordered log; a future-dated ancestor
  could defeat it.
- A title over 200 characters is cut in the URL while the clipboard holds only
  the body.
- *Save As* closes the untitled draft; the button then copies the text as of
  the save.
- The preview does not say that a commit message was clamped at 2,000
  characters, nor why a template was skipped.

#### The real-editor pass

Driven 2026-12-10 on `main` 64bf10e against Gateway 12.3.0, over CDP in a
throwaway profile, on a fixture worktree whose remotes and tracking refs were
faked with `git update-ref` — nothing was pushed. `workbench.externalBrowser`
pointed at a script logging its arguments, so the exact string `openExternal`
received was captured. Passed: the preview listing the commit and template
inputs; a branch with no upstream (*Copy*, *Push the branch first*); an
`origin` compare link with the body alone on the clipboard; the title
`Fix a & b #1 C++` arriving as `title=Fix+a+%26+b+%231+C%2B%2B`, and an edit
to the buffer reaching both URL and clipboard; an open PR (*Copy and open pull
request #161*, full draft copied); a GitHub fork with a different repository
name (`main...owner:repo:branch`); a GitLab fork (a new merge request on the
fork, with the target-project note — gitlab.com also raises the editor's own
trusted-domain prompt); *Always send* skipping the next preview; and a
checkout while the model worked leaving the button on the drafted branch. It
found one defect, the fork-remote pre-selection above. Not driven: a
Bitbucket remote, and whether GitHub's three-part fork head resolves on a real
fork. Nor, in the round of 2026-12-14, whether a GitLab fork's merge request
lands on the right target project; and a Bitbucket fork stays *Copy* only, no
documented cross-repository `dest` form having been found when re-checked that
day.

## The `src/context/` cadence

The ambient context panel talks to the Gateway with no user action, so what it
collects, and when, is the design. The decisions below are what keeps an
always-on panel cheap and correct, and the alternatives that were weighed and
dropped:

- **Visibility is the master switch.** While the view is hidden nothing is
  collected; becoming visible collects once. Window focus is deliberately not a
  second pause condition: collection is driven by events, and an unfocused
  window fires no editor, selection or diagnostic events, so there is nothing to
  suppress.
- **Debounce per event source** (`debounce.ts`): selection 300 ms, active
  editor 150 ms (tab cycling), diagnostics 500 ms (a language server re-lints in
  bursts); git changes ride the editor tier, because the git extension fires on
  every working-tree update while the user types.
- **Cache keys follow what each RPC depends on.** Blame keys on `path:line`, so
  moving within a line, or scrolling (which fires no cursor event), costs
  nothing; Related keys on the path plus the selection, already clamped to the
  300-character index-query limit (`NORMALIZED_QUERY_MAX_CHARS`) rather than the
  50,000-character model-context one, since it is an index query. Local signals
  are never cached. The LRU holds 50 entries per signal — a starting figure,
  never measured.
- **Invalidation is by event, never by timer.** Save drops that path's entries;
  a git change drops everything, because a commit or a branch switch changes
  blame for lines already visited; any connection change clears everything and
  re-collects while visible, so losing the Gateway replaces stale answers
  instead of leaving them looking current. Deliberately **not** a trigger:
  `onDidChangeTextDocument`. Document `version` is in no cache key either —
  blame answers about committed content, so a per-keystroke refetch would cost
  an RPC at every cursor rest and return the same answer. A dirty file gets a
  banner saying its history may not line up instead, and blame is not
  suppressed for it, exactly as the hover behaves.
- **Gateway-backed sections post one by one** as they resolve (the local ones
  ride the first render), fenced by a generation counter so a slow reply about a
  line the cursor has left is dropped; a collector that throws renders an error
  row in its own section and nowhere else.
- **Related excludes the open file by an exact match** of the item's
  `rawMeta.file` against the file's repo-relative path (and its
  workspace-relative one), then de-duplicates. A suffix match was tried and
  rejected: it also drops a different file sharing a directory-aligned tail
  (`packages/service-b/src/index.ts` against an open `src/index.ts`). Other checkouts are
  dropped earlier, by the rule below.
- **Rows name a host-held action by key.** A `SignalRow` may carry an
  `action` (`src/context/row-actions.ts`): `url`, `file` (a repository root, a
  repo-relative path and a zero-based line), `connector` (a service id) or
  `command` (an id and arguments). The action never crosses into the webview:
  at the post boundary in `real-context-view.ts` each row is reduced to an
  `actionKey` of `<sectionId>:<rowIndex>`, rendered as a
  `<button class="row-action" data-key>`, and a click posts
  `{ type: "act", generation, key }`. The host keeps an action table per
  generation — a `render` replaces it, a `section` fills only that section's
  slots and only for the generation on screen, and pausing, hiding, disposing
  or turning the panel off clears it — so the webview can name only a slot
  the host itself filled, for what is painted now; an `act` while the view is
  hidden or off runs nothing. Keys are positional and deterministic, so the
  webview's identical-repaint skip still keeps focus. The `run` allowlist now
  covers brief offers only. This replaced rows carrying a command id plus
  arguments rebuilt by per-command rules: links and file paths would each have
  needed a validator in the webview's reach, where a key needs only a regex.
  At the click every action is re-checked, not trusted from the build: a URL
  passes `safeExternalUrl` again and is opened as the string checked (not
  `Uri.parse`, which mangles `&` and `+`); a file passes `safeRepoPath` and
  `resolveContained` again — a secret or a path that has left the repository
  warns and opens nothing — and opens the resolved target with its line
  clamped to the document, since the index's line can be stale. The targets: a
  problem row runs `nimbus.context.goToProblem` (focus the editor first, then
  the lightbulb — the click left focus in the webview); the uncommitted row
  runs `nimbus.context.reviewChanges` on the repository holding the active
  file; the branch and PR rows focus *Your branch*; History's PR and ticket
  rows open their links (http(s) only, else the row is plain); a Sources row
  reveals and selects **its** connector in the Connectors view, which is
  therefore created with `createTreeView` and given `getParent` (every
  `createDataView` now records the row each child loaded under) and stable
  `connector:<serviceId>` ids, focusing the view alone when the connector is
  not shown there. *Safe to deploy?* on a detached HEAD, or with a branch name
  the ref rule refuses, carries no argument, and prompts empty.
- **Related lists only code in this repository.** An item with a file is kept
  only when its `rawMeta.repoRoot` realpaths to the active repository's root
  (an item naming no `repoRoot` is listed without an action — joining its path
  onto this repository would open whichever file here shares it); its path
  passes `safeRepoPath`; it resolves inside the root; and no directory between
  the root and the **resolved** target holds a `.git` — which drops the copies
  `.claude/worktrees/<name>/` checkouts leave in the index under this
  repository's root, a symlink into one included. A secret file is listed with
  no action and never falls back to its link; a file no longer on disk (a stale
  copy from a removed worktree, say) is dropped, since a row that does nothing
  on a click is noise — the F5 pass of 2026-12-15 found 40 of 50 related rows
  were such copies; an item with no file opens `canonicalUrl ?? url`.
  `excerptStartLine` is read as one-based, and it is where the index's excerpt
  **starts**, not the symbol: on a real 12.7.4 index (measured 2026-12-14), 370
  of 515 symbols in this repository sit exactly 6 lines below it, and those
  near a file's top fewer. So a code row carries its symbol's name too, and the
  click lands on the first whole-word occurrence of it within 12 lines below
  that start (`symbolLine`). A file edited since indexing can move it further:
  then the declaration of that name nearest the start, anywhere in the file
  (`function`, `class`, `const`, `type`, … followed by it — never a mere call
  or import), and failing that the start itself. When every hit was dropped,
  the empty text says the related items are in another checkout or repository,
  or no longer on disk, rather than that nothing is related — in a window
  opened on a worktree, whose items the index files under the main repository,
  that is the common case. The cache key carries the repository root, since two
  roots in a multi-root window can share a relative path. This reverses an
  older rule that showed one row per checkout: a row in another checkout would
  open a file this window is not editing.
- **The uncommitted row counts what Review Changes skips.** The count includes
  untracked files (they are not committed), but *Review Changes* reviews the
  git diff, where a brand-new file does not appear. With only untracked files
  the command says so — *1 untracked file isn't in the diff. Stage it to make it
  eligible for review* (a staged secret or binary file is still skipped, and
  says so) — rather than the "no local changes" it said before the row made that
  case one click away.
- **The Your-branch row reads, never fetches.** `PR #142 · 5 comments left ·
  CI ✗` is built by `src/branch/context-row.ts` from the watcher's state and the
  handled marks through `leftCount`, the view's own count, and rides the
  uncached git signal, so it costs no round trip. It is shown only when the
  watcher's `repoRoot` and `branch` match the ones the Git section is showing:
  the watcher's tick is async, and right after a checkout it still holds the
  old branch's answer. A watcher change or a handled mark calls
  `branchChanged()`, a recollect debounced at the editor tier that invalidates
  nothing. The panel receives a pre-digested `BranchRowInput`, not
  `BranchState`, so `src/context/` does not depend on the watcher's internals.
- **Rows that act: the real-editor pass** (2026-12-09, v0.29.0, Gateway 12.3.0)
  drove every row by mouse and keyboard: a problem row put the cursor on the
  diagnostic's column and opened Quick Fix with the Nimbus entries first; the
  branch, PR and Sources rows focused their views; the uncommitted row and *Safe
  to deploy?* (pre-filled with the branch) reached the gate's modal; the PR row
  read `PR #150 · 8 comments left · CI ✓` beside the view's *8 of 8 left*, and
  marking a thread handled or unhandled moved it to 7 and back with no editor
  change — the one trigger no unit test covers. It found the untracked-only
  message above. Not driven: a multi-root window. The second round of rows
  (History, Related, Sources) was driven on 2026-12-14 against Gateway 12.7.4:
  a Related code row opened its file at the symbol, once `symbolLine` above
  fixed it landing on the excerpt's start, and a Sources row revealed its own
  connector.
- **Height is VS Code's decision, not the manifest's.** `initialSize` and
  `visibility: "collapsed"` were added and measured inert on clean
  `--user-data-dir` profiles, then reverted: a webview view placed first in its
  container already opens at full height, and no manifest default can rewrite a
  layout a profile has already stored.

## Your branch

The branch watcher (`src/branch/watcher.ts`) turns "the branch I am on" into
one `BranchState` that the view, the status-bar item and the notifier all read.
The decisions it rests on:

- **Local reads only.** A tick is `items.resolve` for the PR and for the latest
  CI run, `index.queryItems` for that run's conclusion, and `items.reviews` for
  the PR's comments — all against the local index. Nothing reaches a forge or a
  model, so none of it is gated, and the data is exactly as fresh as the
  connectors' last sync. Every surface says *checked* (when the extension last
  read the index) or *updated* (the run's own `modified_at`, when it last
  changed), never "now" — and never *synced*, since neither is the time the
  connector synced.
- **Cadence.** A tick runs when the connection changes (which also clears the
  *Gateway too old* / *reviews forbidden* latch and re-baselines the notifier),
  when the git API first resolves or opens a repository, when a repository's
  branch or its chosen remote's fetch URL changes — `onDidChange` fires on every
  working-tree update, so `src/activation/branch-live.ts` compares those two values before
  ticking — on an active-editor change that lands in a different repository
  (or while the watcher is idle), on a `nimbus.branch.*` setting change,
  on *Refresh*, after *Sync Branch Now*, and on a timer: 60 s while the run is
  `running`, 5 min otherwise. Ticks for the same repository and branch coalesce;
  a result for a branch the user has since left is dropped. The watcher
  publishes (`onChange`) only when the state changed (`checkedAt` aside), and
  separately signals every completed tick (`onTick`): the view and the
  status-bar item re-render on that, so their *checked* / *updated* ages move
  even when nothing else did, while the notifier stays on `onChange`. A read
  failure that was not superseded also goes to the connection manager's
  `noteTransportFailure`, like the other polls, so a dead socket reconnects.
- **The build is a push, not a run.** One push starts several workflow runs
  (CI, CodeQL, a CLA check, a title lint), all `ci_run` candidates of the same
  branch, and `items.resolve`'s `match` is just one of them — a real check found
  it was the CLA run on a branch and CodeQL on `main`. So `chooseRun`
  (`src/branch/ci.ts`) reads the branch's candidates in the newest one's
  service — a branch lookup lists at most 5 — one `queryItems` per distinct
  `modified_at` with
  `sinceMs = untilMs` (`limit: 50`) — never one window spanning them, since
  `queryItems` has no repository filter and other repositories' runs in between
  fill the page — matching each candidate's `id` against `indexPrimaryKey` (the
  composite `service:external_id`; `IndexedItem.id` is only the bare external
  id), and keeps the runs on the commit of the newest run that names one
  (`rawMeta.headSha`): on `main` the newest runs were skipped CLA runs a bot's
  PR comment had set off, which must not hide the merge's build. When all 5
  are on that commit the push may have more runs than the lookup listed, so
  the 10 minutes before the oldest are paged through (`limit: 100`, at most 5
  pages) for runs whose `rawMeta.headSha` and `rawMeta.repo` match — the only
  repository filter there is. The build's
  conclusion is the worst among them — `failure`, then `running`, then
  `cancelled`, then `success` — and the run carrying it is the one shown,
  linked and notified about. A conclusion the extension does not recognise
  (`skipped`, `neutral`) is left out unless nothing else is known, which reads
  `unknown`: never final, so never a notification. Without a `headSha` (a
  Gateway or client that predates it) the newest run stands alone. No workflow
  is named: which one is "the build" differs per repository, and a failed CLA
  or lint run is a red push on the forge too. `rawMeta` reaches the editor only
  from `@nimbus-dev/client` 0.24.1: 0.24.0's validator dropped it, so every
  real run read `unknown` while the unit tests, whose fake returned `rawMeta`,
  passed.
- **Draft state is GitHub's, read like a run's conclusion.** `RefCandidate` has
  no draft flag, so `draft.ts` reads the PR's own item with one
  `index.queryItems` at exactly its `modified_at` and takes `rawMeta.draft` —
  only the Gateway's GitHub connector stores it, so the read runs only for a
  GitHub remote. A missing flag is unknown, never *ready*. The watcher caches one
  entry, keyed on the PR's id and `modified_at` (converting a draft updates the
  PR), cleared on reconnect; a failed draft read is logged, not cached, and
  never fails the tick. *draft* is not shown on a closed or merged PR, since
  GitHub keeps the flag on a closed draft.
- **No automatic sync.** `connectorSync` runs only from *Sync Branch Now*. It
  resolves when a sync *starts*, so the command polls `connectorStatus` every
  2 s, for at most 60 s, until the connector stops syncing or its `lastSyncAt`
  advances (when the baseline `connectorStatus` read failed there is nothing to
  compare against, so only the status counts), then ticks; past the bound it ticks anyway and says which
  connectors are still syncing. Which connectors: the PR's and the run's,
  deduplicated, plus the forge's CI companion (`github` → `github_actions`)
  when no run has been seen and that companion is configured — configured
  meaning not `not_configured`, since `connectorListStatus` lists every known
  service.
- **Third-party data.** PR, run and comment URLs open only when they parse as
  `http:` or `https:`; a comment's path opens only when it is relative, has no
  `..` and resolves inside the repository (`src/branch/safety.ts`). `openUrl`
  re-parses the link it is handed. The walkthrough's commands take only a
  thread key, looked up in the current snapshot, so no command trusts a path or
  URL from its arguments. The notifier ignores a
  state carrying a read error, so a failed first read never becomes the
  baseline that makes the next good read announce an old run.

- **Which repository.** The one containing the active file (`repoContaining`).
  When focus moves to an untitled, virtual or diff editor the watcher keeps the
  last repository it resolved, since `repoContaining` cannot choose among
  several without a file. The first repository is the fallback only when none
  has been resolved yet (at startup, or while the active file sits outside
  every repository) or the remembered one has since closed; either can happen
  with an editor open.
- **An older Gateway is a state, not an error.** A `-32601` from `items.resolve`
  or `items.reviews` (a Gateway before Phase 8.5) latches *this Gateway is too
  old for Your branch*, and `ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT` (a connection
  that did not declare `editor`) its own state; the watcher stops polling until
  the next reconnect clears the latch.
- **Threads, not comments.** An entry with no `inReplyTo` is a thread root; a
  reply follows its chain up to the root, and replies nest in the card, not as
  rows. A reply whose parent is outside the returned window (the newest 500)
  roots a thread of its own, and a chain that loops makes the starting entry its
  own root, so nothing is dropped. A comment carries no link to the review it
  belongs to and the client gives no current-user identity, so a row names its
  author, never "you", and shows no verdict: verdicts appear once, on the
  *Reviews* row, as each reviewer's latest review.

**What it does not do, and the shapes it rejected.** It never posts a reply or
resolves a thread: no Gateway call writes to a forge for the editor (that waits
on the Gateway's platform layer, roadmap *N19*), and the owner chose *draft and
hand off* over integrating the GitHub Pull Requests extension. It cannot know
whether the forge marked a thread resolved (the Gateway does not record it;
GitHub exposes it only over GraphQL), so the local mark is *handled* and never
claims more. CI is a run's overall conclusion only; the index holds no step
progress. On a branch with no indexed PR it does not call `itemsFetch`, which
needs a URL the branch does not have; *Sync Branch Now* is the remedy. Two other
shapes were weighed and rejected: putting the whole surface inside the ambient
context panel (the walkthrough would work only while the panel is open, the
panel is per-file while this is per-PR, and every action would cross the
webview allowlist), and native comment threads through the Comments API (every
comment would show twice beside the GitHub Pull Requests extension, and its
reply box implies posting). A host-side watcher was needed either way, because
the panel collects nothing while hidden and the build notification must not
depend on it.

### The review walkthrough

*Next* / *Previous Review Comment* step through the PR's review threads in the
editor: the file opens, the line is selected and highlighted, and a hover card
shows the thread. The decisions:

- **A two-part hover.** One `MarkdownString` has one trust level, and the card
  mixes reviewer text — untrusted, third-party — with command links. So
  everything a reviewer wrote (names, paths, bodies, replies) goes into an
  untrusted part through `appendText`, which escapes it: a body carrying
  `[x](command:…)` renders as text, never a link. The actions part holds only
  links built from constants plus the thread key, and is trusted for exactly
  the walkthrough's commands (`isTrusted: { enabledCommands }`), with HTML off.
- **Handled is local.** *Mark handled* writes to `workspaceState`, keyed by
  service, PR and thread root; it is never sent anywhere and never claims the
  forge's resolved state — the word is *handled*. The mark stores the thread's
  entry ids (root and replies) and its last activity, both as **the clicked
  surface last showed it**: the walkthrough's card or fallback document, or the
  view's rows (`shown.ts`, looked up on the host by key — a card link carries no
  ids, since a forged partial list would hide a reply). The palette names no
  surface, so it takes whichever of the two showed the thread with the later
  activity: a reply already read in the tree must not re-open the thread the
  moment it is marked. Any entry not in that
  set re-opens the thread, shown as *new reply since you handled it*, however
  late the index picks it up and whatever its timestamp says — including one
  that lands between the card rendering and the click. A snapshot from a PR that
  is no longer current marks nothing. A deleted entry does not re-open. Marks
  stored before the id set existed hold only the last activity and keep the
  timestamp rule (newer re-opens); they are written back as the bare number
  they were, since every mark and unmark rewrites the PR's whole map. A stored
  entry that does not parse — an empty or over-long id list included — is
  dropped, so that thread reads as unmarked.
- **Show handled is workspace state, not a setting.** It is a view toggle, kept
  per workspace like the marks and mirrored to the `nimbus.branch.showingHandled`
  context key for the title-bar button.
- **No keybindings.** The commands are in the palette and the view; a default
  chord would collide with someone's, and is the user's to add.
- **No HEAD-SHA drift check.** A comment's line is from the PR's version of the
  file; `RefCandidate` carries no head SHA to compare against the checkout. The
  card says the line may have moved when the line was clamped, the buffer is
  dirty, or the file has staged or unstaged changes. The review actions' payload
  carries the same note on the same conditions — an unsaved edit is read off
  `workspace.textDocuments` (`dirty.ts`: `file`-scheme documents only, never a
  `git:` or diff side), never the disk — except the clamp, which the code
  excerpt reports for itself.
- **Conversation threads open as read-only source.** A thread with no file (or
  whose path is refused, or missing from the checkout) opens as a read-only
  plain-text document (`Review thread.txt`), never markdown — no rendered
  preview and no markdown link provider over a reviewer's words, a deliberate
  departure from the design's wording for the same trust reason as the hover —
  plus a Quick Pick of the card's actions.
- **Bots get their own group, last.** A thread whose root author is a
  `<name>[bot]` account (CodeRabbit, Sonar, Dependabot) goes into a *Bots* group
  after the people's file groups and *Conversation*, its row naming the file
  since it left the file group, and the walkthrough reaches the bots only after
  every person's thread. Nothing is hidden or uncounted: a bot's inline note can
  be a real finding, and the count, the marks and *Next* all still include it.
  A person's reply does not move a bot's thread; only the root author counts.
- **The blame hover yields.** Exactly where the review card answers — the
  active step's line — the blame peek makes no call; on any other line, or once
  the step moves on or is cleared (a branch or PR change, or the thread leaving
  the index), blame answers as before. Closing the step's editor drops only the
  highlight, not the step: reopen the file and the card is still on that line.

### The review actions

*Suggest a fix* and *Draft reply* (`src/branch/review-context.ts` for the
payload, `review-commands.ts` for the commands) are the one place *Your branch*
reaches a model, under the gate's `"review"` kind with one skip key for both.
The decisions:

- **The thread is quoted, never obeyed.** The PR title and the thread go in one
  block introduced as third-party text, fenced with backticks one longer than
  the longest run inside it, so a reviewer's own fence cannot close it. Paths
  that land in a header have their control characters flattened.
- **12,000 characters a thread, newest replies kept.** Over the budget, the root
  and the newest replies that fit stay, and a note between them counts the
  older ones dropped; a root longer than the budget is cut and every reply
  dropped. A reply answers the latest point, so that is what survives.
- **A fix replaces eleven whole lines.** The comment line and five either side
  are sent as their own block — "the lines to replace" — inside forty-one lines
  of context, and the reply is spliced over exactly those lines. A reviewer's
  point rarely fits one line; letting the model rewrite all forty-one invites
  unrelated edits. The model is never asked to count lines inside the context.
- **A fix needs a line anchor.** Only a thread on a line of a path inside the
  repository (`stepAnchor` → `line`), and not an `isSecretPath` one, offers
  *Suggest a fix* on its card and its row (`contextValue` gains `.fixable`);
  the palette refuses anything else with a message. A file-level or
  conversation thread can still be answered with *Draft reply*.
- **Nothing a reviewer names is read unchecked.** Every read goes through
  `stepAnchor` (`safeRepoPath`); a refused path is never read and never named
  in a prompt or the manifest. An `isSecretPath` file is never read for a
  payload (*Suggest a fix* refuses; *Draft reply* sends the path only, and the
  preview says *possible secret · code not sent*); a file containing a NUL is
  treated as binary the same way. VS Code will not open a binary file as text,
  so a NUL check on the text never sees one in a real editor: when the editor
  refuses a file, its first 8,000 bytes are read from disk for a NUL (git's
  own test), and the step, the refusal and the preview say *binary* rather
  than *not in your checkout* or *could not be read*. `safeRepoPath` checks the path as written, so
  before any read both the file and the repository root are resolved through
  `realpath`: a symlink leading out of the repository is refused, and the
  resolved path is checked with `isSecretPath` too.
- **The diff is checked against the file.** As with the diagnostic *Suggest a
  fix*, the file is read before the request and again after the reply, and a
  change in between refuses the diff. A context that had to be truncated
  refuses too, since the region to replace might have been cut. The reply must
  carry a fenced block, closed by a fence at least as long as its opener (so a
  fence inside the code does not end it); prose alone opens no diff. The block
  is always spliced over the region — never treated as a whole-file rewrite,
  since the model never saw the whole file. In a CRLF file
  the reply is converted to CRLF, including the `\r` the replaced region ends
  with.
- **Draft and hand off.** The draft opens as an untitled Markdown buffer named
  for the reviewer, and *Copy and open on GitHub* (the label follows the
  forge) copies it and opens the comment, or the PR, only if the link is
  http(s). Nothing is posted by the extension.
- **A model call may take two minutes.** `@nimbus-dev/client`'s transport
  gives up on any request after 30 s, and `agentInvoke` then took no timeout of
  its own, so a slow model reply failed even though the Gateway was fine: a cold
  local model sits near that line, and the Gateway's cloud fallback took 94 s.
  The one knob is `requestTimeoutMs` for the whole connection, so
  `openEditorClient` sets it (#153): 120 s at first, now 135 s, so that the
  Gateway's refusal of an unanswered 120 s approval prompt arrives before the
  client gives up. The cost is that a Gateway that hangs,
  rather than closes, makes any request take that long to fail. A second
  connection only for model calls was rejected as more lifecycle code to work
  around a missing option; the clean fix is a per-call timeout in the client
  (which `agentInvoke` now takes, as `timeoutMs`).

### The real-editor pass

*Your branch* was driven end to end on 2026-12-08 in an Extension Development
Host (Antigravity IDE 1.107, a fresh profile) against Gateway 12.3.0 and a
throwaway fixture PR (#148, since closed). It confirmed `rawMeta.conclusion` on
real `ci_run` items, the view and the status-bar item, *Sync Branch Now*,
stepping, the hover card's trust split (an injected `command:` link and HTML in
a reviewer's body stayed text), the file-less thread's read-only document and
Quick Pick, handled marks and their re-opening, the drift note on an unsaved
edit, the `"review"` gate's modal and *Show full text*, a cancel sending
nothing, the fix diff leaving the file untouched, and the draft's *Copy and
open* copying the edited text. It found, and #152 / #153 fixed:

- **A relabelled row lost its expansion.** Without a `TreeItem.id`, VS Code
  keys a row by its label and position, and *Comments (N of M left)* changes
  with every mark, so marking a thread collapsed the group. `SidebarItem`
  gained an optional `id`, forwarded by `toTreeItem`; every *Your branch* group
  and thread row carries a stable one.
- **The build said its state twice.** The Gateway's run title already ends
  ` — success`; `runTitle` drops a trailing ` — <run state>` (only known state
  words, so any other dash in a title stays).
- **A bot row previewed `<!-- … -->`.** The preview is now the first line with
  text past any HTML comments.
- **The 30 s timeout** above.

A second pass the same day, on a fixture PR (#156) with threads on a
secret-named file, a binary file, a file the local checkout turned into a
symlink leading out of the repository, and an old indexed line, drove the rest:
the build-finished notification (a run seen *running*, then final), the blame
hover yielding on the step's line only and answering there again once the step
moved on, and all three refusals (no code from any of the three files reached
a payload). It found three more, fixed in #157: the running title's
` (in_progress)` suffix, which `runTitle` now drops too; the notification
repeating the title's state; and a binary file described as missing or
unreadable (the `looksBinary` read above).

Still not driven: GitLab and Bitbucket remotes, whose `metadata.repo` forms are
unconfirmed against a live index.

The Phase 1 polish (the draft label, handled marks as entry-id sets, the
unsaved-edit drift note) was driven on 2026-12-14 against Gateway 12.7.4: a
non-draft PR showed no draft label, marking a thread handled took the count
from *5 of 5 left* to *4 of 5*, and an unsaved edit put *may have moved* on the
walkthrough card. Two shapes were rejected for it: asking for `draft` on
`RefCandidate` (a client release for one word), and tightening the handled
timestamp rule instead of storing ids (the client exposes no per-entry index
time, and no timestamp closes the render-to-click race). Not driven: a draft
converted to ready, and a new reply re-opening a handled thread.

## Services and the deploy check

The catalog (`servicesList`) and the deploy check (`deployPreflight`) are
model-free reads of the local index, so, like *Your branch*, they sit outside
the pre-flight gate; `test/unit/egress-choke-point.test.ts` keeps `src/services/`
and `src/context/` from reaching a gated call. `src/activation/service-caches.ts` builds one
`CatalogCache` and one `DeployCheckCache` and hands them to the context panel,
the blame hover, *Your branch* and the *Who owns this?* flow.

- **The ambient owner comes from the catalog, not the brief.** The panel's
  *Service* section and the hover line read `servicesList` and match a service
  to the repository by URN (`github:acme/pay`, compared case-insensitively,
  declared services first). The forge is read from the repository itself
  (`forgeOfRepository`): looking the root up as a file inside a repository
  found nothing, so until the F5 pass of 2026-12-15 the section always said the
  repository was not in the catalog. The `ownership` brief can run model
  synthesis on the Gateway, so it would be gated, slow and wrong for something
  that runs on every cursor move; it stays an explicit command (*Who owns
  this?*), which the section's rows run bare.
- **The *Service* signal is uncached in the panel's controller** (`cacheKey`
  returns `undefined`). The controller's LRU has no TTL, and the two caches
  already own freshness and in-flight coalescing; a third would pin a stale
  verdict. Rows are capped at five, deploy checks at three, a catalog cut at
  1,000 says so, and an owner list that is empty says why from `codeowners`
  (*owner unknown — CODEOWNERS fetch failed*), never "unowned".
- **The blame hover has three parts, one `MarkdownString` each.** The blame
  facts, then the `Why? →` link, then the `Service: … · owners: …` line. Only
  the link part is trusted, for `nimbus.brief.why` alone
  (`isTrusted: { enabledCommands }`). The other two quote other people (commit
  authors and subjects, pull request and ticket labels and addresses, service
  ids and owners from `catalog-info.yaml`, Backstage and CODEOWNERS), so they
  are escaped and not trusted, and HTML is off in all three. The line is read
  synchronously from the catalog's `peek()`; a cold cache adds nothing and
  starts a background fill for the next hover, so a hover never waits on the
  Gateway for it.
- **Only `declared` services reach `deployPreflight`.** The Gateway refuses
  any other id with `-32602`. The catalog's `declared` comes from the index
  and can lag `nimbus.toml`, so a `-32602` is expected: it is cached for the
  TTL as *not configured for deploy checks* rather than retried on every
  render. Any other failure is not cached.
- **The *Deploy check* group in *Your branch*** has a stable id so a refresh
  does not collapse it, and loads its children on expand (the Workflows
  pattern). While an expired catalog refills, the group keeps the last list
  known for that repository, so it does not vanish and reappear every five
  minutes. Its rows open `nimbus.branch.openDeployCheck` (hidden from the
  palette), which re-reads the check through the cache and trusts nothing from
  the row but two strings.
- **An older Gateway is not an error.** A Gateway without `services.list`
  answers `-32601` (method not found, read from the JSON-RPC code, never the
  message). The catalog cache latches that as `unsupported` until a reconnect
  or *Refresh Services*, so it is asked once rather than on every panel
  collection, hover and *Your branch* render; the panel says *This Gateway has
  no service catalog* as a plain, settled row, and the hover and *Your branch*
  show nothing. Any other failure backs off for 30 s before the next call, and
  the panel's row says *Couldn't read the service catalog* — the RPC message
  goes to the log, not the row.
- **Reconnect and refresh.** The catalog, deploy-check and flags caches
  belong to the Gateway that produced them, so a reconnect clears all three
  beside `resubscribe()` — the read, the `unsupported` latch, the failure
  backoff — and *Your branch*'s last-known service lists with them, so a new
  Gateway never shows the old one's services; *Nimbus: Refresh Services* does
  the same and refreshes *Your branch* and the panel.
- **Rejected: parsing CODEOWNERS in the extension.** The Gateway already
  fetches CODEOWNERS and judges it (`codeowners` says whether it was read), and
  a second parser here would disagree with it on edge cases. The catalog also
  maps services to repositories, not paths, so in a monorepo the *Service*
  section and the hover line show every service the repository holds, and only
  the *Who owns this?* brief narrows to the path. That is the catalog's
  granularity, not a bug to fix in the editor.
- **Rejected: fetching the deploy check inside the *Your branch* watcher.** The
  watcher's state machine is the most intricate code in the repository, and the
  check needs nothing it holds except the branch name. A small cache keyed on
  service and branch, read by both *Your branch* and the panel, keeps the two
  apart; *Sync Branch Now* and the view's refresh invalidate the branch's
  entries.
- **There is no way to choose a service by hand for the deploy check.** When
  the repository maps to no declared service, no group and no row appear, and
  *Safe to deploy?* remains the answer until the catalog knows the repository.
  A setting or picker was left out on purpose: a deploy verdict for a service
  the repository does not map to would be worse than none.

## Before you merge (PR 1)

Pre-review, the deploy-risk block and IaC drift are model-free reads of the
local index, so, like the catalog, they sit outside the pre-flight gate.

- **Deploy risk lives in the existing deploy-check cache.** The `risk` field
  rides the same `deployPreflight` result, so there is no new RPC and no new
  cache. The one-line verdict's escalation case keys on
  `risk.verdict_escalated === true`, not on "warn with every count zero" (a gap
  beside an escalation used to hide the risk); an advisory `elevated` or `high`
  appends `· advisory risk <level>`, `low` and unknown add nothing, and the
  verdict stays first. A factor with `known: false` reads *couldn't tell*
  whatever its level. `why` and every `evidence` string are Gateway text that
  can carry item titles, so they are escaped.
- **Pre-review renders the structured `brief`, not the Gateway's markdown.**
  The Gateway's markdown is written for a terminal; the structured form lets
  every field go through the escaper its surface needs, links go only through
  `safeExternalUrl`, and a past review's body — the owner's words, but
  Markdown written for a forge — is stripped of control, format and separator
  characters, escaped line by line and cut at 1,200 characters. The command
  ignores its tree-item argument, awaits `watcher.tick()` and reads the
  target from `watcher.fresh()` — the published state only if it was read for
  the branch current now — so a command run after a branch switch never
  pre-reviews the previous branch. A tick superseded by a further switch
  resolves without publishing, so the command ticks at most three times and
  otherwise says *the branch changed while reading — try again*. With no indexed
  PR it offers *Pre-review This Branch* (below) and *Sync Branch Now*, or only
  the sync on a Gateway older than 12.14.0.
- **Pre-reviewing a branch that has no pull request**
  (`src/branch/draft-prereview.ts`, `draft-files.ts`; Gateway 12.14.0,
  `DRAFT_PREREVIEW_VERSION`). The version is checked before the offer, because
  an older Gateway refuses a `draft` with the same `-32602` it uses for a pull
  request it cannot find, and again on the client that sends it. The base is
  picked as *Draft Pull Request Description* picks it (`src/scm/pick-base.ts`,
  shared). The repository is the base remote's, so a fork's branch is judged by
  its parent's merged history. Only committed changes are read, and the tab says
  when there are others.
- **The file list is whole or not sent.** The Gateway judges a companion file
  absent when its path is missing, so a cut list would invent findings: over 300
  paths or 131,072 characters stops with a message. A rename sends both paths.
- **The size is optional.** VS Code's Git API has no line counts, so they are
  counted from each file's diff, four at a time, for at most 50 files and never
  with a rename (its one-path diff reads as a whole new file). A failed count
  leaves the size out rather than losing the pre-review.
- **`ERR_` token rule.** A `-32000` is told apart only by its documented
  `ERR_…` token (the error's `code` string, else the message's leading token),
  never by matching message text; `-32601` is read from the JSON-RPC code. The
  forbidden-client, owner-only and no-runner tokens are latched in a per-connection
  `UnsupportedLatch` (`src/rpc-errors.ts`), cleared on reconnect with the
  catalog caches; any other `-32000` is not latched and offers Retry.
- **Shared rendering rules.** Gateway text reaches four surfaces: Markdown prose
  (`escapeInline`), Markdown inline code (`inlineCode(oneLine(s))`, never
  hand-written backticks), plain-text notifications and Quick Pick labels
  (`oneLine`, whose backslashes stay literal), and context-panel rows (the plain
  string; the webview's `escapeHtml` is the escape). `gapsFooter` now escapes
  `detail` and `remediation`, which changes every brief's footer.
- **IaC drift matches a file to a workdir by normalised directory.** The host
  `realpath`s the file's directory (the Gateway stores the canonical
  spelling); both sides become `/`-separated with no trailing slash, and on
  Windows lower-cased. An exact match wins, else the longest proper ancestor
  (so a module under an approved root is covered, and `/infra/prod2` does not
  match `/infra/prod`), labelled *in approved workdir*; a relative workdir is
  ignored. The directory is captured with the snapshot (`fileDir`), not read
  from the live editor later, because a later read races editor switches and
  the controller's `refresh()` replays the last snapshot.
- **The signal must not exist on other files.** `SignalSpec.applies` makes the
  controller skip a signal entirely — no slot, no *Loading…*, no fetch — and a
  `suppressWhenEmpty` spec's disconnected placeholder is suppressed too, so a
  non-Terraform file never shows an *Infrastructure drift* heading. The cache
  (5-minute TTL, coalesced, epoch-fenced, 30 s failure backoff; an ordinary
  and a fresh read can overlap, so a completed read — success or failure — is
  applied only if it started after the last one applied) is cleared on
  reconnect and clears only its own latch key; *Show IaC Drift* always reads
  fresh and then recollects the panel. Commands in the tab (`nimbus iac drift`,
  `accept-drift`) are text to copy, never run, and are withheld for a workdir a
  shell could misread — including any `\\` (a UNC path), which a POSIX shell
  reads as one `\` inside double quotes.
- **Why pre-review renders the structured brief (the image).** Besides being
  written for a terminal, the Gateway's markdown carries past review bodies as
  Markdown the extension did not escape, and a remote image in one would be
  fetched by the tab's preview. Every field of the brief goes through the
  escaper its surface needs instead.
- **Pre-review is offered from the watcher's state, never from a row that runs
  it.** A *Your branch* row that ran it on every refresh would read up to 400
  past pull requests on each tick for a result the user may never open. So it
  is a palette command and an action on the pull-request row, both reading the
  watcher; no row carries the URL.
- **IaC drift has no status-bar item and no check command.** The bar already
  carries the connection, the egress badge and the build, a scheduled check
  already raises an OS notification, and a finding is about a directory, which
  the context panel shows in context. `iac.driftCheck` and `iac.acceptDrift`
  are CLI-only on the Gateway and not typed in the client, so the editor shows
  the `nimbus iac` commands as text and runs nothing; accepting drift needs a
  person typing at a terminal.
- **A `clean` finding is shown.** On a Terraform file, "no drift as of 3 h ago"
  is the answer, not noise. The row is suppressed only when the file is not
  Terraform, no approved workdir matches, there are no findings, the read
  failed, or the Gateway latched the method unsupported. An older Gateway is a
  state the panel does not repeat on every Terraform file; the command says it.

## Before you merge (PR 2)

Pre-mortem an Epic and the index secret scan. The first writes on the Gateway
and reaches a model; the second reaches no model and writes nothing.

### Pre-mortem

- **An always-prompt category, not a skippable kind.** The `premortem` agent
  *writes*: it proposes watchers and the Gateway stores a paused watcher row per
  proposal, with no consent prompt. A modal that offered *Always send here*
  would let one click authorise that write for the workspace, every time, so
  the kind lives in `ALWAYS_PROMPT_KINDS` in `gate.ts`, outside
  `skippableKind()`: *Send* and *Show full text* only, no skip is read even if
  one was stored, trusted workspace or not.
- **`effects`, not `omissions`.** `EgressMeta.effects` lists what the call does
  beyond sending text and is rendered first, before the payload, and is never
  elided or counted as files; `omissions` describe what was *left out* of a
  payload, which is a different claim. `EgressMeta.title` overrides the modal's
  default title so it names the action. The confirmation says it writes.
- **The client is resolved after Send.** `gatePremortem` awaits the
  gate's check before it resolves the live client, as Quick Ask does, so a
  cancel starts nothing and a reconnect during the preview sends through the
  new client.
- **Params are exactly `{ epicRef }`.** Never `services` (a service list would
  be a second thing the user had not been asked about), and never the flag that
  re-proposes watchers: it first deletes the epic's tombstones, so it would
  re-create watchers the owner deleted on purpose. A plain re-send duplicates
  nothing, since each proposal comes back `created`, `already_present` or
  `suppressed`, which is why *Retry* is offered after the timeout. Nothing
  re-sends after a successful write, and the 2-minute timeout's message says
  watchers may already exist, because the Gateway can finish a call the editor
  stopped waiting for.
- **Failures.** A `-32602` or an `AgentBriefError` shows the Gateway's own
  message and offers no Retry. An unsupported tracker is not an error: it
  comes back as a brief with `epic: null`, and the tab says the tracker is not
  covered and nothing was analysed. Any other failure offers Retry, and the
  timeout's message says watchers may already exist. Retry exists only before
  a successful write; once the call has succeeded nothing can re-send.
- **It asks for an epic, not the branch, and is palette only.**
  `agents.premortem` takes an epic reference (a Jira key, `jira:KEY`,
  `linear:<ref>` or a `linear.app` URL); a branch means nothing to it. The
  command is deliberately absent from `BRIEF_CATALOG`, so the Agents view, the
  context panel's offers and the editor menus never offer it: an ambient or
  one-click entry to a call that writes is what the owner's ruling excludes.
  The last epic used in this workspace is remembered in `workspaceState` and
  nothing else is.
- **Why not the `"brief"` kind, and why not a new skippable one.** Under
  `"brief"`, an *Always send Agent Briefs here* given for the read-only briefs
  would silently authorise a call that writes. A new skippable kind was ruled
  out by the owner: no *Always send here* for a write. Only an always-prompt
  category fits. The Gateway does not ledger a brief made by an editor-kind
  connection, so this preview is the only record the user gets of what the call
  may do.
- **`services` is never sent because it decides what is written.** The Gateway
  derives one service per repository the epic's child pull requests touch, and
  the services in force decide which watchers are created. Overriding them from
  the open repository would both narrow the analysis and change the writes. A
  new epic with no linked pull requests therefore proposes nothing, which is a
  Gateway ask in `docs/ROADMAP.md`.
- **Not `contain`.** The briefs' shared failure handler needs a `BriefId` from
  the catalog and offers *Retry* on every error, including ones a retry cannot
  fix, so the pre-mortem has its own handler. A `-32601` is latched and said
  before the preview, so no preview is shown for a call that cannot run.

### Secret scan

- **The index, not the working tree.** `securityScan` reads the excerpts the
  Gateway indexed as of the last sync, so a secret added since is not found and
  one removed since may still be. Every surface says so.
- **A modal that warns, when the Gateway pauses.** Before 12.14.0 the scan runs
  synchronously and the Gateway serves nothing else until it finishes; cancel
  is inert there, and the modal says so. From 12.14.0 (`FOLDER_SCAN_VERSION`,
  through the shared per-client version gate) the scan runs in slices, so the
  modal says it can be cancelled instead. An unreadable version counts as older:
  a needless warning is better than a missing one. A Gateway that acknowledges before finishing returns a handle
  whose `done` has not settled, and only then is a Cancel offered. That
  detection by *whether `done` already settled* was kept over the version check:
  it asks the Gateway what it did rather than guessing from a number. The
  timeout is 10 minutes from the scan's start, since a large index is slow.
  The client's `timeoutMs` bounds only the start reply; after acknowledgement
  `done` waits on the job's terminal event, which an open connection may never
  deliver, so the editor races `done` against what is left of those 10 minutes.
  On expiry it sends a best-effort cancel, says it stopped waiting, releases
  the one-scan lock and opens no tab. A Cancel's reply never extends the wait.
  A stopped scan with no findings says it stopped and found nothing *in the
  items it checked*, never that the scope is clean.
- **Scope.** *Code only*, one source, or everything — never `extended`, which
  widens the scan beyond what the picker described.
- **`context_snippet` is dropped at arrival.** The Gateway's snippet is
  surrounding text around the secret, which is more of the user's code than the
  finding needs. It is removed when the outcome is received, so it cannot be
  shown, logged or kept by a later change; only the redacted match is shown.
  The log gets counts.
- **Findings in a tab, not the Problems panel.** At most 500, in a read-only
  tab. *Go to Secret Finding…* after a scan with none says so in a message (or
  that the stopped scan found none) rather than opening an empty pick. Problems
  entries would also surface the model-backed lightbulb actions on those lines
  (owner ruling), which is the opposite of the point.
- **Locating a code finding.** A finding names a service and an external id.
  `locate.ts` finds the item with a typed `queryItems` by service, type and the
  finding's modified time (verified on Gateway 12.7.4 on 2026-12-14: delta
  0 ms), reading `rawMeta.file`, `repoRoot` and `excerptStartLine`. A finding is
  called *changed* only when the lookup read every page without it; one the
  five-page cap cut short stays *not looked up*. `rawMeta` is read through local structural types, as `src/branch/ci.ts` does.
- **Opening is untrusted-data handling.** `rawMeta` is index data: the path
  goes through `safeRepoPath`, then `realpath` containment in a workspace
  folder, and the check runs again at the click, since a symlink can be
  swapped between scan and click. The scan-time answer only orders the picker:
  every code finding is resolved again at the click, so a repository added to
  the window since the scan opens without another scan. A secret-named file **is** openable here:
  most other surfaces refuse one because they would *send* it; this one only
  opens it in the user's own editor, and taking them to it is the point.
- **The line.** From 12.14.0 a finding carries its match's own line, and the tab
  says *line N*. Without one (an older Gateway, or an item whose excerpt start
  is unknown) it falls back to `excerptStartLine`, where the indexed excerpt
  starts, and says *near line N*. The path always comes from the lookup above.
- **The scope is a source or a folder.** `service` is a connector id
  (`filesystem`), not a catalog service, so the texts say *code (filesystem)*,
  the source, or *everything indexed*. *Scan This Folder* (12.14.0) sends one of
  the window's folders as `root` and shows only its name, never its path. An
  older Gateway ignores `root` and scans everything, so the outcome's echoed
  `root` decides the label: without it the result is shown as *everything
  indexed*. A folder scan that finished with 0 items says that nothing from the
  folder is indexed, since *no likely secrets* would read as clean.
- **One scan per index.** 12.14.0 refuses a second scan while one runs, from any
  client; that is said as information, not as a failed scan.
- **The 10-minute timeout, and why not the default or none.** On 12.7.4 the
  reply cannot arrive before the scan ends, so the connection's 135 s default
  would give up on a large index and lose a result the Gateway still computes
  and audits. `0` would wait forever behind a notification the user cannot
  dismiss. Ten minutes is far beyond a regex pass over short excerpts, so
  reaching it means something is wrong.
- **Rejected ways to locate a finding.** Parsing the item's `external_id`
  (`sym:<rk>:<relNorm>:<name>:<kind>`) was rejected: it is an internal key
  format, and the path and the name can both contain `:`. Searching the file on
  disk for the text around the match was rejected: it would need
  `context_snippet`, which is never touched. A typed `queryItems` lookup of the
  item's `rawMeta` was kept: typed, no raw SQL, bounded (at most 50 calls per
  scan, four at a time).
- **Not a Cancel that only stops waiting.** At 12.7.4 nothing stops the scan,
  so a button that abandons the wait would read as *stop* and be untrue. Cancel
  exists only when the job id arrived while the scan was still running.
- **Nothing is kept past the window.** The last outcome (findings, scope, time)
  is held in memory only and dropped on reload; it is never written to
  `workspaceState`, a file or the log, which gets counts and no match, snippet
  or title. Allowlisting a finding is an edit to `nimbus.toml`'s `[security]`,
  not an RPC, so the tab shows each fingerprint and the key to add it to.
  `agents.security`, the ranked scanner-findings brief, is a different method
  that the Gateway refuses to an `editor` connection, and it is not used.
- **Why a finding stays a plain tab entry even when openable.** Each finding
  opens through its own re-check at the click; the scan-time answer only orders
  the picker, with unopenable entries after a separator and their reason in
  `detail`, since a Quick Pick item cannot be disabled.

## Know the code you're reading

Three briefs and a feature-flag surface, the second half of Phase 5.

- **Service and term are their own contexts.** *Decisions here* and *What
  changed lately?* take a `service` context, *What does this mean?* a `term`
  one (`BriefContext`), so the sidebar and the panel offer them bare and the
  command asks. The service pick lists the active file's repository's services
  first, then every other, then *All services*, which sends `{}` — the
  Gateway reads that as every service. With no catalog, only *All services* is
  offered. A glossary term is 1–64 characters on a single line with no control
  characters (`isGlossaryTerm`); a single-line selection that qualifies is
  used as is, since selecting it was the question; an empty answer means the
  whole glossary.
- **The manifest is `inputs`, not files.** None of the three sends a file, so
  `files` is empty and the service or term is listed as an `input`, and the
  gate previews exactly that. All three run under the existing `"brief"` kind
  and its *Always send here*.
- **Flags are declared-only.** `flagsList({ service })` is refused with
  `-32602` for a service the Gateway does not know, so the hover and the
  command only ask for `declared` services of the file's repository. A
  `-32602` is cached for the TTL as empty, as is a result carrying a `note`
  (the service binds no flags); other failures are not cached. 500 is the
  Gateway's maximum `limit`, so a service with more flags shows the first 500
  in provider-then-key order.
- **The hover matches the segment under the cursor.** The word is widened over
  `-`, `.` and `:`; the whole word is tried first, then only the
  `.`/`:`-delimited segment the cursor is in, so `config.flags.new-nav`
  finds `new-nav` but a neighbouring segment does not. Each flag is listed
  under its key **and** its bare name, the part after the key's last `:`:
  every provider keys a flag with a prefix (`<project>:<flag>` for
  LaunchDarkly, Flagsmith and Unleash, `<kind>:<id>` for Statsig) while code
  names only the flag, so a map of keys alone never matched a word in a real
  file (the F5 round of 2026-12-15, on an Unleash flag `default:codeLens`). A
  name two projects share lists both flags. One match is read with
  `flagsShow("<provider>:<key>")` (a bare key can be ambiguous; the provider
  prefix cannot). The hover is a single **untrusted** `MarkdownString`: keys,
  titles, environments and URLs come from a flag provider, so they are
  escaped with `escapeInline` and linked only through `safeExternalUrl`.
  `nimbus.flags.showHover` turns it off. It reaches no model, so it is outside
  the gate; a reconnect or *Refresh Services* clears the flags cache beside the
  catalog's.
- **`Show Feature Flags…` always offers *All flags*,** even with an empty or
  unreachable catalog, since that call needs no service. The tab reports the
  Gateway's counts, lists stale flags first, and when `matched` exceeds what
  came back says that only 500 of N are shown in the Gateway's order, so the
  stale rows may be fewer than the report counts. The Gateway's `note` is
  shown, escaped. `-32602` for a picked service becomes a plain message.
- **The ownership path is repository-relative.** *Who owns this?* has its own
  `repoFile` context: it takes no argument, reads the active editor, and sends
  the path relative to the root of the git repository containing the file
  (falling back to the workspace-relative ref outside a repository). The
  Gateway resolves a relative path by probing its configured roots, and the
  root `nimbus init` registers is the repository root, so a workspace-relative
  path misses when the workspace is a subfolder of the repository. The command
  carries no path from a row or an offer, which is also why the panel offers it
  bare.
- **The hover looks a word up locally; it never calls `flagsShow` per word.**
  `flagsList` is read once per declared service of the file's repository and
  cached, and the hovered word is matched against that map. `flagsShow` runs
  only for a word that matched exactly one flag; a key two providers share is
  rendered from the two `FlagView`s already in hand, since `flagsShow` refuses
  a bare key shared by two providers (`ERR_FLAGS_AMBIGUOUS`). Guessing flag
  keys from naming patterns was rejected for the same reason the lookup is
  local: only keys the index returned are matched. `envStates` is shown per
  environment only when it is a flat record of string or boolean values, and is
  otherwise left out, because its shape depends on the provider.

## Trust you can see

The rest of the record a cautious user wants in the editor rather than the
CLI: the egress ledger moving as it moves, what they approved and refused,
what the agent did in a session, whether the audit chain is intact, and why a
search came back empty. Every read here is the Gateway's own audit, egress or
diagnostics store and reaches no model, so none of it goes through the
pre-flight gate; `test/unit/egress-choke-point.test.ts` keeps `src/audit/` and
`src/connection/` off `.agentInvoke` / `.askStream`. The rule throughout is to
quote the Gateway's record, say plainly where it is partial, and never imply
more than it holds — so there is no view that looks live while missing rows,
no filter claiming a precision the Gateway does not have, and no
troubleshooter that hangs on the half-broken Gateway it is opened for.

### The live egress ledger

- **Additive subscription.** `subscribeEgressAppended` lives in `resubscribe()`
  beside `subscribeHitl` and `subscribeConnectorConfigChanged`, torn down and
  re-attached the same way. A Gateway that never sends the event changes
  nothing: the existing poll keeps its cadence. `egressView` is created before
  `resubscribe()` runs, the TDZ ordering `connectorsView` already follows.
- **Coalesced to two reads a second.** Events feed a 500 ms trailing debouncer
  holding the latest `headId`; the Gateway already coalesces into 250 ms
  windows. The debouncer is cancelled on every transition away from
  `connected`, so a burst never fires against a client that is gone. Each fire
  re-reads the badge through `pollEgressBadge()` (the event carries a row id,
  not the head hash the badge shows; `egressPollSeq` supersedes an overlapping
  read) and calls `egressView.appendLatest(headId)`.
- **The view holds its rows.** `src/sidebar/egress-view.ts` keeps the rows it
  last showed and a monotonic `loadSeq`, bumped by every refresh, connection
  change and fetch; a stale fetch is discarded. A refresh is a full
  load of the **newest** 200 rows. `egressList` returns rows oldest first, so
  `{ limit: 200 }` alone returned the ledger's first 200 rows — on a real
  12.7.4 install, four months old out of 37,000, which also made every append
  read come back full and reload (found in the F5 round of 2026-12-14).
  `readNewest` reads `{ since: now − window, limit: 500 }` over widening
  windows (5 min, 1 h, 1 d, 7 d, 30 d, 365 d, then the whole ledger, and a
  window reaching past the epoch is the whole ledger) until one holds 200
  rows, and keeps the 200 highest ids. A window that comes back at the
  500-row cap was cut off at its *old* end, so it is never shown as is: it is
  halved toward the last window that held too few, up to 12 times, until one
  fits. If none does (thousands of rows inside one step, or one millisecond),
  the narrowest overflowing window's rows are joined to the complete smaller
  window's: the smaller window's newest rows show, but of a burst too dense to
  split only its oldest 500 come back, the most an oldest-first read allows.
  The read is 500 rows, not the 5,000 the Gateway allows: the client refuses
  any reply line over 1 MB and then drops the **whole connection**, failing
  every other call in flight. A row is about 220 bytes with its summary capped
  at 256 on the Gateway, so 5,000 rows passed 1 MB on a real ledger with a busy
  day of syncs (the F5 round of 2026-12-15: Audit, Sessions, Incidents and the
  catalog all failed with *Message exceeds 1MB line limit*). The client cannot
  fail only that call: the wire spec (`framing.md` §7, nimbus-sdk) makes an
  oversized frame terminal for the stream on purpose, and forbids the sender
  from writing one (§6), so the fix is a Gateway ask. No row count is a
  hard bound, since the Gateway cuts a summary at 256 characters, not bytes, and
  leaves some uncut; at 500 a reply passes 1 MB only if rows average over 2 KB.
  Never an empty view for a ledger with rows. The limit is clamped to 499, the most a complete window can
  hold, and a load superseded by a refresh stops reading. `appendLatest` does nothing until the view has
  loaded on this connection (a view nobody opened costs no reads), reloads in
  full when its cache is empty, and otherwise reads `egressList { since:
  max(0, newest − 5,000 ms), limit: 200 }`, merges by `id`, sorts by **`id`
  descending** — the chain's append order, immune to clock steps — and caps at
  200. `newest` is the timestamp of the highest-id row, not the largest
  timestamp, which a clock step back would push later. The 5 s overlap absorbs
  a small clock step; a read returning `limit` rows or more (a gap is
  possible), or one that does not contain `headId`, falls back to a full
  reload. A failed append read changes nothing on screen, logs at warn and
  notes a transport failure; a failed full load leaves the view unloaded, so
  an error row is never merged over, and marks it failed, so the next append
  reloads in full rather than waiting on a load nobody asked for.
- **No new setting.** The badge's live update follows
  `nimbus.egress.showStatusBarBadge`; the view always follows.
- **Rejected: a full reload per event.** Simpler, but it re-reads 200 rows up
  to twice a second during a burst.

### Approval history

*Show Approval History…* (`src/audit/approvals.ts`, `commands.ts`) asks for a
window (24 hours, 7 days, 30 days, all time) and a decision (all, approved,
rejected, approved by a standing rule), then reads `auditConsentHistory` 100 at
a time up to 1,000, under a cancellable *Reading approval history…*; cancelling
stops before the next page and shows nothing.

- **Paging trusts nothing it does not have to.** It stops at the cap, on
  `hasMore` false, on a `null` cursor, on an empty page, or when the cursor did
  not move strictly downward — a misbehaving Gateway cannot loop it. A stop
  other than the cap while `hasMore` is still true says *The Gateway's paging
  stopped early; older decisions were not checked.*
- **Metadata only, and it says so.** The Gateway returns the decision, not the
  action's contents, and the document's header says exactly that. Every table
  cell goes through the shared inline escaper, including the decision and
  `answerSource`, which come from closed sets: an unexpected value is shown
  escaped, not trusted. A `null` `answerSource` reads *unknown*.
- **The cap note is honest both ways.** *Showing the newest 1,000 decisions;
  the Gateway holds more* appears only when the last page read still had
  `hasMore`; exactly 1,000 with nothing more gets no note.

### Tool calls: a session, a file, or recent

*Show Tool Calls…* (`src/audit/tool-calls.ts`, `commands.ts`) takes a session
from a Sessions row (group `2_view@3`), or from the palette a scope: the
current chat session (when there is one), *A session…* (the session commands'
own `pickSession`, extracted rather than copied), *Calls mentioning this file*,
or *All recent calls* (one page of 100).

- **A session id is never empty.** `sessionId: ""` is the Gateway's filter for
  calls with *no* session, so an empty id is refused before any read. A
  session reads up to 500 calls, 100 a page.
- **Paging assumes no order.** The client does not document which way
  tool-call pages run, so nothing here assumes one: paging continues while
  `hasMore` is true, the cursor is not `null`, the page is not empty and the
  cursor (`<calledAt>:<id>`) has not been sent before, and the document sorts
  calls itself, by `calledAt` then `id`, newest first. The session cap note
  therefore reads *Showing the first 500 calls the Gateway returned; it holds
  more.* rather than claiming the newest. A stop other than `hasMore` false or
  the cap is an early stop, said in the header (*The Gateway's paging stopped
  early; older calls were not checked.*) and in the no-match message.
  **Rejected:** requiring each cursor to move strictly older, which an
  ascending Gateway would have cut off after one page.
- **The file scope is a labelled text match.** `auditToolCalls` cannot filter
  by file. So the scope reads the last 7 days (1,000 a page, up to 2,000) and
  keeps a call when some **string leaf** of its recorded `params` — walked
  recursively, not a substring of `JSON.stringify`, which doubles Windows
  backslashes — contains the file's repo-relative or absolute path as a whole
  path, `\` normalised to `/` and case-folded on Windows and macOS. Neither
  neighbour of the match may be a path character (`[A-Za-z0-9._-]`), so
  `a.ts` matches neither `data.ts` nor `a.tsx`; and the relative form may not
  follow a `/`, so `src/a.ts` does not match `/home/u/other/src/a.ts`. The
  path in the scope line is collapsed to one line before it is quoted. The scope line says
  *a text match, not a Gateway filter*. The basename alone is not matched: too
  loose. Calls whose params were `null` or the Gateway's truncation sentinel (a
  plain object whose only key is `truncated: true`) cannot be matched; their
  count and a hit cap appear in the header **and** in the no-match message, so
  a partial scan never reads as a clean negative.
- **Only a file the scope can name.** The scope is offered only for a `file:`
  document inside workspace folder 0 (`src/audit/active-file.ts`): pure string
  containment with a real path boundary, case-insensitive on win32 and darwin,
  refusing an empty relative path or one with a `..` segment. It reads the
  document's `fileName`, since `TextEditorLike`'s `uri` carries only a scheme.
- **The document shows what the Gateway recorded, after its own redaction**,
  and says so. Params are pretty-printed and clamped to 4,000 characters,
  `resultEnvelope` to 2,000, each with a *clamped* note; every fence is one
  backtick longer than the longest run inside it (the session export's rule),
  and `toolId`, `service`, `status` and the short session id go through the
  inline escaper. The tab title's scope has `?`, `#`, `/`, `\`, `%` and
  control characters replaced, since they would break the virtual-document URI.
- **One failure, one report.** The *A session…* list is read through
  `readSessions` in `src/activation/sidebar-views.ts`, the bare `sessionList` read, not
  `loadSessions`: the latter logs and notes a transport failure itself for the
  Sessions view, and the audit command's own error mapping would then report
  the same failure twice.
- **Rejected: the basename, or asking the Gateway.** A basename match is too
  loose and the Gateway has no file filter; a path match over the redacted
  params, labelled as one, was chosen.

### The audit chain

- **Summary row.** The Audit view's first row reads `<total> actions`, with
  the outcome counts as its description in the wording the rows already use (a
  zero count omitted, an unknown outcome key appended in the same form) and the
  top 10 services in its tooltip. `auditGetSummary` runs in parallel with
  `auditList`; a failed summary read omits the row and logs at debug, and the
  list still shows. A total of 0 omits the row. The row has no command.
- **Verify is the whole chain.** *Verify Audit Chain* calls `auditVerify({
  full: true })` under a non-cancellable progress notification. The default
  incremental verify is faster but advances a watermark on the Gateway, so the
  editor would change what the next CLI verify checks; the full verify is
  idempotent. **Rejected:** the incremental verify, for that reason. A break
  reads *Audit chain broke at row <id>: <reason>.*, with `?` and no reason
  when the Gateway gives none, mirroring *Verify Egress Ledger*.

### Shared rules

- **Documents, not views.** Approval history and tool calls open as read-only
  Markdown through the existing `openReadonlyJson` opener. **Rejected:** two
  more tree views in an already crowded container, for lists people
  read once and search; a document can be searched, saved and diffed.
- **One Markdown escaper.** `src/markdown-text.ts` holds the fence rule
  (`fenceFor`), an inline code span built on it, and one inline escaper that
  collapses whitespace runs, strips the characters `stripControls` replaces, then backslash-escapes
  `` \ ` * _ [ ] < > ! # | `` and a leading list marker (`-`, `+`, `N.`,
  `N)`). `src/sessions/text.ts` imports them, so the session export's title
  escape gained `|` and `N)`.
- **Errors.** Every command first says *Nimbus: not connected to the Gateway.*
  before any prompt. A `-32601` reads *this Gateway can't <verb> — update
  Nimbus*; anything else, including `ERR_AUDIT_FORBIDDEN_CLIENT` (shown as the
  Gateway's own message), reads *couldn't <verb>: <message>* and logs at warn.
  `noteTransportFailure` runs only for an error that is not a JSON-RPC reply,
  since a reply proves the transport alive.
- **No new settings.**

### Troubleshooter: index health

The connection troubleshooter's modal carries the index's health as its
`detail` (`src/connection/index-health.ts`, pure). Decisions:

- **Every read is bounded.** The ping is raced against 3 s (a timeout is a
  failed ping, *timed out after 3 s*); only after it succeeds do `diagSnapshot`
  and `diagGetVersion` run, in parallel, each against 3 s, with `indexMetrics`
  (3 s) as the fallback for a failed snapshot. Each read is optional — a
  missing method, a rejection or a timeout drops its lines and logs at debug —
  so the modal opens in about 9 s at worst, never the client's 135 s.
- **What it says.** One line always (items, sources with at least one item,
  embedding coverage, size), then a warning each for an empty index, coverage
  under 50 % (the percentage rounded down, so 49.6 never reads as 50), no sync
  in 24 hours (naming the newest, or *No source has synced yet*, skipped on an
  empty index), and pending consent requests — answered in
  the editor *or in the Nimbus CLI*, since against Gateway 7.1.0 the editor
  never receives them — and an info line when p95 search latency is over 2 s.
  A warning raises a connected report from `info` to `warn`; an empty or stale
  index adds *Show Connectors*. The stale-sync warning also fires when every
  connector is paused or disabled, or syncs on an interval over 24 hours; that
  is accepted, since the metrics carry no interval or pause state to tell the
  cases apart. The empty-index line quotes *"nimbus init"* rather than using
  backticks: the modal detail is plain text. The headline is unchanged, except that the
  version gains its 7-character commit when `diagGetVersion` gives one.
- **`formatBytes` keeps bytes as `B` below 1,024** (`512 B`, not `0.5 KB`),
  then base 1024 with one decimal up to GB; a value that one decimal would
  round to 1024.0 moves up a unit (`1.0 MB`, not `1024.0 KB`). A near-empty index reads as what
  it is.
- **Counts agree in number** (`1 source`, `1 consent request is`), where the
  spec's template wrote the plural.
- **An empty search points here.** In Search, only when the query parsed
  cleanly, no filter is active, the caller set no `emptyText` of its own and
  the Gateway returned no rows at all — not rows an `exclude` removed, which is
  *Find related* — the empty row reads *No results — "Nimbus: Troubleshoot
  Connection" shows the index's health.* Every other empty state keeps its
  text.

### The real-editor pass

The trust surfaces were driven on 2026-12-14 against Gateway 12.7.4: *Show
Approval History…*, *Show Tool Calls…*, *Verify Audit Chain*, the
troubleshooter's index health, and the Egress view showing the newest rows and
appending live. It found the oldest-first `egressList` read described under
*The view holds its rows*.

## The approvals queue, read-only

Outside agents that talk to Nimbus over MCP can propose a write (a GitHub
comment, a Jira change). It waits in the Gateway's approvals queue until a
person approves it at a terminal, and the agent is usually blocked until then.
The owner's goal was to **notice that something is waiting at all**; reading a
proposal closely comes second.

- **What the Gateway offers.** `approvals.list` (no parameters, oldest first,
  at most 200) and `approvals.get` serve an `editor` connection;
  `approvals.approve` and `approvals.decline` refuse it, and approve accepts
  only a person at a terminal (`--yes` and scripts are refused). The editor
  never names either method, and `test/unit/egress-choke-point-features.test.ts` fails
  if any file under `src/` does.
- **Both reads write, once per proposal.** Before answering, the Gateway marks
  every overdue proposal `expired` and writes an audit row for each. The update
  matches only rows still `proposed`, so a proposal expires once: polling adds
  no rows. The CLI's own reads do the same.
- **Status bar plus a notification (owner's pick).** A status-bar item alone is
  missed; a notification alone leaves no trace. The item (`$(inbox) N waiting`,
  `200+` at the Gateway's cap) shows only while something waits; a notification
  fires once per new proposal. The first read after connecting never notifies
  one by one: it gives one summary of what is already waiting, so a reconnect
  does not bring a storm, and several new proposals in one read share one
  notice. Seen ids live in memory only, so after a reload a proposal still
  waiting earns that one summary line again.
- **Every minute, on connect and on focus.** Faster than the on-call chip's 5
  minutes because an agent is blocked until the owner answers, and the read is
  a small local query. Polling runs while either setting is on: the
  notification needs the reads with the item hidden. With notifications off
  the tracker still observes, so turning them on later replays nothing.
- **`approvals.changed` (client 0.29.0).** The Gateway sends a count and the
  earliest expiry after each queue change, to `cli`, `ui` and `editor` only.
  The editor re-reads on it, debounced 500 ms, and does not trust the count it
  carries: the list is what renders. No version is guessed: the first event on
  a connection proves the Gateway sends them, and only then does the poll slow
  from a minute to ten; a new connection starts fast again. A lapse sends no
  event, so every successful read also schedules one read 1 s after the
  earliest waiting proposal's `expiresAt` (none past six hours; the poll covers
  those), replacing the last schedule. Disconnecting drops both timers.
- **Gateway errors.** A capture error arrives as JSON-RPC `-32001` with its
  `ERR_*` token in the error's `data.code`, never in `code` or the message, so
  `approvalsErrorToken` reads the data first. `ERR_CAPTURE_FORBIDDEN_CLIENT`
  latches like a missing method until reconnect: it cannot change sooner.
- **A finished proposal resolves.** `approvals.get` returns a proposal that is
  no longer waiting, with its `state` (finished rows are kept 90 days); it
  rejects only for an unknown id or a capture that is not an action. So the
  editor checks `state` and the expiry itself: a finished one opens no tab and
  offers no command, says it was answered or expired and reopens the list once.
  Any other error is reported as itself, never as "answered".
- **Command text only.** The tab shows `nimbus approvals <id>` and its
  `--decline` form, only for an id in the Gateway's form (`cap_` plus 32 hex
  digits), so nothing a shell could misread is ever offered. *Copy Approve
  Command* copies it; *Open in Terminal* types it into a `Nimbus` terminal
  without running it (the agent-kit hint's helper), so the person presses Enter
  and answers the Gateway's own prompt. Not offered in Restricted Mode.
- **Agent text is third-party.** `label`, `summary` and `inputLines` are the
  agent's. One line, clamped and with `$(` escaped in the item, the
  notification and the pick; escaped or fenced in the tab; never logged.
  `labelSource` says whether the agent or the agent kit supplied the label,
  never that anyone verified it.
- **Rejected: an Approvals view, and a group in the Audit view.** A view would
  be an eleventh in the container doing what the item and the notification
  already do. Audit is a record of what happened; pending items would blur it,
  and approval history already covers decisions.
- **The quick menu** gains *Show waiting approvals* and a toggle for the
  notifications, as it has one for the lenses. The item setting stays in
  Settings: the item already hides itself when nothing waits.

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
(`nimbus.contextView`, see *The `src/context/` cadence* above); an **Incidents** view
(`nimbus.incidentsView`, the tenth, after *Your branch*) with record, timeline
and findings tabs and the gated **On-call brief** (see *On call from the editor
(PR 2)* below); the **morning briefing**, **a tour of the index** and the
**people card**, three ungated local reads (see *Your team and your day (PR 2)*
below); the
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
Gateway 12.13.0 or later (see *Signed shares* below).

The **connector** surface is no longer blocked, and is now built — see
**Connectors** above and [connectors.md](./connectors.md). What it still
cannot do is show a registered MCP connector's command line (`commandLine` is
only an input; returning it is a Gateway ask in the roadmap, under *An ask of
the gateway*). The **workflow** family, by contrast, is built for
monitor + run + cancel (`src/workflows/`, above), and authoring
(`workflowSave` / `workflowDelete`) is built too (see *Workflow authoring*
below). See [ROADMAP.md](./ROADMAP.md).

## On call from the editor (PR 1)

The on-call chip, *Show Who Is On Call* and the shift handoff read `oncall.now`
and `oncall.handoff`, both local-index reads that reach no model and write
nothing, so they sit outside the pre-flight gate. Nothing in `src/oncall/` is
logged beyond counts and error messages: a read names people.

- **The chip is always shown while there is schedule data.** Owner ruling: it
  reads *On call* when you are, else the person on call (or *N on call*), else
  *Nobody on call* on a warning background; hidden when disconnected, on
  `no_data` / `no_match`, with the setting off, or when the Gateway has no
  `oncall.now`. Rejected: showing the chip only for your own shifts, which would
  make a quiet rotation and a missing one look the same. Only `none_on_call` may
  say *Nobody*; an `ok` result with no shifts reads *On call: no shift listed*.
  The warning background belongs to `none_on_call` alone; staleness is the
  `$(warning)` icon, so a stale source never looks like an empty rotation.
- **`maxAgeMs` over a TTL.** The cache takes `get({ maxAgeMs })` rather than
  `drift-cache`'s fixed TTL: the 5-minute timer and a connector-config change
  pass `0`, so jitter never lets a tick find a 299,998 ms-old entry and skip a
  cycle; focus passes 60 s; *Show Who Is On Call* passes `0` and ignores the
  backoff. Every caller joins a read already in flight, and an epoch fence drops
  a read that began before a reconnect.
- **The last good read, for an hour.** A failed read backs off 30 s and is not
  cached, but the chip keeps the last good read, marked with a warning and a
  *Could not refresh* line, for up to an hour (`ONCALL_STALE_MS`, the Gateway's
  own staleness line), then hides. A chip that vanished on one failure would
  look exactly like the rotation having gone away. The chip is re-evaluated on
  every tick, so the hour's end hides it on time.
- **`formatWallTime`.** A shift end or start is in the future, where *in 3 h*
  is worse than the clock time: later today reads `18:00`, tomorrow
  `tomorrow 09:00`, further out `Mon 21 Dec 09:00`; a past time falls back to
  the relative form. A tab adds the ISO instant (`formatTabTime`).
- **The editor's own sentence for an `explicit` window.** The Gateway's reason
  for a window the user chose names CLI flags, so for `basis: "explicit"` the
  tab says *You chose this window* (and that it ends now when no `until` was
  sent) instead of repeating it.
- **Records absent versus `no_records`.** `records` is absent when the Gateway
  is older than 12.1, which does not send it to the editor: absent reads *not
  part of this handoff — update the Nimbus Gateway*, whereas `no_records` is an
  answer and reads as one. The two are never merged into "no incidents".
- **Handoff windows.** *Show On-call Handoff* sends `{}` (your shift, else the
  last 12 hours); *…for…* picks 24 h / 3 d / 7 d / *Custom…* / *For one
  service…*. Custom asks *From* and *Until* (empty means now), sends them
  trimmed, and on a `-32602` reopens the box the Gateway's message names with
  that message leading the prompt as well as set as the validation error
  (an editor does not run `validateInput` on a box's initial value, so the
  validation text alone was never shown until the user typed), rather than
  guessing a time zone. A
  `-32601` latches `oncall.handoff` until reconnect.
- **`mdLink` moved.** The link renderer that `src/branch/prereview.ts` kept
  privately now lives in `src/markdown-text.ts` beside `proseLine` and
  `plainLine`, since the handoff is its second consumer.
- **Reconnect and refresh.** The on-call cache — read, latch, backoff, last good
  read — belongs to the Gateway that produced it, so a reconnect clears it, and
  *Nimbus: Refresh Services* clears it with the catalog, deploy-check, flags
  and IaC drift caches.
- **The handoff says only what it can prove about you.** `HandoffShiftSection`
  has no `youAreOnCall`, so the tab says *You were on call in this window.*
  when `mine` is non-empty and *You are on call now.* when an `onCallNow` entry
  is `isMe`. With neither, an `ok` shift section carries no you-or-not-you
  sentence at all: `onCallNow` is capped at 10 and cannot prove a negative. On
  `no_match` the tab renders the shift section and the list of configured
  services and nothing else, since the Gateway answers the shift without the
  service filter and the other sections would read as "nothing happened" when
  they were never asked.

## Who is on call, by service

The context panel's Service section, *Show Who Is On Call for…* and an
incident row ask `oncall.now({ service })` for one service. Like the chip, it
reads the local index, reaches no model and writes nothing, so it sits outside
the pre-flight gate. The owner's two moments are "something is going wrong"
and "a client needs a change fast", so the answer sits where they already are,
with no pick first.

- **A read per service, not the chip's answer regrouped.** Grouping the chip's
  unfiltered shifts by their `serviceIds` / `serviceNames` was rejected: it sees
  only services PagerDuty links to a schedule, not the Gateway's own
  `[ci.service.<id>]` bindings, so many repositories would show nothing when
  there is an answer.
- **The cache.** `src/oncall/service-cache.ts`, beside the chip's: keyed by the
  exact string sent, 5-minute TTL, one read in flight per key, a 30 s backoff
  per key, at most 50 keys. It shares the chip's `oncall.now` latch, so both
  caches are cleared in the same place — on connect and *Refresh Services*
  (`dropServiceCaches`) and on disconnect, where the chip's own clear lifts the
  shared latch. The connection is checked before a stored read is reused. A
  `-32602` is logged there, once per read, since the panel's Service section is
  uncached and re-collected on every tick.
- **Exact and loose matches.** The Gateway's `resolvedVia` names the step that
  matched, not whether it matched by equality or containment (its
  `service_name` and `schedule_or_policy` steps fall back to "contains"). The
  editor decides: `binding` and `service_id` are exact; the other two are exact
  only when a returned shift (current or next) carries a name equal to the
  term, trimmed and case-insensitive. Anything else is **loose**, and is shown
  rather than hidden (the owner's pick), labelled with what it matched —
  `On call (schedule "Payroll primary"): Dana` — so a wrong match is visible at
  a glance; with no matching name to show it reads *loose match*. The
  Gateway's order (its `index/oncall-now-query.ts`): the first step that finds
  any shift wins — a `[ci.service.<id>]` binding whose id equals the term, a
  PagerDuty service id equal to it, a PagerDuty service name equal to or
  containing it, then a schedule or policy name equal to or containing it,
  all case-insensitive.
- **The panel line.** One sibling row after each of the first three services,
  counted apart from the deploy checks, awaited in `serviceSection` like them
  but for at most 2 s (`ONCALL_LINE_WAIT_MS`): a slow read leaves the line out
  and the section transient, and keeps filling its cache for the next tick, so
  a wedged Gateway cannot blank the owner rows until the client times out.
  `ok` reads *On call: <at most two names, then +N> (until <time>)* with
  *next: <name>*; `none_on_call` *Nobody on call for <service>* (a warning
  icon); `no_match` *No rotation matched to <service>*; a stale source adds
  *schedule data may be old*. `no_data`, an older Gateway, a disconnect and a
  `-32602` give no row — saying "no schedule" under every service is noise,
  and a `-32602` is the editor's bug, not news. Any other failure is a
  transient *Couldn't read who is on call*.
- **Names.** An e-mail-shaped or blank `userName` reads *someone (name not
  shown)*, in the panel and in both on-call tabs (the unfiltered tab gained
  this too); several such people read *N people (names not shown)* in the
  panel rather than collapsing into one; `userEmail` is never read. An unknown
  `resolvedVia` counts as loose in the tab as in the panel.
- **The incident entry.** A row whose `service` is a term the read accepts gets
  `.service` on its `contextValue`; the On-call brief's clause became a regex
  on `.pagerduty` so it still matches. The command is the palette's own
  *Show Who Is On Call for…*: the handler resolves the service from the view's
  last load by the row's id, never the payload, and a row no longer there falls
  through to the pick.

## Package history

*Show Package History…* (`nimbus.showPackageHistory`, `src/deps/`), from the
palette and a `package.json`'s editor menu: one `deps.auditHistory` read into
`Package history — <name>.md`. It reads the local index, reaches no model and
writes nothing, so it sits outside the pre-flight gate.

- **An input box, always.** Pre-filled with a selected name, else with the
  dependency on the cursor's line of a `package.json` (only inside a dependency
  section, so a script or `version` is never offered), else empty.
- **No service pick.** The Gateway answers for every repository it knows, at
  most 20, which is the question; narrowing it first was one step too many.
- **Rendered from the structure**, not the Gateway's Markdown. A span is how
  long a version was in the branch or manifest and is never called *deployed*;
  an incident within 7 days of an arrival is timing, not cause. Incidents that
  could not all be checked say so, and unknown is never written as none. The
  Gateway repeats a gap per version, so gaps are grouped by reason.
- **`react@18.2.0` is not an address.** The shared redaction would replace it,
  so an `@` followed by a three-part version is spared here.
- **Nothing found is a message, not a tab**, unless the Gateway names something
  it could not read; then the tab opens and says what.
- **Refusals.** `-32601` and `ERR_DEPS_FORBIDDEN_CLIENT` are latched until
  reconnect; any other failure is a fixed sentence with *Retry*. The Gateway's
  message is never shown or logged.

## Cost of a service

A line under each of the first three services in the context panel's Service
section, and *Show Cost of a Service…* (`nimbus.showCostFor`, `src/cost/`),
both from `cost.why`: the last 14 days against the 14 before, the spike day,
what moved and the deploys and flag changes near it. It reads the local
index, reaches no model and writes nothing, so it sits outside the pre-flight
gate. The moment it serves is "this service got more expensive — what
changed?", answered where the code is, without a billing console.

- **A panel line plus a tab.** A palette-only tab was rejected: nothing would
  say the cost had moved unless you thought to ask. A badge on the Deploy check
  row was rejected too: it mixes "is it safe to ship" with "what does it cost",
  and the deploy check is per service and branch while cost is per service.
- **The cache.** `src/cost/cache.ts`: keyed by target and period, a 30-minute
  TTL (cost lines arrive at most daily, but a sync can land mid-day), one read
  in flight per key, a 30 s backoff per key, at most 50 keys, the connection
  checked before a stored read is reused. A `-32602` — no cost line or rule
  names the target — is an answer, cached for the TTL; its message lists every
  product and service the Gateway knows, so it is logged at debug only and
  never shown. `-32601` and `ERR_COST_FORBIDDEN_CLIENT` (read from the error's
  `data.code` first) latch `cost.why` until reconnect, with distinct messages.
  It is cleared in `dropServiceCaches` and on disconnect, and a read that
  finishes after a clear asks again through the live client. A palette read is
  `uncached`: it never enters the map unless it is a report, so a run of typed
  typos cannot evict the panel's keys.
- **The panel line's timing.** The Service section is uncached in the
  controller and re-collected on every tick, so the cost reads start in the
  same `Promise.all` as the deploy checks and the on-call reads, each bounded
  at 2 s. A read still running then leaves the line out; when it lands, the
  cache's `onDidFill` asks the panel to re-collect, so the line shows without
  the next cursor move.
- **A deploy near the spike.** When the currency shown rose by 20 % or more, the
  line's detail names its spike day and one successful deploy within a day of it:
  the latest on the day, else the latest the day before, else the earliest the
  day after. The days are compared here and not read from `nearSpike`, which with
  several currencies is about the earliest spike of any of them. It says *deploy
  near it*, never *nearest* or *caused by*, and never that there was none: the
  Gateway returns at most ten deploys for each of three services. No pull-request
  title or author is shown.
- **The line.** The currency with the largest current amount, ties by code,
  then *+N more currencies*. `change` 0 reads *unchanged* (checked before a
  null percent, so nothing-both-periods is not "new"); a null percent with a
  current amount *new this period*. A rise of 20 % or more sets the row's
  icon id to `warning` — a threshold to revisit after use, not a setting — but
  the context panel draws no icons (`src/context/webview/render.ts`), so today
  nothing shows it: the percent is what the reader sees. A product can answer
  for a service's name (the Gateway prefers a product of the same name), so
  that line says `product "<name>"` rather than pass a product's spend off as
  the service's. `empty: true`, an empty `byCurrency`, an unknown name, an
  older Gateway and a disconnect give no row: "no cost lines" must never read
  as "costs nothing". Any other failure is a transient *Couldn't read the
  cost*. A catalog id the Gateway would refuse (blank, over 64 characters, a
  control or format character) is never sent.
- **The tab.** `Cost — <name>.md`, the extension's own Markdown from the typed
  report: per currency the comparison, the spike day, a partial-coverage
  sentence when either period has days without lines, the movers table and
  the unassigned cost; then per service the deploys (with *near the spike*
  and their pull requests), flag changes (their environments labelled as the
  flag's, not the ones that changed), owners, gaps, *not bound in
  nimbus.toml*, and how many services the Gateway did not read; then sources,
  exclusions, notes and attribution. Every Gateway string is escaped onto one
  line; a link is written only for a URL `safeExternalUrl` accepts. An owner
  or pull-request author that is e-mail-shaped, blank or unresolved reads
  *someone (name not shown)*, several *N people (names not shown)*, and an
  attribution line holding an address (it can name the user who ran a
  warehouse query) is replaced.
- **What stays at the terminal.** Writing a cost report and sending it to a
  channel; no file under `src/` names those methods, which
  `test/unit/egress-choke-point-features.test.ts` checks.

## On call from the editor (PR 2)

The Incidents view and its three tabs read `incident.list`, `incident.get`,
`incident.timeline` and `incident.findings`, the Gateway's own records, which
reach no model and write nothing, so they sit outside the pre-flight gate. The
On-call brief is the one model-backed part, and it is gated. `src/incidents/`
imports no `vscode`; the tree view is created in `src/activation/side-views.ts`.

- **The record is our header over the Gateway's Markdown, fenced.** The tab opens
  with a header built from `summary` (title, status, severity, source, times,
  the record and trigger-item ids, and a line when the triggering item has left
  the index), then the versions, then the command text, then the Gateway's
  `markdown` inside a `fenceFor` fence with the info string `markdown`
  (64,000 characters; the cascade's `markdown`, 8,000, under its own line).
  Owner ruling: **not live Markdown.** A stored record quotes titles, URLs and
  messages from PagerDuty, Sentry and chat, and rendered, its links and images
  would be clickable and fetched; a fence shows exactly what the Gateway
  stored. Rejected: rendering `record.record`, which the client types as
  unknown, so there is nothing checked to render from (a client ask in
  `docs/ROADMAP.md`). The cascade is read only as a string `markdown`; any
  other shape, or `{ status: "unavailable" }`, shows nothing.
- **Remediation is command text** (on Gateway 12.13.0 or later the record tab
  also lists proposals, read without storing: *Remediation proposals in the record tab*).
  Owner ruling. The Gateway **stores** each proposal row as it lists them, so a
  read that looked harmless would write on the Gateway from a tab opening. The
  record and timeline tabs instead show `nimbus incident remediate <id>` and its
  `--pick N --dry-run` form as two fenced `sh` lines (a fence, so a
  triple-click copies one command), for an id of the form `inc_` plus 16 hex
  digits; any other id shows a sentence and no command. The placeholder is a
  bare `N`, and the prose says to replace it: the earlier `<n>`, pasted
  unedited, made a shell read `<n> --dry-run` as redirections and create or
  overwrite a file named `--dry-run`. The editor never runs
  either. `egress-choke-point-features.test.ts` fails if `incident.proposals` is named
  outside `proposals-client.ts`, and `IncidentsClientLike` simply lacks it.
- **Two list reads, one status decided after the merge.** `incidentList({ open:
  true, limit: 200 })` guarantees every open record appears however many closed
  ones are newer; `incidentList({ limit: 50 })` supplies the recent closed
  ones; they merge by id. The reads answer separately (with nothing open, the
  first says `none` while the second says `ok`), so the load's status is
  decided once: either read failed or latched, and the whole load fails rather
  than half a list that looks complete; `no_data` only when both say it;
  `none` when the merge is empty. A last row says when the open read returned
  its 200. `unknown`-status records sit in *Recently closed* and read *status
  unknown*, never counted as open or closed.
- **The host holds the row map.** A row's command argument is only `{ id:
  "incident:<id>" }`; the view keeps a map from that id to the summary of its
  own last load, and `resolve` returns nothing for an id it did not produce, so
  a forged or stale argument cannot name a record. With no usable row the
  commands fall back to a Quick Pick over the last load (open first), loading
  first when there is none; *Pick an incident* is its placeholder. Rows have
  stable ids so a refresh does not collapse *Recently closed*.
- **The 2 s reuse.** A command that loads rows (`ensureLoaded`) asks the tree to
  render. For `RENDER_APPLIED_MS` (2 s) the tree shows that load instead of
  reading again, so what is on screen and what the row map holds are the same
  load; later, or after *Refresh*, it reads as usual. Loads take a sequence
  number and an older one landing late is dropped.
- **Refresh only while visible.** On connect, on *Refresh*, and every 5 minutes
  while the view is visible, from `onDidChangeVisibility` on the view
  `createTreeView` returns (a registered provider has no such event). Nothing
  polls while it is hidden or collapsed.
- **And when the Gateway says so.** `incident.assembled` (client 0.31.0) says a
  record was created or got a new version. A visible view re-reads once a burst
  has been quiet for 500 ms; a hidden one only remembers, and reads once when it
  is next shown. The event's payload is not used, so the two list reads stay the
  only source of rows, and it raises no notification. The 5-minute refresh stays:
  switching advisory mode sends no event, and an event can be missed.
- **A replaced client is not asked again.** A command remembers the client its
  incident came from. If the connection has been replaced by the time it reads,
  or a failed read's client is no longer the current one, it says *The Gateway
  connection changed while incidents were loading — try again.* and neither
  latches the failure nor re-sends the id to another Gateway. Only the read
  sits in the `try`, so a render or open failure is never offered *Retry* for a
  request that already succeeded. An `-32601` latches that method; the
  forbidden-client token (`ERR_INCIDENT_FORBIDDEN_CLIENT`) latches all four,
  both until reconnect; `ERR_INCIDENT_NOT_FOUND` says the Gateway prunes old
  records.
- **Wording the code chose.** The progress titles are *Reading the incident
  record…*, *…timeline…* and *…findings…*; a failed read is *Nimbus: could not
  read the incident record: …* with *Retry*. The timeline puts the Gateway's
  `notes` first, under *What this timeline may be missing:*, since they change
  how the rest reads. Findings are the open radar, 500, filtered by the
  extension case-insensitively on `service` when a row has one; a row without
  a service lists every finding and says why.
- **The brief's refusals, told apart.** Its own handler, not `contain`, which
  offers *Retry* on everything. The three `ERR_ONCALL_*` tokens are matched on
  the token alone, and the Gateway's message for them is logged and never
  shown, because it tells the user to pass `--incident`, a CLI flag the editor
  has not got. Each offers *Choose an Incident…*, which reopens the pick and
  sends again through the gate. With an `incidentId` sent, a
  `ERR_ONCALL_NO_ACTIVE_INCIDENT` reads *That incident is no longer in the
  Nimbus index.* (the incident was chosen, so "no active incident" would
  mislead); with a service, *No active incident on <service>…*; with `{}`, *No
  active incident is assigned to you…*. The identity warning
  names `me_person_id` under `[user]` and `"nimbus people list"` in **plain text**: a
  notification does not render Markdown, so backticks would show as backticks.
  A `-32601` latches `agents.oncall` and is said **before** the pick and the
  gate, so no preview is shown for a call that cannot run; a timeout says
  *did not answer within 2 minutes* with *Retry*.
- **The lazy client and the `"brief"` kind.** `gateOncallBrief` takes a
  `getClient` rather than a client, awaits the gate's check, and only then
  resolves the live one, as `gateCheckedAskStream` and the pre-mortem do, so a
  reconnect during the pick or the preview sends through the new client and
  `GatewayNotConnected` is reachable. Not an entry in `gateRawBriefs`, which
  captures one client. It sends under the existing `"brief"` kind (its skip key
  is the briefs'), with a 120 s timeout since the lanes plus a synthesis pass
  can outlast the client's 30 s default. The preview is
  `JSON.stringify(params, null, 2)`, exactly what is sent; `{}` adds an
  omission saying the Gateway may run `git config user.email` on its machine.
  `sinceMs` is never sent, and `incidentId` and `service` never together (each
  pick builds one shape).
- **The trigger item's id, not the record id.** `agents.oncall` takes the
  PagerDuty *item* id (`triggerItemId`); `incident.get` takes the record id.
  The row map therefore hands the brief `triggerItemId`, and only rows whose
  `triggerService` is `pagerduty` with a non-empty item id are offered the
  brief or listed in its pick (`contextValue` `nimbus.incident.pagerduty`). A
  row the map does not know falls back to the pick.
- **The brief renders from structure.** The Gateway's synthesis text is not
  used, as for every other brief. Freshness leads, because it qualifies
  everything below it, and always ends with *The incident's status is as
  PagerDuty last reported it to the index.* Sections: *Incident* (and why this
  one was chosen), *Who is on call*, the service-mapping line, *The last
  deploy before it opened* (always *Timing only — not shown to have caused the
  incident.*), *The change in it*, *Its CI run*, *Chat about the service*,
  *Earlier incidents*, then a cut-for-length line and the gaps footer. The
  on-call section reads `none_on_call` as *Nobody is on call for this service
  now, by the indexed schedules.* and `no_match` as *No indexed schedule covers
  this service.*; a shift has no start time or services in this shape, so a
  shift line carries a name (*you* for `isMe`), schedule or policy, level and
  *until* only. An unbound service says the deploy, change and CI lanes are
  empty by construction. People are counted, never listed, and every link goes
  through `safeExternalUrl`.
- **Not offered on the context panel.** The brief's `BriefContext` is
  `"incident"`: it needs an incident, a service or your identity, none of which
  is an editor path, and `offerFor` returns nothing for it, so the panel never
  offers it on every file.
- **Why a tenth view, and what was rejected.** Incidents are something a user
comes back to, so a Quick Pick alone was rejected; a group inside *Your branch*
  or the Agents view was rejected because neither is about incidents and each
  already has its own cadence. The palette commands still fall back to a Quick
  Pick when run without a row.
- **The brief's incident is picked, not typed.** Rejected: an input box for an
  item id. Nobody knows `pagerduty:Q1X2…` by heart, and the `inc_…` id they can
  see is the wrong one for `agents.oncall`. The pick is *Incidents assigned to
  me*, the open PagerDuty incidents from `incident.list`, then *A service…*.
- **No gate kind of its own for the brief.** Rejected, as for the team-day
  briefs: unlike the pre-mortem it writes nothing, and the no-parameter shape's
  `git config user.email` is a local read on the Gateway's machine, neither
  egress nor a write, which the preview already says.
- **Nothing here opens a terminal, even to type a command.** The agent-kit hint
  types its command without running it; the incident tabs do not even do that.
  `remediate` and `undo` are consent-gated actions that only a person at the
terminal may approve (the CLI refuses `--yes` on purpose), and the rest of the
owner-write family (`incident.investigate`, `assemble`, `remediate`, `dryRun`,
  `undo`, the runbooks, the advisory switch) is refused by the Gateway to an
  `editor` connection and not typed by the client. `egress-choke-point-features.test.ts`
  keeps `createTerminal` and `sendText` out of `src/incidents/`.

### Signed shares

A session can become a signed share — its transcript or tool-call recipe,
redacted, approved by the owner, signed by the Gateway, and written to a file,
POSTed to the configured HTTP sink, or sent to a federation peer. The editor
reads shares, verifies share files, and on Gateway 12.13.0 or later creates one
(`src/share/`).

- **Creating waited on the Gateway.** On 12.7.4 `share.create` blocked on an
  owner consent that the Gateway broadcast to every connection and that neither
  the editor, the CLI nor the desktop app answered, so a create waited out the
  120 s prompt and came back rejected; and `share.approvalRespond` took an
  answer from any connection. Nimbus#2483 (12.13.0) sends the request only to
  the connection that asked, lets an editor answer only its own, and requires
  an absolute file path; client 0.28.0 types the request and drops one from an
  older Gateway, which carries no `destination`. *Share a Session…* is offered
  only from 12.13.0 (`src/gateway-version.ts`: `diagGetVersion` once per client
  object, 3 s, a failure not cached, a prerelease or unparsable version counted
  as older).
- **It answers only its own request, even though the Gateway also checks.** A
  request matches when it arrives while this window's create is in flight and
  its session, kind, `file` sink and destination (the sent path, compared
  case-insensitively on Windows, or `null` for *keep only*) equal what was sent;
  only the first match is asked about, and any other request is never answered.
  The Gateway's ownership check is the second line, not the only one.
- **No late approval.** An answer is sent only while the create has not settled
  and the live client is still the one that sent it — checked at the answer, and
  again after *Show full preview*'s tab opens and before its second prompt. The
  create waits 150 s, past the Gateway's 120 s prompt, because the client's
  default 30 s would give up while an approval could still sign and write.
- **One at a time.** The lock is taken before the first pick and held until the
  call has settled and the modal has closed, so a second window prompt never
  stacks behind the first.
- **The modal is the preview.** It reaches no model, so it is outside the
  pre-flight gate; the Gateway's own consent shows the exact redacted body it
  will sign: the destination, the redaction set **counted**, the expiry, and
  1,500 characters of the body's string leaves, addresses replaced before the
  cut, the walk stopping at the cut. *Show full preview* is a fenced JSON tab,
  then a non-modal *Share* / *Don't share*; Cancel declines.
- **Only a file, or nothing.** The `peer` and `http` sinks reach outward and
  stay at the terminal for now. The save dialog's name is the title with path
  characters removed and `..` collapsed, `session` for an address; a non-`file:`
  location is refused. *Keep it in Nimbus only* signs and stores it and writes
  nowhere.
- **Fixed sentences.** `{ matched: false }`, a failed answer, a rejection (with
  *never reached the editor* when no request came), a `-32602`, the
  forbidden-client refusal (by `data.code` or the message prefix), and any other
  error — which may come after the share was already signed, so it points at
  *Show My Shares* — each read one sentence; no Gateway message is shown or
  logged. A failure after the connection changed says that and latches nothing.
- **Verify sends bytes, never a path.** `share.verify` would read a path or fetch
  a URL on the Gateway's side. The seam types only `{ bytesB64 }`; the editor
  reads the saved file (at most 2 MB) and says when the editor holds unsaved
  changes.
- **The tabs.** A share is the user's own conversation, a received one a peer's:
  each turn is fenced with addresses replaced, params and recipes are redacted
  JSON, each block is cut, and the tab stops between blocks so no fence is left
  open. The redaction set is counted, not listed — it is what was hidden. A
  received share opens with *not verified*: its origin is what it claims, and a
  signing key that differs from the claimed origin key is called out.
- **Not used:** replay (it runs the share's tool calls against the owner's
  connectors), prune (deletes), the public key (creates a keypair on its first
  call). Creating and the consent are named only in `create-client.ts`.

### Browsing extensions

*Search Nimbus Extensions…* and *Show Extension Registries* (`src/extensions/`)
read the Gateway's extension registries; installing stays at the terminal.

- **A pick and a tab, not a view.** There is no "list everything": every list is
  a search, and every search makes the Gateway download the registries' signed
  indexes. A view that refreshes on its own must never do that; a command the
  user runs can.
- **Outside the gate, but said out loud.** The gate is for content the editor
  sends towards a model. Here no model is reached and the query is matched on the
  Gateway; what leaves the machine is the Gateway's own request for a registry's
  index, recorded in its egress ledger — the same footing as *Fetch It Now*. The
  where-pick says so before the search, and the hits pick before the manifest
  fetch.
- **The install command.** `nimbus extension install <id>`, with
  `--registry <name>` only when `registryList` names that registry: the public
  registry is not listed, and the CLI resolves it as the bare default. No command
  for a blocked entry, and none for an id or registry name outside a strict
  allowlist. The tab says the CLI asks to trust the publisher key and approve the
  package.
- **Opaque JSON is fenced and redacted.** Permissions, access, evidence and
  provenance have no fixed shape, and a signer's identity can carry an e-mail
  address, so every e-mail-shaped string leaf (and key) is replaced before the
  JSON is printed, cut at 4,000 characters, and fenced.
- **Errors say little.** A registry's error text and a Gateway message can carry
  a URL; they are neither shown nor logged — the tab or message carries the
  `ERR_` token. The demo's `ERR_DEMO_FORBIDDEN` and a missing method latch the
  namespace until reconnect.

### Memory and tribal knowledge, read-only

Two palette commands open read-only tabs (`src/memory/`, `src/tribal/`): what
the Gateway remembers of past conversations (`memory.list`), and the question
clusters it has seen keep coming up in watched chat channels (`tribal.list`).

- **Tabs, not views.** Both are occasional whole-picture reads, and neither list
  changes often enough to watch; the container already holds ten views. Memory
  is also on the Sessions view's title menu, where someone thinking about past
  conversations will look.
- **Summaries are shown, redacted.** A metadata-only tab would not tell the user
  what is kept or what to forget. A summary is model-written text about the
  user's own conversations, so it is fenced (never live Markdown) and every
  e-mail address is replaced first — a word that is one, one hidden by an
  invisible character, and one spread with spaces around its `@` and dots.
  `redactAddresses` deliberately has no whole-text fallback: deleting every space
  of a paragraph makes `asked @dana about auth.ts` look like an address.
- **A question is one escaped line.** It is third-party chat text: one line,
  addresses replaced, cut at 300 characters, escaped.
- **One page of memory.** 500 memories, the client's maximum, sorted newest
  first in the tab; anything past it is counted and pointed at
  `nimbus memory list`, rather than paging a tab into megabytes.
- **Latches.** A demo Gateway (`ERR_MEMORY_UNAVAILABLE`), a refused connection
  kind (`ERR_MEMORY_FORBIDDEN_CLIENT`) and a missing method change only with a
  restart or reconnect, so each is latched; the first is information, not a
  warning. Tribal knowledge answers `-32601` when `[tribal] enabled` is off, which
  needs a Gateway restart to change, so it is latched too, checked before the
  status pick. The tokens are read from the error's `data.code` first
  (`rpcDataToken`, now shared with the standing approvals).
- **Writes stay at the terminal.** `memory.forget` is served to `cli` and `ui`
  connections only and is not typed; the tribal writes are not typed either. The
  memory tab shows `nimbus memory forget <id>` as text to copy.

### The Raw SQL panel

*Run SQL on the Local Index…* (`src/sql/`).

- **The rule it revisits.** `querySql(` was banned from `src/` so that no
  feature depends on the index's schema. That still holds: the user writes the
  SQL, the extension never does, and the guard test now pins the one call site
  (`src/sql/client.ts`) and its one importer.
- **The Gateway's guard, and what the editor adds.** The Gateway runs one
  `SELECT`/`WITH` on a read-only connection in a worker, refuses write
  keywords anywhere (even in a string — the editor says so when it refuses),
  allows only read-only pragma functions, and stops at 30 s. It has no row
  cap, so the editor wraps the statement in `SELECT * FROM (…) LIMIT 501`
  after its own scan has checked there is exactly one statement, outside
  quotes and comments, starting with `SELECT` or `WITH`, with every comment,
  quote and bracket closed — an unclosed `/*` would swallow the wrapper's
  `) LIMIT` and let every row through. A SQLite error comes back as `-32603`
  carrying SQLite's message, which is shown.
- **What the tab shows.** This reads everything the typed views filter —
  message bodies, people, pinned approval values — so the tab says so first.
  Addresses are replaced in every cell and header; each cell is one line, cut
  at 200; a BLOB reads `(blob)`. Neither the SQL nor any error message is
  logged.
- **Restricted Mode.** An editor's SQL only pre-fills the input box, so a
  `.sql` file a repository ships never runs without being confirmed. The input
  box is one line and drops line breaks, so the pre-fill is flattened first:
  a `--` comment becomes `/* … */`, whitespace one space.
- **Not done:** a grid, a schema browser, saved queries.

### Compare agents

*Compare Agents…* (`src/compare/`, `gateRawFanOut` in `gated-client.ts`).

- **One preview, always.** The text every agent receives is shown once, with
  every agent named and the number of requests stated; the kind `"compare"`
  joins the pre-mortem's always-prompt set, so up to four model calls a click
  are never silent. N modals for N agents was rejected.
- **One client, parallel, each on its own.** The client is resolved after the
  preview; the calls run in parallel with a 120 s timeout; one failing does not
  hide the others. `agentInvoke` takes no signal, so a cancel stops the
  *waiting* — the message says the requests may still finish.
- **Model output is fenced.** Each answer is shown in a fence sized past its
  own backticks, with line controls stripped and cut at 20,000 characters, so
  it cannot add headings, links or a fake section. A failure is a fixed
  sentence by class; the Gateway's message may echo the prompt and is never
  shown or logged.
- **Restricted Mode.** `nimbus.agents` is a restricted configuration: a
  repository's settings cannot pick where the question goes.
- **Each answer says who gave it.** Since 12.12.0 the Gateway applies
  `agent.invoke`'s `agent` for its own three agents, answers any other name as
  its default, and reports `agentChoice` on the reply. The tab reads it as
  untrusted data and puts one line under each answer: the agent that answered,
  that the name is not one the Gateway has, or that the Gateway did not say (an
  older one ignores the choice). Answers from one agent are named together as
  differing only by chance. The reply to *Default agent* carries no report, so
  it is grouped by the default an unknown name reveals, else by `nimbus`
  (`REPORTING_GATEWAY_DEFAULT`), and only when some reply in the run has a
  report. This replaced a fixed sentence at the top of the tab (owner ruling
  2026-12-21, made when no answer said who gave it); the preview keeps its
  sentence, since nothing is known before sending.
- **Not done:** streaming each answer as it comes, follow-ups, and a
  model-judged ranking.

### Workflow authoring

*Open Workflow as JSON…*, *Save Workflow from This Editor* and *Delete
Workflow…* (`src/workflows/authoring.ts`, `authoring-commands.ts`).

- **The Gateway validates.** The roadmap held authoring back because
  `steps_json` was opaque at save time. Since the Gateway's Phase 10 it is not:
  `parseWorkflowSteps` runs at `workflow.save` and again at every run, refusing
  an unknown key, a forbidden write tool or a bad reference with `-32602`. The
  client's JSDoc still says it does not parse — a stale comment. The editor
  shows the Gateway's refusal (one line, escaped) and checks only the shape it
  needs to count steps, plus the one mistake the Gateway forgives silently: a
  model step with no `run` prompt is *dropped*, not refused.
- **JSON, not YAML.** The CLI reads YAML; a bundled YAML parser was rejected.
  A JSON document of the same shape (`name`, `description`, `steps`) is valid
  YAML, so the CLI takes what the editor writes.
- **What a save does that the user cannot see.** A save never keeps a schedule,
  and only a `cli` or `ui` connection may set one; the editor only reads
  schedules (see *Schedules, read-only*). A save that changes
  the steps changes the hash standing approvals are bound to, makes a blocked
  run unresumable and resets learned suggestions. The modal states each of
  these whenever it could apply — the schedule's expression, or an *if* against an
  older Gateway — and counts the
  live or paused standing approvals by name.
- **What is sent.** The name, description and steps parsed before the modal,
  never the buffer as it is after. `workflowList` is read again just before the
  save; a workflow that appeared, vanished or changed `updated_at` meanwhile
  stops it (a conditional save is a Gateway ask). A document *Open Workflow as
  JSON…* wrote carries `basedOnUpdatedAt`, the version it was opened from; if
  the workflow has changed or gone since, the save stops before the modal, so
  an old tab cannot silently replace a terminal edit (the CLI ignores the key).
  A document nested more than 64 levels is refused before any recursion. One client is pinned; there
  is no Retry, since a timed-out save may have landed.
- **Restricted Mode.** Only an untitled document can be saved, so a file a
  repository ships cannot become a workflow by a click.

### Standing approvals, read-only

A standing approval lets a saved workflow's write step run without a prompt,
inside a scope the owner approved once at the terminal. The Workflows view shows
them (`src/standing/`, groups in `src/sidebar/workflows-view.ts`).

- **The four reads only.** `standing.list`, `show`, `fires` and `suggestions`.
  Creating and resuming widen what runs unprompted and need the CLI's consent;
  the Gateway does not gate pausing, revoking or dismissing by connection kind,
  so the editor never sends any of the five. The tab offers them as text to copy,
  by state (`pause` for a live rule, `resume` for a paused one, `revoke` for
  either), for an id matching `sr_` plus 16 hex digits only.
- **No scope values.** A pinned value may be a recipient, a name, a message or a
  secret, and hiding only e-mail-shaped strings would miss most of them. The tab
  names each input field and its kind of binding (a fixed value, a column of an
  earlier step's result, part of a report) and points to `nimbus approve show`.
- **Lazy groups, fenced.** Both groups load on expand, so opening the view costs
  no standing read. A connection change bumps a sequence; an answer from before
  it fills nothing and latches nothing, and a newer rules load wins over an older
  one. A row carries only its key, resolved against the last load.
- **One client per open.** The rule and its fires are read in parallel through
  the client that listed it; a replaced client stops the open. A not-found from
  either read refreshes the view and is never retried; any other failure of the
  fires alone still opens the tab, saying the history could not be read.

### Schedules, read-only

`workflow.scheduleList` (client 0.27.0) in a *Schedules* group after
*Suggestions*, and *Show Workflow Schedules* (`nimbus.showWorkflowSchedules`)
into `Workflow schedules.md` (`src/workflows/schedules.ts`,
`schedule-commands.ts`). One read, no model, so outside the gate.

- **A row says when, or that it waits for you.** `name · next Mon 28 Dec 08:00`
  through `formatWallTime`, as standing rows say *expires …*, rather than a new
  *in 3h* formatter; a past `nextFireAt` reads *due now*; a run blocked on an
  approval reads *waiting for you at <step>* (or *waiting for you*) with a warning
  icon, since a scheduled run never asks and is the one thing worth noticing.
  Rejected: schedules as row descriptions on the workflow rows, too easy to miss.
- **No row keys.** Each row opens the one tab; there is nothing per row to resolve.
- **Writes stay at the terminal.** The tab offers `nimbus workflow resume <run>`
  as text to copy, only for a run id matching `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`
  (no leading `-`); setting and clearing a schedule are named, never sent.
  `workflowUnschedule` and `workflowResume` appear in no file under `src/`
  (`test/unit/egress-choke-point-features.test.ts`).
- **The modals name the schedule.** `workflow.list` already returns `schedule` and
  `schedule_tz`, so the save and delete modals read the row they already have,
  three ways: a schedule is named in plain text (a modal renders no Markdown),
  `null` drops the line, and an absent field (an older Gateway) keeps the old
  *if this workflow runs on a schedule* line.

### More of an incident

Three read-only commands beside the record, timeline and findings tabs, all local
records that reach no model and write nothing, so outside the gate:

- ***Show an Earlier Timeline…*** (`nimbus.showIncidentTimelineVersion`, the row
  menu and the palette): `incident.get` for the stored versions, then
  `incident.timeline({ id, version })`. The pick offers integer versions below
  the record's current one, deduped, newest first, with when each was assembled —
  the first version is what the pager knew. One version reads a message, not a
  pick. The versions belong to the Gateway that answered, so a connection
  replaced before the pick stops there. A `-32602` on the versioned read — a
  version pruned between the two reads — says that version is no longer stored,
  never that the record is gone, and never the Gateway's text. The tab title
  takes the version the Gateway answered.
- ***Show Incident Findings, Cleared Too*** (`nimbus.showIncidentFindingsAll`, the
  title overflow and the row menu): `incident.findings({ all: true, limit: 500 })`,
  open findings first as before, then `## Cleared`, grouped by kind, newest
  cleared first, each with when it cleared. A finding without `clearedAtMs` counts
  as open.
- ***Show Open Cascade*** (`nimbus.showIncidentCascade`, the title overflow):
  `incident.list({ open: true, cascade: true, limit: 200 })` into
  `Incident cascade.md`. Four outcomes are told apart, and only a non-empty list
  opens a tab: no incident source, a Gateway that sends no `groups` key, `null`
  (it could not read the open records) and none. A group is rendered from its
  structure (typed in client 0.32.0, whose guard refuses a malformed one): the
  root candidate's title, how the group was ranked, then each incident with its
  service, source, open time and *Why*, in fixed words per reason kind, at most
  50 groups of 50. The words are the Gateway's: *root candidate*, never *cause*.
  An unknown role, relation or reason is kept as text or left out. What a member
  leaves out comes from the same read's record. Every Gateway string has its
  addresses replaced, is one escaped line and never starts a line or a list item,
  since `escapeInline` does not escape a `~~~` fence. The list reply does not say
  when the Gateway left the oldest incidents out (over 500 open), so the tab
  always does. Before 0.32.0 the groups were untyped and the tab guessed the key
  naming the incidents, wrongly. Rejected: cascade groups as tree rows.

### Advisory status and incident debt

Two more reads (client 0.27.0), both local state and no model, so outside the gate.

- **Advisory mode refuses running, not listing.** `incident.advisory` refuses a
  remediation run and an undo; `remediate` and `--dry-run` still work. So the
  record and timeline tabs (the earlier-version one too) keep both command lines
  and add *Advisory mode is on: running a remediation is refused until `nimbus
  incident advisory off`.* Each tab reads the status itself beside its own read,
  so a switch flipped at the terminal shows without a view reload (checked
  against the demo on 2026-12-21). The Incidents view reads it with each load,
  whatever the list's status, and puts *Advisory mode is on: remediation is
  refused* first. Only `true` claims anything: off, `ERR_REMEDIATION_UNAVAILABLE`,
  a failure or an older Gateway (`-32601`, latched apart from the incident reads)
  shows nothing. Switching it stays at the terminal; `incidentAdvisorySet` appears
  in no file under `src/`.
- ***Show Incident Debt…*** (`nimbus.showIncidentDebt`, palette and the Incidents
  title overflow, `src/incidents/debt.ts` + `debt-commands.ts`): code tied to
  several incidents and untouched for a long time. The Gateway runs `git log` over
  its own roots, so the pick says so, and the call waits 120 s (each root can cost
  three 30 s `git` calls). `since` must exceed `untouched` or the Gateway answers
  `none` (`window_too_short`), so the windows are *Last 90 days*
  `{ since: 90, untouched: 30 }`, *Last year* `{}` and *Last 2 years*
  `{ since: 730 }`. The tab names each symbol, its file **and root** (so one
  relative path under two roots is not confused), its incident count, last touch
  (or *before the history read*) and incident titles, escaped with addresses
  replaced; the Gateway caps titles at 10, so *N more* is `incidentCount −
  incidents.length`. Gaps show their detail, not the category, which is the
  Gateway's internal code (its CLI omits it too). A file is text, not a link: its
  root is on the Gateway's machine. *Go to Incident Debt Symbol…*
  (`nimbus.goToDebtSymbol`, `debt-file.ts`, also offered after the tab when a
  listed file is here) opens one from the last result, sending nothing: the root
  must be a local absolute path (on Windows with a drive or UNC, since `/app`
  would mean the current drive), the path pass `safeRepoPath`, and the resolved
  target be a regular file inside a window folder, checked again at the click. A
  secret-named file is refused, as Related rows refuse it, and one folder calling
  it secret is enough. The result has no line, so the cursor goes to the name's
  first declaration, else its first mention, else the top. The refusals are classified in the debt command itself and
  latch only debt: `ERR_DEBT_UNAVAILABLE` information, `ERR_INCIDENT_FORBIDDEN_CLIENT`
  and `-32601` warnings.

### Remediation proposals in the record tab

`incident.proposals` stored each proposal as it listed it, so until 12.13.0 the
editor never called it and the record tab showed only the
`nimbus incident remediate` lines. Nimbus#2483 added `store: false` (and makes an
editor's call never store); the record tab now lists the proposals on 12.13.0 or
later, read with exactly `{ id, store: false }` — the version gate and the flag
both, so neither alone stands between opening a tab and a write. A result with no
`derived` list means the Gateway stored them anyway (the gate was wrong); the tab
says so and asks for an update rather than showing them.

- The read runs only after `incidentGet` returned a record, in the same progress,
  under a 30 s race with its timer cleared and a late rejection swallowed; a
  failure is one sentence in the tab, never a notification, and `-32601` latches
  the method until reconnect.
- Three groups: *Stored* (newest first, with a `--pick <prp_id> --dry-run` line
  for a well-formed id), *Not stored yet* (what running `remediate` would store;
  no reversibility, which the Gateway does not derive — a Gateway ask), and *Could
  not be proposed*; 50 rows each with *N more*; every Gateway string escaped with
  addresses replaced, each input fenced JSON cut at 2,000.
- The terminal section's wording switches to the `prp_` ids shown above; the
  advisory sentence stays the tab's own, once.
- The method is named only in `src/incidents/proposals-client.ts`, every call
  there sends `{ id, store: false }`, and only `commands.ts` imports it.

## Your team and your day (PR 1)

*My standup* (`agents.standup`), *My contribution record* (`agents.negotiate`)
and *How are our services doing?* (`agents.excellence`) are three more gated
briefs, from the palette and the Agents view. They reach a model, so each shows
the pre-flight preview first. `src/briefs/team-day-commands.ts` holds the three
flows over injected deps; the picks and the preview's meta are pure
(`self-window.ts`, `excellence-input.ts`), and each tab is rendered from the
structured brief, never the Gateway's prose.

- **The `"brief"` kind, no kind of its own.** The three send under the existing
  `"brief"` kind, so *Always send Agent Briefs here* covers them with the other
  briefs. Rejected: a kind of their own, as the pre-mortem has. The pre-mortem
  writes on the Gateway; these three only read, and the preview already says
  what leaves, so a second skip key would only add a prompt for the same
  decision.
- **A lazy seam, not `gateRawBriefs`.** `gateTeamDayBriefs(getClient, gate,
  withProgress)` has the shape of `gateOncallBrief`: the gate's check first,
  then the live client, else `GatewayNotConnected`, with `timeoutMs: 120_000`
  since synthesis can outlast the client's 30 s default. `gateRawBriefs`
  captures one client, and every flow here opens a Quick Pick before the gate,
  so a reconnect during the pick would send through a closed client.
- **Wire objects built from named fields.** Each wire object is assembled key
  by key, never spread, so a caller's extra key cannot reach the Gateway and the
  preview is the exact bytes sent. The contribution record's params type
  (`NegotiateSelfParams`) is `{ sinceMs? }` and nothing else: the client's type
  also takes a `personId`, which would ask for a colleague's record, and the
  extension never sends it. **A colleague's `personId` is never sent**, so the
  record is only ever about you, and a result the Gateway marks `isOther` is
  not opened (*Nimbus returned a contribution record about someone other than
  you…*). A contribution record about a colleague stays at the terminal.
- **The window picks.** Each flow asks for a window (service health asks for
  its scope first and its window second), Enter on the first item being the
  Gateway's default: the standup *Last 24 hours*, *Last 3 days*
  (covers a weekend), *Last 7 days*; the contribution record *Last 90 days*,
  *Last 6 months*, *Last 12 months* (the Gateway's 365-day ceiling); excellence
  *Last 30 days*, *Last 7 days*, *Last 90 days* as `windowDays`. A custom
  duration box was rejected: nobody types milliseconds.
- **The two `sinceMs`.** The standup's result carries `query.sinceMs` as an
  **absolute** cutoff; the contribution record's carries the **duration**.
  Rendering the second as a date gives *since 1970*, the first as a duration a
  window of 56 years, so each renderer reads its own.
- **Excellence's scope comes from the catalog.** One pick over `servicesList`
  (the shared 5-minute catalog): *All declared services*, the repository's
  declared services, the other declared services, then **teams** derived from
  the catalog's owners, most services first, at most 50. Only `declared`
  services are offered, since the Gateway refuses any other. A team is a string
  read from an owner's value, never typed by the user, and a value shaped like
  an e-mail address is never listed as a team or shown as an owner. A catalog that
  cannot be read still offers *All declared services*, with the reason.
- **A refused service reopens the pick.** The catalog's `declared` can lag the
  Gateway's `nimbus.toml`, so the Gateway may answer `-32602` *is not a declared
  service*. The message offers *Choose a Service…*, which reopens the scope pick
  (the catalog read again). The refused service is marked undeclared for the
  rest of that run, so it is left out as a service while its owners still count
  toward their teams.
- **Gateway notes that name a terminal flag.** `withoutFlagAdvice` finds a gap
  whose detail or remediation says to pass `--person`, `--service` or `--team`,
  none of which the editor has. The first such note becomes `FLAG_NOTE` (*The
  Gateway left a note that refers to a terminal option; it is in the Nimbus
  log.*), later ones are dropped, and every original is logged at info, one line
  each.
- **Unknown is not zero.** A missing or non-numeric count reads *unknown*; a
  lane that failed reads *could not be measured*, with the data gaps saying why.
  Neither is ever drawn as `0`, which would read as a quiet week.
- **The security lane is named, not counted.** The Gateway counts open security
  findings only for its owner's local CLI, so the excellence tab says that part
  was withheld, with the Gateway's reason. A Gateway that sends no lane gets no
  section, and a measured lane says only that it was measured.
- **No e-mail addresses in names or owners.** A name, a display name or an
  owner shaped like an e-mail address is never shown (`src/email-shaped.ts`; a
  person's name falls back to *you*). A review author's name is held to the same
  rule on every *Your branch* surface — the reviewer rows, the thread rows, the
  walkthrough card, the text the review actions send (and so their preview) and
  the draft-reply buffer's file name — through `reviewerLabel` in
  `src/people/known-people.ts`: an address, or a blank name, reads *a reviewer*
  (*A reviewer* where it opens a line or sentence), once, in `REVIEWER_FALLBACK`;
  it replaces the old *unknown reviewer*. An owner that is **only** an address is
  counted: *N owners listed by e-mail address*, after any named owners. Free
  Gateway text is not screened and can contain an address: gap notes, lane
  reasons, evidence titles, catalog errors and the briefing body.
- **Who you are.** The briefs resolve you differently, and the tabs say so rather
  than printing *nothing happened* over *Nimbus does not know who you are*. The
  **standup** and the **On-call brief** use `me_person_id` under `[user]`, then
  `git config user.email` on the Gateway's machine, and never the OS user name.
  The **contribution record** adds a third step, the OS user name matched against
  an indexed GitHub login, and reads `me_person_id` only on Gateway 12.14.0 or
  later. Its unresolved sentence names that version rather than asking the
  Gateway for its own: the tab is the same on both, and the git address works on
  either. The Gateway's own `missing_user_identity` gap is kept out of the tab
  and logged, since the sentence already says what to do. An `os` source is
  described as a guess, and an override id with no person row says a section may
  be empty for that reason.
- **The standup's own refusal.** `ERR_STANDUP_IDENTITY_UNRESOLVED` is matched on
  the token alone, before any code; before Gateway 12.14.0
  its message named `[user] mePersonId`, which that parser ignores (the key is
  `me_person_id`), so the extension's
  warning replaces it and the Gateway's text is logged at info only.
- **The Phase 7 correction.** The On-call brief's identity warning and its
  *Incidents assigned to me* detail said `[user] mePersonId`, and the detail
  offered an OS user name tier; both were wrong for 12.7.4. They now name
  `me_person_id` under `[user]`, and the second drops the OS tier. The `{}`
  omission (*The Gateway looks up who you are itself; it may run git config
  user.email…*) is now the one `SELF_LOOKUP_OMISSION` shared by the standup,
  the contribution record and the On-call brief's `{}` arm; service health
  is not about you, so it has none.
- **Tabs.** Each opens `Nimbus — <label>.md` (the catalog's label), read-only,
  with no H1: the title is the tab's. Third-party text goes through the shared
  escapers and every link through `safeExternalUrl`; no local directory path is
  pasted.
- **Errors and logs.** Only the gated call sits in the `try`, so a render or
  open failure never offers *Retry*. A `-32601` latches that method until
  reconnect and is said before the pick and the preview; a timeout reads *did
  not answer within 2 minutes* with *Retry*. Every failure logs the method and
  the JSON-RPC code; the Gateway's message is logged, at info, only for the
  errors the extension maps (the standup refusal, the undeclared service, a
  rejected request), since an unmapped message is third-party text.
- **Not offered on the context panel.** The new `BriefContext` members `"self"`
  and `"serviceScope"` return nothing from `offerFor`: nothing in the file being
  read supplies them, and excellence's team arm and window cannot be asked there.
- **Rejected scope and window shapes.** For excellence's scope, services only
  was rejected: *how are my team's services doing* is the question the `team`
  parameter answers, and the owner strings it matches are already in the
  catalog the extension holds. A team typed into a box was rejected too: the
  Gateway matches `team` exactly after trimming it, so a typo answers *no
  services*, which reads as a fact about the team. For the standup's window, no
  pick (always the Gateway's 24 hours) was rejected because on a Monday it
  misses Friday. The pick's three choices cover a day, a weekend and a week.
- **`"serviceScope"`, not `"service"`.** The new `BriefContext` member is
  separate because the context panel's `"service"` brief commands take a `{
  service }` argument from the panel (`src/context/protocol.ts`), and
  excellence's scope has a team arm and a window that the panel cannot supply.
- **DORA is not measured for every service in scope.** Without a single
  `service` in scope (a team, or all declared services) the Gateway measures
  DORA only for the most active services, at most three. The excellence tab
  says so under *DORA*; with none active it says DORA was not measured for any,
  rather than listing unknowns per service.

## Your team and your day (PR 2)

*Show Morning Briefing*, *Show Earlier Briefings…*, *Show a Tour…* and *Show
Person* are four commands over three reads of the local index:
`briefing.latest` / `list` / `get` / `status`, `tour.plan` and `people.get`.
None reaches a model or writes, so none is gated. `src/briefing/`, `src/tour/`
and `src/people/` each hold a one-interface client seam, pure renderers and a
`commands.ts` over injected deps, with no `vscode` import.
`test/unit/egress-choke-point-features.test.ts` checks that no file under the three
imports `egress/gated-client`, makes a gated call or an `agents*` call, or
touches a terminal (`createTerminal`, `sendText`).

### The morning briefing

- **Read, never run.** The editor never calls `briefing.runNow` (owner ruling
  2026-12-15): it composes and stores a new run and may raise a desktop
  notification. The client does not type it, `BriefingClientLike` has no slot
  for it, and `test/unit/egress-choke-point-features.test.ts` fails if either
  spelling of the name appears anywhere in `src/`. The tab ends with `nimbus briefing now` as text to
  run at the terminal and says why the editor does not run it.
- **Nothing polls.** Each command reads when run. There is no timer, focus
  listener, chip or context-panel signal.
- **A notice only when asked for (owner ruling 2026-12-23).** With
  `nimbus.briefing.notify` on, the Gateway's `briefing.ready` event raises *Your
  morning briefing is ready.* with *Show*. It is off by default because the
  Gateway can already raise its own desktop notification for the same briefing,
  and every open window shows its own. The event's headline, counts and run id
  are dropped where the subscription is made, so none is shown or logged. *Show*
  reads the latest run rather than the event's: no id is held, so a click after a
  reconnect or a newer run is still right, and one notice at a time is enough.
  Events are not replayed, and nothing reads on connect to make up for one.
- **Our header, the Gateway's Markdown fenced.** The briefing's Markdown
  restates mail subjects, calendar entries and ticket titles. The Gateway
  hardens them, but that is the Gateway's rule, not one this extension can
  test. So the header is built from the typed run — `# Morning briefing`, when
  it fired and whether by schedule or by hand, the headline, the eight counts
  in a fixed order (a zero kept, a missing count *unknown*) and *Built from the
  local index, as of each source's last sync, without a model.* — and the
  Markdown follows under *As the Gateway composed it:*, through
  `stripLineControls(…, 64_000)` in a `fenceFor` fence computed on its output.
  Rejected: live Markdown, as Phase 7's incident record rejected it.
- **Freshness.** A run from another local date says *This briefing is from
  <weekday date time>, not today.*; *Show Morning Briefing* adds a later run
  that did not succeed (*A later run, 2h ago, failed: …*), and both add when
  the next is due. `briefingLatest` and `briefingStatus` are read in parallel;
  a failed status read is logged and only drops these lines.
- **No successful run is a message, not a tab.** By status: a demo Gateway, the
  `[briefing]` section off (named in plain text, since a notification draws no
  Markdown), the last run skipped or failed with its time and error, else *No
  briefing has run yet.* with the next due time when known. A run that
  finishes between the two parallel reads leaves `briefingLatest` empty while
  the status records a successful last run; then the latest is read once more,
  through the same client, and opened if it is there now. If it is still empty
  the message says the last run succeeded but the Gateway sent no briefing for
  it, never *has run yet*. One re-read, no loop.
- **Earlier briefings.** `briefingList({ limit: 30 })` into a Quick Pick,
  newest first, labelled by `formatLocalDateTime` (*Mon 14 Dec 07:30*):
  `formatWallTime` reads any past time relatively, which would label every
  Monday *2d ago*. The pick's item carries the run id the list returned, and
  `briefingGet` is sent only through the client that listed it: a reconnect
  between the list and the click says *The Gateway connection changed* rather
  than sending one Gateway's id to another. `ERR_BRIEFING_NOT_FOUND`, a run
  pruned in between (matched by token before the code, though it arrives on
  `-32602`), says how many days the Gateway keeps briefings and reopens the
  pick, read again. A picked run that did not succeed says so under the
  header (*This run failed: …*), its status through the same word rule as
  the later-run line and its error escaped and cut at 500, left out when
  blank; the later-run line stays a separate thing, about a different run.
- **One latch for the namespace.** A `-32601` on any `briefing.*` method
  latches all four, since the namespace is present or absent as a whole.

### The tour

- **Aimed at this folder when the Gateway can, and said so.** Folder 0's path
  goes as `root` when it is a `file:` folder (client 0.29.0); a Gateway that
  honours it scopes *Why this code exists* and *Who owns this code* to it and
  echoes `root`, and the tab then names that folder, in inline code, as what
  those two steps are about. A plan with no `root` (no folder open, or an
  older Gateway that ignores the parameter) gets the original statement: the
  first step picks code from the first configured root with indexed code, and
  the rest read the whole index (owner ruling 3). A folder under none of the
  Gateway's configured roots is refused with `data.code`
  `ERR_TOUR_ROOT_NOT_CONFIGURED`; that is said as information, not an error,
  with *Show the Whole-Index Tour*, which plans `{}`. It is neither latched nor
  retried, and the path is never logged.
- **Everything it returns.** The Gateway's three steps, then `more`
  under *More, if you want them:* and `skipped` under *Not in this tour:*,
  numbered on, so every step the Gateway found is in the tab and there is no
  size prompt. Each title and reason is escaped: the on-call step's reason is an
  incident title from PagerDuty or Jira, others carry a symbol name. `args` is
  never read; `command` is the Gateway's one rendering of it.
- **The command rule is an allowlist.** Every command is text to copy, never
  run, in a fenced `sh` block so a triple-click copies exactly the line. It is
  shown only when, after `stripLineControls`, it is one line starting
  `nimbus ` and:
  - outside double quotes, every character is in `[A-Za-z0-9._\-/:+@= ]`
    (ASCII space only), and no word starts with `@` (a PowerShell splat) or
    `=` (zsh's EQUALS expansion);
  - a quote wraps a whole word: an opening quote only starts a word, and a
    closing quote is followed by a space or the end of the line, because
    PowerShell starts a new token right after a closing quote, so `""@env:VAR`
    would splat;
  - a backslash appears only inside a quoted argument that starts with an
    `X:\` drive path, so both the Gateway's doubled-backslash form and single
    backslashes are accepted for `nimbus why "C:\Users\Dana Ruiz\a.ts" --line
    3`, while a UNC path, a POSIX path with a backslash, a bare backslash and a
    quoted argument ending in one are not.

  Anything else reads *This step's command is not shown: it holds characters a
  shell would expand. Run `nimbus wow` at the terminal to see it.* Rejected: a
  denylist of `` ` ``, `$`, `%`, `!` and `\"`, the spec's first rule. It missed
  PowerShell's smart quotes: U+201C, U+201D and U+201E close a `"…"` string
  there, so a Gateway-quoted argument holding `“ ; hostname ; ”` ran
  `hostname`. The cost of the allowlist: the Gateway leaves an argument inside
  its own safe set unquoted, so an unquoted Windows path (`C:\repo\a.ts`) is
  hidden, which on Windows is usually the `why` step. Always quoting a path
  holding a backslash is a Gateway ask. The `why` step's absolute path is the
  user's own, in a tab on the same machine, so it is shown.
- **Errors.** `-32601` latches *no tour* (7.31 or later, or no local index);
  `-32603` says the Gateway has no local index; `-32602` shows the message,
  or *Nimbus could not plan a tour.* when it is blank; anything else *Nimbus
  could not plan a tour: …* with *Retry*. A failure that arrives after the
  connection was replaced says *The Gateway connection changed; run the
  command again.* and is neither latched, logged nor retried; so does a plan
  that arrives after it, which is not rendered. The Gateway's message reaches
  the log as one line of at most 500.

### The people card

- **A tab, not a hover.** Rejected: a hover. A *Your branch* reviewer row's
  tooltip is resolved when the tree renders, so it would cost a `people.get`
  per row nobody hovers, and each `people.get` counts the person's items with
  a full table scan (the `item` table has no index on `author_id`). A hover on
  a brief tab would need a new hover provider, and so a new `vscode` importer.
  The card is a read-only `Person — <name>.md` tab, opened by *Show Person*
  from a reviewer row's context menu or the palette, one read per click. It is
  not on the blame hover either: the hover holds a name and an address, never a
  person id, and an author→person lookup is a Gateway ask (owner ruling 1).
  Measured in the F5 round of 2026-12-15 on Gateway 12.7.4: a `people.get`
  for a person with 473 items took about 120 ms (three reads, 114–122 ms), and
  the card opened about 1.3 s after the pick.
- **The registry is exactly owner ruling 1's set.** `known-people.ts` holds
  the people the editor already has a person id for in this window, from three
  sources, each replacing its own entries on every update so the set is what
  the user last saw: the reviewers of the newest *Your branch* load (a load
  with no reviews replaces them with none), the resolved owners of the newest
  *Who owns this?* (`resolved: true`, of the target and its parent directory
  only, handed on only after the tab opened, and not at all when the
  connection changed since the brief was sent, since the reconnect has cleared
  the registry), and *you* from the newest
  standup or contribution record. Deduped by id, first label kept, at most 50.
  The palette's *Show Person* is a Quick Pick over it, grouped by source, under
  the search below; with nobody in it, the search box opens at once. Rejected: an input box for
  an id (nobody types an opaque hash).
- **A search, only when typed.** Owner ruling 2026-12-23, widening the one above:
  *Search everyone in the index…* sends what the user typed to `people.search`
  (client 0.32.0), 25 matches at most, since the Gateway counts each match's
  items with a full scan. The matches are sorted by name (the Gateway orders by an
  opaque id) and shown with their GitHub, GitLab and Slack handles and item count;
  a match on an address does not say so. A match is a whole person, so the card
  opens from it with no `people.get`, and matches go in neither the registry nor
  the cache. The query may be an address and a Gateway message may repeat it, so
  neither is shown or logged. A reply from a replaced connection is dropped.
- **Which ids are sent.** `isSendablePersonId`: 1–256 characters, no
  whitespace, control or format character, and not a `git:` alias, which
  embeds an address and is not a person id. Anything else is never sent or
  registered.
- **The cache, misses included.** `person-cache.ts` keeps a person 10 minutes
  and a `null` (no such person) 10 minutes too, since each miss is a full scan
  and person rows change on sync and link, not by the minute. At most 200,
  least recently used dropped first; a second read for an id in flight joins
  it; failures are not cached. `clear()` unregisters in-flight reads, so one
  that started before a reconnect still settles for its caller but is not
  stored.
- **What the card shows.** The display name (else *A person with no name
  recorded*), the GitHub, GitLab and Slack handles in inline code, the other
  six services by name only (their ids are opaque account numbers), whether
  the accounts are linked, the item count, the person id and *Nimbus does not
  show e-mail addresses.* `canonicalEmail` and `metadata` are never read; a
  sentinel test asserts neither reaches the tab, its title or the log.
- **E-mail-shaped ids and errors.** An e-mail-shaped person id is sent but
  never shown: the card says *The person id is not shown: it looks like an
  e-mail address.*, and an unsendable one is not shown at all. A Gateway error
  message that is e-mail-shaped, or contains the id that was sent, is neither
  shown nor logged; the user sees *Nimbus could not read that person.*, as
  they do for a blank `-32602` message. A failure that arrives after the
  connection was replaced says *The Gateway connection changed; run the
  command again.* and is neither latched, logged nor retried, as the tour's.
- **The reviewer row map.** A reviewer row whose author has a sendable id gets
  `contextValue: nimbus.branch.reviewer` and the id
  `nimbus.branch.reviewer:<connection generation>:<reviewId>`, keyed on the
  review as the view's other rows are keyed on what they show, never on
  position. Its rows and the view's `row id → person` map for that load are
  built in one pass, so the two cannot disagree, and the row's label and its
  person's share one name: an e-mail-shaped, blank or invisible-only name
  reads *a reviewer* on both. *Show Person* reads the
  person only from that host-held map of the last load, looked up by the
  argument's own `id` and never from a payload; a row the map does not know
  opens the pick. The generation is bumped, and the map emptied, by the view's
  `connection.onState` subscription, so a row from before a reconnect misses
  the new map even when the new load holds the same review, and the previous
  Gateway's person id is never sent to the new one. Rejected: a load
  generation, which would change every reviewer row's `TreeItem.id` on each
  refresh and collapse the group.
- **Clearing.** The registry and the person cache are cleared in
  `dropServiceCaches`, on every connect and by *Refresh Services*, which
  therefore also forgets the owners and *you*. *Your branch* does not hand the
  registry an empty list on reconnect; the clear covers it.
- **Known gap.** On a direct connected → connected Gateway swap, with no
  disconnected state between, the reviewer map could briefly rebuild from the
  old Gateway's reviews before the watcher re-reads. Unchecked; it is on the
  F5 list in `docs/development.md`.

### E-mail-shaped

`isEmailShaped` is true when the text contains an address match
(`/[^\s@]+@[^\s@]+\.[^\s@]+/`, run as one linear scan), either as written or
once every whitespace, `\p{Cc}` and `\p{Cf}` character is deleted, so an
address split by a zero-width, bidi, hair or ordinary space
(`dana@\u200Bacme.com`, `dana@acme .com`) still counts. Callers check the raw
value as well as the one-line form, since `oneLine` turns those characters into
spaces first. A lone `@handle` has nothing before its `@` and does not match.
The accepted cost: a handle after a word with a dot later, such as `Ping
@dana.r`, matches and falls back to the surface's no-name text. Free Gateway
text — gap notes, reasons, evidence titles, catalog errors, the briefing body —
is not screened (owner ruling 2026-12-15).

### The day briefs in chat

`/oncall`, `/standup` and `/excellence` in the `@nimbus` participant
(`src/chat-participant/day-briefs.ts`) answer the on-call brief, *My standup* and
*How are our services doing?* in the chat turn.

- **Three commands, not one.** Rejected: a single `/brief <name> …`, since VS
  Code lists slash commands with their descriptions and one opaque command
  hides what exists; and handing off to the palette as the whole answer, since
  the point is the answer in the conversation (a button to the palette is kept
  only where a pick is needed).
- **Record, not prompt.** `gate.ts` prompts when the *extension* chooses what is
  sent. Here the editor sends only what the user typed (a service, an index item
  id, a window) or nothing (`{}`). Who "you" are is worked out by the Gateway on
  its own machine (`me_person_id`, else `git config user.email`), never in the
  workspace, so Restricted Mode is not involved. The ledger row carries the same
  metadata the palette's preview would, self-lookup omission included. A modal
  would interrupt the chat turn for content the editor did not choose.
- **Same params, same sentences.** The palette's `oncallMeta` / `standupMeta` /
  `excellenceMeta`, its renderers and its refusal sentences are reused; the wire
  objects are built from named fields in `gateRawParticipantBriefs`. A rejected
  argument gets the usage line alone, never the input echoed back. An
  undeclared service gets a sentence and a button for the palette's flow, which
  has the scope pick chat lacks.
- **Stopping a turn abandons, not cancels.** The three briefs take no signal, so
  a turn stopped in Chat drops the call: nothing is printed after, a late answer
  or failure is swallowed, and no egress footer is written. A cancellable brief
  is a client ask.
- **Not a stream.** No client method streams a brief; the turn shows a progress
  line and the whole answer. A streamed brief is a client ask.
- **Chat history keeps it.** Unlike a tab, a chat reply persists in VS Code's
  chat history, names in it included. On-call names that are addresses read
  *someone (name not shown)* here and in the palette's tab.
- **Deliberately not done.** No `/negotiate` — the contribution record is a
  document for a review, not a conversation answer; and the chat path does not
  register you as *you* for the people card, as the palette's standup does.
