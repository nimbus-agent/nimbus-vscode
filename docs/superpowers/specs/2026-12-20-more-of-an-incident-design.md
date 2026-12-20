# More of an incident, read-only — design

Roadmap item: *Later (Part 1)* → **More of an incident, read-only**: `incident.debt`
and the advisory status, the cascade groups, cleared findings (`all`) and older
versions of a timeline (`version`).

## Intent

The Incidents view answers "what is open and what does its record say". During
and after an incident an on-call engineer also asks: *what did the timeline look
like when we first assembled it* (the record is re-assembled as items arrive, and
the first version is what the pager knew), *what did the radar notice that has
since cleared*, and *which open incidents are really one cascade*. All three are
local-index reads the Gateway already serves to an editor connection; the editor
just never asked.

## What is in, what is not

- **In:** earlier timeline versions, cleared findings, the open cascade groups.
- **Out — needs a client release:** `incident.debt` and the advisory status. Client
  0.26.0 does not type them (its `incident.d.ts` names them as owner-write or
  CLI-shaped), and this repository reaches the Gateway only through typed methods.
  The roadmap item is rewritten to say so and moved under *Part 2* (a client
  release). The record tab keeps showing the cascade's Markdown when the record
  carries one, as it does today.

## Facts (client 0.26.0, `incident.d.ts`)

- `incidentTimeline({ id, version? })`: `version` 1 or more, absent the current;
  the result carries `version` and `currentVersion`.
- `incidentGet(id)`: `record.versions` lists every stored version
  (`version`, `assembledAtMs`, `sha256`).
- `incidentFindings({ all?, limit? })`: `all: true` lists cleared findings after the
  open ones; `clearedAtMs` is `null` while open. Limit 1–500.
- `incidentList({ open?, cascade?, limit? })`: with `cascade: true`, `groups` is the
  open cascade groups (`[]` when there is none, `null` when the open records could
  not be read); each group is **untyped and passed through as-is**. The Gateway's
  CLI prints "No cascade: no two open records opened within 30 minutes." for none.
- All need an editor-kind connection (`ERR_INCIDENT_FORBIDDEN_CLIENT` otherwise),
  reach no model and write nothing — so, like every Incidents read, they sit
  outside the pre-flight gate. `incident.proposals` stays uncalled.

## Approaches

1. **Three commands beside the existing three** — *chosen.* *Show an Earlier
   Timeline…*, *Show Incident Findings, Cleared Too* and *Show Open Cascade*, each
   from the palette and the Incidents view (row menu or title overflow), each a
   read-only tab built the way today's tabs are, with the same latch, connection
   check, Retry and `origin` fencing (`read()` in `commands.ts`).
2. **Fold them into the existing tabs** (every version's timeline in one tab,
   cleared findings always listed, cascade groups as tree rows). Rejected: the
   tabs grow for the common case to serve the rare one; and a cascade group's
   shape is untyped, so tree rows would be built from guessed fields.
3. **A Quick Pick option inside the existing commands** ("which version?" before
   every timeline). Rejected: an extra step on every open for a question that is
   usually "the current one".

## Design

### *Show an Earlier Timeline…* (`nimbus.showIncidentTimelineVersion`)

- From an incident row (row menu, after *Show Incident Timeline*) or the palette
  (the existing incident pick). Reads `incidentGet(id)` for the versions — a local
  read, and the only source of each version's assembly time.
- One version only: an information message, "This incident has only one version
  of its timeline.", no tab. `record: null`: the existing `recordMissingMessage`.
- Otherwise a Quick Pick of the earlier versions, newest first, labelled
  `Version N` with `assembled <time>` as the description (the current one is not
  offered: *Show Incident Timeline* opens it). Then `incidentTimeline({ id,
  version })` into the existing renderer, whose heading already reads
  `Version N of M`; the tab title gains the version: `Incident timeline — <id> v<N>.md`.
- Both reads go through `read()`, tied to the connection the incident came from.

### *Show Incident Findings, Cleared Too* (`nimbus.showIncidentFindingsAll`)

- Palette and the view's title overflow, and the row menu (scoped to the row's
  service exactly as *Show Incident Findings* is). `incidentFindings({ all: true,
  limit: 500 })`.
- The renderer gains an `includeCleared` flag: the lead line says cleared ones are
  included; open findings first as today; then `## Cleared`, newest cleared first,
  each block's head adding `cleared <time>`. "No open findings." becomes "No
  findings." when cleared ones are included. The 500 note stays.
