# Approving from the editor — design

**Date:** 2026-12-22.

**Rests on:**
- Gateway Nimbus#2483, which ships in 12.13.0 (release PR Nimbus#2481).
- `@nimbus-dev/client` nimbus-client#133, which ships in 0.28.0.

**Owner rulings 2026-12-21:**
- An editor answers only its own shares.
- `incident.proposals` gets `store: false`.

## Why

There are two ROADMAP rows; the 12.7.4 consent gap no longer blocks them:

- *Creating a share from the editor.*
- *Incidents record tab: the proposals, without storing them.*

On 12.7.4 a share create waited out a consent nobody could answer. Listing proposals stored them, so the editor never listed them.

Since Nimbus#2483:
- the consent request comes to the connection that asked;
- an editor may answer only its own;
- an editor's `incident.proposals` never writes.

## Goals

1. **Share a Session…** (`nimbus.shareSession`) — sign a session's transcript or recipe, from the palette or a Sessions row. The editor shows the owner's consent as a modal and answers it.
2. The **incident record tab** lists the record's remediation proposals:
   - stored ones;
   - derived but not yet stored ones;
   - and what could not be proposed.

   Remediation itself stays command text to copy.

## Non-goals and anti-goals

**Not here:**
- Running, dry-running or undoing a remediation: `incident.remediate` / `dryRun` / `undo` stay at the terminal.
- Pruning shares and replaying a share stay at the terminal.
- The `peer` sink (forwarding to a federation peer) and the `http` sink stay at the terminal, for this first cut. A file, or kept in Nimbus only, covers the editor's case without reaching outward. Revisit when asked.
- Answering a consent this window did not raise — never, even on a `cli`-kind connection.

**Anti-goals** (a failure even if everything else works):
- answering a request that may not be this window's;
- an approval after the create already gave up;
- a stored proposal written by opening a tab;
- a preview rendered as live Markdown.

## Constraints

- Gateway **≥ 12.13.0** for both features. This is read once per connection with `diagGetVersion` and compared as semver.
- On an older Gateway:
  - **Share a Session…** says *Sharing from the editor needs Nimbus Gateway 12.13.0 or later.* and stops before any call.
  - The record tab shows today's terminal text with no proposals read. On an older Gateway, `incident.proposals` from an editor **stores**.
  - A version string that does not parse counts as older.
- The demo Gateway's `ERR_DEMO_FORBIDDEN` and `-32601` latch the share namespace, as today.
- `ERR_SHARE_FORBIDDEN_CLIENT` is shown as a fixed sentence and logged as its token: *This Gateway does not let the editor create shares.*
- Neither feature reaches a model, so both stay outside the pre-flight gate. For a share, the Gateway's own consent is the preview. The modal shows the exact redacted body the Gateway will sign.
- No `vscode` import outside the adapters. The command flows go over injected deps, in the existing `src/share/` and `src/incidents/` shape.
- `test/unit/egress-choke-point.test.ts`:
  - **It changes deliberately.** `shareCreate`, `share.approvalRespond` and `subscribeShareApprovalRequest` may appear only in `src/share/create-client.ts`, and `incidentProposals` only in `src/incidents/proposals-client.ts`.
  - Each file is imported only by its own command file.
  - `sharePrune`, `shareReplay`, `incident.remediate`, `dryRun` and `undo` stay forbidden everywhere.
  - The proposals client never sends `store` (a test reads its call).

## Share a Session…

**Entry points:**
- The palette, which picks a session from `sessionList`, newest first, pinned first. The labels are the session titles the Sessions view shows.
- A **Sessions** row's context menu. The row's id is resolved against the view's last load, never taken from the payload.

**Steps:**

1. **Kind.** *Transcript* (the conversation, redacted) or *Tool-call recipe* (the tool calls, redacted, which another Nimbus can replay).
2. **Where.**
   - *Save to a file…* opens `showSaveDialog`. It defaults to `<session title>.share.json` in folder 0, or the home directory with no folder, and filters `.json`/`.yaml`. A recipe is written as YAML by the Gateway, so the filter defaults to `.yaml` for a recipe. The path must be absolute; the dialog always gives one.
   - *Keep it in Nimbus only* means a `file` sink with no path. The share is signed and listed in *Show My Shares*, and written nowhere.
3. **Expiry.** *Never*, *1 day*, *7 days*, *30 days*.
4. **Send.**
   - Subscribe first.
   - Then call `shareCreate` with `timeoutMs: 150_000`. That is the 120 s consent window plus room for signing and the write.
   - Under a progress notification, *Waiting for the Gateway's consent request…*, which is not cancellable: the Gateway decides the outcome, and a cancel would leave an unanswered prompt.
   - One create at a time per window. A second invocation while one waits says *A share is already waiting for your approval.*

**The consent modal.** A request is **this create's** only when all of these hold:
- it arrives while this create is in flight;
- `sessionId`, `kind` and `sink` equal what was sent;
- `destination` equals the file path sent, or is `null` for *keep only*. The comparison is case-insensitive on Windows.

