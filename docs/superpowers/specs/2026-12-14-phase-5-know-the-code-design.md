# Phase 5 — Know the code you're reading: design

Status: draft, 2026-12-14. Implements `docs/ROADMAP.md` → *Part 2* → *Phase 5*
on `@nimbus-dev/client` 0.26.0 (published 2026-12-14).

## Intent

When you open a file, the editor should already know which service it belongs
to, who owns it, and whether that service is safe to deploy from your branch.
It should also be able to answer three questions about the code the Gateway's
index has opinions on: the decision behind it, what a term in it means, and
what changed in its service lately. And a feature-flag key in the code should
say, on hover, what state that flag is in and whether it has gone stale.

Everything here reads the **local index**. Only the four briefs can reach a
model, and they go through the pre-flight gate like every other brief.

## Goals

1. **File → service → owner**, in the context panel and on the blame hover.
2. **The fast deploy check** (`deploy.preflight`) for the current branch, in
   *Your branch* and the context panel.
3. **Four new briefs:** *Who owns this?* (`ownership`), *Decisions here*
   (`decisions`), *What does this mean?* (`glossary`), *What changed lately?*
   (`changelog`). Each is gated, in the catalog, and offered by the panel.
4. **Feature flags in code:** a hover on a known flag key, and a command that
   lists a service's flags.

## Non-goals

- The deploy-risk block (`risk` on the `deploy.preflight` result): that is
  Phase 6. This phase reads the result's checks and verdict only, and ignores
  `risk`.
- Choosing a service by hand when the repo maps to none: no setting, no picker
  for the deploy check (the roadmap says so). *Safe to deploy?* stays the
  answer until the catalog knows the repo.
- Writing anything. No call in this phase writes on the Gateway.
- Guessing flag keys from naming patterns. Only keys the index returned are
  matched.

## Anti-goals

- An owner or a deploy verdict that is **wrong** is worse than none. A
  `codeowners` state of `fetch failed`, `not fetched` or `unsupported provider`
  must never read as "unowned". A service the repo does not map to must never
  be shown as this file's.
- An ambient surface (panel, hover) that calls a model or surfaces an error the
  user did not ask for.

## Facts this design rests on (checked 2026-12-14)

- `services.list` / `services.show` are model-free reads of the local index.
  A `ServiceView` has `repos` as URNs like `github:acme/pay`; `owners` each
  carry a `source`; `codeowners` says whether CODEOWNERS was read. Gateway
  default limit 200, max 1000.
- `deploy.preflight` and `flags.list { service }` accept only a service
  **declared** in `nimbus.toml`; an unknown id is refused with `-32602`. A
  catalog-only service (`declared: false`) must never be sent to either.
- `deploy.preflight` is deterministic, from the local index, with no model and
  no network. `target_ref` is the branch.
- A flag's `service` field is the **flag provider** (`launchdarkly`,
  `unleash`, …), not a catalog service. `flags.show { key }` matches
  `<provider>:<key>` or a bare key, and refuses a bare key that two providers
  share (`ERR_FLAGS_AMBIGUOUS`).
- All four briefs (`ownership`, `decisions`, `glossary`, `changelog`) can run
  model synthesis on the Gateway (`emitBriefWithSynthesis`), so all four are
  gated. Their params: `ownership { path? | service? | itemUrl? }` (at most
  one); `decisions { service?, sinceMs?, … }`; `glossary { term?, limit? }`;
  `changelog { service?, sinceMs? }` (look-back at most 90 days, default 7).
- The extension already derives a file's forge repo from its repository remote
  (`parseRemote` + `chooseRemote`, `nimbus.branch.forgeHosts` honoured), as
  *Open Referenced Item* does.

## Approaches considered

**Where the owner comes from.**
(a) The `ownership` brief on every file change. Rejected: it can call a model,
and an ambient panel and a hover cannot show the gate's preview.
(b) **The service catalog (`services.list`)**, matched on the repo, model-free.
Chosen. Its limit is granularity: the catalog maps services to repositories,
not paths, so a monorepo shows every service the repo holds.
(c) Parse CODEOWNERS in the extension. Rejected: the Gateway already fetches
and judges it, and a second parser would disagree with it.

The `ownership` brief stays: it is the click-through that narrows to the path.

**How the deploy check is fetched.**
(a) Inside the Your-branch watcher. Rejected: the watcher's state machine is
the most intricate code in the repo, and the check needs nothing it holds
except the branch.
(b) **A small shared cache** (`src/services/deploy-check.ts`), keyed on
(service, branch), read by both *Your branch* and the panel. Chosen.

**How a flag key is recognised.**
(a) `flags.show` on every hovered word. Rejected: one RPC per hover on any
identifier, almost all misses.
(b) **`flags.list` per declared service of the repo, cached; the hovered word
is looked up locally.** Chosen. `flags.show` runs only for a word that matched.

