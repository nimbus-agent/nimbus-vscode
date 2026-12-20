# Raw SQL query panel — design

Date: 2026-12-20. Roadmap: *Later (Part 1)* → **Raw SQL query panel** —
"revisits the no-raw-SQL rule deliberately, with `no-raw-sql-guard.test.ts`
changed on purpose, not worked around."

## Intent

A power user who wants to know something the typed reads don't answer (how
many items per service, which connector holds the oldest item, what a table
looks like) today runs `nimbus query --sql` at the terminal. This brings that
read into the editor: type a `SELECT`, see the rows in a tab.

## Why the rule existed, and what changes

`querySql(` was banned from `src/` when the typed methods replaced the
extension's own SQL (Stage 1): no feature of the extension should depend on
the index's schema, which the Gateway may change at any release. That reason
still holds, and this design keeps it: the user writes the SQL, the extension
never does, and no other feature may call it. The guard test changes from
"nowhere" to "exactly one file", `src/sql/client.ts`.

## What the Gateway does (12.7.4, `db/query-guard.ts`)

`index.querySql` runs one statement on a read-only connection in a worker:
it must start with `SELECT` or `WITH`; `INSERT`/`UPDATE`/`DELETE`/`DROP`/
`ALTER`/`ATTACH`/`DETACH`/`REPLACE`/`CREATE`/`TRUNCATE`/`VACUUM` anywhere are
refused, and only read-only `PRAGMA`s pass; a timeout aborts it; a refusal is
`-32602` with the guard's message. It has no row cap, and `at` is refused.

## Goals

- *Run SQL on the Local Index…* (`nimbus.runIndexSql`, palette): the active
  editor's selection when the document's language is `sql`, else its whole
  text when it is `sql`, else an input box (pre-filled with the last query run
  in this window).
- The rows in a read-only `Index SQL — <first words>.md` tab.

## Non-goals

- A results grid or webview; a schema browser; saved queries; editing data.
- Any extension feature built on `querySql`.

## Anti-goals

- Unbounded results: the editor wraps the statement as
  `SELECT * FROM (\n<sql>\n) LIMIT 501` (a trailing `;` removed first) so at
  most 501 rows travel, shows 500 and says when there were more.
- Addresses and long text spilling into the tab: every string cell passes
  `redactAddresses` and is cut at 200 characters on one line; the tab says
  so. A BLOB-like value (an object) shows as its type, not its bytes.
- Showing a refusal as a crash: `-32602` shows the Gateway's guard message
  (it explains the user's own SQL), escaped, one line, cut at 300.

## Design

- **Client seam** `src/sql/client.ts`: `IndexSqlClientLike { querySql(sql): Promise<{ rows: Record<string, unknown>[] }> }` — the only file allowed `querySql(`.
- **Pure** `src/sql/query.ts`: `sqlSource(…)` (which text to run), `wrapWithLimit(sql)` (strip trailing `;` and whitespace; refuse an empty statement and one holding a second statement after a `;` outside quotes and comments — the Gateway runs one; refuse more than 20,000 characters), `sqlTitle(sql)`.
- **Pure** `src/sql/render.ts`: the tab — the SQL fenced, then `N rows` (or *500 of more than 500 rows; add a LIMIT or a WHERE*), then a Markdown table: columns from the union of the first 500 rows' keys in first-seen order (at most 50 columns, the rest counted), each cell rendered as `null`, a number/boolean as is, a string through `redactAddresses`, one line, cut at 200, `|` and Markdown escaped, an object as `(blob)` / `(object)`. Zero rows → *No rows.*
- **Commands** `src/sql/commands.ts` over injected deps: not connected → info; a pinned client; progress *Running SQL…*; `-32602` → error with the guard text; `-32601` → latched warning (*This Gateway cannot run SQL*); a timeout or other error → a generic error, log carries the code only; results → tab.
- **Not gated:** no model is reached; the query runs on the local database.
- **Restricted Mode:** allowed — it reads only, and runs only what the user chose to run.
- **Guard test:** `no-raw-sql-guard.test.ts` now asserts the offenders are exactly `[src/sql/client.ts]`, and that no other file imports it except `src/sql/commands.ts` and `extension.ts`.

## Approaches considered

1. **Text tab with a capped Markdown table** (chosen): no new webview, no dependency.
2. **A webview grid**: sortable and wide, but a third webview bundle for a power-user read.
3. **Keep it at the terminal**: the roadmap asks for the panel deliberately.

## Left to the builder

Wording, the exact escaping helpers (reuse `markdown-text.ts`), the history of one last query.

## Review (Antigravity, 2026-12-20) — binding

1. Gateway facts: a 30 s timeout is a `SqlGuardError` (`-32602`, message names the timeout); a SQLite error (syntax, no such table) is a plain error, **not** `-32602`; a standalone `PRAGMA` is refused (only `pragma_*` table-valued functions inside a `SELECT` work); the forbidden-keyword check is a raw regex, so `replace(…)`, `'delete'` or `-- update` anywhere is refused; `vec0` tables always fail; a BLOB arrives as an object.
2. `wrapWithLimit` scans the text once, aware of `'…'`, `"…"`, `` `…` ``, `[…]`, `-- …` and `/* … */`: comment-only or empty → refused; the first word outside comments must be `SELECT` or `WITH` (else refused before any call, naming the rule); a `;` followed by anything but whitespace and comments → refused as a second statement; one trailing `;` removed. Then `SELECT * FROM (\n<sql>\n) LIMIT 501`.
3. Errors: `-32602` shows the Gateway's text (guard refusal or timeout) and, when it says *forbidden keyword*, adds that the check matches the word anywhere, even in a string or comment; any other JSON-RPC error shows its message too (it is SQLite explaining the user's own SQL); both escaped, one line, cut at 300; a non-JSON-RPC error is generic. **Neither the SQL nor any message is ever logged** — the log carries the code only.
4. Every non-null object value renders as `(blob)`.
5. `src/sql/client.ts` exports `runIndexSql(client, sql)` — the one `querySql(` call site; `IndexSqlClientLike` names the member without the call shape. The guard test (paths normalised to repo-relative, `/`) asserts the offenders are exactly `src/sql/client.ts`.
6. Cells: `redactAddresses` first, then one line, cut at 200, Markdown/pipe escaped. Column headers the same. The tab title through `safeTitlePart`; the echoed SQL through `stripLineControls` + `fenceFor`.
7. The tab opens with a note: *This reads the local database directly, so it shows what the typed views leave out (addresses aside, which are replaced): message bodies, people, pinned approval values. The tab is a local document.*
8. Restricted Mode: the SQL is never taken from an editor buffer; the input box is pre-filled with it instead, so the user runs what they confirmed. The `untrustedWorkspaces` description says so.
9. The command's deps carry an editor-source function (`{ languageId, selectionText, text } | undefined`) beside `CommandUi`.
