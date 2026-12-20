# Compare agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ask two to four agents the same question behind one always-prompting preview, show the answers in one read-only tab, and diff any two.

**Architecture:** A gated fan-out in `src/egress/gated-client.ts`; pure `src/compare/picks.ts` and `render.ts`; `src/compare/commands.ts` over injected deps; wiring and manifest.

**Tech Stack:** TypeScript strict, Vitest, Biome, `@nimbus-dev/client` 0.26.0.

**Spec:** `docs/superpowers/specs/2026-12-20-compare-agents-design.md` (its *Review* section is binding).

## Global Constraints

- Question: non-blank after trim, at most 4,000 characters.
- Agents: 2–4; ids match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`, deduplicated; *Default agent* sends no `agent`.
- Kind `"compare"`, in `ALWAYS_PROMPT_KINDS`; not skippable.
- Per call: `{ stream: false, agent?, timeoutMs: 120_000 }`.
- Reply shown fenced (`stripLineControls(reply, 20_000)` then `fenceFor`); Gateway error messages never shown or logged.
- Labels shown through `noCodicons(plainLine(s, 80))`.

## Review Focus

1. The preview declined → no call at all, no tab.
2. One agent fails, others reply → the tab shows every outcome.
3. A reply containing ``` and `## Fake` → stays inside its fence.
4. Cancel while waiting → no tab, no diff offer, a later settlement opens nothing.
5. A duplicate or malformed id in the setting → skipped and counted.

---

### Task 1: The gated fan-out and the kind

**Files:** Modify `src/egress/preflight.ts`, `src/egress/gate.ts`, `src/egress/gated-client.ts`; Test `test/unit/egress-fan-out.test.ts`, `test/unit/egress-gate.test.ts`.

**Interfaces — Produces:**
- `EgressKind` gains `"compare"`; `ALWAYS_PROMPT_KINDS` holds `"premortem"` and `"compare"`.
- `export const FAN_OUT_TIMEOUT_MS = 120_000`
- `export type FanOutResult = { agent: string | undefined; ok: true; value: unknown; ms: number } | { agent: string | undefined; ok: false; error: unknown; ms: number }`
- `export interface RawFanOutClient { agentInvoke(input: string, opts: { stream: boolean; agent?: string; timeoutMs?: number }): Promise<unknown> }`
- `export type CancellableRunner = <R>(title: string, body: (cancelled: () => boolean) => Promise<R>) => Promise<R | "cancelled">`
- `gateFanOut(getClient: () => RawFanOutClient | undefined, gate: EgressGate, run: CancellableRunner, now: () => number): (input: string, agents: readonly (string | undefined)[], meta: EgressMeta, progressTitle: string) => Promise<FanOutResult[] | "cancelled">` — one `gate.check("compare", input, meta)`; `EgressCancelled` when declined; `GatewayNotConnected` when no client after; one client for every call; `Promise.allSettled`-style per agent; `"cancelled"` when the runner reports a cancel.

- [ ] Step 1: failing tests — declined → no `agentInvoke`, throws `EgressCancelled`; after clearing, `getClient` called once and N calls made with the right opts (no `agent` key for `undefined`); a rejecting agent yields `ok:false` beside an `ok:true`; no client → `GatewayNotConnected`; the runner returning `"cancelled"` passes through; `gate.ts`: a `"compare"` check never reads or offers a skip (mirror the premortem test).
- [ ] Step 2: run, watch them fail. Step 3: implement. Step 4: run, pass. Step 5: commit `feat(egress): one preview for a fan-out to several agents`.

### Task 2: Picks and the tab

**Files:** Create `src/compare/picks.ts`, `src/compare/render.ts`; Test `test/unit/compare-picks.test.ts`, `test/unit/compare-render.test.ts`.

**Interfaces — Produces:**
- `validateCompareQuestion(s: string): string | undefined`
- `type AgentChoice = { label: string; description: string; agent: string | undefined; display: string }` (`display` = `label (id)` or `Default agent (the Gateway's default)`)
- `agentChoices(configured: readonly { id: string; label?: string }[]): { items: AgentChoice[]; skipped: number }` — *Default agent* first; invalid/duplicate ids skipped and counted
- `countProblem(n: number): string | undefined` — fewer than 2 or more than 4
- `compareMeta(choices: readonly AgentChoice[]): EgressMeta` — action `Compare Agents`, title `Send this to N Nimbus agents?`, `inputs` the displays, an omission naming N requests and N ledger rows, `files: []`
- `compareTitle(question: string): string` — `Compare — <safeTitlePart>.md`, else `Compare agents.md`
- `renderCompare(question: string, choices: readonly AgentChoice[], results: readonly FanOutResult[]): string` — question fenced; per agent `## <shown label>`, then the reply fenced (cut at 20,000) or *No reply.* or *Failed: <sentence>* (timeout / not connected / other, by `isJsonRpcError` and the timeout message prefix `IPC request timed out`), and the elapsed seconds.
- `replyText(r: FanOutResult): string | undefined` — `extractReply` of an ok result.

