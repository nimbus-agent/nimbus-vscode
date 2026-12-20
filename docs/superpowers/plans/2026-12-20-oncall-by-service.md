# Who is on call, by service — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Who is on call for one service: a line under each of the repository's services in the context panel, a narrowed tab (*Show Who Is On Call for…*), and an entry from an incident row.

**Architecture:** A per-service `oncall.now({ service })` cache beside `now-cache.ts`, sharing its unsupported latch. A pure classifier decides exact vs loose matches and builds the panel line's text; `serviceSection` awaits up to three reads and adds a sibling row per service. A new command flow in `src/oncall/commands.ts` opens the narrowed tab, from a service argument, an incident row (host-resolved), or a Quick Pick.

**Tech Stack:** TypeScript strict, Vitest, `@nimbus-dev/client` 0.26.0 (`oncallNow`, `OncallNowResult`, `IncidentSummary.service`).

**Spec:** `docs/superpowers/specs/2026-12-15-oncall-by-service-design.md`

## Global Constraints

- No `vscode` import in `src/oncall/` or `src/context/service-signal.ts`; no new `real-*.ts` adapter is needed.
- `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`, no `console`.
- Reaches no model, writes nothing; `test/unit/egress-choke-point.test.ts` must keep passing unchanged.
- Service term: trimmed, non-empty, ≤ 128 characters.
- Per-service cache: 5-minute TTL (`300_000`), one read in flight per key, 30 s backoff per key (`ONCALL_BACKOFF_MS`), at most 50 keys (oldest dropped), shares latch key `ONCALL_NOW_METHOD`.
- Panel: on-call rows only for the first **3** services shown, counted separately from deploy checks; at most 2 names, then `+N`.
- `userEmail` is never shown or logged; an e-mail-shaped `userName` (`isEmailShaped`) reads `someone (name not shown)`; a result is never logged (it names people).
- Copy fixed by the spec: `On call: <names> (until <time>)`, `next: <name>`, `Nobody on call for <service>`, `No rotation matched to <service>`, `Couldn't read who is on call`, ` · schedule data may be old`, loose label `On call (schedule "<name>"): <names>`.

## Review Focus

1. **Loose match with no matching name in the shifts** (`service_name` / `schedule_or_policy` but the containing name is only in `next`, or nowhere) — must still be labelled loose, never shown as exact. Test in Task 2.
2. **Every current shift is you, or every name is e-mail-shaped** — the line reads `you` / `someone (name not shown)`, never an address, and duplicates collapse. Test in Task 2.
3. **`-32601` from a per-service read after the chip has succeeded** — the latch is set for both; the chip's next `get` reports `unsupported`, and one `clear()` of either lifts it for both (they're cleared together). Test in Task 1.
4. **A reconnect while a per-service read is in flight** — the stale result must not be stored after `clear()`. Test in Task 1.
5. **A service id with characters that break a tab title** (`/`, `#`, newline) — title goes through `safeTitlePart`; an empty part falls back to `On call — service.md`. Test in Task 4.

---

### Task 1: Per-service read cache

**Files:**
- Create: `src/oncall/service-cache.ts`
- Test: `test/unit/oncall-service-cache.test.ts`

**Interfaces:**
- Consumes: `OncallClientLike`, `OncallRead`, `ONCALL_NOW_METHOD`, `ONCALL_NOW_UNSUPPORTED`, `ONCALL_BACKOFF_MS` from `./now-cache.js`; `UnsupportedLatch`, `isMethodNotFound` from `../rpc-errors.js`.
- Produces:
  ```ts
  export const ONCALL_SERVICE_TTL_MS = 300_000;
  export const ONCALL_SERVICE_MAX_KEYS = 50;
  export interface OncallServiceCache {
    /** Never rejects. Keyed by the exact string sent. `ignoreBackoff` is for an explicit Retry. */
    get(service: string, opts?: { ignoreBackoff?: true }): Promise<OncallRead>;
    /** Forgets every key and deletes the ONCALL_NOW_METHOD latch. */
    clear(): void;
  }
  export function createOncallServiceCache(deps: OncallNowCacheDeps): OncallServiceCache;
  ```

