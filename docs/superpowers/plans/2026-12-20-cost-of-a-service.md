# Cost of a Service Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A cost line under each of the first three services in the context panel, and *Show Cost of a Service…* opening `cost.why` in a read-only tab.

**Architecture:** A new pure folder `src/cost/` (client seam, per-key cache, panel line, tab renderer, command over injected deps), modelled on `src/oncall/service-cache.ts`, `service-line.ts` and `commands.ts`. `src/context/service-signal.ts` gains an optional `cost` dep read in the same `Promise.all` as the deploy checks and on-call lines. `extension.ts` wires the cache, its clears, `onDidFill` → panel re-collect, and the command.

**Tech Stack:** TypeScript (strict), `@nimbus-dev/client` 0.26.0 (`costWhy`, `CostWhyResult`), Vitest via `bun run test`, Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-cost-of-a-service-design.md`

## Global Constraints

- No `vscode` import anywhere in `src/cost/` or `src/context/service-signal.ts`.
- `cost.why` reaches no model: `src/cost/` must never reach `agentInvoke` / `askStream`; add `src/cost/` to `test/unit/egress-choke-point.test.ts`.
- Panel period is always `"14d"`; TTL 30 minutes (`1_800_000`); backoff 30 s; at most 50 keys; panel wait 2 s; at most 3 cost lines; target 1–64 characters.
- Warning icon only when `changePct !== null && changePct >= 20`.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`; Biome clean. Never plain `bun test`.
- Gateway text is never logged at above debug level, and never logged when it can name a person (owners, authors, attribution).

## Review Focus

1. Several currencies with equal current amounts — the line must pick the same one every tick (ties by code), or the panel flickers (Task 2).
2. A report whose `byCurrency` is `{}` — no line; the tab says nothing could be priced (Tasks 2 and 3).
3. A reconnect while a cold cost read is in flight — the old Gateway's answer must not be stored or shown (Task 1, the epoch test).
4. A pull-request URL with a `)` or a `javascript:` scheme — never a live or broken link (Task 3).
5. The context panel hidden or disposed when `onDidFill` fires — `recollect()` already no-ops there; the wiring must not throw (Task 6).

## Review corrections (binding; from Antigravity's review of this plan)

