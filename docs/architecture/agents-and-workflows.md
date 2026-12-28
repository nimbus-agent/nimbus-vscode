# Compare agents and workflows

Part of [Architecture](../architecture.md).

## Compare agents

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

## Workflow authoring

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

## Standing approvals, read-only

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

## Schedules, read-only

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