## Design

### New module `src/services/` (pure, plus one cache)

- `repo-urn.ts`: `repoUrn(forge: ForgeRepo): string` → `` `${service}:${repo}` ``.
  `servicesForRepo(services, urn)`: those whose `repos` contain `urn`,
  compared case-insensitively (forges treat owner and repo names that way),
  declared services first, then by id (`localeCompare`).
- `catalog-cache.ts`: one `servicesList({ limit: 1000 })` per connection,
  TTL 5 minutes. Cleared on reconnect and by a `Nimbus: Refresh Services`
  command. A failed read is not cached. If `matched > services.length`, the
  first read is all the cache has, and the panel says the list was cut.
- `owners.ts`: renders one service's ownership line, e.g.
  `pay — owners: team-payments (CODEOWNERS), alice (catalog-info)`.
  When `owners` is empty it says why, from `codeowners`:
  - `found` / `none`: "no owner recorded";
  - `fetch failed`, `not fetched`, `unsupported provider`: "owner unknown —
    CODEOWNERS <state>". **Never** "unowned".
- `deploy-check.ts`: `DeployCheckCache` over `deployPreflight({ service,
  targetRef: branch })`, keyed `service\u0000branch`, TTL 2 minutes, with
  in-flight coalescing. It is called only for `declared` services. A `-32602`
  rejection is cached as "not configured for deploy checks" (it will not change
  until the config does), and any other error is not cached.
- `flags-cache.ts`: per declared service, `flagsList({ service, limit: 500 })`,
  TTL 5 minutes, failures not cached. It builds a map from key to `FlagView[]`
  (a key two providers share keeps both). A service whose result carries
  `note` (no flags bound) is cached as an empty map.

These modules take the client through a narrow `ServicesClientLike` seam
(`servicesList`, `deployPreflight`, `flagsList`, `flagsShow`), the same pattern
as `ContextClientLike`.

### File → service → owner

- **Context panel:** a new signal `service`, titled *Service*, Gateway-backed,
  placed after *Git*. Inputs: the snapshot's `repoRoot`, plus a new
  `SignalDeps.repoUrn(repoRoot)` resolved through the git API, the same way
  `forgeFor` is. Rows: one per service matched to the repo (at most 5, then
  "+N more"), each with the owners line. A declared service's row also carries
  its deploy check (below). Clicking a row runs *Who owns this?* for the
  current file (gated). With no remote, an unknown forge, or no match, there is
  one plain row: "No service in the catalog for this repository". With no
  file open, the section is empty. The cache key is the repo URN.
- **Blame hover:** when the whyPeek hover renders, and the file's repo maps to
  at least one service, it ends with one more line: `Service: pay · owners: …`
  (the first service; "+N more" when there are several). This line is read from
  the catalog cache only; the hover itself never calls `services.list`, and an
  empty cache adds nothing. It follows the existing toggle,
  `nimbus.briefs.showHoverBlame`.

### The fast deploy check

- For each **declared** service the repo maps to (at most 3), the check for
  the current branch is shown:
  - `Deploy check: ok`, or
  - `Deploy check: warn — 1 open P1 incident · 2 failing CI runs · 1 merge conflict`,
    leaving out each zero; and a check that could not run (a gap) reads
    "could not check <what>".
  The result's `risk` is ignored (Phase 6).
- **Your branch** gets a *Deploy check* group, after the build. A row per
  service; clicking it opens a read-only Markdown tab with the findings (title,
  link via `safeExternalUrl`). It is refreshed with the view's own refresh;
  *Sync Branch Now* also invalidates it.
- **Context panel:** each declared service row's detail carries the same
  one-line verdict, read from the same cache.
- No service, or only catalog-only services: no group and no detail. The
  check is not offered.
- Model-free and ungated, like every other *Your branch* read; it is listed
  as such in `test/unit/egress-choke-point.test.ts`'s reasoning (no change to
  that test: `src/services/` never touches `agentInvoke`/`askStream`).

### The four briefs

Added to `BRIEF_CATALOG`, all gated under the existing `"brief"` kind, so they
share the briefs' *Always send here*:

| id | Label | Context | Params sent |
|---|---|---|---|
| `ownership` | Who owns this? | `file` | `{ path: <repo-relative ref> }` |
| `decisions` | Decisions here | `service` (new) | `{ service }` |
| `glossary` | What does this mean? | `term` (new) | `{ term }` |
| `changelog` | What changed lately? | `service` | `{ service }` |

- **New `BriefContext` `"service"`:** the command takes `{ service: string }`.
  Run with no argument (palette, sidebar), it offers a Quick Pick of the
  repo's services, then the whole catalog, plus an *All services* entry that
  sends `{}`. The panel offers it pre-filled when the file's repo maps to
  exactly one service. The manifest names the service, not a file.
