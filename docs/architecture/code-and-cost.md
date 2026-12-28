# Know the code, package history and cost

Part of [Architecture](../architecture.md).

## Know the code you're reading

Three briefs and a feature-flag surface, the second half of Phase 5.

- **Service and term are their own contexts.** *Decisions here* and *What
  changed lately?* take a `service` context, *What does this mean?* a `term`
  one (`BriefContext`), so the sidebar and the panel offer them bare and the
  command asks. The service pick lists the active file's repository's services
  first, then every other, then *All services*, which sends `{}` — the
  Gateway reads that as every service. With no catalog, only *All services* is
  offered. A glossary term is 1–64 characters on a single line with no control
  characters (`isGlossaryTerm`); a single-line selection that qualifies is
  used as is, since selecting it was the question; an empty answer means the
  whole glossary.
- **The manifest is `inputs`, not files.** None of the three sends a file, so
  `files` is empty and the service or term is listed as an `input`, and the
  gate previews exactly that. All three run under the existing `"brief"` kind
  and its *Always send here*.
- **Flags are declared-only.** `flagsList({ service })` is refused with
  `-32602` for a service the Gateway does not know, so the hover and the
  command only ask for `declared` services of the file's repository. A
  `-32602` is cached for the TTL as empty, as is a result carrying a `note`
  (the service binds no flags); other failures are not cached. 500 is the
  Gateway's maximum `limit`, so a service with more flags shows the first 500
  in provider-then-key order.
- **The hover matches the segment under the cursor.** The word is widened over
  `-`, `.` and `:`; the whole word is tried first, then only the
  `.`/`:`-delimited segment the cursor is in, so `config.flags.new-nav`
  finds `new-nav` but a neighbouring segment does not. Each flag is listed
  under its key **and** its bare name, the part after the key's last `:`:
  every provider keys a flag with a prefix (`<project>:<flag>` for
  LaunchDarkly, Flagsmith and Unleash, `<kind>:<id>` for Statsig) while code
  names only the flag, so a map of keys alone never matched a word in a real
  file (the F5 round of 2026-12-15, on an Unleash flag `default:codeLens`). A
  name two projects share lists both flags. One match is read with
  `flagsShow("<provider>:<key>")` (a bare key can be ambiguous; the provider
  prefix cannot). The hover is a single **untrusted** `MarkdownString`: keys,
  titles, environments and URLs come from a flag provider, so they are
  escaped with `escapeInline` and linked only through `safeExternalUrl`.
  `nimbus.flags.showHover` turns it off. It reaches no model, so it is outside
  the gate; a reconnect or *Refresh Services* clears the flags cache beside the
  catalog's.
- **`Show Feature Flags…` always offers *All flags*,** even with an empty or
  unreachable catalog, since that call needs no service. The tab reports the
  Gateway's counts, lists stale flags first, and when `matched` exceeds what
  came back says that only 500 of N are shown in the Gateway's order, so the
  stale rows may be fewer than the report counts. The Gateway's `note` is
  shown, escaped. `-32602` for a picked service becomes a plain message.
- **The ownership path is repository-relative.** *Who owns this?* has its own
  `repoFile` context: it takes no argument, reads the active editor, and sends
  the path relative to the root of the git repository containing the file
  (falling back to the workspace-relative ref outside a repository). The
  Gateway resolves a relative path by probing its configured roots, and the
  root `nimbus init` registers is the repository root, so a workspace-relative
  path misses when the workspace is a subfolder of the repository. The command
  carries no path from a row or an offer, which is also why the panel offers it
  bare.
- **The hover looks a word up locally; it never calls `flagsShow` per word.**
  `flagsList` is read once per declared service of the file's repository and
  cached, and the hovered word is matched against that map. `flagsShow` runs
  only for a word that matched exactly one flag; a key two providers share is
  rendered from the two `FlagView`s already in hand, since `flagsShow` refuses
  a bare key shared by two providers (`ERR_FLAGS_AMBIGUOUS`). Guessing flag
  keys from naming patterns was rejected for the same reason the lookup is
  local: only keys the index returned are matched. `envStates` is shown per
  environment only when it is a flat record of string or boolean values, and is
  otherwise left out, because its shape depends on the provider.

## Package history

*Show Package History…* (`nimbus.showPackageHistory`, `src/deps/`), from the
palette and a `package.json`'s editor menu: one `deps.auditHistory` read into
`Package history — <name>.md`. It reads the local index, reaches no model and
writes nothing, so it sits outside the pre-flight gate.

- **An input box, always.** Pre-filled with a selected name, else with the
  dependency on the cursor's line of a `package.json` (only inside a dependency
  section, so a script or `version` is never offered), else empty.
- **No service pick.** The Gateway answers for every repository it knows, at
  most 20, which is the question; narrowing it first was one step too many.
