# Browse Nimbus extensions, read-only — design

Roadmap item: *Later (Part 1)* → **Marketplace, browse-only** · *reachable* —
`registry.list` / `search` / `info`; install is a copied `nimbus extension
install` command.

## Intent

Nimbus can install extensions (connectors, tools) from signed registries.
Today the only way to look for one is the CLI. A developer in the editor should
be able to search for an extension, read what it is, who publishes it, what it
asks for and how well it tested, and copy the command that installs it. The
install itself stays at the terminal, where the CLI asks for consent to the
publisher key and approves the package to run.

## Facts (client 0.26.0, `registry.d.ts`)

- `registryList()` → `{ registries: [{ name, url, rootFingerprint,
  extensionCount (always null here), lastFetchedAt, generatedAt, stale }] }`.
  Local database only; fetches nothing. The built-in public registry is not
  listed.
- `registrySearch({ query (non-empty substring of id, name or publisher),
  includeBuiltin? }, { timeoutMs })` → `{ results: [{ registry, id, name,
  publisherId, latestStable, latestBeta, blocked, verifiedPublisher, quality }],
  errors: [{ registry, error }], builtinSkippedForAirGap? }`.
  **The Gateway makes outbound fetches** (each registry's signed index, and the
  public one with `includeBuiltin`), records them in the egress ledger, and
  refuses them under the air gap. No model, nothing installed.
- `registryInfo({ id, registry?, reportOnly?, liveness? }, { timeoutMs })` →
  the full arm `{ registry, id, publisherId, publisherFingerprint, reportUrl,
  provenance (opaque | null), evidence (opaque), evidenceFor, verifiedPublisher,
  versions: [{ version, channel, publishedAt, packageSizeBytes, blocked,
  quality, qualityInvalid?, permissions? (opaque, newest only), access? }] }`.
  Also outbound (index, newest manifest, liveness file). An unknown id or a
  failing registry is refused with an `ERR_REGISTRY_*` message.
- The demo Gateway refuses all three: `-32000 ERR_DEMO_FORBIDDEN` with
  `data.kind = "demo_forbidden"` (probed 2026-12-20).
- CLI: `nimbus extension install <id> [--registry <name>] [--version <v>]
  [--channel beta]`; `nimbus registry add|list|refresh|remove`. Ids look like
  `com.example.notion`.

## Approaches

1. **A palette search into a pick, then a read-only tab** — *chosen.* It matches
   how the rest of the extension reads the index (Search, Show Feature Flags…),
   and a tab is the right place for an entry's evidence and permissions.
2. **A sidebar view of extensions.** Rejected: listing needs a search (there is
   no "list all"), and every search is an outbound fetch, which a view that
   refreshes on its own must never make.
3. **A webview marketplace page.** Rejected: a third bundle for a read-only list
   of third-party text, with no gain over a pick and a tab.

## Design

### *Search Nimbus Extensions…* — `nimbus.searchExtensions`

1. An input box: *Search extensions by id, name or publisher*; empty cancels.
2. A pick of where: *Your registries* (`includeBuiltin` omitted) or *Your
   registries and the public registry* (`includeBuiltin: true`). The pick's
   detail says the Gateway will download the registries' signed indexes, and
   that it records the fetch in the egress ledger.
3. `registrySearch` with a 60 s timeout, under a progress notification
   *Searching the registries…*.
4. A pick of the hits: label the name, description `<id> · <registry>`, detail
   the latest stable (and beta) version, the verified GitHub publisher or the
   publisher id, the quality score (`score` as a percent, `passed/cases`) and
   *blocked* when blocked. Registry read errors become a leading non-selectable
   line each? — no: a pick cannot hold non-selectable rows, so the errors are
   shown as a warning message after the pick opens (*N registries could not be
   read: <names>*), and `builtinSkippedForAirGap` as an information message
   (*The public registry was skipped: the Gateway is air-gapped.*).
5. No hits → information *No extension matches "<query>".* (query one line,
   clamped to 80).
6. Choosing a hit runs `registryInfo({ id, registry })` (60 s, progress
   *Reading <name>…*) through the client that searched, and opens
   `Extension — <safe name>.md`.

### The tab

- Header: name, id, registry, publisher (the verified GitHub account if any,
  linked to `https://github.com/<account>` only when the account matches
  `^[A-Za-z0-9-]{1,39}$`, else the publisher id), the publisher key's
  fingerprint, *Blocked* first and loudly if the newest version is blocked.
- *Versions*: newest first, at most 20, each `version · channel · published ·
  size · quality · blocked`; *N more not shown*.
- *What it asks for*: the newest version's `permissions` and `access`, as
  fenced JSON (`JSON.stringify(…, null, 2)`, clamped to 4,000 characters,
  `fenceFor`); absent → *The registry lists no permissions for this version.*
- *Evidence*: `evidenceFor` (which version it is for), then `evidence` and
  `provenance` as fenced JSON clamped to 4,000; `provenance: null` → *No build
  provenance matches this manifest.*
