# Browse Nimbus extensions, read-only — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** *Search Nimbus Extensions…* (search → pick → a read-only entry tab with a copyable install command) and *Show Extension Registries*.

**Architecture:** `src/extensions/` — `client.ts` (the three reads, error classifier), pure `picks.ts` (hits → pick items, query validation), `render.ts` (entry tab, registries tab, install lines, JSON redaction), `commands.ts` over injected deps; wiring in `extension.ts` and `package.json`.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` 0.26.0 (`registry.d.ts`), Vitest, Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-extension-browse-design.md` — its *Review* section is binding.

## Global Constraints

- Only `registryList`, `registrySearch`, `registryInfo`; no file under `src/` names `registryAdd` / `registryRefresh` / `registryRemove` / `registryInstall` / `registryCloneSource` or `registry.add` / `.refresh` / `.remove` / `.install` / `.cloneSource`.
- Search and info: `{ timeoutMs: 60_000 }`. No model; outside the gate.
- No e-mail-shaped value anywhere shown; Gateway messages and registry errors logged at debug only, never shown.
- Install command only for id `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`, registry `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, not blocked.
- No `vscode` in `src/extensions/`.

## Review Focus

1. A search where every registry failed and nothing matched — the warning, then the no-match message (Task 3).
2. An entry from the public registry (not in `registryList`) — the bare install line, no `--registry` (Task 2).
3. `provenance` holding `{ signer: { email: "dana@example.com" } }` — not shown (Task 2).
4. A hit named `$(alert) dana@example.com` — no codicon, no address in the pick or the title (Tasks 1, 3).
5. The demo's `ERR_DEMO_FORBIDDEN` (in `data.code`, `data.kind`) on the first search, then again — information both times, the second sends nothing (Task 3).

---

### Task 1: Client seam and the pick

**Files:** Create `src/extensions/client.ts`, `src/extensions/picks.ts`; Test `test/unit/extensions-client.test.ts`, `test/unit/extensions-picks.test.ts`, fixtures `test/unit/extensions-fixtures.ts`.

**Produces:**
- `ExtensionsClientLike` (the three reads, signatures as the client's).
- `EXTENSIONS_METHOD = "registry.search"` (the latch key), `EXTENSIONS_TIMEOUT_MS = 60_000`.
- `EXTENSIONS_DEMO`, `EXTENSIONS_UNSUPPORTED` (copy from the spec).
- `type ExtensionsFailure = "demo" | "unsupported" | "timeout" | "registry" | "lan" | "other"` and `classifyExtensionsError(e: unknown): ExtensionsFailure` — `data.kind === "demo_forbidden"` or token `ERR_DEMO_FORBIDDEN` → demo; `-32601` → unsupported; non-JSON-RPC error whose message starts `IPC request timed out after` → timeout; token starting `ERR_REGISTRY_` → registry; a message saying the namespace is refused over the LAN (`/LAN/`) on a JSON-RPC error → lan; else other.
- `extensionsErrorToken(e: unknown): string | undefined` (`data.code` `ERR_*` first, then `rpcErrorToken`).
- `validateQuery(v: string): string | undefined` (empty after trim, a line break or control character, or over 200 → a message); `shownName(hit): string` (the name, or the id when the name is e-mail-shaped or blank, or `an extension (name not shown)` when both are); `publisherText(verified, publisherId): string` (`github <account>` / the id / `a publisher (name not shown)`); `hitItems(hits): Array<{ label; description; detail; hit }>` — all through `noCodicons(plainLine(…))`; detail: versions (`stable 1.2.0 · beta 1.3.0-b1`, `no stable version`), publisher, quality (`quality 87/100 (13/15)` / `not scored`), `blocked`.

- [ ] **Step 1: Failing tests** — each classifier branch (demo by `data.kind`, by token in `data.code`, by message token; `-32601`; timeout message on a plain `Error`; `ERR_REGISTRY_NOT_FOUND`; LAN; other); `validateQuery`; `shownName` for `$(alert) dana@example.com` → the id, and both e-mail-shaped → the fallback; `hitItems` with codicons stripped, an e-mail-shaped publisher id, a verified publisher, quality `null`, blocked.
- [ ] **Step 2:** `bunx vitest run test/unit/extensions-client.test.ts test/unit/extensions-picks.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same command — Expected: PASS.
- [ ] **Step 5:** Commit `feat(extensions): the registry reads and the search pick`.