- Title `Incident findings (with cleared).md` / `… — <service> (with cleared).md`.

### *Show Open Cascade* (`nimbus.showIncidentCascade`)

- Palette and the view's title overflow. `incidentList({ open: true, cascade:
  true, limit: 200 })` — the view's own open read, with `cascade` — into
  `Incident cascade.md`.
- `groups` `[]`: "No cascade: no two open records opened within 30 minutes."
  `null` or absent: "The Gateway could not read the open records to group them."
  A Gateway that ignores `cascade` returns no `groups` key: the same sentence would
  mislead, so absent reads "This Gateway does not report cascade groups."
- Each group is untyped third-party data. A group with a string `markdown` is
  shown as that Markdown in a code fence (the record tab's rule for the cascade);
  otherwise the group as pretty JSON in a `json` fence (the findings tab's rule
  for `detail`), clamped by `stripLineControls`. Before each group, `Group N`, and,
  for each record id the group names under a key `records`, `ids` or
  `recordIds` (strings only), the record's title from the same read's records,
  escaped — so the tab says which incidents are grouped even when the group's
  shape is otherwise opaque. Nothing in a group is ever rendered as live Markdown.

### Constraints

- `src/incidents/` gains nothing that touches `vscode`; the three commands go in
  `commands.ts` over the existing deps, wired in `extension.ts`.
- The choke-point tests stay green: no gated call, no proposals method.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`.
- Docs: `CLAUDE.md`, `docs/architecture.md` (the Incidents section: these three
  and why debt and advisory wait), `docs/ROADMAP.md` (item rewritten under Part 2),
  `docs/development.md` (a real-editor check; the demo has one version, no cleared
  finding and no cascade, so most of it needs a real install), README.

## Left to the builder

- Exact copy beyond the above; the menu group ordering; whether the cascade's
  record-id keys need a fourth spelling once a real group is seen (log the group's
  top-level keys at debug when none of the three is present).

## Review (Antigravity, 2026-12-20) — binding corrections

1. **Cascade outcomes, four of them:** `status === "no_data"` → the view's
   `NO_DATA_ROW` as a message; `groups` absent → "This Gateway does not report
   cascade groups." (message); `groups === null` → "The Gateway could not read the
   open records to group them." (message); `[]` → "No cascade: no two open records
   opened within 30 minutes." (message). Only a non-empty list opens a tab. (The
   paragraph above that lumps `null` with absent is superseded.)
2. **A version gone between the two reads:** in *Show an Earlier Timeline…*, a
   `-32602` from the versioned timeline read (with or without
   `ERR_INCIDENT_NOT_FOUND`) says "That version of the timeline is no longer
   stored." — not that the record is gone, and never the Gateway's raw text.
3. **Both latches checked up front** (`incident.get` and `incident.timeline`)
   before any pick. The pick offers integer versions `>= 1` and `<` the record's
   `summary.version`, deduped, newest first; an empty list gives the one-version
   message. The time is `formatTabTime`. The tab title uses the result's `version`.
4. **Title:** `timelineTitle(id, version?)` keeps the `isRecordId` guard:
   `Incident <id> — timeline v<N>.md`, else `Incident timeline v<N>.md`.
5. **Findings with cleared:** partition on `typeof clearedAtMs === "number"`;
   cleared blocks keep their kind (grouped by kind under `## Cleared`, newest
   cleared first) and add `cleared <time>`; at the 500 cap the note drops "newest"
   and names `nimbus incident findings --all`; the service-scope line names *Show
   Incident Findings, Cleared Too*. Title `findingsTitle(scope, includeCleared)`.
6. **Cascade groups:** runtime guards (`groups` an array, each group an object);
   `JSON.stringify` in a `try`, the text through `stripLineControls` with a cap of
   8,000 per group, `fenceFor` on the result; at most 50 groups, then "+N more".
   Record ids are read from `records` / `ids` / `recordIds` as strings or as
   objects with a string `id`; titles come only from the same read's records; a
   note when the read hit its 200 cap that some titles may be missing.
7. **Debt and advisory** go to `docs/ROADMAP.md` Part 2 (a client release) with a
   *Client asks* row, noting it is not known whether the Gateway serves them to an
   editor connection — if it does not, they become a Gateway ask.
8. **Menus:** the two title-bar commands go in a non-navigation `view/title` group
   (the overflow), the version command and the cleared-findings command on the row
   menu after their siblings; *Show Open Cascade* reads with no `origin`.