Any other request is ignored: it is logged as its kind only, and never answered.

The first match shows a modal:
- **Title:** *Share this transcript of "\<session title\>"?* or *…recipe of…*
- **Detail:**
  - where it goes (the path, or *Kept in Nimbus only*);
  - what was redacted (the categories, or *nothing*);
  - the expiry;
  - the first 1,500 characters of the preview as plain text. The preview is the redacted body; each string leaf is joined one per line, control characters are stripped and addresses replaced, and the text is cut with *…*.

**Buttons:**
- *Share*: `approved: true`.
- *Show full preview*: opens a read-only `Share preview — <title>.md` tab with the preview as fenced JSON, every e-mail-shaped leaf replaced, cut at 200,000 characters. It then asks again with the same modal.
- Cancel or dismiss: `approved: false`.

A second matching request is answered `false` and logged. It should not happen.

**The answer:** `shareApprovalRespond`.
- `{ matched: false }` says *The Gateway no longer has that request; the share was not approved.* That means the window lapsed or the connection changed.
- An error answering says *Nimbus could not send your answer; the Gateway will decline the share when its prompt times out.*

**Outcome:**
- `ok`: *Shared. Content hash `<first 12>`.*, with *Show My Shares*, plus *Reveal in File Explorer* for a file path that exists.
- `rejected`: *Not shared.* This includes a dismissed modal, a lapsed window, or no request ever arriving, after which the Gateway declines at 120 s. A rejection with no request seen in this window adds: *The Gateway's consent request never reached the editor.*
- **Error:**
  - A thrown `-32602` (`ERR_INVALID_PARAMS`) says *The Gateway refused the share's settings.*
  - `ERR_SHARE_FORBIDDEN_CLIENT` gives the sentence above.
  - Any other error says *Sharing failed. The Gateway may already have signed it — check Show My Shares before trying again.*, with a *Show My Shares* button. This is the client's documented caveat.
  - A timeout says the same.
  - No Gateway message is shown or logged.

**Teardown:** the subscription is disposed on settle and on disconnect. A connection replaced mid-create ends the wait with *The Gateway connection changed; the share was not approved from here.*

## Proposals in the record tab

**Where:** `src/incidents/proposals-client.ts` holds the seam, which is `incidentProposals({ id })` with exactly `{ id }`. `render-proposals.ts` holds the section.

**When:** read beside `incidentGet` when the record tab opens, with 30 s allowed, on a ≥ 12.13.0 Gateway only. A failure drops the section to one sentence, *The proposals could not be read.* The token is logged.

**Result checks:** a result with no `derived` is treated as a storing Gateway. That is a version mismatch. The tab says *This Gateway stored the proposals when the editor listed them; update the Nimbus Gateway.* and logs it. This guards the anti-goal if the version check is ever wrong.

**The section, `## Remediation proposals`:**

- **Stored**, newest status first:
  - one line each: kind, target (escaped), confidence (or *unknown*), reversibility (with *reversible if …* when sent);
  - its status, with *expired* as the Gateway reports;
  - expiry;
  - `undoable`;
  - and, for a `prp_` + 16 hex id, `nimbus incident remediate <rec> --pick <prp_id> --dry-run` as a fenced line to copy.
  - The input is fenced JSON with addresses replaced, cut at 2,000 characters.
- **Not stored yet** (`derived`):
  - kind, target, confidence and input as above;
  - *Stored when you run `nimbus incident remediate <rec>` at the terminal.*
  - No reversibility: the Gateway does not send it, which is a Gateway follow-up.
- **Could not be proposed** (`unavailable`): kind and reason escaped, plus `app` when sent.
- **None:** *Nothing to propose for this incident.*
- **Advisory on:** the existing advisory sentence follows.

The existing *To act on it, at the terminal* section stays. Its first sentence changes from *works them out and stores them when you run this* to *stores them and lets you pick one when you run this*.

## What is left to the builder

- Names of the pure helpers.
- The exact log lines (a token or kind, never text).
- Where the version cache lives: beside the other per-connection latches, cleared on connect.

## Testing

**Unit tests:**
- The match rule: every field, Windows case, and a foreign request ignored and never answered.
- One create at a time.
- The modal's text from a preview with addresses and control characters.
- *Show full preview* re-asks.
- Each outcome and error sentence; nothing echoed from the Gateway.
- The subscription disposed on settle and on connection change.
- The version gate, both features.
- The proposals section's three groups, empty, advisory, the `--pick` id allowlist, and the no-`derived` guard.
- The choke-point changes.

**UI suite:**
- The fake Gateway gains `share.create` and `share.approvalRequest` / `share.approvalRespond`, and `incident.proposals`.
- A spec drives *Share a Session…* to the modal and both answers.

**F5 pass, after merge:** against a 12.13.0 Gateway (`nimbus demo`, if its demo data has sessions and an incident).