- **New `BriefContext` `"term"`:** the term is the editor's single-line
  selection, trimmed, 1–64 characters. With no such selection, the command
  prompts (an input box prefilled with the word under the cursor). It is on
  the editor context menu when there is a selection, and the panel offers it
  when the snapshot has a selection that qualifies. The manifest shows the
  term, and the leak check runs on it like any prompt text.
- Each brief gets a renderer in `src/briefs/render.ts` that follows the
  existing ones: the brief's markdown when the Gateway sent one, then the
  structured parts (owners and coverage; decision entries; glossary entries
  or the miss suggestions; the changelog's four lanes with their pre-cap
  counts), then the brief's `gaps`.
- `protocol.ts`'s argument validation learns the two new arg shapes
  (`{ service }`, a string of at most 256 characters; `{ term }`, 1–64), so a
  panel offer is never refused by the validator.

### Feature flags

- **Hover:** a new hover provider (`src/flags/`, its adapter
  `real-flags-hover.ts`) for `file` documents. The word under the cursor (the
  editor's word range, widened to include `-`, `.` and `:`) is looked up in
  the flag map for the file's repo's declared services. On a match, after the
  same 150 ms settle the blame hover uses, it calls `flagsShow` with
  `<provider>:<key>` and renders the key, title, verdict (with the stale rules),
  environments, last change (relative), and an *Open in <provider>* link when
  `url` passes `safeExternalUrl`. `envStates` is shown per environment only
  when it is a flat record of string or boolean values, and is otherwise
  omitted, because its shape depends on the provider. With no map, a miss, or
  any error, there is no hover. Toggle: a new setting,
  `nimbus.flags.showHover` (default `true`).
- **Command:** `Nimbus: Show Feature Flags…` (`nimbus.showFlags`). It picks a
  declared service (the repo's first, then the rest) and opens a read-only
  `Feature flags — <service>.md` tab from `flagsList`. The tab has the
  report's counts, then the stale flags, then the rest, and at most 500 rows,
  saying so when `matched` is larger. It works only while connected.

### Client bump

`@nimbus-dev/client` moves from `^0.24.1` to `^0.26.0` in its own PR first,
with whatever the SDK 4 types break fixed there and nothing else. The same PR
moves the `commandLine` row in `docs/ROADMAP.md` from *Client asks* to
*Gateway asks*: the client release did not return it, so it is now a gateway
ask.

### Errors, cancellation, disconnection

- Panel: the `service` signal is `needsGateway: true`, so it inherits the
  controller's disconnected and loading placeholders. A thrown read marks the
  section `transient` and is not cached.
- Hovers: nothing is ever surfaced; failures are logged at debug level.
- Briefs: the existing `contain` path (cancel is silent, otherwise the message
  plus *Retry*).
- Commands: disconnected → the existing "Nimbus Gateway not connected"
  message.

## Delivery

Three PRs, in order, each one releasable on its own:

1. `chore(deps): @nimbus-dev/client ^0.26.0` plus the ROADMAP row move.
2. `feat(services): file → service → owner and the fast deploy check`:
   `src/services/`, the panel's *Service* signal, the hover line, the
   *Your branch* group, and the `ownership` brief.
3. `feat(briefs): decisions, glossary, changelog, and feature flags in code`:
   the three briefs with the `service` and `term` contexts, the flag hover,
   and `nimbus.showFlags`.

Docs updated as each lands: `CLAUDE.md`'s surface list, `docs/architecture.md`
(the decisions above), `docs/settings.md` (the new setting), and
`docs/ROADMAP.md` (Phase 5 items removed as they ship).

## Left to the builder

- Exact row icons and wording beyond what is fixed above.
- Whether *Refresh Services* sits in the panel's title bar or only in the
  palette.
- The split of renderers between `render.ts` and a new `render-content.ts`,
  if `render.ts` grows too long.

## Testing

Unit tests for every pure module, including:
- URN matching across case and GitLab subgroups;
- each `codeowners` state's wording, and that no non-`found` state ever
  renders "unowned";
- the deploy check's coalescing, TTL, `-32602` caching, and that a catalog-only
  service is never sent;
- the flag map with a key two providers share, and a service with `note`;
- the validator accepting the new offer args and rejecting oversized ones;
- each brief going through the gate (the choke-point test's allowlist stays
  `gated-client.ts`).

Then the F5 pass checks against a live Gateway (12.7.4+) with a declared
service whose repo matches the open folder: the panel row, the hover line,
the *Your branch* group, each new brief's preview and render, the flag hover
on a seeded flag, and *Show Feature Flags*.
