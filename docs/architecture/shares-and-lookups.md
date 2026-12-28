# Shares, extensions, memory and SQL

Part of [Architecture](../architecture.md).

## Signed shares

A session can become a signed share — its transcript or tool-call recipe,
redacted, approved by the owner, signed by the Gateway, and written to a file,
POSTed to the configured HTTP sink, or sent to a federation peer. The editor
reads shares, verifies share files, and on Gateway 12.13.0 or later creates one
(`src/share/`).

- **Creating waited on the Gateway.** On 12.7.4 `share.create` blocked on an
  owner consent that the Gateway broadcast to every connection and that neither
  the editor, the CLI nor the desktop app answered, so a create waited out the
  120 s prompt and came back rejected; and `share.approvalRespond` took an
  answer from any connection. Nimbus#2483 (12.13.0) sends the request only to
  the connection that asked, lets an editor answer only its own, and requires
  an absolute file path; client 0.28.0 types the request and drops one from an
  older Gateway, which carries no `destination`. *Share a Session…* is offered
  only from 12.13.0 (`src/gateway-version.ts`: `diagGetVersion` once per client
  object, 3 s, a failure not cached, a prerelease or unparsable version counted
  as older).
- **It answers only its own request, even though the Gateway also checks.** A
  request matches when it arrives while this window's create is in flight and
  its session, kind, `file` sink and destination (the sent path, compared
  case-insensitively on Windows, or `null` for *keep only*) equal what was sent;
  only the first match is asked about, and any other request is never answered.
  The Gateway's ownership check is the second line, not the only one.
- **No late approval.** An answer is sent only while the create has not settled
  and the live client is still the one that sent it — checked at the answer, and
  again after *Show full preview*'s tab opens and before its second prompt. The
  create waits 150 s, past the Gateway's 120 s prompt, because the client's
  default 30 s would give up while an approval could still sign and write.
- **One at a time.** The lock is taken before the first pick and held until the
  call has settled and the modal has closed, so a second window prompt never
  stacks behind the first.
- **The modal is the preview.** It reaches no model, so it is outside the
  pre-flight gate; the Gateway's own consent shows the exact redacted body it
  will sign: the destination, the redaction set **counted**, the expiry, and
  1,500 characters of the body's string leaves, addresses replaced before the
  cut, the walk stopping at the cut. *Show full preview* is a fenced JSON tab,
  then a non-modal *Share* / *Don't share*; Cancel declines.
- **Only a file, or nothing.** The `peer` and `http` sinks reach outward and
  stay at the terminal for now. The save dialog's name is the title with path
  characters removed and `..` collapsed, `session` for an address; a non-`file:`
  location is refused. *Keep it in Nimbus only* signs and stores it and writes
  nowhere.
- **Fixed sentences.** `{ matched: false }`, a failed answer, a rejection (with
  *never reached the editor* when no request came), a `-32602`, the
  forbidden-client refusal (by `data.code` or the message prefix), and any other
  error — which may come after the share was already signed, so it points at
  *Show My Shares* — each read one sentence; no Gateway message is shown or
  logged. A failure after the connection changed says that and latches nothing.
- **Verify sends bytes, never a path.** `share.verify` would read a path or fetch
  a URL on the Gateway's side. The seam types only `{ bytesB64 }`; the editor
  reads the saved file (at most 2 MB) and says when the editor holds unsaved
  changes.
- **The tabs.** A share is the user's own conversation, a received one a peer's:
  each turn is fenced with addresses replaced, params and recipes are redacted
  JSON, each block is cut, and the tab stops between blocks so no fence is left
  open. The redaction set is counted, not listed — it is what was hidden. A
  received share opens with *not verified*: its origin is what it claims, and a
  signing key that differs from the claimed origin key is called out.
- **Not used:** replay (it runs the share's tool calls against the owner's
  connectors), prune (deletes), the public key (creates a keypair on its first
  call). Creating and the consent are named only in `create-client.ts`.

## Browsing extensions

*Search Nimbus Extensions…* and *Show Extension Registries* (`src/extensions/`)
read the Gateway's extension registries; installing stays at the terminal.

- **A pick and a tab, not a view.** There is no "list everything": every list is
  a search, and every search makes the Gateway download the registries' signed
  indexes. A view that refreshes on its own must never do that; a command the
  user runs can.
- **Outside the gate, but said out loud.** The gate is for content the editor
  sends towards a model. Here no model is reached and the query is matched on the
  Gateway; what leaves the machine is the Gateway's own request for a registry's
  index, recorded in its egress ledger — the same footing as *Fetch It Now*. The
  where-pick says so before the search, and the hits pick before the manifest
  fetch.
