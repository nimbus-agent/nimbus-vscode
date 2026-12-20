# Cost of a service — design

Roadmap item: *Later (Part 1)* → **Cost of a service** (`cost.why` beside the service in the
panel). The cost-to-change join itself (cost beside a change) is Part 3, Phase N7, and is not
this.

## Intent

When you open a service's code, the context panel's Service section already says who owns it,
whether it is safe to deploy and who is on call. Cost is the one thing about a running service
that otherwise means leaving the editor for a billing console. The moment is "this service got
more expensive — what changed?", and the Gateway's `cost.why` already answers it from the local
index: the comparison with the period before, the spike day, what moved, and the deploys and
flag changes near it. The editor should show that it moved at a glance and open the explanation
in one click, never asking first.

## Goals

- In the Service section, under each of the first three services, a line with its cost over
  the last 14 days and the change against the 14 days before.
- *Show Cost of a Service…* — `cost.why` for a service or product, in a read-only tab, from
  the palette and from that line, with a choice of period.
- The tab explains the movement: per currency the comparison and the spike day, what moved
  most, the deploys (and their pull requests) and flag changes around it, how fresh each source
  is, and what the Gateway could not price or read.

## Non-goals

- Cost beside a change (Phase N7), budgets, forecasts, alerts or a cost view.
- Summing across currencies (the Gateway never does; neither does the editor).
- Any write; the cost report (`cost.report.*`) and its channels stay at the terminal.

## Anti-goals