### Task 2: The tabs

**Files:** Create `src/extensions/render.ts`; Test `test/unit/extensions-render.test.ts`.

**Produces:**
- `extensionTitle(name: string, id: string): string` — `Extension — <safeTitlePart>.md`, falling back to the id, then `Extension.md`.
- `redactJson(v: unknown): unknown` — a copy with e-mail-shaped string leaves replaced by `(an address)` (arrays, objects, depth ≤ 20, then `"…"`).
- `installLines(id: string, registry: string, listed: ReadonlySet<string>, versions: RegistryInfoVersion[], blocked: boolean): string[]` — the fenced lines, or the one sentence that replaces them.
- `renderExtension(info: RegistryInfoFull, name: string, blocked: boolean, listed: ReadonlySet<string>, now: number, safeUrl: (u: string) => string | undefined): string`.
- `renderRegistries(r: RegistryListResult, now: number): string`; `REGISTRIES_TITLE = "Extension registries.md"`.

- [ ] **Step 1: Failing tests**
  - `installLines`: listed registry → `nimbus extension install com.example.notion --registry main`; unlisted → bare; a beta → also `--channel beta`; only beta → only that form; blocked → no command, a blocked sentence; an id `x; rm -rf` or registry `a b` → the sentence.
  - `redactJson`: nested address replaced, the input not mutated, a non-address untouched.
  - `renderExtension`: blocked banner first; publisher (verified account linked to `https://github.com/<acct>` when it matches `^[A-Za-z0-9-]{1,39}$`, an e-mail-shaped id not shown); fingerprint in inline code; versions newest first, at most 20, `N more not shown`; quality `null` → *not scored*, `qualityInvalid` → *quality unreadable*; no versions → *The registry lists no versions.*; permissions fenced JSON, absent → its sentence, `{}` → *(empty)*; a JSON string holding ``` gets a longer fence; a 5,000-character blob cut (`(cut)`); provenance `null` → its sentence; `reportUrl` linked only through `safeUrl`; every Gateway string escaped (`*`, `[`).
  - `renderRegistries`: each row; `lastFetchedAt: null` → *never*; bad `generatedAt` → *unknown*; stale; the URL in inline code and not a link; none → the sentence and `nimbus registry add`.
- [ ] **Step 2:** `bunx vitest run test/unit/extensions-render.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Expected: PASS.
- [ ] **Step 5:** Commit `feat(extensions): an extension's entry and the registries, rendered`.

### Task 3: Commands and wiring

**Files:** Create `src/extensions/commands.ts`; Modify `src/extension.ts`, `package.json`; Test `test/unit/extensions-commands.test.ts`, `test/unit/manifest-extensions.test.ts`.

**Produces:** `createExtensionsCommands(deps: CommandUi & { client(): ExtensionsClientLike | undefined; latch: UnsupportedLatch }): { search(): Promise<void>; showRegistries(): Promise<void> }`; commands `nimbus.searchExtensions` (*Search Nimbus Extensions…*) and `nimbus.showExtensionRegistries` (*Show Extension Registries*), both palette-visible.

- [ ] **Step 1: Failing tests**
  - latched demo → information, no input; latched unsupported → warning; not connected → information, no input.
  - input cancelled or where-pick cancelled → no call; *Your registries* → `{ query }`, the public one → `{ query, includeBuiltin: true }`; both with `{ timeoutMs: 60_000 }`; the where-pick's detail mentions the egress ledger.
  - registry errors → one warning naming the registries (not their error text) **before** the hits pick; `builtinSkippedForAirGap` → information before the pick; no hits → information with the query; with errors and no hits → the warning, then the no-match message.
  - choosing a hit → `registryInfo({ id, registry }, { timeoutMs: 60_000 })` and `registryList()` through the **searching** client; opens `extensionTitle` with `renderExtension`; a `registryList` failure still opens the tab with an empty listed set (bare install lines); a report-only reply → the generic failure.
  - a client replaced between search and pick → no info call, a warning.
  - demo (`data: { code: "ERR_DEMO_FORBIDDEN", kind: "demo_forbidden" }`) → information, latched, second run asks nothing; `-32601` → warning, latched; from a replaced client → nothing latched.
  - timeout → its message with Retry, Retry searches again; `ERR_REGISTRY_X` on info → *Nimbus could not read that extension. (ERR_REGISTRY_X)*, no Retry; other → error with Retry; LAN → no Retry. Logs never contain a Gateway message (`secret-url`) or a registry error's text.
  - `showRegistries`: opens `REGISTRIES_TITLE`; demo → information, latched under the same key.
  - manifest: both commands contributed, palette-visible.
- [ ] **Step 2:** run both files — Expected: FAIL.
- [ ] **Step 3:** Implement; register with `connectedClient` and `unsupportedLatch`.
- [ ] **Step 4:** The full gate — Expected: pass.
- [ ] **Step 5:** Commit `feat(extensions): search Nimbus extensions and show the registries`.

### Task 4: Boundary test and docs

- [ ] `extensions` joins the choke-point scan; a test that no file under `src/` names the ten registry write names (needles built with `.join`, a length assertion); watch it fail once.
- [ ] Docs: `CLAUDE.md`, `docs/architecture.md` (*Browsing extensions*: why a pick and a tab, why outside the gate though the Gateway fetches, the install command rule, JSON redaction), `docs/ROADMAP.md` (item removed), `docs/development.md` (real-install check: the demo refuses; one registry or the public one), README.
- [ ] `bun run lint && bun run check-settings-docs && bunx vitest run test/unit/egress-choke-point.test.ts` — Expected: pass. Commit `docs(extensions): browsing Nimbus extensions`.

---

## Plan review (Antigravity, 2026-12-20) — binding corrections

1. `noCodicons` escapes `$(` to `\$(`; tests assert no unescaped `$(` (`/(?<!\\)\$\(/`).
2. Blocked = the hit's `blocked` or `versions[0]?.blocked === true`, in `installLines` and `renderExtension`; a test with only the newest version blocked.
3. `access` is rendered like `permissions` (present, `{}`, absent, an address), with tests.
4. E-mail guards on `extensionTitle`, `publisherText` (`verified.github` too) and the pick's description (id, registry); `renderExtension` tests with an address in `provenance`, `evidence`, `permissions` and `access`; a Task 3 test that `$(alert) dana@example.com` shows in no pick, progress title or tab title.
5. `ERR_REGISTRY_*` on search → *Nimbus could not search the registries. (<token>)*, no Retry, tested. A `registryList` timeout is `other`, never the 60 s copy.
6. The hits pick's placeholder: *Choose an extension — the Gateway fetches its manifest from the registry*; asserted.
7. `{ query }` or `{ query, includeBuiltin: true }`, never `includeBuiltin: undefined`; pick items carry concrete strings; index reads guarded.
8. `input({ prompt, value: "", validateInput: validateQuery })`; the result is trimmed and re-validated; the no-match message clamps the query to 80 (tested).
9. LAN and timeout tests build `new JsonRpcError(...)` from the client; a `JsonRpcError` whose message starts `IPC request timed out after` is not a timeout.
10. Fallback wording: *the id or registry name is not one the editor can quote safely*. Info and list run in `Promise.allSettled`; the client is re-checked after both settle, before opening, latching or retrying. `showRegistries` gets a `-32601` test.
