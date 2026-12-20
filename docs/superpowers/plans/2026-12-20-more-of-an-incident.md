# More of an Incident Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three read-only incident commands: an earlier timeline version, findings including cleared ones, and the open cascade groups.

**Architecture:** Renderer changes in `src/incidents/render-timeline.ts` and `render-findings.ts`, a new pure `render-cascade.ts`, three flows added to `createIncidentCommands` in `commands.ts` using its existing `read()` (latch, connection, Retry, `origin`), wired in `extension.ts` and contributed in `package.json`.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` 0.26.0, Vitest (`bun run test`), Biome.

**Spec:** `docs/superpowers/specs/2026-12-20-more-of-an-incident-design.md` — its *Review* section is binding and supersedes the paragraphs above it where they differ.

## Global Constraints

- No `vscode` import in `src/incidents/`. No gated call; `incident.proposals` never named (the choke-point tests).
- Findings limit 500; cascade read `{ open: true, cascade: true, limit: 200 }`; at most 50 groups shown; 8,000 characters per group body.
- Group data is never rendered as live Markdown: fenced only, through `stripLineControls` + `fenceFor`.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`; never plain `bun test`.

## Review Focus

1. A cascade group whose record list is objects (`[{ id }]`) or whose ids are not in the read's records — titles only from the read, unknown ids shown as ids (Task 2).
2. A group containing a fence (```` ``` ````) in its Markdown or JSON — `fenceFor` must out-fence it (Task 2).
3. The connection replaced between the version pick and the versioned read — `origin` refuses the send (Task 3).
4. A record with versions `[1, 1, 0, 2.5, 3]` and summary version 3 — the pick shows only `Version 1` (Task 3).
5. A findings result with `clearedAtMs` missing (older Gateway) — treated as open, not cleared (Task 1).

## Review corrections (binding; Antigravity's review of this plan)

1. The versioned tab title uses the result's `version`: `timelineTitle(s.id, r.version)`; a test where the result's version differs from the picked one.
2. `manifest-incidents.test.ts` exists and pins exact lists (`viewTitle` 2 entries, `ROW_WHEN` 3 commands, `itemContext` 5): update those assertions.
3. Row-menu order is renumbered cleanly `1_incident@1`…`@5` (no `@2b`).
4. `incidents-commands.test.ts`'s `setup()` gains a `lists` answer queue recording `["list", p]`, replacing the throwing `incidentList`.
5. `cascadeOutcome(r, log)` — no `now`.
6. A `groups` array whose entries are all skipped (non-objects or arrays) reads `CASCADE_UNREAD`, no tab; an array element is skipped; `recordIds` tested too.
7. An id is shown as `inlineCode(plainLine(id, 200))`.
8. Task 1 also tests 0 open + cleared (no "No open findings." line; `## Cleared` shown), open + 0 cleared (no `## Cleared`), and two cleared of one kind sorted by `clearedAtMs` descending.
9. `invalidMessage` is threaded into `handleReadError`. More tests: escape at the version pick reads nothing; the palette path (incident pick → `incidentGet` → version pick); `showCascade` Retry; the description is exactly `assembled ${formatTabTime(NOW, ms)}`. After `incidentGet` resolves, a replaced client warns `CONNECTION_CHANGED` before the version pick.
10. Strict-TS test construction: a finding without `clearedAtMs` built by destructuring plus `as unknown as IncidentRadarFinding`; a result without `groups` omits the key; `groups: "x"` cast through `unknown`.
11. The test files named exist at those paths.

---

### Task 1: Timeline title and findings with cleared

**Files:** Modify `src/incidents/render-timeline.ts`, `src/incidents/render-findings.ts`; Test `test/unit/incidents-render-timeline.test.ts`, `test/unit/incidents-render-findings.test.ts` (extend; create if a name differs — find the existing files with `ls test/unit | grep -i incident`).

**Interfaces — Produces:** `timelineTitle(id: string, version?: number): string`; `findingsTitle(scope: FindingsScope, includeCleared?: boolean): string`; `renderFindings(r, scope, now, includeCleared?: boolean): string`.

- [ ] **Step 1: Failing tests**
  - `timelineTitle("inc_0123456789abcdef", 2)` → `"Incident inc_0123456789abcdef — timeline v2.md"`; `timelineTitle("bad id", 2)` → `"Incident timeline v2.md"`; without a version unchanged.
  - `findingsTitle({kind:"all"}, true)` → `"Incident findings (with cleared).md"`; service `pay` → `"Incident findings — pay (with cleared).md"`.
  - `renderFindings` with `includeCleared` and one open radar, one cleared radar (`clearedAtMs` set), one cleared anomaly: the lead line mentions cleared; the open block precedes `## Cleared`; under it `### Expectation radar` before `### Anomalies`; a cleared block head contains `cleared `; a finding with no `clearedAtMs` key sits with the open ones.
  - No findings at all with `includeCleared` → `"No findings."`; without it still `"No open findings."`.
  - 500 findings with `includeCleared` → the note contains `nimbus incident findings --all` and not `newest`.
  - Service scope with `includeCleared` → the scope line names `Show Incident Findings, Cleared Too`.
  - Without `includeCleared`, output identical to today (existing tests unchanged and green).
- [ ] **Step 2:** `bunx vitest run test/unit/incidents-render*` — Expected: FAIL.
- [ ] **Step 3:** Implement; partition on `typeof f.clearedAtMs === "number"`; cleared sorted by `clearedAtMs` desc.
- [ ] **Step 4:** Same command — Expected: PASS.
- [ ] **Step 5:** Commit `feat(incidents): an earlier timeline's title and cleared findings`.

### Task 2: The cascade tab

**Files:** Create `src/incidents/render-cascade.ts`; Test `test/unit/incidents-render-cascade.test.ts`.

**Interfaces — Produces:** `CASCADE_TITLE = "Incident cascade.md"`; `type CascadeOutcome = { kind: "message"; text: string } | { kind: "tab"; markdown: string }`; `cascadeOutcome(r: IncidentListResult, now: number, log: Logger): CascadeOutcome`; constants `CASCADE_NONE`, `CASCADE_UNREAD`, `CASCADE_UNSUPPORTED` with the spec's sentences; `NO_DATA_ROW` reused from `list.ts`.

- [ ] **Step 1: Failing tests**
  - `status: "no_data"` → message `NO_DATA_ROW`; no `groups` key → `CASCADE_UNSUPPORTED`; `groups: null` → `CASCADE_UNREAD`; `groups: []` → `CASCADE_NONE`; `groups: "x"` (not an array) → `CASCADE_UNREAD`.
  - One group `{ markdown: "**two** incidents", records: ["inc_a", "inc_b"] }` with records `inc_a` titled `Pay 5xx` → tab with `## Group 1`, `- Pay 5xx` (escaped) and `` `inc_b` `` for the id without a title, then the Markdown inside a fence (not live: `**two**` sits between fence lines).
  - A group `{ ids: [{ id: "inc_a" }], score: 3 }` → `Pay 5xx` listed, the group as a `json` fence containing `"score": 3`.
  - A group whose Markdown holds ```` ``` ```` → the fence is longer than three backticks.
  - A group of 10,000 characters → its body is cut (`… (cut)`).
  - 51 groups → 50 `## Group` headings and `+1 more group`.
  - A group that is not an object (`"x"`, `null`) is skipped and counted in neither.
  - `records.length === 200` → a note that some titles may be missing.
  - A group with none of the three keys → `log.debug` called with its top-level key names (and not their values).
  - A cyclic object cannot reach here from JSON, but `JSON.stringify` throwing (a `BigInt` value) → `(could not show this group)`.
- [ ] **Step 2:** `bunx vitest run test/unit/incidents-render-cascade.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement with `stripLineControls`, `fenceFor`, `proseLine`, `inlineCode`/`plainLine`. Header line: "Open incidents the Gateway groups as one cascade (opened within 30 minutes of each other). Read from the local index." 
- [ ] **Step 4:** Same command — Expected: PASS.
- [ ] **Step 5:** Commit `feat(incidents): render the open cascade groups`.

### Task 3: The three commands

**Files:** Modify `src/incidents/commands.ts`; Test `test/unit/incidents-commands.test.ts` (extend the existing commands test; find its name with `ls test/unit | grep -i incident`).

**Interfaces — Consumes:** Tasks 1–2. **Produces:** `createIncidentCommands(...)` also returns `showTimelineVersion(arg?: unknown)`, `showFindingsAll(arg?: unknown)`, `showCascade()`; `VERSION_GONE = "That version of the timeline is no longer stored."`; `ONE_VERSION = "This incident has only one version of its timeline."`; `CASCADE_PROGRESS = "Reading the open incidents…"`; `VERSION_PICK = "Which earlier version?"`.

- [ ] **Step 1: Failing tests**
  - `showTimelineVersion` from a row: `incidentGet` then a pick of `Version 2`, `Version 1` (record summary version 3, versions 1–3, plus junk `0`, `2.5`, a duplicate 1 → only valid ones below 3, deduped, newest first, each with `assembled ` in its description); picking `Version 1` sends `incidentTimeline({ id, version: 1 })` and opens `timelineTitle(id, 1)`.
  - Only one version → info `ONE_VERSION`, no timeline read. `record: null` → `recordMissingMessage`.
  - `incident.timeline` latched → warning before any pick or read (also `incident.get` latched).
  - The versioned read rejecting `-32602` (with or without `ERR_INCIDENT_NOT_FOUND`) → warning `VERSION_GONE`, the Gateway text absent from messages.
  - The client replaced between the pick and the versioned read → `CONNECTION_CHANGED`, no read on the new client.
  - `showFindingsAll()` → `incidentFindings({ all: true, limit: 500 })`, opens `findingsTitle({kind:"all"}, true)`; from a row with service `pay` → the service-scoped title.
  - `showCascade()` → `incidentList({ open: true, cascade: true, limit: 200 })`; a message outcome shows `info` and opens nothing; a tab outcome opens `CASCADE_TITLE`; latched `incident.list` → warning, no read.
  - Existing tests unchanged and green.
- [ ] **Step 2:** `bunx vitest run test/unit/incidents-commands.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Implement. `read()` gains an optional last parameter `invalidMessage?: string`: when set, a `notFound` or `invalid` failure shows it (as a warning) instead of its own message. `showCascade` passes `origin` `undefined`.
- [ ] **Step 4:** Same command — Expected: PASS.
- [ ] **Step 5:** Commit `feat(incidents): earlier timelines, cleared findings and the cascade`.

### Task 4: Manifest and wiring

**Files:** Modify `package.json`, `src/extension.ts`; Test `test/unit/manifest-incidents.test.ts` (extend if it exists, else create).

- [ ] **Step 1: Failing tests** — commands `nimbus.showIncidentTimelineVersion` "Show an Earlier Timeline…", `nimbus.showIncidentFindingsAll` "Show Incident Findings, Cleared Too", `nimbus.showIncidentCascade` "Show Open Cascade", category `Nimbus`, none hidden from the palette; the first two in `view/item/context` for `nimbus.incidentsView` rows (groups `1_incident@2b` style: after their siblings); the last two in `view/title` for `nimbus.incidentsView` in a group that is not `navigation`; no `*Focus` clause.
- [ ] **Step 2:** `bunx vitest run test/unit/manifest-incidents.test.ts` — Expected: FAIL.
- [ ] **Step 3:** Contribute; `register(...)` the three in `extension.ts` beside `nimbus.showIncidentFindings`.
- [ ] **Step 4:** The full gate: `bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` — Expected: all pass.
- [ ] **Step 5:** Commit `feat(incidents): contribute and wire the three commands`.

### Task 5: Docs

- [ ] `CLAUDE.md` (the Incidents view clause: the three commands), `docs/architecture.md` (Incidents section: the three, the four cascade outcomes, why groups are fenced, why debt and advisory wait), `docs/ROADMAP.md` (remove the Part 1 item; add debt + advisory under Part 2 with a *Client asks* row, per the spec's Review 7), `docs/development.md` (real-editor checks; the demo has one version, no cleared findings and no cascade), README's Incidents line. Run `bun run lint && bun run check-settings-docs`. Commit `docs(incidents): more of an incident`.
