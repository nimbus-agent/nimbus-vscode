# Memory and tribal knowledge, read-only — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two read-only tabs: what Nimbus remembers (`memoryList`) and the questions that keep being asked (`tribalList`).

**Architecture:** `src/memory/` and `src/tribal/`, each a one-read client seam, a pure renderer and commands over injected deps; a shared `redactAddresses` in `email-shaped.ts` and `rpcDataToken` in `rpc-errors.ts`; wiring in `extension.ts` and `package.json`.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` 0.26.0 (`memory.d.ts`, `tribal.d.ts`), Vitest, Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-memory-tribal-design.md` — its *Review* section is binding.

## Global Constraints

- Only `memoryList` and `tribalList`; no file under `src/` names `memoryForget`, `memory.forget`, or `tribalStart` / `tribalStop` / `tribalScan` / `tribalDismiss` / `tribalCapture` or their `tribal.*` wire names.
- No summary or question text is logged; errors log their code or token only.
- No e-mail-shaped text in either tab (`redactAddresses`).
- Terminal lines only for an id matching `^mem_[0-9a-f]{16}$`.
- No `vscode` in either directory; strict TS, `exactOptionalPropertyTypes`, no `any`.

## Review Focus

1. A summary containing `dana@example.com` and one containing `dana @ example . com` (Task 1).
2. A question containing backticks, `*`, a link and an address (Task 2).
3. `total` of 900 with 500 returned — the not-shown line (Task 1).
4. Tribal off (`-32601`) on the first run, then again — the second sends nothing and shows no pick (Task 3).
5. A status string the client does not know (`"archived"`) — counted and escaped (Task 2).

---

### Task 1: Shared helpers and the memory tab

**Files:** Modify `src/email-shaped.ts`, `src/rpc-errors.ts`, `src/standing/client.ts`; Create `src/memory/client.ts`, `src/memory/render.ts`; Test `test/unit/email-shaped.test.ts` (existing), `test/unit/rpc-errors.test.ts` (existing or new), `test/unit/memory-render.test.ts`.

**Produces:** `redactAddresses(text: string): string` (word replacement with `(an address)`; whole-text backstop `(text not shown: it contains an address)`); `rpcDataToken(e: unknown): string | undefined`; `MemoryClientLike { memoryList(p?: MemoryListParams): Promise<MemoryListResult> }`, `MEMORY_METHOD = "memory.list"`, `MEMORY_UNSUPPORTED`, `MEMORY_UNAVAILABLE`, `MEMORY_FORBIDDEN`, `MEMORY_LIMIT = 500`; `MEMORY_TITLE = "Nimbus memory.md"`; `renderMemory(r: MemoryListResult, now: number): string`.