- [ ] Step 1: failing tests for each, including Review Focus 2, 3 and 5 and an escaped `$(x)` label. Steps 2–5 as Task 1; commit `feat(compare): agent picks and the comparison tab`.

### Task 3: The command, wiring, manifest, docs

**Files:** Create `src/compare/commands.ts`; Modify `src/extension.ts`, `package.json`, `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md`, `docs/development.md`, `docs/settings.md` (Restricted Mode note on `nimbus.agents`), `README.md`, `test/unit/egress-choke-point.test.ts` only if `src/compare` must be listed; Test `test/unit/compare-commands.test.ts`, `test/unit/manifest-compare.test.ts`.

**Interfaces — Produces:** `createCompareCommands(deps)` → `{ compare(): Promise<void> }`; deps: `CommandUi` plus `connected(): boolean`, `agents(): readonly { id: string; label?: string }[]`, `selection(): string | undefined`, `pickMany(items: AgentChoice[], placeHolder: string): Promise<AgentChoice[] | undefined>`, `fanOut` (Task 1's returned function), `openSettings(): void`, `openDiff(title: string, left: string, right: string): Promise<void>`, `noteTransportFailure(e: unknown): void`.

Behaviour: not connected → info, nothing asked; input pre-filled with the selection; fewer than two choices → message with *Open Settings*; a count outside 2–4 → warn; `EgressCancelled` → nothing; `GatewayNotConnected` → info; `"cancelled"` → info that requests may still finish, no tab; results → open the tab, transport failures (non-JSON-RPC, non-timeout errors) passed to `noteTransportFailure`, then if ≥ 2 replied a non-blocking *Diff Two Answers*; choosing it picks two of the replied (skipped when exactly two) and calls `openDiff("<A> ↔ <B>", replyA, replyB)` (labels through `safeTitlePart`).

Manifest: `nimbus.compareAgents` "Compare Agents…" (palette-visible; `view/title` on `view == nimbus.agentsView`, group `navigation@9`? — use the view's existing title-group convention); `nimbus.agents` added to `restrictedConfigurations`; the `untrustedWorkspaces` description mentions it.

Docs: CLAUDE.md surface + gate list (the fan-out, always-prompt) + layout; architecture *Compare agents*; ROADMAP item removed; development.md F5 entry; settings.md note; README sentence.

- [ ] Step 1: failing command + manifest tests. Step 2: fail. Step 3: implement + wire (`gateFanOut(() => nimbus(), egressGate, cancellableRunner, Date.now)`; `pickMany` via `deps.window.showQuickPick(items, { canPickMany: true, placeHolder })`; `openDiff` via the existing opener with `fileName: "answer.md"`; `openSettings` via `workbench.action.openSettings` `nimbus.agents`). Step 4: full gate. Step 5: commit `feat(compare): compare agents`, then docs commit.

## Plan review (Antigravity, 2026-12-20) — binding

1. `WindowApi.showQuickPick` in `vscode-shim.ts` gains a `canPickMany: true` overload returning `Thenable<T[] | undefined>`.
2. Spec item 10 is met by the diff's **tab title** `<A> ↔ <B>`, which is what VS Code shows; the opener's pane path segments stay `original`/`nimbus` (they key its documents). Ruling, ledgered.
3. The real `CancellableRunner` wraps `withProgress({ cancellable: true })`: it races the body against `onCancellationRequested`, disposes the listener in `finally`, resolves `"cancelled"` at once, and swallows the body's later settlement.
4. The cancelled message also says any consent request the sent calls raise will still appear.
5. `agentChoices` takes the raw setting value (`unknown`) and counts malformed entries as skipped; the count goes into the pick's placeholder.
6. Headings in the tab use `escapeInline(plainLine(label, 80))`; the question is fenced through `stripLineControls` and `fenceFor`.
7. The Agents view has no title entries: `nimbus.compareAgents` gets `"icon": "$(split-horizontal)"` and `view/title` group `navigation`.
8. The choke-point test's `ALLOWED` list is not changed.
9. The helper is `gateRawFanOut(getClient, gate, run, now)`, kind fixed to `"compare"`; the `ALWAYS_PROMPT_KINDS` comment becomes "writes, or fans out".