- [ ] **Step 1: Write the failing tests** — one `describe("createOncallServiceCache")` with:
  - `reads once per key within 5 minutes` — two `get("pay")` at t=0 and t=299_999 → `oncallNow` called once with `{ service: "pay" }`; at t=300_000 → called again.
  - `keys are separate` — `get("pay")`, `get("ledger")` → two calls.
  - `joins a read in flight` — two concurrent `get("pay")` → one call, same result.
  - `backs off 30 s per key after a failure` — reject once; `get("pay")` at t=1 returns the same `failed` read without a call; `get("ledger")` still calls; at t=30_000 `pay` calls again.
  - `-32601 latches the shared method` — reject with a method-not-found error → `{ kind: "unsupported" }`, `latch.get(ONCALL_NOW_METHOD) === ONCALL_NOW_UNSUPPORTED`, and a later `get("other")` makes no call. Also: build a chip cache (`createOncallNowCache`) on the same latch → its `get` returns `unsupported` without a call.
  - `disconnected` — `client()` undefined → `{ kind: "disconnected" }`, **even with a fresh stored read** (the connection is checked before the stored read is reused).
  - `ignoreBackoff skips the backoff` — after a failure, `get("pay", { ignoreBackoff: true })` at t=1 calls again.
  - `failed carries the code` — reject with a `-32602` JSON-RPC error → `{ kind: "failed", code: -32602 }`, and `log.warn` is called once with a message containing `oncall.now rejected` and the service (clamped one line); a second `get` inside the backoff logs nothing.
  - `drops the oldest key past 50` — 51 distinct keys, then `get(first)` calls again; `get(51st)` does not.
  - `clear fences an in-flight read` — start `get("pay")`, `clear()`, resolve → the next `get("pay")` calls again; `clear()` deletes the latch.
  - `never logs the result` — the logger's calls contain no shift `userName`.

- [ ] **Step 2: Run** `bunx vitest run test/unit/oncall-service-cache.test.ts` — expect FAIL (module missing).

