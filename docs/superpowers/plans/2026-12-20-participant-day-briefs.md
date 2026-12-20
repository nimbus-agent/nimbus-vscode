# `/oncall`, `/standup`, `/excellence` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three `@nimbus` slash commands answering the on-call, standup and service-health briefs in the chat turn.

**Architecture:** Pure argument parsing and a runner in a new `src/chat-participant/day-briefs.ts`; the three calls added to `gateRawParticipantBriefs` (record, not prompt); `participant.ts` dispatches them; `real-participant.ts`, `extension.ts` and `package.json` wire them. Renderers and refusal sentences are reused from `src/briefs/`.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` 0.26.0, Vitest (`bun run test`), Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-participant-day-briefs-design.md` — its *Review* section is binding and supersedes the paragraphs above it.

## Global Constraints

- Calls reach the client only through `gated-client.ts` (the choke-point test). Kind `participant`, record only.
- Timeout 120,000 ms for each of the three. Service 1–64, no control characters; team 1–256, one line, not e-mail-shaped; incident item id 1–256, one token.
- Nothing printed and no egress footer after the turn is cancelled. No Gateway error text in chat except through the existing sentences; Gateway text is logged instead.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`; never plain `bun test`.

## Review Focus

1. A turn cancelled while the brief is in flight, and the brief then resolving or rejecting — nothing printed, no unhandled rejection (Task 4).
2. `/excellence team Platform Core 30d` and `/excellence team 30d` — the first a two-word team with a window, the second usage (Task 3).
3. An on-call shift whose `userName` is an address — "someone (name not shown)" in chat and in the tab (Task 1).
4. A latched `agents.standup` from a previous palette run — the chat answers with the latch sentence and sends nothing (Task 4).
5. `/oncall incident pagerduty:Q1 extra` — usage, nothing sent (Task 3).

---

### Task 1: Shared pieces in `src/briefs/`

**Files:** Modify `src/briefs/render-oncall.ts`, `src/briefs/oncall-input.ts`, `src/briefs/oncall-command.ts`, `src/briefs/team-day-commands.ts`; Test the existing `test/unit/briefs-render-oncall.test.ts`, `test/unit/briefs-oncall-input.test.ts`, `test/unit/briefs-oncall-command.test.ts`.

**Interfaces — Produces:** `OncallTarget`'s incident arm with `title?: string`; `oncallMeta` reading `incident: <id>` without a title; exported `oncallRefusal(token: string | undefined, sent: OncallParams): { kind: "info" | "warn"; message: string } | undefined` (the existing `refusalFor`, renamed), `ONCALL_TIMEOUT_MESSAGE` (the existing timeout sentence); exported `STANDUP_IDENTITY_TOKEN` and `NOT_DECLARED` from `team-day-commands.ts`.

- [ ] **Step 1: Failing tests** — a shift with `userName: "dana@example.com"` renders `someone (name not shown)` and no address (`renderOncall`); `oncallMeta({ kind: "incident", incidentId: "pagerduty:Q1" })` → inputs `["incident: pagerduty:Q1"]`; `oncallRefusal("ERR_ONCALL_NO_ACTIVE_INCIDENT", { service: "pay" })` → info naming `pay`; unknown token → `undefined`.
- [ ] **Step 2:** `bunx vitest run test/unit/briefs-render-oncall.test.ts test/unit/briefs-oncall-input.test.ts test/unit/briefs-oncall-command.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement (find where shift names are rendered — `src/oncall/text.ts`'s helper used by `render-oncall.ts` — and apply `nameOr` at the brief's call site, leaving the on-call chip's own rule untouched).
- [ ] **Step 4:** Same command — Expected: PASS; the rest of the briefs tests unchanged.
- [ ] **Step 5:** Commit `fix(briefs): no address as an on-call name; share the refusal sentences`.

### Task 2: The gate

**Files:** Modify `src/egress/gated-client.ts`; Test `test/unit/egress-gated-client.test.ts` (or the file that tests `gateRawParticipantBriefs`: `grep -l gateRawParticipantBriefs test/unit`).

**Interfaces — Produces:** `RawParticipantBriefClient` gains `agentsOncall`, `agentsStandup`, `agentsExcellence`; `ParticipantBriefs` gains `oncall: ParticipantBrief<OncallParams, OncallBrief>`, `standup: ParticipantBrief<StandupParams, StandupBrief>`, `excellence: ParticipantBrief<ExcellenceParams, ExcellenceBrief>`; `PARTICIPANT_DAY_TIMEOUT_MS = 120_000`.

- [ ] **Step 1: Failing tests** — each of the three records once under `participant` with the given meta and the pretty JSON of the **named-field** object (an extra key on the input, e.g. `{ service: "a", personId: "x" } as OncallParams`, is not sent and not recorded), then calls the client with that object and `{ timeoutMs: 120000 }`; no `check` (no prompt) is ever made.
- [ ] **Step 2:** run that test file — Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Expected: PASS; `test/unit/egress-choke-point.test.ts` still passes.
- [ ] **Step 5:** Commit `feat(egress): the participant's on-call, standup and excellence calls`.

### Task 3: Parsing

**Files:** Create `src/chat-participant/day-briefs.ts` (parsing part); Test `test/unit/participant-day-briefs.test.ts`.

**Interfaces — Produces:** `type Parsed<T> = { ok: true; params: T; meta: EgressMeta } | { ok: false; usage: string }`; `parseOncall(arg: string): Parsed<OncallParams>`; `parseStandup(arg: string): Parsed<StandupParams>`; `parseExcellence(arg: string): Parsed<ExcellenceParams> & { service?: string }` (the service, for the undeclared sentence); `ONCALL_USAGE`, `STANDUP_USAGE`, `EXCELLENCE_USAGE`.

- [ ] **Step 1: Failing tests** (tokens split on whitespace):
  - `parseOncall("")` → `{}`, meta = `oncallMeta({ kind: "me" })`; `"pay"` and `"service pay"` → `{ service: "pay" }`; `"incident pagerduty:Q1"` → `{ incidentId: "pagerduty:Q1" }`; `"incident"`, `"service"`, `"incident a b"`, `"service a b"`, `"a b"`, a 65-character service, a control character → usage.
  - `parseStandup("")` → `{}`; `"3d"`/`"3D"` → `{ sinceMs: 259200000 }`; `"7d"` → `{ sinceMs: 604800000 }`; `"24h"` → `{}`; `"2d"` → usage; meta = `standupMeta(<that window item>)`.
  - `parseExcellence("")` → `{}`; `"30d"` → `{}` with window 30 days in meta; `"7d"` → `{ windowDays: 7 }`; `"service pay"` → `{ service: "pay" }`; `"service pay 90d"` → `{ service: "pay", windowDays: 90 }`; `"team Platform Core 30d"` → `{ team: "Platform Core" }` (30d is the default: no `windowDays`); `"team Platform Core"` → `{ team: "Platform Core" }`; `"team 30d"`, `"service 7d"`, `"service a b"`, `"team a@b.co"`, `"pay"` → usage; a usage string never contains the rejected input.
- [ ] **Step 2:** `bunx vitest run test/unit/participant-day-briefs.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement with `validateOncallService`, `standupWindowItems()`, `excellenceWindowItems()`, `excellenceMeta`, `standupMeta`, `oncallMeta`, `isEmailShaped`.
- [ ] **Step 4:** Expected: PASS.
- [ ] **Step 5:** Commit `feat(participant): parse /oncall, /standup and /excellence`.

### Task 4: The runner and wiring

**Files:** Modify `src/chat-participant/day-briefs.ts` (runner), `participant.ts`, `participant-types.ts`, `real-participant.ts`, `src/extension.ts`, `package.json`; Test `test/unit/participant-day-briefs.test.ts`, the existing participant tests, a manifest test.

**Interfaces — Consumes:** Tasks 1–3. **Produces:** `ParticipantCommand` widened with `"oncall" | "standup" | "excellence"`; `ParticipantDeps` gains `latch: UnsupportedLatch`, `now(): number`, `safeUrl(u: string): string | undefined`; `runDayBrief(client, req, sink, deps, cancel): Promise<boolean>` (true when a call was sent); method names `agents.oncall` (the existing `ONCALL_LATCH_METHOD`), `agents.standup`, `agents.excellence` (the existing `STANDUP_METHOD` / `EXCELLENCE_METHOD`).

- [ ] **Step 1: Failing tests**
  - usage → the usage text, `false`, no call.
  - latched method → its latch message, `false`, no call.
  - a sent `/oncall` → `sink.progress` once, then `sink.markdown(renderOncall(...))`, `true`.
  - `/standup` and `/excellence` → their rendered Markdown; each `redacted` note logged at info.
  - `-32601` → latch set with the palette's unsupported sentence, that sentence printed.
  - `ERR_ONCALL_NO_ACTIVE_INCIDENT` → the refusal sentence, the Gateway message not printed; `ERR_STANDUP_IDENTITY_UNRESOLVED` → `STANDUP_IDENTITY_UNRESOLVED`.
  - excellence `-32602` whose message has `NOT_DECLARED` → a sentence with the escaped service and `sink.button` for `nimbus.brief.excellence`; any other `-32602` → "Nimbus could not use that argument."; `AgentTimeoutError` → the timeout sentence; other → "Nimbus could not build that brief: …" clamped to one line.
  - cancelled before the call → nothing sent, nothing printed, `false`; cancelled during → nothing printed after, the late rejection swallowed, the listener disposed.
  - `runParticipantTurn` with `/standup 2d` → no egress footer (no call); the empty-prompt hint lists `/oncall`, `/standup`, `/excellence`.
  - `package.json`: the participant has the three commands with descriptions.
- [ ] **Step 2:** run the participant tests — Expected: FAIL.
- [ ] **Step 3:** Implement; `normalizeCommand` accepts the three; `extension.ts` passes `unsupportedLatch`, `() => Date.now()`, `safeExternalUrl`, and the gated client's new three methods.
- [ ] **Step 4:** The full gate (`bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs`) — Expected: pass.
- [ ] **Step 5:** Commit `feat(participant): /oncall, /standup and /excellence`.

### Task 5: Docs

- [ ] `CLAUDE.md` (participant clause), `docs/architecture.md` (the record-not-prompt reason, chat history persistence, no people registry from chat, no `/negotiate`), `docs/ROADMAP.md` (item removed; *Client asks*: a streamed or cancellable brief), `docs/development.md` (real-editor check), README. `bun run lint && bun run check-settings-docs`. Commit `docs(participant): the day briefs in chat`.

---

## Plan review (Antigravity, 2026-12-20) — binding corrections

1. **`team 30d` / `service 7d` follow the spec**: a window token that is the only value after a keyword is the value — `{ team: "30d" }`, `{ service: "7d" }`. Task 3's test and Review Focus 2 change accordingly.
2. **Timeout sentence per brief**: on-call uses its existing sentence; standup and excellence use `` `${briefSpec(id).label} did not answer within 2 minutes.` `` (the palette's). Test all three.
3. **Cancel**: `runDayBrief` returns `false` when the turn was cancelled at any point, so `participant.ts` prints no egress footer; `readHeadCount` is skipped when already cancelled. Tests: cancel during → no footer (through `runParticipantTurn`); late **resolution** after cancel prints nothing; late rejection swallowed.
4. **One-line check before tokenising**: reject an argument containing `\r`, `\n`, `\p{Cc}`, `\p{Cf}`, `\p{Zl}`, `\p{Zp}` (usage); split on spaces; a team name is the remaining tokens joined by one space. Boundary tests: newline in `/excellence team`, `/oncall incident`; 257-character incident id and team; 65-character service.
5. **Shift names**: apply `nameOr(…, "someone (name not shown)")` to the shift's `userName` only (not schedule or policy names), for both current shifts and `next`.
6. **Window lookup**: find the window item by its `params.sinceMs` / `windowDays` value through a guarded `find`, never by index.
7. **Types**: `parseExcellence` returns `Parsed<ExcellenceParams>` (the service is `params.service`); wire objects are built with conditional spreads; `oncallMeta` guards a missing or blank title; callers omit `title` rather than pass `undefined`.
8. **Harness**: `participant.test.ts` gets a controllable `fakeCancel()` and default `latch`/`now`/`safeUrl` in `deps()`; `fakeClient` in `participant.test.ts` and `ops-commands.test.ts`, and the raw-client literal in `egress-gated-client.test.ts`, gain the three methods; `real-participant.test.ts` checks `normalizeCommand` accepts the three. Task 2's test file is `test/unit/egress-gated-client.test.ts`.
9. **Wiring**: `extension.ts` keeps `briefs: gateRawParticipantBriefs(client, egressGate)` (no direct `agents*` reference); the latch method names and unsupported sentences are already exported.