1. `CommandUi` has `withProgress`, and already carries `log`: `CostCommandDeps` does not redeclare it.
2. `jsonRpcErrorData` returns `unknown`: narrow it as `src/approvals/client.ts` does, and accept only a string starting `ERR_` before falling back to `rpcErrorToken`.
3. `formatAmount` decides decimals on `Math.abs(amount) >= 100` (the fallback too); a sign for a change is `+` only when positive (the formatter already writes `-`). Currency codes and amounts are escaped by the caller (`plainLine` in the line, `proseLine` and `|`-escaping in the tab).
4. `safeExternalUrl` is imported from `src/branch/safety.ts`.
5. An `uncached` read never enters the cache map: it runs outside `touch`, so a burst of palette typos cannot evict panel keys (test: 50 panel keys stored, then 5 uncached `-32602` reads, then all 50 still reused without a call).
6. The tab: a pull request's `author` through `nameOr`; an owner with `resolved: false` or an e-mail-shaped label hidden like on-call names (`someone (name not shown)`, several counted as `N people (names not shown)`); `flagsTruncated` (`+N more flags`), `context[].gaps` and `freshness[].gap` rendered. Tests for each.
7. Optional properties are built by conditional spread (`CostLine.detail`, the `SignalRow`, the `opts` passed to `read`, the test helper's `services.cost`).
8. The empty message is `"Nimbus: no cost lines for <name> in <window> or the period before."` (the spec's sentence with the usual prefix).
9. Task 1 also asserts the `-32602` Gateway message is logged at debug only; Task 4 asserts it never reaches a message, that pick labels go through `noCodicons(plainLine(…))`, that an invalid argument falls back to the pick, and that *Choose Another…* asks for the service only (the period is kept).
10. Task 5 skips a catalog id that `costArg` would refuse (empty, over 64, control or format characters), not only a long one.
11. Task 6 adds `"cost"` to the `DIRS` list of the no-gated-call test in `egress-choke-point.test.ts`, and asserts no file under `src/` names `cost.report` / `costReport`.

---

### Task 1: Client seam and cache

**Files:**
- Create: `src/cost/client.ts`, `src/cost/cache.ts`
- Test: `test/unit/cost-cache.test.ts`

**Interfaces:**
- Produces (`client.ts`): `COST_WHY_METHOD = "cost.why"`; `type CostPeriod = \`${number}d\` | "week" | "month"`; `interface CostClientLike { costWhy(p: CostWhyParams): Promise<CostWhyResult> }`; `costErrorToken(e: unknown): string | undefined` (reads `jsonRpcErrorData(e)?.code` when a string, else `rpcErrorToken(e)`); `COST_UNSUPPORTED` ("This Gateway cannot explain costs (it has no cost.why)."), `COST_FORBIDDEN` ("The Gateway refuses cost reads from the editor.").
- Produces (`cache.ts`): `type CostRead = { kind: "ok"; result: CostWhyResult; at: number } | { kind: "unknown-target" } | { kind: "unsupported"; message: string } | { kind: "disconnected" } | { kind: "failed"; message: string }`; `interface CostCache { get(target: string, period: CostPeriod, opts?: { ignoreBackoff?: true; uncached?: true }): Promise<CostRead>; clear(): void; onDidFill(listener: () => void): { dispose(): void } }`; `createCostCache(deps: { client(): CostClientLike | undefined; latch: UnsupportedLatch; log: Logger; now(): number }): CostCache`; constants `COST_TTL_MS = 1_800_000`, `COST_BACKOFF_MS = 30_000`, `COST_MAX_KEYS = 50`.

- [ ] **Step 1: Write the failing tests** (fake client, fake clock), names and assertions:
  - `"a stored read is reused within 30 minutes and re-read after"` — two `get("pay","14d")` calls 29 min apart → 1 client call; at 31 min → 2.
  - `"keys are target and period"` — `("pay","14d")` then `("pay","month")` → 2 calls.
  - `"one read in flight per key"` — two concurrent gets → 1 call, both `kind: "ok"`.
  - `"-32602 is unknown-target, cached for the TTL"` — a client rejecting `{ code: -32602 }` → `{ kind: "unknown-target" }`, second get within TTL → still 1 call; nothing above debug logged.
  - `"uncached: a palette read that gets -32602 stores nothing"` — `get("typo","14d",{uncached:true})` → unknown-target; a later normal get → a new call.
  - `"-32601 latches until clear"` — → `{ kind: "unsupported", message: COST_UNSUPPORTED }`, a second key → no call; after `clear()` → a call.
  - `"ERR_COST_FORBIDDEN_CLIENT in data.code latches with its own message"` — error `{ code: -32001, data: { code: "ERR_COST_FORBIDDEN_CLIENT" } }` → `{ kind: "unsupported", message: COST_FORBIDDEN }`.
  - `"a failure backs off 30 s, ignoreBackoff re-reads"`.
  - `"no client → disconnected, and the stored read is not reused"` — store, then `client()` returns undefined → `disconnected`.
  - `"a read finishing after clear() re-reads through the live client"` — the epoch rule; the old client's answer is not returned.
  - `"onDidFill fires once per stored ok or unknown-target read, not for a reused one"`.
  - `"the 51st key evicts the oldest idle one, never one in flight"`.

- [ ] **Step 2: Run** `bunx vitest run test/unit/cost-cache.test.ts` — Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `client.ts` and `cache.ts` on the shape of `src/oncall/service-cache.ts` (Map as LRU, `epoch`, `touch`, `fetchOnce`), with its own latch key `COST_WHY_METHOD`, `isMethodNotFound` for `-32601`, `costErrorToken` for the forbidden token, `jsonRpcErrorCode` for `-32602`. `clear()` bumps the epoch, empties the map and deletes the latch.

- [ ] **Step 4: Run** the same command — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(cost): read cost.why through a per-service cache`

### Task 2: The panel line

**Files:**
- Create: `src/cost/line.ts`
- Test: `test/unit/cost-line.test.ts`

**Interfaces:**
- Consumes: `CostRead` (Task 1).
- Produces: `interface CostLine { label: string; detail?: string; iconId: "graph" | "warning" | "error"; failed?: true }`; `costLine(read: CostRead): CostLine | undefined`; `formatAmount(amount: number, currency: string): string`; `COST_FAILED = "Couldn't read the cost"`.

- [ ] **Step 1: Write the failing tests** (reports built with a small `report(overrides)` helper):
  - one USD currency current 3040 previous 2520 change 520 changePct 20.6 → label `"Cost (14 days): $3,040 · +20.6% vs the 14 days before"`, iconId `"warning"`.
  - changePct 19.9 → iconId `"graph"`; changePct -30 → label ends `"-30.0% vs the 14 days before"`, `"graph"`.
  - change 0, changePct 0 → `"Cost (14 days): $350 · unchanged"`; current 0 previous 0 change 0 changePct null → `"… · unchanged"` (change first).
  - changePct null, current 120 → `"Cost (14 days): $120 · new this period"`, `"graph"`.
  - two currencies EUR 500 and USD 500 → uses EUR (tie by code), label ends `"· +1 more currency"`; three → `"· +2 more currencies"`.
  - `target.kind "product"`, name `"pay"` → label starts `'Cost (14 days, product "pay"): '`.
  - `provisionalFrom` set on the report, or on one `freshness` entry → detail `"latest days provisional"`.
  - `byCurrency: {}` → undefined; `empty: true` → undefined; `unknown-target`, `unsupported`, `disconnected` → undefined; `failed` → `{ label: COST_FAILED, iconId: "error", failed: true }`.
  - `formatAmount(3040, "USD")` `"$3,040"`; `formatAmount(12.5, "USD")` `"$12.50"`; `formatAmount(10, "XX1")` `"10.00 XX1"` (Intl rejects the code); a code with a backtick is escaped by the caller, not here — `formatAmount` only formats.

- [ ] **Step 2: Run** `bunx vitest run test/unit/cost-line.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** `line.ts`. `formatAmount`: `Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: amount >= 100 ? 0 : 2, minimumFractionDigits: amount >= 100 ? 0 : 2 })`, catching `RangeError` → `${amount.toFixed(2)} ${currency}`. Percent with one decimal and a sign. The product name through `plainLine(name, 40)`.

- [ ] **Step 4: Run** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(cost): the panel's cost line`

### Task 3: The tab

**Files:**
- Create: `src/cost/render.ts`
- Test: `test/unit/cost-render.test.ts`

**Interfaces:**
- Consumes: `formatAmount` (Task 2), `CostPeriod` (Task 1).
- Produces: `costTitle(name: string): string` (`Cost — <safeTitlePart(name)>.md`, falling back to `Cost.md`); `renderCost(report: CostWhyReport): string`; `emptyCostMessage(name: string, r: CostWhyEmpty): string` ("Nimbus: no cost lines for <name> in <range.label> or the period before.").

- [ ] **Step 1: Write the failing tests**, asserting substrings of the Markdown:
  - header: `"# "` is absent (no H1); first line names what resolved (`Cost of service \`payment-service\``), the two windows' labels and dates, and `"Built from the local index, without a model."`.
  - per currency, largest current first: `"USD: $3,040 now, $2,520 before — +$520 (+20.6%)"`, `"Spike day: 2026-12-19"`; a movers table header `| Service | Part | Provider | Now | Before | Change |`, a null service as `—`, `"+3 more"` when `moversTruncated` 3; unassigned line.
  - coverage `{ current: 9, previous: 14, days: 14 }` → `"lines on 9 of 14 days now, 14 of 14 before"`; full coverage → no such line.
  - context: a deploy `nearSpike` → `"near the spike"`; its PR `acme/payments#412` and title; a PR with null repo and number → title only; `deploysTruncated: 2` → `"+2 more deploys"`; `configured: false` → `"not bound in nimbus.toml"`; a flag → `"has environments: prod, staging"`; an owner `"dana@example.com"` → `"someone (name not shown)"`, never the address; `report.services` of 5 with 3 contexts → `"2 more services were not read"`.
  - a deploy URL `"https://ci.example/run/1"` → a link via `mdLink`; `"javascript:alert(1)"` → plain text, no `](`; a title `"[x](http://evil)"` → escaped (no live link).
  - an `attribution` line `"ran by dana@example.com"` → `"a line naming a person is not shown"`; a plain one kept, escaped.
  - freshness, `excludedSources` (reason), `notes`, `unpriced` + `rateHint` each appear, escaped.
  - `byCurrency: {}` → `"No line could be priced in either period."`
  - `costTitle("pay")` `"Cost — pay.md"`; `costTitle("")` `"Cost.md"`.

- [ ] **Step 2: Run** `bunx vitest run test/unit/cost-render.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** `render.ts` with `proseLine`, `mdLink`, `safeTitlePart` (from `src/markdown-text.ts`), `safeExternalUrl`, `nameOr` / `isEmailShaped` (from `src/email-shaped.ts`). A table cell goes through `proseLine` and has `|` escaped.

- [ ] **Step 4: Run** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(cost): render cost.why into a read-only tab`

### Task 4: The command

**Files:**
- Create: `src/cost/commands.ts`
- Test: `test/unit/cost-commands.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `CommandUi` (`src/command-ui.ts`), `ServiceView`.
- Produces: `costArg(arg: unknown): string | undefined` (plain object with own `service` string; trimmed; 1–64; no `\p{Cc}`/`\p{Cf}`); `PERIODS: ReadonlyArray<{ label: string; period: CostPeriod }>` = Last 14 days `14d`, This week `week`, This month `month`, Last 30 days `30d`, Last 90 days `90d`; `interface CostCommandDeps extends CommandUi { read(target: string, period: CostPeriod, opts?: { ignoreBackoff?: true; uncached?: true }): Promise<CostRead>; services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>; latch: UnsupportedLatch; client(): unknown; log: Logger }`; `createCostCommands(deps).showCostFor(arg?: unknown): Promise<void>`.

- [ ] **Step 1: Write the failing tests** (fake `CommandUi` as `oncall-commands.test.ts` does):
  - with `{ service: "payment-service" }` → no pick, one read `("payment-service","14d")` without `uncached`, opens `"Cost — payment-service.md"`.
  - no arg, latched → the latch message, no pick; no client → the not-connected message, no pick.
  - no arg → service pick lists repo services, then others (deduped), then `"Type a name…"`; then the period pick with the five labels; picking *This month* reads `("x","month",{ uncached: true, ignoreBackoff: true })`.
  - *Type a name…* → input with a 1–64 validator; `"  pay  "` → read `"pay"`.
  - `unknown-target` → warning `"Nimbus has no cost lines for pay."` with *Choose Another…*; choosing it reopens the service pick.
  - `ok` with `empty: true` → info `emptyCostMessage`, no tab.
  - `failed` → warning with *Retry*; Retry re-reads with `ignoreBackoff: true`.
  - `unsupported` → warning with its message.
  - `costArg`: `{service:"a"}` ok; `{service:""}`, `{service:"x".repeat(65)}`, `{service:"a\u0007"}`, `{service:"a\u200b"}`, `"a"`, `null`, `Object.create({service:"a"})` → undefined.

- [ ] **Step 2: Run** `bunx vitest run test/unit/cost-commands.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement**, the read under `deps.withProgress("Reading the cost from the index…", …)` with only the read inside the `try`, following `showNowFor`'s loop shape.

- [ ] **Step 4: Run** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(cost): Show Cost of a Service…`

### Task 5: The Service section

**Files:**
- Modify: `src/context/service-signal.ts`, `src/context/protocol.ts`
- Test: `test/unit/context-service-signal.test.ts`

**Interfaces:**
- Consumes: `CostRead`, `costLine` (Tasks 1–2).
- Produces: `ServiceSignalDeps.cost?: { get(service: string): Promise<CostRead> }`; `ROW_COMMAND_IDS.showCostFor = "nimbus.showCostFor"`; `COST_LINE_WAIT_MS = 2_000`; `MAX_COST_LINES = 3`.

- [ ] **Step 1: Write the failing tests**:
  - a service with on-call and cost → rows in order service, on-call, cost; the cost row's action `{ kind: "command", id: "nimbus.showCostFor", args: [{ service: "pay" }] }`, its label from `costLine`.
  - no on-call dep → service then cost.
  - a fourth service → no cost read for it (the fake counts calls: 3).
  - a cost read that never settles → the section returns within ~2 s (fake timers) without the line, `transient: true`, and the deploy and on-call rows are present.
  - a `failed` cost read → the `COST_FAILED` row and `transient: true`.
  - cost reads start before the deploy checks settle (the fake deploy check awaits a promise the test resolves only after asserting the cost fake was called).
  - a catalog id of 65 characters → no cost read.

- [ ] **Step 2: Run** `bunx vitest run test/unit/context-service-signal.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** — a third `Promise.all` arm beside deploy and on-call, each read `bounded(..., COST_LINE_WAIT_MS)`; the row after the on-call row; `transient` when any on-call **or** cost line is slow or failed.

- [ ] **Step 4: Run** — Expected: PASS.

- [ ] **Step 5: Commit** — `feat(context): a cost line under each service`

### Task 6: Wiring and manifest

**Files:**
- Modify: `src/extension.ts`, `package.json`, `test/unit/egress-choke-point.test.ts`
- Test: `test/unit/manifest-cost.test.ts` (new)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the failing tests** — `manifest-cost.test.ts`: `contributes.commands` has `nimbus.showCostFor` titled `"Show Cost of a Service…"` in category `"Nimbus"`, not hidden from the palette; `egress-choke-point.test.ts` lists `src/cost/`.

- [ ] **Step 2: Run** `bunx vitest run test/unit/manifest-cost.test.ts test/unit/egress-choke-point.test.ts` — Expected: FAIL.

- [ ] **Step 3: Implement** — `package.json` command; in `extension.ts`: `const costCache = createCostCache({ client: () => (connection.current().kind === "connected" ? nimbus() : undefined), latch: unsupportedLatch, log, now: () => Date.now() })` (the same `client` the on-call cache uses) next to `oncallServiceCache`; `costCache.clear()` in `dropServiceCaches` and in the disconnect branch beside `oncallServiceCache.clear()`; `ctx.subscriptions.push(costCache.onDidFill(() => contextView?.recollect()))`; the panel's `services.cost = { get: (s) => costCache.get(s, "14d") }`; `register("nimbus.showCostFor", (arg) => costCommands.showCostFor(arg))` with deps built like the on-call commands' (`readNowFor` → `read: (t, p, o) => costCache.get(t, p, o)`, the same `services()` helper).

- [ ] **Step 4: Run** `bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` — Expected: all pass.

- [ ] **Step 5: Commit** — `feat(cost): wire the cost line and command`

### Task 7: Docs

**Files:**
- Modify: `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md`, `docs/development.md`, `README.md` (if it lists surfaces)

- [ ] **Step 1:** `CLAUDE.md`: a *cost of a service* clause in the surface list (the line, the command, the cache, ungated, no model) and `src/cost/` in the layout. `architecture.md`: a *Cost of a service* section with the spec's decisions and rejected approaches (palette-only; a badge on the deploy check), the product-shadowing label, the parallel reads and `onDidFill`, the 20 % icon threshold as provisional. `ROADMAP.md`: remove the item; the N7 cost-beside-a-change item stays. `development.md`: a real-editor check against the demo Gateway (`payment-service` +20.6 % with a warning icon, `checkout-web` unchanged, `checkout` as a product, a typo name, a period pick, disconnect).

- [ ] **Step 2:** `bun run lint && bun run check-settings-docs` — Expected: pass.

- [ ] **Step 3: Commit** — `docs(cost): the cost of a service`