- **The install command.** `nimbus extension install <id>`, with
  `--registry <name>` only when `registryList` names that registry: the public
  registry is not listed, and the CLI resolves it as the bare default. No command
  for a blocked entry, and none for an id or registry name outside a strict
  allowlist. The tab says the CLI asks to trust the publisher key and approve the
  package.
- **Opaque JSON is fenced and redacted.** Permissions, access, evidence and
  provenance have no fixed shape, and a signer's identity can carry an e-mail
  address, so every e-mail-shaped string leaf (and key) is replaced before the
  JSON is printed, cut at 4,000 characters, and fenced.
- **Errors say little.** A registry's error text and a Gateway message can carry
  a URL; they are neither shown nor logged — the tab or message carries the
  `ERR_` token. The demo's `ERR_DEMO_FORBIDDEN` and a missing method latch the
  namespace until reconnect.

## Memory and tribal knowledge, read-only

Two palette commands open read-only tabs (`src/memory/`, `src/tribal/`): what
the Gateway remembers of past conversations (`memory.list`), and the question
clusters it has seen keep coming up in watched chat channels (`tribal.list`).

- **Tabs, not views.** Both are occasional whole-picture reads, and neither list
  changes often enough to watch; the container already holds ten views. Memory
  is also on the Sessions view's title menu, where someone thinking about past
  conversations will look.
- **Summaries are shown, redacted.** A metadata-only tab would not tell the user
  what is kept or what to forget. A summary is model-written text about the
  user's own conversations, so it is fenced (never live Markdown) and every
  e-mail address is replaced first — a word that is one, one hidden by an
  invisible character, and one spread with spaces around its `@` and dots.
  `redactAddresses` deliberately has no whole-text fallback: deleting every space
  of a paragraph makes `asked @dana about auth.ts` look like an address.
- **A question is one escaped line.** It is third-party chat text: one line,
  addresses replaced, cut at 300 characters, escaped.
- **One page of memory.** 500 memories, the client's maximum, sorted newest
  first in the tab; anything past it is counted and pointed at
  `nimbus memory list`, rather than paging a tab into megabytes.
- **Latches.** A demo Gateway (`ERR_MEMORY_UNAVAILABLE`), a refused connection
  kind (`ERR_MEMORY_FORBIDDEN_CLIENT`) and a missing method change only with a
  restart or reconnect, so each is latched; the first is information, not a
  warning. Tribal knowledge answers `-32601` when `[tribal] enabled` is off, which
  needs a Gateway restart to change, so it is latched too, checked before the
  status pick. The tokens are read from the error's `data.code` first
  (`rpcDataToken`, now shared with the standing approvals).
- **Writes stay at the terminal.** `memory.forget` is served to `cli` and `ui`
  connections only and is not typed; the tribal writes are not typed either. The
  memory tab shows `nimbus memory forget <id>` as text to copy.

## The Raw SQL panel

*Run SQL on the Local Index…* (`src/sql/`).

- **The rule it revisits.** `querySql(` was banned from `src/` so that no
  feature depends on the index's schema. That still holds: the user writes the
  SQL, the extension never does, and the guard test now pins the one call site
  (`src/sql/client.ts`) and its one importer.
- **The Gateway's guard, and what the editor adds.** The Gateway runs one
  `SELECT`/`WITH` on a read-only connection in a worker, refuses write
  keywords anywhere (even in a string — the editor says so when it refuses),
  allows only read-only pragma functions, and stops at 30 s. It has no row
  cap, so the editor wraps the statement in `SELECT * FROM (…) LIMIT 501`
  after its own scan has checked there is exactly one statement, outside
  quotes and comments, starting with `SELECT` or `WITH`, with every comment,
  quote and bracket closed — an unclosed `/*` would swallow the wrapper's
  `) LIMIT` and let every row through. A SQLite error comes back as `-32603`
  carrying SQLite's message, which is shown.
- **What the tab shows.** This reads everything the typed views filter —
  message bodies, people, pinned approval values — so the tab says so first.
  Addresses are replaced in every cell and header; each cell is one line, cut
  at 200; a BLOB reads `(blob)`. Neither the SQL nor any error message is
  logged.
- **Restricted Mode.** An editor's SQL only pre-fills the input box, so a
  `.sql` file a repository ships never runs without being confirmed. The input
  box is one line and drops line breaks, so the pre-fill is flattened first:
  a `--` comment becomes `/* … */`, whitespace one space.
- **Not done:** a grid, a schema browser, saved queries.