- [ ] **Step 1: Failing tests** — `redactAddresses("ask dana@example.com now")` → `ask (an address) now`; `"dana @ example . com"` → the backstop; plain text unchanged. `rpcDataToken({ data: { code: "ERR_X" } })` → `ERR_X`; falls back to the message token. `renderMemory`: status lines (on/off, retention, pending, total); off → the `[memory] episodic = true` line; memories newest `endedAt` first; a summary with an address redacted and fenced (a summary containing ``` gets a longer fence); a summary over 2,000 characters clamped; a session id in inline code; `embedded` → *can be recalled*; a valid id in inline code with the forget line explained once, an invalid id → *id not shown*; `total` 900 with 500 memories → `400 more not shown` and `nimbus memory list`; no memories → *Nothing is remembered.*
- [ ] **Step 2:** `bunx vitest run test/unit/email-shaped.test.ts test/unit/rpc-errors.test.ts test/unit/memory-render.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement; `standingErrorToken` delegates to `rpcDataToken`.
- [ ] **Step 4:** Same command plus `test/unit/standing-client.test.ts` — Expected: PASS.
- [ ] **Step 5:** Commit `feat(memory): what Nimbus remembers, rendered`.

### Task 2: The tribal tab

**Files:** Create `src/tribal/client.ts`, `src/tribal/render.ts`; Test `test/unit/tribal-render.test.ts`.

**Produces:** `TribalClientLike { tribalList(p?: TribalListParams): Promise<TribalListResult> }`, `TRIBAL_METHOD = "tribal.list"`, `TRIBAL_OFF`; `TRIBAL_LIMIT = 500`; `tribalTitle(status?: string): string` (`Repeated questions.md` / `Repeated questions — <status>.md`); `renderTribal(list: TribalListResult, filtered: boolean, now: number, safeUrl: (u: string) => string | undefined): string`.

- [ ] **Step 1: Failing tests** — order kept; question escaped (backticks, `*`, `[x](y)` do not render) with an address redacted, clamped to 300; count, first/last seen, status, platform and channel in inline code (a newline in either removed); captured page as a link when `safeUrl` accepts it, else inline code; counts by status (unknown `archived` included, escaped) only when not filtered; 520 clusters → 500 shown and `20 more not shown`, counts over all 520; none → *No repeated questions.*
- [ ] **Step 2:** `bunx vitest run test/unit/tribal-render.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Expected: PASS.
- [ ] **Step 5:** Commit `feat(tribal): the questions that keep being asked, rendered`.

### Task 3: Commands and wiring

**Files:** Create `src/memory/commands.ts`, `src/tribal/commands.ts`; Modify `src/extension.ts`, `package.json`; Test `test/unit/memory-commands.test.ts`, `test/unit/tribal-commands.test.ts`, `test/unit/manifest-memory-tribal.test.ts`.

**Produces:** `createMemoryCommands(deps: CommandUi & { client(): MemoryClientLike | undefined; latch: UnsupportedLatch }): { show(): Promise<void> }`; `createTribalCommands(deps: CommandUi & { client(): TribalClientLike | undefined; latch: UnsupportedLatch }): { show(): Promise<void> }`; commands `nimbus.showMemory`, `nimbus.showTribal`.

- [ ] **Step 1: Failing tests**
  - memory: latched → its message, no call; not connected → info; one call `{ limit: 500 }` → opens `MEMORY_TITLE` with `renderMemory`; `ERR_MEMORY_UNAVAILABLE` (in `data.code`) → info `MEMORY_UNAVAILABLE`, latched, no Retry; `ERR_MEMORY_FORBIDDEN_CLIENT` → warn, latched; `-32601` → `MEMORY_UNSUPPORTED`, latched; other error → error with Retry, Retry reads again; a `-32601` after the client was replaced latches nothing; nothing from a summary in any log line.
  - tribal: latched → info `TRIBAL_OFF`, no pick, no call; not connected → info, no pick; pick *All* → `{}`, *Captured* → `{ status: "captured" }`, cancel → nothing; opens `tribalTitle`; `-32601` → info `TRIBAL_OFF` and latched (from the live client only); other error → Retry.
  - manifest: both commands contributed and palette-visible; `nimbus.showMemory` in the Sessions view's `view/title` with group `0_memory` and `when` `view == nimbus.sessionsView`.
- [ ] **Step 2:** run the three files — Expected: FAIL.
- [ ] **Step 3:** Implement; register with `connectedClient` and `unsupportedLatch`.
- [ ] **Step 4:** The full gate — Expected: pass.
- [ ] **Step 5:** Commit `feat(memory): show what Nimbus remembers and the repeated questions`.

### Task 4: Boundary test and docs

- [ ] Add `memory` and `tribal` to the choke-point directories and a test that the write names in Global Constraints appear nowhere in `src/` (needles built with `.join`); watch it fail once with a name added, then remove it.
- [ ] Docs: `CLAUDE.md` (surface + layout), `docs/architecture.md` (*Memory and tribal knowledge*: why summaries are shown redacted, why one page, the latches), `docs/ROADMAP.md` (item removed), `docs/development.md` (real-install check: the demo refuses memory, tribal needs `[tribal] enabled`), README.
- [ ] `bun run lint && bun run check-settings-docs && bunx vitest run test/unit/egress-choke-point.test.ts` — Expected: pass. Commit `docs(memory): memory and tribal knowledge, read-only`.

---

## Plan review (Antigravity, 2026-12-20) — binding corrections

1. **No whole-text backstop.** `redactAddresses` (a) removes `\p{Cf}` characters, (b) replaces each e-mail-shaped `\S+` word (newlines preserved) with `(an address)`, and (c) replaces a spaced address — spaces allowed only next to `@` and `.`, as in `dana @ example . com` — with `(an address)`. `"asked @dana about auth.ts"` and `"ping @ops. Check logs."` stay unchanged (tests).
2. **Severity on a latched read.** `MEMORY_UNAVAILABLE` is shown as information when latched or fresh; `MEMORY_FORBIDDEN` and `MEMORY_UNSUPPORTED` as warnings. Tests for both, no Retry on either refusal, and no latch for either from a replaced client.
3. A summary is `stripLineControls(redacted, 2_000)` (it clamps and appends `… (cut)`); the test asserts the marker and the missing tail.
4. `tribalList(status === undefined ? {} : { status })`; status counts in a `Map`.
5. Memory tests add: `nimbus memory forget --all`, a newline in a session id, start–end, turns, `embedded: false`, no not-shown line when `total` matches, the input not mutated. Tribal tests add: `suggestedAt`, the filtered empty message, a control character in a non-link page ref.
6. Render and open sit outside the read's retry `try`. Logs carry a code or token, never an error message, a summary or a question (tests in both suites).
7. `rpc-errors.test.ts` exists; `rpcDataToken` ignores a non-`ERR_` `data.code`. Titles: *Show What Nimbus Remembers*, *Show Repeated Questions…*. The manifest test asserts `nimbus.showTribal` is not in `view/title` and `nimbus.showMemory`'s entry is not gated on `nimbus.connected`. The choke-point needles cover all twelve names, with a guard assertion.