- **Rendered from the structure**, not the Gateway's Markdown. A span is how
  long a version was in the branch or manifest and is never called *deployed*;
  an incident within 7 days of an arrival is timing, not cause. Incidents that
  could not all be checked say so, and unknown is never written as none. The
  Gateway repeats a gap per version, so gaps are grouped by reason.
- **`react@18.2.0` is not an address.** The shared redaction would replace it,
  so an `@` followed by a three-part version is spared here.
- **Nothing found is a message, not a tab**, unless the Gateway names something
  it could not read; then the tab opens and says what.
- **Refusals.** `-32601` and `ERR_DEPS_FORBIDDEN_CLIENT` are latched until
  reconnect; any other failure is a fixed sentence with *Retry*. The Gateway's
  message is never shown or logged.

## Cost of a service

A line under each of the first three services in the context panel's Service
section, and *Show Cost of a Service…* (`nimbus.showCostFor`, `src/cost/`),
both from `cost.why`: the last 14 days against the 14 before, the spike day,
what moved and the deploys and flag changes near it. It reads the local
index, reaches no model and writes nothing, so it sits outside the pre-flight
gate. The moment it serves is "this service got more expensive — what
changed?", answered where the code is, without a billing console.

- **A panel line plus a tab.** A palette-only tab was rejected: nothing would
  say the cost had moved unless you thought to ask. A badge on the Deploy check
  row was rejected too: it mixes "is it safe to ship" with "what does it cost",
  and the deploy check is per service and branch while cost is per service.
- **The cache.** `src/cost/cache.ts`: keyed by target and period, a 30-minute
  TTL (cost lines arrive at most daily, but a sync can land mid-day), one read
  in flight per key, a 30 s backoff per key, at most 50 keys, the connection
  checked before a stored read is reused. A `-32602` — no cost line or rule
  names the target — is an answer, cached for the TTL; its message lists every
  product and service the Gateway knows, so it is logged at debug only and
  never shown. `-32601` and `ERR_COST_FORBIDDEN_CLIENT` (read from the error's
  `data.code` first) latch `cost.why` until reconnect, with distinct messages.
  It is cleared in `dropServiceCaches` and on disconnect, and a read that
  finishes after a clear asks again through the live client. A palette read is
  `uncached`: it never enters the map unless it is a report, so a run of typed
  typos cannot evict the panel's keys.
- **The panel line's timing.** The Service section is uncached in the
  controller and re-collected on every tick, so the cost reads start in the
  same `Promise.all` as the deploy checks and the on-call reads, each bounded
  at 2 s. A read still running then leaves the line out; when it lands, the
  cache's `onDidFill` asks the panel to re-collect, so the line shows without
  the next cursor move.
- **A deploy near the spike.** When the currency shown rose by 20 % or more, the
  line's detail names its spike day and one successful deploy within a day of it:
  the latest on the day, else the latest the day before, else the earliest the
  day after. The days are compared here and not read from `nearSpike`, which with
  several currencies is about the earliest spike of any of them. It says *deploy
  near it*, never *nearest* or *caused by*, and never that there was none: the
  Gateway returns at most ten deploys for each of three services. No pull-request
  title or author is shown.
- **The line.** The currency with the largest current amount, ties by code,
  then *+N more currencies*. `change` 0 reads *unchanged* (checked before a
  null percent, so nothing-both-periods is not "new"); a null percent with a
  current amount *new this period*. A rise of 20 % or more sets the row's
  icon id to `warning` — a threshold to revisit after use, not a setting — but
  the context panel draws no icons (`src/context/webview/render.ts`), so today
  nothing shows it: the percent is what the reader sees. A product can answer
  for a service's name (the Gateway prefers a product of the same name), so
  that line says `product "<name>"` rather than pass a product's spend off as
  the service's. `empty: true`, an empty `byCurrency`, an unknown name, an
  older Gateway and a disconnect give no row: "no cost lines" must never read
  as "costs nothing". Any other failure is a transient *Couldn't read the
  cost*. A catalog id the Gateway would refuse (blank, over 64 characters, a
  control or format character) is never sent.
- **The tab.** `Cost — <name>.md`, the extension's own Markdown from the typed
  report: per currency the comparison, the spike day, a partial-coverage
  sentence when either period has days without lines, the movers table and
  the unassigned cost; then per service the deploys (with *near the spike*
  and their pull requests), flag changes (their environments labelled as the
  flag's, not the ones that changed), owners, gaps, *not bound in
  nimbus.toml*, and how many services the Gateway did not read; then sources,
  exclusions, notes and attribution. Every Gateway string is escaped onto one
  line; a link is written only for a URL `safeExternalUrl` accepts. An owner
  or pull-request author that is e-mail-shaped, blank or unresolved reads
  *someone (name not shown)*, several *N people (names not shown)*, and an
  attribution line holding an address (it can name the user who ran a
  warehouse query) is replaced.
- **What stays at the terminal.** Writing a cost report and sending it to a
  channel; no file under `src/` names those methods, which
  `test/unit/egress-choke-point-features.test.ts` checks.