- *Report a problem*: `reportUrl` through `safeExternalUrl`.
- *At the terminal*: `nimbus extension install <id> --registry <registry>`, and
  the `--channel beta` form when there is a beta, only when the id matches
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` and the registry name matches
  `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; otherwise *The install command is not
  shown: the id is not one the editor can quote safely.* The tab says the CLI
  asks to trust the publisher key and to approve the package before it runs.
- Every Gateway string is escaped; an e-mail-shaped publisher id, account or
  name is not shown (*a publisher (name not shown)*); JSON blocks are fenced,
  never live.

### *Show Extension Registries* — `nimbus.showExtensionRegistries`

`registryList()` (local, no fetch) into `Extension registries.md`: each
registry's name, URL (escaped, not linked — a registry URL is a trust root, not
a page), root fingerprint, last fetched, index generated, *stale* when stale;
none → *You have added no registries; the public registry is always searched
with "and the public registry".* plus `nimbus registry add` as text.

### Errors

- `ERR_DEMO_FORBIDDEN` → information *Extensions are not available on a demo
  Gateway.*, latched until reconnect (one latch key for the namespace).
- `-32601` → *This Gateway cannot browse extensions — update the Nimbus
  Gateway.*, latched.
- A timeout → *The registries did not answer within 60 seconds.* with Retry.
- `ERR_REGISTRY_*` from `info` → *Nimbus could not read that extension.* plus
  the token, with the Gateway's message logged at debug level only (it may
  carry a URL).
- Anything else → error with Retry. A replaced client stops the flow and
  latches nothing.

### Boundaries

- New `src/extensions/` (client seam with the three reads only, pure pick and
  render modules, commands over injected deps); no `vscode`; no model, so outside
  the pre-flight gate. The search and info fetches are the **Gateway's**, made on
  an explicit user action and recorded in its egress ledger, like *Fetch It Now*;
  the pick says so before the first one.
- `egress-choke-point.test.ts`: the directory joins the scan, and no file under
  `src/` names `registryAdd`, `registryRefresh`, `registryRemove`,
  `registryInstall`, `registryCloneSource` or their `registry.*` wire names.
- Docs: `CLAUDE.md`, `docs/architecture.md`, `docs/ROADMAP.md` (item removed),
  `docs/development.md` (a real-install check: the demo refuses), README.

## Left to the builder

- Copy, size formatting, the quality text, the progress titles.

## Review (Antigravity, 2026-12-20) — binding corrections

1. **Install command.** `--registry <name>` only when the entry's registry is one
   `registryList()` names (read once, locally, alongside `info`); otherwise the
   bare form, since the built-in public registry is not listed and the CLI
   resolves it as the bare default. No install command when the hit or the
   newest version is blocked (*This extension is blocked: …*). Only beta versions
   → only the `--channel beta` form. The fallback reads *the id or registry name
   is not one the editor can quote safely*.
2. **Opaque JSON** (`permissions`, `access`, `evidence`, `provenance`): every
   string leaf that is e-mail-shaped is replaced with `(an address)` before
   `JSON.stringify(…, null, 2)`; then `stripLineControls(json, 4_000)` per blob,
   then `fenceFor`. An empty `{}` reads *(empty)*; an absent key its sentence.
3. **Every surface, not just the tab:** pick label, description and detail go
   through `noCodicons(plainLine(…))` with e-mail-shaped values replaced
   (*a publisher (name not shown)*); the progress title and the tab title use
   the hit's name (or its id when the name is e-mail-shaped or empty after
   `safeTitlePart`, else `Extension.md`).
4. **Types:** `RegistryInfoFull` has no `name`; the hit's name is passed in.
   Narrow with `"versions" in r` (a report-only arm is treated as a failure, since
   it was not asked for). No versions → *The registry lists no versions.*;
   quality `null` → *not scored*, `qualityInvalid` → *quality unreadable*.
5. **Errors:** a local `extensionsErrorToken` reads `data.code` (an `ERR_` token)
   or `data.kind === "demo_forbidden"` before the message token. The
   `ERR_REGISTRY_*` handling applies to search and info. `errors[i].error` and
   any Gateway message are logged at debug only and never shown. A timeout is a
   non-JSON-RPC error whose message starts `IPC request timed out after` (search
   and info only). `ERR_DEMO_FORBIDDEN` is information and `-32601` a warning,
   kept apart by comparing the latched text. A LAN refusal is shown as the
   generic failure without Retry.
6. The hits pick's placeholder says choosing one fetches its manifest through
   the Gateway. `extensions` joins the choke-point scan (no terminal, no gate).
7. **Order:** the registry-error warning and the air-gap information fire before
   the hits pick and before the no-match message, so an all-failed search says
   why.
8. The query is trimmed, one line, non-empty, at most 200 characters (the input
   validates it). `showExtensionRegistries`: `lastFetchedAt: null` → *never*, an
   unparseable `generatedAt` → *unknown*, the URL in inline code, never linked.