## Review rulings (Antigravity, 2026-12-22)

These rulings override the sections above wherever they differ.

1. **A second matching request is ignored, never answered.** It may be another connection's. It is logged by kind only.

2. **No late approval.**
   - The create pins its client and keeps a `settled` flag.
   - Before re-asking after *Show full preview*, and immediately before `shareApprovalRespond`, the flow checks that it is not settled and that `deps.client()` is the pinned client. If either check fails, nothing is sent.
   - The one-create lock is held until both the call has settled and the prompt has closed.

3. **`incidentProposals` always sends `{ id, store: false }`, as well as the version gate.**
   - A pre-#2483 Gateway refuses the key with `-32602` before writing anything. A #2483 Gateway writes nothing whatever the connection kind.
   - The choke-point test asserts that the seam's only call sends exactly `{ id, store: false }`.
   - The no-`derived` guard stays.

4. **Version gate.**
   - `x.y.z` must be ≥ 12.13.0. A prerelease such as `12.13.0-dev` counts as older, and so does an unparsable string.
   - The read is cached per client object (a `WeakMap`), so a slow reply cannot fill a newer connection's entry.
   - A failed or timed-out read (3 s) is not cached, and that call is treated as an older Gateway.

5. ***Show full preview* opens the tab, then asks with a non-modal message** (*Share*, *Don't share*), as `src/egress/gate.ts` does, so the tab can be read.
   - Dismissing the message, or leaving it until the create settles, sends no approval. Rule 2 covers the late case.

6. **The session from a Sessions row comes from `sessionPayloadOf(node)`,** as every existing session command reads it. The Sessions view keeps no map, and a session id selects nothing dangerous: the consent modal shows what will be signed.
   - The palette uses `pickSession` (`src/sessions/pick.ts`).
   - An empty list, or a failed list, gets a message and stops.

7. **The 30 s cap on proposals is a client-side race** with the timer cleared, and a late rejection is swallowed.
   - The proposals read runs only after `incidentGet` returned a record.
   - `-32601` latches `incident.proposals` until reconnect.
   - Each group is capped at 50 rows, with *N more* below.

8. **The choke-point lists.**
   - `src/share/create-client.ts` exports wrapper functions, and is the only file naming `shareCreate`, `shareApprovalRespond` and `subscribeShareApprovalRequest`.
   - `src/incidents/proposals-client.ts` is the same for `incidentProposals`.
   - These stay forbidden everywhere: `sharePrune`, `shareReplay`, `sharePubkey`, and their wire names.

9. **`remediationMarkdown(id, advisory, proposalsShown)`.**
   - With `proposalsShown` true (the record tab on ≥ 12.13.0), the `--pick N` paragraph says to pick by the `prp_` id shown above, and drops "works them out".
   - The timeline tab and older Gateways keep today's text.
   - The advisory sentence appears once per tab, from `incidentAdvisory` as today. The proposals result's `advisory` is not shown separately.

10. **Failure handling.**
    - `ERR_DEMO_FORBIDDEN` and `-32601` from `shareCreate` latch the namespace, with the existing sentences.
    - **The save dialog's default name** is the title with `\ / : * ? " < > |` and control characters removed, `..` collapsed, and the result clamped to 60 characters. It falls back to `session` when the title is e-mail-shaped or empty. The suffix is `.share.json`, or `.share.yaml` for a recipe. A non-`file:` URI is refused.
    - A connection replaced during the picks stops at Send with the connection-changed sentence.
    - After `{ matched: false }`, the later `rejected` outcome shows no second message.
    - An `evidence: null` proposal reads *target unknown*.
    - Every Gateway string in the section is escaped with addresses replaced. That covers target, `reversibleIf`, `irreversibleReason` (now shown), the unavailable reason and `app`.

11. **Tests** add every case the review listed:
    - a late approval is never sent (modal open, preview in flight, settle, disconnect);
    - `timeoutMs: 150_000`;
    - `matched: false` and a throwing respond;
    - the second request ignored;
    - the demo and `-32601` latches;
    - the 30 s race and `evidence: null`;
    - prerelease, failed and racing version reads;
    - the save name sanitising.

12. **Flow order.**
    - The version gate, the latch and the lock are checked before the first pick.
    - The progress message moves from *Waiting for the Gateway's consent request…* to *Waiting for your answer…* and then *Signing and saving…*.
    - The result notification is not awaited inside the lock.
    - `ShareCommandDeps` gains injected `saveDialog`, `confirm` (a modal with detail), `fileExists` and `reveal`.

13. **Conventions.**
    - The `@nimbus-dev/client` bump to `^0.28.0` lands in its own PR first.
    - The redaction set is **counted** in the modal (*3 kinds of data redacted*), not listed, as the share tabs do.
    - Stored proposals are listed newest `createdAtMs` first.
    - The command works in Restricted Mode: the dialog's default folder is only a default.
    - The `expiresMs` key is absent for *Never*, and `sink.path` is absent for *Keep only*.
