# Workflow authoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open a saved workflow as JSON, save the active JSON document as a workflow, and delete a workflow, each behind a modal that states what changes.

**Architecture:** A pure `src/workflows/authoring.ts` (parse, summary, change detection, modal text, document JSON) and `src/workflows/authoring-commands.ts` over injected deps and a four-method client seam; wiring in `extension.ts`; manifest entries.

**Tech Stack:** TypeScript strict, Vitest, Biome, `@nimbus-dev/client` 0.26.0.

**Spec:** `docs/superpowers/specs/2026-12-20-workflow-authoring-design.md` (its *Review* section is binding).

## Global Constraints

- JSON only. Document shape `{ name, description?, steps }`.
- Name: trimmed, 1–200 chars, no `\p{Cc}` / `\p{Cf}`.
- A `run` step (no `kind`, or `kind: "run"`) needs a non-empty string `run`.
- Document cap 256 KiB (UTF-8 bytes of the buffer text), refused before any call.
- Restricted Mode: a document whose URI scheme is not `untitled` is refused.
- Shown strings pass `noCodicons(plainLine(s, max))`; the `-32602` text cut at 300.
- No *Retry* anywhere in this surface. Logs carry an error code or token only.
- `standingList` through `UnsupportedLatch` key `STANDING_METHOD`.
- One client pinned per command; a replaced connection stops before any write.

## Review Focus

1. Keys in a different order with equal values → *No changes to save*, no call.
2. A `prompt:` run step → refused naming step 1, no call.
3. A workflow edited at the terminal while the modal was open → the save stops (`updated_at` moved).
4. Restricted Mode with a saved `workflow.json` on disk → refused; the same text in an untitled document → saved.
5. A latched standing namespace → no standing line, no "could not be checked".

---

### Task 1: The pure core

**Files:**
- Create: `src/workflows/authoring.ts`
- Test: `test/unit/workflow-authoring.test.ts`

**Interfaces:**
- Produces:
  - `type WorkflowDoc = { name: string; description: string | null | undefined; steps: unknown[] }` (`undefined` = key absent)
  - `parseWorkflowDoc(text: string): { ok: true; doc: WorkflowDoc } | { ok: false; message: string }`
  - `canonicalJson(v: unknown): string` — keys sorted recursively, arrays in order
  - `stepSummary(steps: readonly unknown[]): { text: string; tools: string[] }` — `"3 steps: 1 model, 1 query, 1 write"` (kinds in the order model, query, write, report, other, zero counts omitted; `"1 step: …"` singular); `tools` the write steps' `tool` strings, deduplicated, in order
  - `workflowDocText(row: { name: string; description: string | null; steps_json: string }): string | undefined` — two-space JSON of `{ name, description, steps }`, `undefined` when `steps_json` is not a JSON array
  - `NEW_WORKFLOW_TEXT: string` — `{ "name": "new-workflow", "description": "", "steps": [{ "run": "Summarise what changed in my inbox today." }] }` pretty-printed
  - `type SaveImpact = { kind: "new" } | { kind: "replace"; stepsChanged: boolean; descriptionChanged: boolean } | { kind: "unchanged" }`
  - `saveImpact(doc: WorkflowDoc, existing: { description: string | null; steps_json: string } | undefined): SaveImpact` — an existing `steps_json` that does not parse counts as changed
  - `sentDescription(doc, existing): string | null` — doc's when the key is present, else the existing one, else `null`
  - `saveModal(name: string, impact: SaveImpact (not unchanged), summary, standing: number | "unknown" | undefined): { message: string; detail: string; button: "Save" | "Replace" }`
  - `deleteModal(name: string, standing: number | "unknown" | undefined): { message: string; detail: string }`
  - `MAX_DOC_BYTES = 256 * 1024`

