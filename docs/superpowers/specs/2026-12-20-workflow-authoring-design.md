# Workflow authoring — design

Date: 2026-12-20. Roadmap: *Later (Part 1)* → **Workflow authoring**.

## Intent

The Workflows view can list, run, dry-run and cancel saved workflows, but a
workflow can only be written or removed at the terminal (`nimbus workflow save
<name> --file …`, `nimbus workflow delete <name>`). This item lets the user
open a saved workflow as a document, edit it, save it back, start a new one,
and delete one — without leaving the editor, and without the editor ever
doing something to a workflow the user did not see first.

## What changed since the roadmap line

The roadmap says `steps_json` is opaque at save time, so a malformed workflow
saves cleanly. That is out of date: since Phase 10 SA2 the Gateway parses and
validates the steps (`parseWorkflowSteps`) at `workflow.save` and again at
every run, refusing an unknown key, a forbidden write tool or a bad reference
with `-32602`. The client's JSDoc still says "does not parse it" — a stale
comment, not the Gateway's behaviour. So the "own validation design" the
roadmap asked for is the Gateway's, and the editor's job is to surface its
refusal well, not to re-implement it.

What *is* still a hazard, from the Gateway's architecture notes:

1. **A save clears a schedule.** `workflow.save` never keeps the old schedule;
   a save with no `schedule` clears it, and only a `cli` or `ui` connection may
   set one. The editor cannot see schedules either: `schedule.list` is not
   typed by client 0.26.0 (a roadmap item waiting on a client release).
2. **A save changes the content hash** that standing approvals are bound to
   (`workflowSha256`), so a live rule on the old steps stops matching.
3. **A delete** leaves standing rules pointing at a workflow that no longer
   exists (`workflowName: null`).

## Goals

- *Open Workflow as JSON* — a saved workflow, or a new one from a template,
  in an untitled JSON document.
- *Save Workflow from This Editor* — the active editor's JSON, saved with
  `workflowSave` after a modal that says what will change.
- *Delete Workflow…* — `workflowDelete` after a modal.
- The Workflows view refreshes after a save or delete.

## Non-goals

- YAML. The CLI reads YAML; the editor reads JSON only, to avoid adding a
  bundled YAML parser. A JSON document of the same shape is valid YAML, so a
  file the editor writes can also be given to `nimbus workflow save --file`.
- Schedules — not settable from the editor (the Gateway refuses the kind), and
  not readable until the client types `schedule.list`.
- Client-side validation of step contents beyond the shape needed to count and
  describe the steps. The Gateway is the validator.
- Export/import of signed workflow files (`nimbus workflow export|import`).

## Anti-goals

- Saving anything the user has not confirmed in a modal that names the
  workflow, says whether it is new or replaces one, and states the two
  hazards above whenever they could apply.
- Claiming a schedule was or was not cleared — the editor cannot know, so it
  says *if*.
- Showing a validation error as a generic failure: the Gateway's `-32602`
  message is the user's own file being explained, and is the whole value of
  saving from the editor.

## Design

### The document

```json
{
  "name": "weekly-cleanup",
  "description": "Friday tidy-up",
  "steps": [ … ]
}
```

*Open Workflow as JSON* (`nimbus.openWorkflowAsJson`, palette and a Workflows
row) lists `workflowList`, a *New workflow…* item first. A saved one opens as
`Workflow — <name>.json` (an untitled document, so nothing is written to the
workspace), `steps` being `steps_json` parsed and pretty-printed with two-space
indentation; a `steps_json` that does not parse as a JSON array opens nothing
and says the stored steps could not be read. *New workflow…* opens a template
with one `run` step and `"name": "new-workflow"`.

### Saving

*Save Workflow from This Editor* (`nimbus.saveWorkflowFromEditor`, palette,
and the editor title / context menu for `json` and `jsonc` documents) reads
the **live buffer** of the active editor — saved or not, titled or untitled.

1. Parse with `JSON.parse`. Not JSON → a message; a YAML document gets one
   naming `nimbus workflow save <name> --file <path>` as the way to save it.
2. Shape: an object with `name` (a string, trimmed, 1–200 characters, no
   control or format character), optional `description` (string or null), and
   `steps`, a non-empty array of objects. Anything else names the first problem
   and stops.
3. Read, through one connected client: `workflowList` (is there a workflow of
   that name?) and `standingList` (rules whose `workflowName` is this name and
   whose state is `live` or `paused`). A failed standing read does not stop the
   save; the modal says the standing approvals could not be checked.
4. Unchanged — same steps by canonical JSON and the same description — says
   *No changes to save* and sends nothing.
5. Modal (`Save` / `Replace`), stating:
   - new or replacing, with the step count by kind (`3 steps: 1 query, 1
     write, 1 model`), and each write step's `tool`;
   - when replacing: *If this workflow runs on a schedule, saving here removes
     the schedule; set it again with `nimbus workflow save <name> --file …
     --schedule …`.*;
   - when replacing and rules exist: *N standing approvals are bound to the
     current steps and will stop matching.*
