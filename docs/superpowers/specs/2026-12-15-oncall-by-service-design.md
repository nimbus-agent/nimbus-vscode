# Who is on call, by service — design

Roadmap item: *Later (Part 1)* → **Who is on call, by service** (`oncall.now({ service })`).

## Intent

The owner reaches for "who is on call for this service" in two moments: **something is
already going wrong**, or **a client needs a change made fast**. Both are moments with no time
to hunt. So the answer has to be where they already are — in the code of the service (the
context panel) or on the incident (the Incidents view) — at a glance, without picking or
typing first. And it must never leave them guessing: "nobody is on call", "no rotation found
for this service" and "couldn't tell" read as three different things.

## Goals

- In the context panel's **Service** section, under each of the repository's services, a line
  saying who is on call for that service now, and who is next.
- *Show Who Is On Call for…* — the existing on-call tab narrowed to one service, reached from
  that line, from the palette, and from an incident row.
- From the **Incidents view**, an incident with a service opens who is on call for that
  service.

## Non-goals

- The on-call status-bar chip and the unfiltered *Show Who Is On Call* stay as they are (every
  schedule).
- The shift handoff is unchanged (it already has *For one service…*).
- No contacting or paging anyone, no write of any kind; no model.

## Anti-goals (failure even if it works)

- An empty or missing answer that reads as "nobody is on call".
- An e-mail address shown as a name.
- The panel getting noticeably slower on a file switch.

## Approaches

- **A. Panel line + narrowed tab.** `oncall.now({ service })` per service, cached; the line
  opens the narrowed tab; a palette pick for any service.
- **B. A, plus an entry from the Incidents view** — *picked by the owner*: the "already going
  wrong" moment usually starts from the incident, which A alone does not reach.
- **C. No new reads** — group the chip's unfiltered answer by each shift's `serviceIds` /
  `serviceNames`. Rejected: it sees only services PagerDuty links to a schedule, not the
  Gateway's own bindings, so for many repositories it would show nothing when there is an
  answer.

## What the Gateway offers (client 0.26.0, `oncall.d.ts`)

- `oncallNow({ service })`: a service id or name, a PagerDuty service id, or a schedule or
  policy name; non-empty, ≤ 128 chars. Local index only, no model, no write.
- The result: `status` (`ok` / `none_on_call` / `no_match` / `no_data`, unknown kept),
  `resolvedVia` (`binding` / `service_id` / `service_name` / `schedule_or_policy` / null),
  `youAreOnCall`, `shifts`, `next`, `sources` (per-source `stale`), `known` (on `no_match`,
  ≤ 20 names to retry with), `gaps`.
- `IncidentSummary.service: string | null`.
- Catalog `ServiceView.id` is what the editor sends for a panel service; an incident row sends
  its `service` as stored.
- **How the Gateway matches** (read in its source, `index/oncall-now-query.ts`, Gateway main):
  the first of these that finds any shift wins — (1) a `[ci.service.<id>]` binding in
  `nimbus.toml` whose id equals the term, through its PagerDuty services (`binding`); (2) a
  PagerDuty service id equal to the term (`service_id`); (3) a PagerDuty service name equal to
  it, **else containing it** (`service_name`); (4) a schedule or policy name equal to it,
  **else containing it** (`schedule_or_policy`). Case-insensitive. `resolvedVia` says which
  step, not whether it matched exactly or by containment.

## Design

### The read