- [ ] **Step 1: Write the failing tests**
  - `parseWorkflowDoc`: not JSON → message containing `not JSON`; text starting `name:` (YAML-shaped, not JSON) → message containing `nimbus workflow save`; an array / missing name / name `"  "` / name 201 chars / name with `\u202e` / `description: 3` / `steps: []` / `steps: [1]` → each a message; `{steps:[{prompt:"x"}]}` with a name → message containing `step 1` and `run`; `{kind:"query"}` step passes (the Gateway checks it); a valid doc → `ok` with `description` `undefined` when the key is absent and the name trimmed.
  - `canonicalJson({b:1,a:{d:2,c:[3,{f:1,e:2}]}})` equals `canonicalJson({a:{c:[3,{e:2,f:1}],d:2},b:1})`.
  - `stepSummary([{run:"a"},{kind:"query"},{kind:"write",tool:"t"},{kind:"write",tool:"t"},{kind:"report"},{kind:"zzz"}])` → text `"6 steps: 1 model, 1 query, 2 write, 1 report, 1 other"`, tools `["t"]`; one step → `"1 step: 1 model"`.
  - `workflowDocText` round-trips through `parseWorkflowDoc`; bad `steps_json` → `undefined`.
  - `saveImpact`: none → new; same steps reordered keys + same description → unchanged; description only → replace with `stepsChanged:false`; absent description key with changed steps → `descriptionChanged:false`.
  - `saveModal` replace + stepsChanged + 2 standing → detail contains `schedule`, `2 standing approvals`, `blocked`, `suggestions`; replace description-only → contains `schedule`, not `standing`; `"unknown"` → contains `could not be checked`; `undefined` → no standing sentence; new → button `Save`, no `schedule`; write tools listed; a name with `$(x)` is escaped.
  - `deleteModal` contains `cannot be undone`, `schedule`, `Open Workflow as JSON`.
- [ ] **Step 2: Run, watch them fail** — `bunx vitest run test/unit/workflow-authoring.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `src/workflows/authoring.ts`.** No `vscode`; escapes from `../markdown-text.js`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(workflows): the pure core of workflow authoring`.

### Task 2: Commands, wiring, manifest, stale text

**Files:**
- Create: `src/workflows/authoring-commands.ts`
- Modify: `src/extension.ts`, `package.json`, `src/workflows/commands.ts:88-90`, `src/workflows/run.ts:8-10,63`
- Test: `test/unit/workflow-authoring-commands.test.ts`, `test/unit/manifest-workflow-authoring.test.ts`, plus the existing run-surface tests that pin the two stale strings

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `interface WorkflowAuthoringClientLike { workflowList(): Promise<{ workflows: WorkflowRow[] }>; workflowSave(p: WorkflowSaveParams): Promise<{ id: string }>; workflowDelete(p: { name: string }): Promise<{ ok: boolean }>; standingList(): Promise<StandingListResult> }`
  - `createWorkflowAuthoringCommands(deps: WorkflowAuthoringDeps): { open(target?: { workflowName: string }): Promise<void>; save(): Promise<void>; remove(target?: { workflowName: string }): Promise<void> }`
  - `WorkflowAuthoringDeps extends CommandUi` plus `client(): WorkflowAuthoringClientLike | undefined`, `latch: UnsupportedLatch`, `activeDocument(): { text: string; scheme: string } | undefined`, `isTrusted(): boolean`, `openUntitled(fileName: string, content: string): Promise<void>`, `confirm(message: string, detail: string, button: string): Promise<boolean>` (a modal), `refreshView(): void`
- Behaviour pins (tests):
  - open: pick lists *New workflow…* first then names; a saved one opens `Workflow — <safeTitlePart(name)>.json` with `workflowDocText`; unreadable steps → warn, nothing opened; a row target opens without a pick; not connected → info.
  - save: no active document → info; > `MAX_DOC_BYTES` → warn, no call; untrusted + scheme `file` → warn mentioning Restricted Mode, no call; untrusted + `untitled` → proceeds; parse failure → warn with the message; unchanged → info `No changes to save`, no `workflowSave`; confirm declined → no save; standing `-32601` latches `STANDING_METHOD` and the modal has no standing line; standing other error → `"unknown"`; latched before → `standingList` not called; `updated_at` moved on the re-read → warn `changed`, no save; connection replaced before save → warn, no save; success → `workflowSave` called with the pre-modal name, `sentDescription`, `JSON.stringify(steps)`, then `refreshView`, info `Saved`; `-32602` with message `X $(y)` → error containing the escaped text and no button; other error → error, no button; logs never contain the Gateway message.
  - remove: pick, standing count, confirm, `workflowDelete`; `ok:false` → info `not found` + refresh; replaced connection → stop; declined → no call.