6. `workflowSave({ name, description, stepsJson: JSON.stringify(steps) })`
   through the same client; a replaced connection stops before the call.
7. `-32602`: an error message carrying the Gateway's text, one line, cut at
   300 characters, codicons escaped; the log carries the code only. Other
   failures: a generic message with Retry. Success: *Saved "<name>".* and the
   Workflows view refreshes.

### Deleting

*Delete Workflow…* (`nimbus.deleteWorkflow`, palette and a Workflows row)
picks a workflow (or takes the row's), reads `standingList` as above, and asks
in a modal: *Delete the workflow "<name>"? This cannot be undone* — plus the
standing-approval line when rules exist, and a reminder that *Open Workflow as
JSON* keeps a copy. `workflowDelete({ name })`; `ok: false` says the workflow
was not found and refreshes the view.

### Boundaries

- None of the three reaches a model, so they sit outside the pre-flight gate
  (a later run is gated, as today).
- A name shown in a modal or message goes through the existing one-line and
  codicon escapes; an e-mail-shaped name is not a concern here (it is the
  user's own workflow name) but the one-line form still applies.
- Code: `src/workflows/authoring.ts` (pure: parse and shape, step summary,
  change detection, modal text, the document JSON and the template) and
  `src/workflows/authoring-commands.ts` (over injected deps and a
  `WorkflowAuthoringClientLike` seam: `workflowList`, `workflowSave`,
  `workflowDelete`, `standingList`). No `vscode`.
- Restricted Mode: allowed. Nothing is saved without the modal, the editor
  cannot set a schedule, and a write step still asks per action when it runs.

## Approaches considered

1. **Editor saves through `workflowSave`, JSON only** (chosen). Full loop in
   the editor; the Gateway validates; the modal carries the two hazards.
2. **Type `nimbus workflow save … --file` into a terminal.** Keeps YAML and the
   CLI's own messages, but the CLI also clears the schedule, gives no warning
   about standing rules, and needs a file on disk — it adds little over the
   terminal the user already has.
3. **Bundle a YAML parser** to read the CLI's format. Adds a runtime
   dependency for a format JSON already covers.

## Left to the builder

Menu groups, the exact template step text, and message wording beyond the
sentences above.

## Review (Antigravity, 2026-12-20) — binding

Each line overrides the design above where they differ.

1. The schedule read is `workflow.scheduleList` (CLI `nimbus schedule list`), not `schedule.list`.
2. A step with no `kind` (or `kind: "run"`) must carry a non-empty string `run`; otherwise it is refused client-side, naming the step — the Gateway silently *drops* such a step (a `prompt:` key copied from `nimbus run` YAML is the usual cause).
3. Step kinds counted: `run` (shown as *model*), `query`, `write`, `report`, anything else *other*.
4. Change detection is split: `stepsChanged` by recursive key-sorted canonical JSON, `descriptionChanged` apart. Unchanged both → *No changes to save*. The standing-approval line only when `stepsChanged`; the schedule line on every replace.
5. On a replace whose steps change, the modal also says a run blocked waiting for approval can no longer be resumed, and learned approval suggestions start over.
6. The delete modal says any schedule set on the workflow goes with it.
7. Delete pins one client across pick, `standingList`, modal and `workflowDelete`, and stops if the connection changed — as save does.
8. No *Retry* on a failed save or delete: the user runs the command again, with fresh reads.
9. `json` only (no `jsonc`). Menus: palette, the Workflows row, and an `editor/title` button only on an untitled JSON document (`resourceScheme == untitled && resourceLangId == json`); no `editor/context` entry.
10. Restricted Mode: saving from a document on disk is refused (an untitled document is allowed); the `untrustedWorkspaces` description says so.
11. Every shown string from the document or the Gateway — name, description, write `tool`, the `-32602` text — passes the one-line, control-character and codicon escapes; the untitled file name uses `safeTitlePart`.
12. The name, description and steps parsed **before** the modal are what is sent; the buffer is never re-read after it. A document over 256 KiB is refused before any call.
13. `standingList` goes through the shared `UnsupportedLatch` (`STANDING_METHOD`): a latched or `-32601` namespace omits the standing line silently; any other failure says it could not be checked.
14. The run surface's stale text — the empty-list message pointing only at the CLI, and the run manifest's claim that the Gateway does not validate steps at save — is corrected.
15. (Own ruling, from the review's TOCTOU note.) A `description` key absent from the document keeps the saved description. Just before `workflowSave`, `workflowList` is read again; if the workflow's `updated_at` moved since the modal's read (or it appeared or vanished), the save stops and says the workflow changed meanwhile.