- A per-service cache in `src/oncall/` beside the existing `now-cache.ts`: keyed by the exact
  service string sent; 5-minute TTL (the chip's cadence); one read in flight per key, joined;
  30 s backoff per key on failure; at most 50 keys (oldest dropped).
- It shares the existing `oncall.now` unsupported latch: a `-32601` for one service is a
  `-32601` for all, until reconnect.
- Cleared on reconnect and by *Nimbus: Refresh Services*, **in the same call** that clears the
  chip's cache, so the shared latch is never lifted for one and kept for the other.
- Reaches no model and writes nothing, so outside the pre-flight gate.

### Exact and loose matches (owner's pick: show loose ones, labelled)

The editor classifies each `ok` / `none_on_call` answer itself:

- **Exact**: `binding` or `service_id`; or `service_name` where some returned shift's
  `serviceNames` equals the term; or `schedule_or_policy` where some shift's
  `scheduleName` / `policyName` equals it (case-insensitive, trimmed).
- **Loose**: anything else (a containment match). A loose answer is **shown, labelled with
  what it matched**: `On call (schedule "Payroll primary"): Dana` — the matched schedule,
  policy or service name taken from the shifts, so a wrong match is visible at a glance. The
  tab says the match was loose in its lead line.

### The panel line

- Only for the first **3** services shown in the Service section, **counted separately** from
  the deploy checks, declared or not; a file switch costs at most three local reads, cached.
- The reads are awaited inside `serviceSection`, as the deploy checks are (builder's question
  settled: a local cached read; no second post).
- One extra **sibling row** directly after each such service row (the service row keeps its
  ownership action), icon `bell`:

  | Answer | Row |
  |---|---|
  | `ok` | `On call: <names> (until <time>)`, detail `next: <name>`; *you* for `isMe` |
  | `none_on_call` | `Nobody on call for <service>`, warning icon |
  | `no_match` | `No rotation matched to <service>`; the tab says a `[ci.service.<id>]` binding in `nimbus.toml` is how to add one |
  | `no_data` | no row (no schedule is indexed at all; saying it under every service is noise) |
  | unsupported / latched / disconnected | no row |
  | failed | `Couldn't read who is on call`, error icon, transient |
  | `-32602` | no row; the Gateway's message logged (the term is the editor's own, so this is a bug, not news) |

  A source marked `stale` adds ` · schedule data may be old` to the detail.
- At most 2 names on the line, then `+N`.
- Clicking the row opens the narrowed tab for that service. The webview carries only its
  usual `<section>:<index>` key; the host resolves the service from its own actions.
- Names: an e-mail-shaped `userName` (`src/email-shaped.ts`) is never shown — it reads
  *someone (name not shown)*. `userEmail` is never shown or logged. Names are third-party
  text: one line, clamped, escaped where Markdown or codicons render.

### The narrowed tab

- Command **`nimbus.showOncallNowFor`** — *Show Who Is On Call for…* — palette-visible.
- With a service argument (from the panel row or an incident row) it opens directly.
  Without one, a Quick Pick: this repository's services first, then every other catalog
  service, then *Type a name…* (an input box, 1–128 characters, trimmed, since a schedule or
  policy name is also accepted).
- `On call — <service>.md`: the existing `renderOncallNow` body, led by a line naming the
  service and how the Gateway matched it (`resolvedVia`, in the editor's own words; none
  when null). On `no_match`, the known names already rendered there, and a *Choose
  Another…* button that reopens the pick.
- A transport failure, a `-32602` (the Gateway's message logged, a plain sentence shown) and
  an unsupported Gateway each say which.

### The Incidents view entry

- An incident row whose `service` is non-null gets *Show Who Is On Call for This Service*
  in its context menu (a `contextValue` variant; rows without a service get no entry).
- It runs `nimbus.showOncallNowFor` with the service resolved host-side from the view's own
  last load by the row's id, never from a payload.

## Constraints

- No `vscode` import in `src/oncall/` or `src/context/service-signal.ts`; new `vscode` surface,
  if any, in an adapter.
- `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`; no `any`.
- `test/unit/egress-choke-point.test.ts` keeps `src/oncall/` free of gated calls.
- Docs: `CLAUDE.md`, `docs/architecture.md` (decisions above), `docs/ROADMAP.md` (item
  removed), `docs/development.md` (a real-editor checklist), README.

## Left to the builder

- Exact copy beyond the table above, the time format (the tab's existing `formatTabTime`
  / the chip's), and where the per-service cache lives relative to `now-cache.ts`.
- Whether the incident entry uses the same command title or a row-specific one in the menu.