- Manifest: commands `nimbus.openWorkflowAsJson` "Open Workflow as JSON…", `nimbus.saveWorkflowFromEditor` "Save Workflow from This Editor", `nimbus.deleteWorkflow` "Delete Workflow…", all palette-visible (save's palette `when` is `editorIsOpen`); `view/item/context` for open and delete on `view == nimbus.workflowsView && viewItem == nimbus.workflow`; `editor/title` save on `resourceScheme == untitled && resourceLangId == json`; the `untrustedWorkspaces` description gains a sentence that saving a workflow is limited to untitled documents.

- [ ] **Step 1: Write the failing command and manifest tests** (the pins above), and update the two existing tests pinning the stale strings to the new text: empty list → `Nimbus: no saved workflows. Create one with Open Workflow as JSON… or the Nimbus CLI.`; the manifest omission → `This workflow's steps_json could not be read, so no step list is shown.`
- [ ] **Step 2: Run, watch them fail.**
- [ ] **Step 3: Implement** `authoring-commands.ts`, the two stale strings and the file-header comment in `run.ts`, the wiring (`connectedClient`, `unsupportedLatch`, `commandUi`, `openUntitled`, `deps.window.activeTextEditor` → `{ text: document.getText(), scheme: document.uri.scheme }`, a modal via `deps.window.showWarningMessage(message, { modal: true, detail }, button)`, `workflowsView.refresh`, row targets via `workflowTargetFrom`) and the manifest.
- [ ] **Step 4: Full gate** — `bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs` → all pass.
- [ ] **Step 5: Commit** `feat(workflows): open, save and delete workflows from the editor`.

### Task 3: Docs

**Files:** `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md`, `docs/development.md`, `README.md`.

- [ ] CLAUDE.md: the workflow family becomes monitor + run + cancel + author; replace the "authoring is deferred on purpose" sentence; layout entry for the two new files.
- [ ] architecture.md: a *Workflow authoring* section — the Gateway validates at save, the two hazards and how the modal states them, JSON only, Restricted Mode, the re-read before save, no Retry.
- [ ] ROADMAP: remove the *Workflow authoring* Later item; add Gateway asks: a conditional save (`expectedUpdatedAt`) and a save that keeps the schedule.
- [ ] development.md: an F5 checklist entry. README: one sentence.
- [ ] `bun run lint && bun run check-settings-docs`; commit `docs(workflows): workflow authoring`.

## Plan review (Antigravity, 2026-12-20) — binding

1. `openUntitled` in the wiring is wrapped: `(fileName, content) => openUntitled({ fileName, content })`.
2. On `-32601`: `latch.set(STANDING_METHOD, STANDING_UNSUPPORTED)` (both from `src/standing/client.ts`).
3. The re-read's three cases are each tested: `updated_at` moved, appeared, vanished.
4. Standing count = rules with `workflowName === name` and state `live` or `paused`; tested with other workflows and other states present.
5. Escapes tested for write `tool`s in `saveModal`, names in `deleteModal`, and pick labels.
6. `deleteModal` tested for a count > 0, 0, `"unknown"`, `undefined` (0 and `undefined` give no standing sentence).
7. `remove` tested for: a failed delete (no button, token-only log), a row target (no pick), and standing `-32601` / latched / other.
8. A save test changes `activeDocument()` while `confirm` is open; the pre-modal values are sent.
9. `parseWorkflowDoc` tested with `kind: "run"` and a missing or empty `run`.
10. The empty-list string is at `src/workflows/commands.ts:91`; `test/unit/workflow-run.test.ts` pins the manifest string (title and comment too); `test/unit/workflow-commands.test.ts`'s empty-list test is tightened to the new text.
11. *New workflow…* is tested: offered even on an empty list, opens `Workflow — new-workflow.json` with `NEW_WORKFLOW_TEXT`.
12. `editor/title` save: group `navigation`, icon `$(cloud-upload)`; row entries group `7_author@1` (open) and `7_author@2` (delete); the manifest test asserts no `editor/context` entry and the `untrustedWorkspaces` sentence.