- A missing or empty answer that reads as "costs nothing".
- A line that makes the panel slower on a file switch.
- An e-mail-shaped name shown (an owner label or a pull request's author).
- A link opened that is not http(s).

## Facts (client 0.26.0, `cost.d.ts`)

- `costWhy({ target, period? })`: `target` 1–64 characters, a product or service name, a
  product winning over a service of the same name; `period` `<N>d` (1–400), `week` or `month`,
  default `14d`. Local index only, no network, no model, nothing written, no egress row. Needs
  a connection of kind `cli`, `ui` or `editor` (ours is `editor`), else
  `ERR_COST_FORBIDDEN_CLIENT`. A target no cost line or rule names, now or in the period
  before, is refused `-32602`, the message listing the known products and services. A demo
  Gateway answers from seeded lines.
- The result is `{ empty: true, range, previous, context }` when no line exists in either
  period, else the report: `target` (`kind`, `name`), `range`, `previous`, `byCurrency`
  (current, previous, change, `changePct` or null, `spikeDay` or null, `movers` ≤ 10 and
  `moversTruncated`), `services`, `provisionalFrom`, `coverage`, `unassigned`, `freshness`
  (per source: `lastDay`, `provisionalFrom`, `gap`, `unpriced`, `rateHint`),
  `excludedSources`, `notes`, `context` (per service, at most three: deploys with
  `nearSpike` and their PR, flags, owners with `label`/`share`/`resolved`, `gaps`) and
  `attribution` (text lines).

## Approaches

1. **A panel line per service plus a tab** — *chosen.* The glance the owner asked for ("beside
   the service in the panel"), the same shape as the on-call line, so the Service section stays
   one consistent list; the explanation is one click away.
2. **A tab from the palette only.** Cheaper (no panel reads), but nothing tells you the cost
   moved unless you think to ask — the reason the item exists.
3. **A badge on the Deploy check row.** Rejected: mixes "is it safe to ship" with "what does
   it cost", and the deploy check is per service + branch while cost is per service.

## Design

### The read

- `src/cost/` (new, no `vscode` import, reaches no model, so outside the pre-flight gate):
  `client.ts` (the `CostClientLike` seam: `costWhy` only), a per-key cache, the line, the tab
  renderer and the command over injected deps.
- Cache keyed by `target` + `period`: **30-minute TTL** (cost lines arrive at most daily, but
  a sync can land mid-day), one read in flight per key, a 30 s backoff per key on failure, at
  most 50 keys (oldest dropped), checked against the connection before reuse. `-32602` is
  cached for the TTL as "no cost data for this name", not a failure. `-32601` and
  `ERR_COST_FORBIDDEN_CLIENT` latch the method until reconnect (`UnsupportedLatch`). The
  token is read from the error's `data.code` first (`jsonRpcErrorData`, as
  `approvals/client.ts` does — `rpcErrorToken` alone reads only `e.code` and the message), then
  `rpcErrorToken`; the two latch reasons keep distinct messages in the command.
- Cleared in `dropServiceCaches` (connect, *Refresh Services*) **and** on disconnect, where
  `clear()` also lifts the `cost.why` latch. A read that completes after a `clear()` re-reads
  rather than storing a stale answer (the on-call cache's epoch rule).
- Only the panel's reads go through the 50-key cache; a palette read with a typed name is not
  cached when it gets `-32602`, so typos never evict panel entries. An explicit palette run and
  *Retry* ignore the backoff.
- A catalog id outside 1–64 characters is never sent.

### The panel line

- For the first **3** services in the Service section, counted apart from the deploy checks and
  the on-call lines, one sibling row after the on-call row (or after the service row when there
  is none). `period` is always `14d`.
- **Timing.** The Service section is uncached in the controller and re-collected on every tick,
  so its reads must not serialise: the cost reads start in the **same `Promise.all`** as the
  deploy checks and the on-call reads, each bounded at 2 s (its own bound). A read still running
  at 2 s leaves the line out and keeps filling the cache; the cache's `onDidFill` asks the
  context view to re-collect (the catalog's pattern), so the line appears without waiting for
  the next cursor move.
- The row, icon `graph`:

  | Answer | Row |
  |---|---|
  | report, one currency | `Cost (14 days): $3,040 · +20.6% vs the 14 days before` |
  | report, several | the currency with the largest current amount (ties by currency code), then `· +N more currencies` |
  | `change` 0 (checked first) | `… · unchanged` |
  | `changePct` null and `current` > 0 | `… · new this period` |
  | the target resolved to a product | `Cost (14 days, product "<name>"): …` — a product wins over a same-named service, so it must not pass as the service's cost |
  | `report.provisionalFrom` or any source's `provisionalFrom` set | detail `latest days provisional` |
  | `byCurrency` empty | no row |
  | `empty: true` | no row — "no cost lines" is not "costs nothing" |
  | `-32602`, unsupported, latched, disconnected | no row |
  | any other failure | `Couldn't read the cost`, transient |

  Amounts use `Intl.NumberFormat` with the currency code, no decimals at or above 100; a code
  it rejects (`RangeError`) falls back to the plain number and the escaped code. The warning
  icon replaces `graph` only when `changePct !== null && changePct >= 20` (a "new this period"
  line keeps `graph`) — a threshold to revisit after use, not a setting.
- Clicking the row opens the tab for that service and `14d`. The webview carries only its usual
  `<section>:<index>` key; the host resolves the service from its own row actions.

### *Show Cost of a Service…* (`nimbus.showCostFor`, palette-visible)

- With a service argument (from the panel row) it opens directly for `14d`. Without one: a
  Quick Pick of this repository's services, then every other catalog service, then *Type a
  name…* (1–64 characters, trimmed — a product name is accepted too); then a period pick:
  *Last 14 days* (default), *This week*, *This month*, *Last 30 days*, *Last 90 days*.
- The latch and the connection are checked **before** any pick opens (the on-call command's
  order). The read runs under a progress notification; only the read sits in the `try`. A
  failure other than `-32602` offers *Retry*.
- `-32602` shows a warning, "Nimbus has no cost lines for <name>.", with *Choose Another…*
  (reopening the pick), never a message hidden behind an already reopened pick. The Gateway's
  list of known names is not shown (it is the Gateway's message text) but logged at debug
  level.
- The command's argument is validated: only a plain `{ service: string }`, trimmed, 1–64
  characters, no control or format characters; anything else falls back to the pick. It is in
  `ROW_COMMAND_IDS` (`showCostFor`) and contributed in `package.json`.
- `empty: true` opens no tab: "No cost lines for <name> in <window> or the period before."

### The tab, `Cost — <name>.md`

- Read-only virtual document, the extension's own header: what the target resolved to
  (product or service), the two windows, *Built from the local index, without a model*.
- Per currency (largest current first): current vs previous, change and percent, the spike
  day; *what moved most* as a table (service or `—`, part, provider, current, previous,
  change), `+N more` when truncated; unassigned cost.
- *Around the change*, per service in `context`: deploys (date, environment, conclusion, the
  short sha, *near the spike*, the pull request's repo#number and title), flag changes, owners
  with their share (an unresolved or e-mail-shaped label reads *an owner (not shown)*), and
  the gaps.
- Freshness per source (last day, provisional from), what could not be priced and the rate
  hint, excluded sources and why, notes, attribution lines.
- Coverage: when a currency's `coverage` has fewer days with lines than `days` in either
  period, say so ("lines on 9 of 14 days now, 14 of 14 before"), since the comparison is then
  partial. A `context` service with `configured: false` says it is not bound in `nimbus.toml`;
  `deploysTruncated` / `flagsTruncated` read *+N more*; when `services` names more services than
  `context` covers (the Gateway reads at most three), say how many were not read. A pull
  request with a null repo or number shows its title only. A flag's `environments` are labelled
  as the environments it has, not the ones that changed.
- `byCurrency` empty on a report: the tab says no line could be priced in either period.
- All Gateway text (titles, gaps, notes, attribution, reasons, hints, table cells) is
  third-party: one line through `proseLine`, never live links except a URL `safeExternalUrl`
  accepts, written with `mdLink`; the tab title through `safeTitlePart`; Quick Pick labels
  through `noCodicons(plainLine(…))`; names in messages through `plainLine`. Owner labels and
  pull-request authors go through `nameOr` (an e-mail-shaped or blank one reads *someone (name
  not shown)*, several hidden owners counted). An `attribution` line that holds an
  e-mail-shaped token (it can name the user who ran a warehouse query) is replaced by
  *a line naming a person is not shown*.

### Constraints

- No `vscode` import in `src/cost/`; new `vscode` surface, if any, in an adapter.
- `test/unit/egress-choke-point.test.ts` gains `src/cost/` among the folders that must not
  reach a gated call.
- TypeScript strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, no `any`.
- Docs: `CLAUDE.md`, `docs/architecture.md` (a *Cost of a service* section with these
  decisions and the rejected approaches), `docs/ROADMAP.md` (item removed), `docs/development.md`
  (a real-editor check), README if it lists surfaces.

## Left to the builder

- Exact copy beyond the table, the tab's section order within the above, and file names
  inside `src/cost/`.
- Whether the panel's 2 s bound is shared with the on-call read or separate (separate is
  simpler; both run in parallel).

## Review

Reviewed by Antigravity (2026-12-20). Folded in above: the error token read from `data.code`;
a product resolving for a service's name labelled as a product; the cost reads in the same
`Promise.all` as the other service reads, each bounded, with `onDidFill` repainting; currency
edge cases (empty `byCurrency`, a code `Intl` rejects, `change` 0 before `changePct` null,
ties); the tab's missing fields (coverage, `configured`, truncation, null PR fields, flag
environments, both `provisionalFrom`s); the escaping helpers, `nameOr` for owners and authors
and e-mail-shaped `attribution` lines; argument validation and `ROW_COMMAND_IDS`; clearing on
disconnect, the latch-first command order, *Retry*, and not caching palette typos.