- [ ] **Step 3: Implement `createOncallServiceCache` in `src/oncall/service-cache.ts`.** A `Map<string, Entry>` with insertion order as LRU (delete + set on write); per entry: stored `{ result, at }`, `failure`, `inflight`; one `epoch` bumped by `clear()`. Same latch handling and log wording style as `now-cache.ts` (`oncall: the Gateway has no oncall.now…` on -32601; on -32602 `oncall.now rejected "<plainLine(service, 60)>": <errMsg>`, since the term is the editor's own and this is a bug; `oncall read failed: <errMsg>` otherwise — never the service result). The `-32602` is logged **here**, once per read, not by the panel, whose Service section is uncached and re-collected on every tick.

- [ ] **Step 4: Run** the test file — expect PASS.

- [ ] **Step 5: Commit** — `feat(oncall): cache who is on call per service`.

---

### Task 2: Match classification and the panel line

**Files:**
- Create: `src/oncall/service-line.ts`
- Test: `test/unit/oncall-service-line.test.ts`

**Interfaces:**
- Consumes: `OncallNowResult`, `OncallShiftView`; `OncallRead` (Task 1); `isEmailShaped` from `../email-shaped.js`; `plainLine` from `../markdown-text.js`; `formatWallTime` from `../sidebar/relative-time.js`.
- Produces:
  ```ts
  export type OncallMatch =
    | { kind: "exact" }
    | { kind: "loose"; what: "schedule" | "policy" | "service"; name: string | undefined };
  /** Only for `ok` / `none_on_call`; reads `resolvedVia` and every shift in `shifts` then `next`. */
  export function classifyMatch(r: OncallNowResult, term: string): OncallMatch;
  export const NAME_HIDDEN = "someone (name not shown)";
  export function shiftName(s: Pick<OncallShiftView, "userName" | "isMe">): string;
  export interface OncallLine { label: string; detail?: string; iconId: string; failed?: true }
  /** undefined = no row (no_data, unsupported, disconnected, -32602, unknown status). */
  export function oncallServiceLine(read: OncallRead, service: string, now: number): OncallLine | undefined;
  ```

- [ ] **Step 1: Write the failing tests:**
  - `classifyMatch`: `binding` and `service_id` → exact; `service_name` with a shift whose `serviceNames` includes `" PAY "`-insensitive equal to `"pay"` → exact; `service_name` with only `"payments-api"` → `{ kind: "loose", what: "service", name: "payments-api" }`; `schedule_or_policy` with `scheduleName: "Pay"` → exact; with `scheduleName: "Payroll primary"` → loose schedule `"Payroll primary"`; with only `policyName: "Payroll escalation"` → loose policy; a containing name found only in `next` → loose with that name; none found anywhere → `{ kind: "loose", what: "service" | "schedule", name: undefined }`; `resolvedVia: null` or an unknown string → loose, `name: undefined`.
  - `shiftName`: `isMe` → `"you"`; `"dana@x.io"` and `"dana @ x.io"` and `"dana\u200b@x.io"` → `NAME_HIDDEN`; `""` and `"  "` → `NAME_HIDDEN`; a 300-char name → one line clamped (≤ 60 chars). Built on `nameOr(userName, NAME_HIDDEN)`.
  - loose names: a multi-line, 300-char schedule name in the label comes out one line, clamped to 60.
  - `oncallServiceLine` (`now` = a fixed local time, shifts' `endMs` later the same day):
    - `ok`, exact, one shift Dana until 18:00, next Lee → `{ label: "On call: Dana (until 18:00)", detail: "next: Lee", iconId: "bell" }`.
    - `next[0]` is you → `next: you`; e-mail-shaped → `next: someone (name not shown)`; no output contains any `userEmail`.
    - `ok` with empty `shifts` → `On call: you` when `youAreOnCall`, else `On call: no shift listed`.
    - three distinct names plus a duplicate → `On call: A, B +1 (until …)`; `until` is the earliest non-null `endMs`; all `endMs` null → no `(until …)`.
    - loose schedule → label starts `On call (schedule "Payroll primary"): `; loose with `name: undefined` → `On call (loose match): `.
    - a stale source → detail ends ` · schedule data may be old`; with no `next` → detail is `schedule data may be old`.
    - `none_on_call` → `{ label: "Nobody on call for pay", iconId: "warning" }`; with `next` and a stale source, the same detail as `ok`; loose → the detail leads with `matched schedule "Payroll primary"` (` · ` before the rest), so a loose "nobody" says what it matched.
    - `no_match` → `{ label: "No rotation matched to pay", iconId: "bell" }`.
    - `no_data`, `unsupported`, `disconnected`, an unknown status → `undefined`.
    - `failed` with `code: -32602` → `undefined`; any other `failed` → `{ label: "Couldn't read who is on call", iconId: "error", failed: true }`.
    - no output string contains a shift's `userEmail`.

- [ ] **Step 2: Run** `bunx vitest run test/unit/oncall-service-line.test.ts` — expect FAIL.

- [ ] **Step 3: Implement** `classifyMatch`, `shiftName`, `oncallServiceLine` in `src/oncall/service-line.ts`. Comparison: `trim().toLowerCase()` on both sides; containment for the loose name uses the same normalisation. Name list: `shiftName` over `shifts`, deduplicated in order. Time via `formatWallTime(now, ms)`. The service in labels via `plainLine(service, 60)`.

- [ ] **Step 4: Run** the test file — expect PASS.

- [ ] **Step 5: Commit** — `feat(oncall): say who is on call for one service, exact or loose`.

---

### Task 3: The Service section's on-call rows

**Files:**
- Modify: `src/context/service-signal.ts`
- Modify: `src/extension.ts` (build the cache beside `oncallCache`, same deps; add `oncall: { get: (s) => oncallServiceCache.get(s) }` to the context view's `services` deps; `oncallServiceCache.clear()` directly after `oncallCache.clear()` in `dropServiceCaches`, **and** directly after `oncallChip.disconnected()` in the state listener — the chip's disconnect clears its own cache and so lifts the shared latch, and both must go together)
- Test: `test/unit/context-service-signal.test.ts`

**Interfaces:**
- Consumes: `OncallRead` (Task 1), `oncallServiceLine` (Task 2).
- Produces: `ServiceSignalDeps.oncall?: { get(service: string): Promise<OncallRead> }`; the row action `{ kind: "command", id: "nimbus.showOncallNowFor", args: [{ service: s.id }] }` (Task 4 registers the command).

- [ ] **Step 1: Write the failing tests** in `context-service-signal.test.ts` (extend `build` with an optional `oncall` stub):
  - `adds an on-call row after each of the first three services` — five matched services, `oncall.get` resolving `ok` → rows are `service, oncall, service, oncall, service, oncall, service, service`; `get` called with `"a"`, `"b"`, `"c"` only; each on-call row's `action` is `{ kind: "command", id: "nimbus.showOncallNowFor", args: [{ service: "<id>" }] }`; the service rows keep `nimbus.brief.ownership`.
  - `counts on-call reads apart from deploy checks` — undeclared services still get on-call rows; deploy checks still stop at 3 declared.
  - `no row for no_data / unsupported` — only service rows.
  - `a failed read marks the section transient` — `failed` (not -32602) → the row is `Couldn't read who is on call` with an `error` icon, and `section.transient === true`.
  - `no oncall dep → unchanged` — the existing tests pass as they are.
  - `-32602 gives no row` — `failed` with `code: -32602` → only service rows, section not transient (the cache logged it).

- [ ] **Step 2: Run** `bunx vitest run test/unit/context-service-signal.test.ts` — expect the new tests to FAIL.

- [ ] **Step 3: Implement** in `serviceSection`: read the first 3 shown services' on-call in the same `Promise.all` as the deploy checks (separate counter, `MAX_ONCALL_LINES = 3`); build rows as a flatMap so each on-call row follows its service row; `transient: true` on the section when any line has `failed`. Then wire `src/extension.ts` as listed above.

- [ ] **Step 4: Run** the test file, then `bun run typecheck` — expect PASS.

- [ ] **Step 5: Commit** — `feat(context): who is on call under each service`.

---

### Task 4: *Show Who Is On Call for…* — the narrowed tab

**Files:**
- Modify: `src/oncall/render-now.ts` (e-mail-shaped names hidden through `shiftName`; add `renderOncallNowFor`, `oncallForTitle`)
- Modify: `src/oncall/commands.ts` (add `showNowFor`)
- Modify: `src/extension.ts` (register `nimbus.showOncallNowFor`)
- Modify: `package.json` (command `nimbus.showOncallNowFor`, title `Show Who Is On Call for…`, category `Nimbus`, palette-visible)
- Test: `test/unit/oncall-render-now.test.ts`, `test/unit/oncall-commands.test.ts`, `test/unit/manifest-oncall.test.ts`

**Interfaces:**
- Consumes: `OncallServiceCache` (Task 1), `classifyMatch`, `shiftName`, `NAME_HIDDEN` (Task 2); the catalog pick source `servicePickCatalog(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>` already in `extension.ts`.
- Produces:
  ```ts
  // render-now.ts
  export function oncallForTitle(service: string): string; // `On call — <safeTitlePart>.md`, else `On call — service.md`
  export function renderOncallNowFor(r: OncallNowResult, service: string, now: number): string;
  // commands.ts — added to OncallCommandDeps and the returned object
  readNowFor(service: string, opts?: { ignoreBackoff?: true }): Promise<OncallRead>;
  services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>;
  showNowFor(arg?: unknown): Promise<void>;
  // { service: string } → trimmed, when validateHandoffService accepts it (one line, 1–128), else undefined
  export function serviceArg(arg: unknown): string | undefined;
  ```
  `readNowFor` and `services` are new **required** deps: the existing `setup()` in `oncall-commands.test.ts` gains stubs for both.

- [ ] **Step 1: Write the failing render tests** (`oncall-render-now.test.ts`):
  - `hides an e-mail-shaped name` in `renderOncallNow` — a shift (and a `next` shift) named `dana@x.io`, or blank, renders `someone (name not shown)` and the address appears nowhere (this changes the unfiltered tab too: the owner's rule is that an address is never shown). Implemented as `nameOr(s.userName, NAME_HIDDEN)` **before** the existing `proseLine(t, 200)`, so escaping and the 200-char clamp stay; a name with `*` still comes out escaped.
  - `renderOncallNowFor` leads with `Who is on call for \`pay\`, matched by its service binding in nimbus.toml.` for `binding`; `by PagerDuty service id` for `service_id`; `by PagerDuty service name` / `by schedule or policy name` for the other two, each followed by ` — a loose match: it contains "pay" ("Payroll primary").` when `classifyMatch` is loose (the parenthetical left out when the loose name is undefined); an unknown `resolvedVia` string → `matched by the Gateway's \`<v>\` rule`; no `matched by` clause when `resolvedVia` is null; then the `renderOncallNow` body. The service goes through `inlineCode(plainLine(service, 128))`, the loose name through `proseLine(name, 200)`; a service containing a backtick and `*` renders inert.
  - On `no_match` it adds: `To tie a service to its rotation, add a \`[ci.service.<id>]\` binding with its PagerDuty services to nimbus.toml.`
  - `oncallForTitle("pay")` → `On call — pay.md`; `oncallForTitle("a/b#c")` → `On call — abc.md`; `oncallForTitle("/#")` → `On call — service.md`.

- [ ] **Step 2: Write the failing command tests** (`oncall-commands.test.ts`, `describe("showNowFor")`):
  - `with a service argument opens directly` — `showNowFor({ service: " pay " })` → `readNowFor("pay")`, `open("On call — pay.md", …)`, no pick.
  - `ignores a bad argument and picks` — `{ service: "" }`, `{ service: 5 }`, a 129-char string, `"a\nb"`, `"pay"` (bare) → `services()` then `pick`.
  - `tells before it asks` — latched (`latch.get(ONCALL_NOW_METHOD)` set) → `warn(latched)`, no pick; disconnected (`client()` undefined) → `info("Nimbus: not connected to the Gateway.")`, no pick.
  - `pick order` — repo services first, then the others (no duplicates), then `Type a name…`; labels go through `plainLine(id, 128)` with codicons neutralised (an id `$(alert)` shows literally); picking a service reads it; `Type a name…` → `input` with `validateHandoffService` as the validator; the trimmed value is read.
  - `no catalog` → the pick holds only `Type a name…`.
  - `no_match` → `open` then `info("Nimbus: no rotation matched to pay.", "Choose Another…")`; choosing it reopens the pick.
  - `disconnected` → `info("Nimbus: not connected to the Gateway.")`; `unsupported` → `warn(message)`; `failed` -32602 → `log.warn` with `oncall.now rejected`, `error("Nimbus: the Gateway did not accept that service name.")`; other `failed` → `warn(…, "Retry")`, Retry reads again with `{ ignoreBackoff: true }`.
  - `the Gateway's -32602 text is not shown` — the error dialog text does not contain it.

- [ ] **Step 3: Write the failing manifest test** (`manifest-oncall.test.ts`): `nimbus.showOncallNowFor` is contributed with title `Show Who Is On Call for…` and is not hidden from the palette.

- [ ] **Step 4: Run** the three files — expect FAIL.

- [ ] **Step 5: Implement** `oncallForTitle`, `renderOncallNowFor` and the `shiftName` change in `render-now.ts`; `serviceArg` and `showNowFor` in `commands.ts` (loop like `showNow`; the pick items carry `{ service?: string; type?: true }`); register in `extension.ts` with `readNowFor: (s, o) => oncallServiceCache.get(s, o)`, `services: servicePickCatalog` and the existing `client` / `latch`; the handler is `(arg) => oncallCommands.showNowFor(arg)` for now (Task 5 adds the incident resolution); add the command to `package.json`.

- [ ] **Step 6: Run** the three files plus `bun run typecheck` — expect PASS.

- [ ] **Step 7: Commit** — `feat(oncall): Show Who Is On Call for one service`.

---

### Task 5: The Incidents view entry

**Files:**
- Modify: `src/incidents/list.ts` (`contextValue` gains `.service` when `s.service` is a string `validateHandoffService` accepts: `nimbus.incident.service`, `nimbus.incident.pagerduty.service`)
- Modify: `package.json` (`view/item/context` entry for the **existing** `nimbus.showOncallNowFor`, `when: view == nimbus.incidentsView && viewItem =~ /^nimbus\\.incident.*\\.service$/`, group `2_brief`; the `nimbus.brief.oncall` entry's `when` becomes `view == nimbus.incidentsView && viewItem =~ /^nimbus\\.incident\\.pagerduty/`. No new command: the menu shows *Show Who Is On Call for…*, which the spec leaves open)
- Modify: `src/extension.ts` (the `nimbus.showOncallNowFor` handler: `const s = incidents.resolve(arg)?.service;` a valid `s` → `showNowFor({ service: s })`, else `showNowFor(arg)` — an incident row missing from the last load falls through to the pick, never to a claim that it has no service)
- Test: `test/unit/incidents-list.test.ts`, `test/unit/manifest-incidents.test.ts`

**Interfaces:**
- Consumes: `IncidentsView.resolve(arg): IncidentSummary | undefined`; `showNowFor`, `serviceArg` (Task 4); `validateHandoffService` from `src/oncall/handoff-window.ts`.
- Produces: nothing further.

- [ ] **Step 1: Write the failing tests:**
  - `incidents-list`: the fixture `sum()` defaults `service: "pay"`, so the existing `contextValue` assertions (around lines 182 and 209) become `nimbus.incident.pagerduty.service` / `nimbus.incident.service`; new cases: `service: null`, `""`, `"a\nb"` and a 129-char string → no `.service` suffix.
  - `manifest-incidents`: `PAGERDUTY_WHEN` updated to the regex form; `nimbus.showOncallNowFor` is in `view/item/context` with the `.service$` clause; the row-menu count goes from 4 to 5; the four `contextValue` strings are checked against each regex (record/timeline/findings match all four; the brief matches only the two pagerduty ones; on-call matches only the two `.service` ones).

- [ ] **Step 2: Run** `bunx vitest run test/unit/incidents-list.test.ts test/unit/manifest-incidents.test.ts` — expect FAIL.

- [ ] **Step 3: Implement** the `contextValue` change, the manifest entries and the handler change.

- [ ] **Step 4: Run** the two files, `bun run typecheck`, `bun run lint` — expect PASS.

- [ ] **Step 5: Commit** — `feat(incidents): who is on call for an incident's service`.

---

### Task 6: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (the on-call paragraph: the per-service line, the narrowed tab, the incident entry; exact/loose rule)
- Modify: `docs/architecture.md` (the decisions: why a per-service read rather than grouping the chip's answer (approach C rejected), exact vs loose and why loose is shown labelled, 3 lines counted apart from deploy checks, the shared latch cleared in one call, e-mail-shaped names now hidden in the on-call tab)
- Modify: `docs/ROADMAP.md` (remove *Who is on call, by service*)
- Modify: `docs/development.md` (real-editor checklist: a repository with a declared service bound in `nimbus.toml`; a loose match by schedule name; `no_match`; an incident row with a service; disconnect clears the line)
- Modify: `README.md` (the **On call** bullet)
- Delete: the spec and this plan only after the F5 pass (not in this PR)

- [ ] **Step 1:** Edit the five docs.
- [ ] **Step 2:** Run the full gate: `bun run test && bun run typecheck && bun run lint && bun run check-settings-docs && bun run build && bun run check-bundle && bun run check-vsix-contents` — all pass.
- [ ] **Step 3: Commit** — `docs(oncall): who is on call, by service`.
