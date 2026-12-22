# Approving from the Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two features:
- **Share a Session…** — the editor starts a signed share and answers its own consent request.
- The incident record tab lists remediation proposals read with `store: false`.

**Architecture:**
- Pure modules under `src/share/` and `src/incidents/`, over injected deps.
- Each Gateway method lives behind a one-file client seam, which the choke-point test pins.
- A per-client version gate (≥ 12.13.0) fronts both features.
- `extension.ts` wires the commands, and `package.json` declares them.

**Tech Stack:** TypeScript strict, Vitest (`bun run test`), `@nimbus-dev/client` ^0.28.0, ExTester UI suite.

**Spec:** `docs/superpowers/specs/2026-12-22-approving-from-editor-design.md`. Its *Review rulings* section overrides the sections above it.

## Global Constraints

**Gateway version:** ≥ **12.13.0**.
- `x.y.z` only. A prerelease (`12.13.0-dev`) or an unparsable string counts as older.
- The version is read through `diagGetVersion` with a 3 s cap. It is cached per client object in a `WeakMap`, and a failure is not cached.
- Older-Gateway sentence: *Sharing from the editor needs Nimbus Gateway 12.13.0 or later.*

**Which file may name which method:**
- `shareCreate`, `shareApprovalRespond` and `subscribeShareApprovalRequest` are named only in `src/share/create-client.ts`.
- `incidentProposals` is named only in `src/incidents/proposals-client.ts`, and it always sends exactly `{ id, store: false }`.
- `sharePrune`, `shareReplay` and `sharePubkey`, and their wire names, stay forbidden everywhere.

**`shareCreate`:**
- `timeoutMs: 150_000`.
- `expiresMs` is absent for *Never*. *1 day* / *7 days* / *30 days* are `86_400_000` × 1 / 7 / 30.
- `sink` is `{ type: "file", path }` or `{ type: "file" }`. No `peer` or `http` sink.

**Matching a consent request** — all of these must hold:
- it arrives in flight;
- its `sessionId`, `kind` and `sink` are equal to what was sent;
- its `destination` is equal to the sent path (case-insensitive on `win32`), or `null` for *keep only*;
- it is the first match. Later matches are ignored and never answered.

**No late approval.** Answer only if the call has not settled and `deps.client()` is still the pinned client. The check runs again immediately before `shareApprovalRespond`.

**The lock.** One create per window. The lock is held until the call has settled **and** the prompt has closed.

**Modal:**
- Title: *Share this transcript of "\<title\>"?* or *Share this recipe of "\<title\>"?*
- Detail:
  - the destination, or *Kept in Nimbus only*;
  - *N kinds of data redacted*, or *Nothing redacted*. The redaction set is counted, never listed;
  - the expiry;
  - the preview text, cut at 1,500 characters, ending in `…`.
- Buttons: *Share*, *Show full preview*. Cancel means deny.

**After *Show full preview*:**
- A tab, `Share preview — <title>.md`: fenced JSON with e-mail-shaped leaves replaced, cut at 200,000 characters.
- Then a **non-modal** prompt: *Share*, *Don't share*.

**Sentences (exact):**

| Case | Sentence |
| --- | --- |
| Lock held | *A share is already waiting for your approval.* |
| `{ matched: false }` | *The Gateway no longer has that request; the share was not approved.* (no second message after it) |
| Respond throws | *Nimbus could not send your answer; the Gateway will decline the share when its prompt times out.* |
| `ok` | *Shared. Content hash \`\<12\>\`.* with *Show My Shares*, plus *Reveal in File Explorer* when the file exists |
| `rejected` | *Not shared.* |
| `rejected`, no request seen | *Not shared.* plus *The Gateway's consent request never reached the editor.* |
| `-32602` | *The Gateway refused the share's settings.* |
| `ERR_SHARE_FORBIDDEN_CLIENT` | *This Gateway does not let the editor create shares.* |
| Other error or timeout | *Sharing failed. The Gateway may already have signed it — check Show My Shares before trying again.* |
| Connection replaced | *The Gateway connection changed; the share was not approved from here.* |

`ERR_DEMO_FORBIDDEN` and `-32601` latch `SHARE_METHOD`, using the existing `SHARE_DEMO` / `SHARE_UNSUPPORTED`. No Gateway message is ever shown or logged.

**Save-dialog name:**
- Start from the session title.
- Remove `\ / : * ? " < > |` and control characters, and collapse `..`.
- Clamp to 60 characters.
- Use `session` when the result is empty or e-mail-shaped.
- Add `.share.json`, or `.share.yaml` for a recipe.
- Refuse a non-`file:` URI.

**Proposals:**
- Read only after `incidentGet` returned a record, under a 30 s client-side race (the timer cleared, a late rejection swallowed).
- `-32601` latches `incident.proposals`.
- At most 50 rows per group, with *N more* below.
- No `derived` in the result: *This Gateway stored the proposals when the editor listed them; update the Nimbus Gateway.*
- A failed read: *The proposals could not be read.*
- Nothing to list: *Nothing to propose for this incident.*

**Conventions:**
- No `vscode` in logic modules.
- No `any`.
- `exactOptionalPropertyTypes`.
- Log a token or a kind, never text.

## Review Focus

1. The Gateway answers `{ matched: false }` for a request this window did raise, because the connection was replaced between the request and the answer. The user sees one sentence, and `shareCreate`'s later `rejected` adds no second. Test: in Task 4.
2. A session title that is entirely an e-mail address appears in the modal title. It must read *Share this transcript of "a session"?*. Test: in Task 3, `modalTitle`.
3. The preview is a huge JSON with nested arrays of 10,000 strings. Building the 1,500-character detail must not walk past the cut. Test: in Task 3, `previewText` stops early (count the leaves visited, under 2,000).
4. The user saves to a path that differs only in case from what the Gateway echoes back on Windows. It matches on `win32` and does not match on `linux`. Test: in Task 3.
5. The user runs *Show Incident Record* twice quickly on a 12.13.0 Gateway. Both tabs render, and the version gate reads once. Test: in Task 1 (the cache) and Task 2.

---

### Task 0 (separate PR, first): bump `@nimbus-dev/client` to ^0.28.0

**Precondition:** client 0.28.0 is on npm (release PR nimbus-client#134; the owner publishes it).

**Files:** `package.json`, `bun.lock`.

- [ ] Run `bun add @nimbus-dev/client@^0.28.0`, then `bun run typecheck && bun run test && bun run build && bun run check-bundle`.
  - Expected: green, with no source change.
- [ ] Commit `chore(deps): @nimbus-dev/client ^0.28.0` on branch `chore/client-0.28.0`, open a PR, and enable auto-merge.
- [ ] Rebase this branch on it once it has merged.

### Task 1: The Gateway version gate

**Files:**
- Create: `src/gateway-version.ts`
- Test: `test/unit/gateway-version.test.ts`

**Interfaces:**
- Produces:
  - `export const EDITOR_APPROVALS_VERSION = "12.13.0"`
  - `export function versionAtLeast(version: string, floor: string): boolean`
  - `export interface VersionReader { diagGetVersion(): Promise<{ version: string }> }`
  - `export function createVersionGate(opts: { timeoutMs: number; log: Logger }): { atLeast(client: VersionReader, floor: string): Promise<boolean> }`

- [ ] **Step 1: Failing tests.**
  - `versionAtLeast("12.13.0","12.13.0")`, `("12.14.1","12.13.0")` and `("13.0.0","12.13.0")` are true.
  - `("12.12.9","12.13.0")`, `("12.13.0-dev","12.13.0")`, `("v12.13.0","12.13.0")`, `("","12.13.0")` and `("12.13","12.13.0")` are false.
  - `atLeast`:
    - Two calls on one client read once.
    - Two clients read twice.
    - A rejecting read returns false and reads again next time.
    - A read that never settles returns false after `timeoutMs`, using fake timers.
    - A slow read on client A that resolves after client B's read does not change B's answer.
- [ ] **Step 2:** Run `bunx vitest run test/unit/gateway-version.test.ts`. Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement.**
  - Parse with `/^(\d+)\.(\d+)\.(\d+)$/`.
  - Keep a `WeakMap<object, Promise<string>>` that holds only resolved reads: delete the entry on failure or timeout.
  - Clear the timer.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat: a per-connection Gateway version gate`.

### Task 2: Proposals in the record tab

**Files:**
- Create: `src/incidents/proposals-client.ts`, `src/incidents/render-proposals.ts`
- Modify: `src/incidents/remediate.ts` (`remediationMarkdown`), `src/incidents/render-record.ts` (`renderRecord`), `src/incidents/commands.ts` (`showRecord`, deps), `test/unit/egress-choke-point.test.ts` (the proposals describe)
- Test: `test/unit/incidents-render-proposals.test.ts`, plus additions to `incidents-commands.test.ts`, `incidents-remediate.test.ts` and `incidents-render-record.test.ts`

**Interfaces:**
- Consumes: Task 1's `createVersionGate`, `EDITOR_APPROVALS_VERSION`.
- Produces:
  - `proposals-client.ts`:
    - `export interface ProposalsClientLike { incidentProposals(p: { id: string; store: false }): Promise<IncidentProposalsResult> }`
    - `export function readProposals(c: ProposalsClientLike, id: string, timeoutMs: number): Promise<IncidentProposalsResult>`
  - `render-proposals.ts`: `export type ProposalsSection = { kind: "read"; result: IncidentProposalsResult } | { kind: "failed" } | { kind: "stored" }` and `export function renderProposals(recordId: string, s: ProposalsSection, now: number): string`. The `stored` case means the result had no `derived`.
  - `remediationMarkdown(id: string, advisory = false, proposalsShown = false): string`
  - `renderRecord(d, now, advisory = false, proposals?: ProposalsSection): string`. With `proposals` present, its section comes before the terminal section, and `proposalsShown` is set to true.
  - `IncidentCommandDeps` gains `versionGate: { atLeast(c: VersionReader, floor: string): Promise<boolean> }`. `IncidentsClientLike` extends `ProposalsClientLike & VersionReader` (type-only import of the seam).

- [ ] **Step 1: Failing tests.**
  - **`renderProposals` with `{kind:"read"}`:**
    - The headings are `## Remediation proposals`, then `### Stored`, `### Not stored yet` and `### Could not be proposed`.
    - Stored rows are newest `createdAtMs` first.
    - A row with `evidence: null` reads `target unknown`.
    - `prp_0123456789abcdef` gets ``nimbus incident remediate inc_… --pick prp_0123456789abcdef --dry-run`` fenced. The ids `prp_XYZ` and `../x` get no command line.
    - The input is fenced JSON with `a@b.co` replaced, cut at 2,000 characters.
    - `reversibleIf` and `irreversibleReason` are shown escaped, with addresses replaced.
    - A derived row says ``Stored when you run `nimbus incident remediate <rec>` at the terminal.`` (`<rec>` only for a valid record id).
    - 51 stored rows give 50 rows and `1 more`.
    - Empty groups give exactly *Nothing to propose for this incident.*
  - **The other two kinds:** `{kind:"failed"}` and `{kind:"stored"}` give their sentences.
  - **`remediationMarkdown(id, false, true)`** does not contain `works them out` or `replacing N`, and does contain `--pick` with `the proposal's prp_ id shown above`. `remediationMarkdown(id)` is unchanged (a snapshot of today's text).
  - **`showRecord`:**
    - Version 12.13.0 calls `incidentProposals` once, with exactly `{ id, store: false }`, after `incidentGet`.
    - Version 12.12.0 makes no call and gives today's tab.
    - `{record:null}` makes no call.
    - A result without `derived` gives the `stored` sentence.
    - A rejection gives the failed sentence, and the tab still opens.
    - A `-32601` latches `incident.proposals`, and the next open makes no call.
    - A never-settling read opens the tab with the failed sentence after 30 s (fake timers).
  - **Choke-point:**
    - Replace "no file under src/ names the proposals method" with: the needles appear only in `src/incidents/proposals-client.ts`, and every `incidentProposals(` call there passes an object literal with exactly `id` and `store: false` (regex `incidentProposals\(\{ id(: \w+)?, store: false \}\)`).
    - Only `src/incidents/commands.ts` imports that file.
- [ ] **Step 2:** Run `bunx vitest run test/unit/incidents-render-proposals.test.ts test/unit/incidents-commands.test.ts test/unit/incidents-remediate.test.ts test/unit/incidents-render-record.test.ts test/unit/egress-choke-point.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Escape with `proseLine` / `plainLine` / `inlineCode` from `src/markdown-text.ts`, and `redactAddresses` from `src/email-shaped.ts`.
  - The proposal-id test is `/^prp_[0-9a-f]{16}$/`.
  - Do not add the advisory line in the section.
- [ ] **Step 4:** Run the same command, then `bun run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(incidents): the record tab lists remediation proposals, read without storing`.

### Task 3: Share create — the pure parts

**Files:**
- Create: `src/share/create-text.ts`
- Test: `test/unit/share-create-text.test.ts`

**Interfaces:**
- Produces:
  - `export type ShareKindChoice = "transcript" | "recipe"`
  - `export type SentShare = { sessionId: string; kind: ShareKindChoice; path?: string }`
  - `export function isOurRequest(req: ShareApprovalRequest, sent: SentShare, platform: NodeJS.Platform): boolean`. `sink` must be `"file"`. `destination` must equal `path`, compared case-insensitively when `platform === "win32"`, or be `null` when `path` is absent.
  - `export function saveFileName(title: string, kind: ShareKindChoice): string`
  - `export function previewText(preview: unknown, max: number): string`. Walk the string leaves depth-first, one per line, with `stripLineControls` and `redactAddresses`, and stop once `max` is reached, ending with `…`.
  - `export function modalTitle(kind: ShareKindChoice, title: string): string`. An e-mail-shaped or empty title reads `a session`. Otherwise `proseLine(title, 80)`.
  - `export function modalDetail(req: ShareApprovalRequest, expiryLabel: string): string`
  - `export function fullPreviewMarkdown(preview: unknown): string`
  - `export const EXPIRY_CHOICES: readonly { label: string; ms?: number }[]`
  - `export const SHARE_TEXT`: the sentences from Global Constraints, keyed `busy`, `noLongerPending`, `answerFailed`, `rejected`, `neverReached`, `badParams`, `forbidden`, `failed`, `connectionChanged`, `oldGateway`, plus `shared(hash: string): string`.

- [ ] **Step 1: Failing tests.**
  - **`isOurRequest`:**
    - It is true for an exact match.
    - It is false when `sessionId`, `kind` or `sink` (`"http"`) differs.
    - It is false for a `destination` of `/a` against a sent `/b`.
    - It is false for a `null` destination when a path was sent, and true for a `null` destination when none was sent.
    - `C:\X\a.json` against `c:\x\A.JSON` is true on `win32` and false on `linux`.
  - **`saveFileName`:**
    - `saveFileName('a:b/c*?"<>|d', "transcript")` gives `abcd.share.json`.
    - `("..\\..\\x","recipe")` contains no `..` and ends `.share.yaml`.
    - `("me@x.co","transcript")` gives `session.share.json`.
    - A 200-character title gives at most 60 + 11 characters.
  - **`previewText`:**
    - It replaces `a@b.co`.
    - It strips `\u0007`.
    - It cuts at 1,500 characters with `…`.
    - On 10,000 leaves it visits fewer than 2,000 leaves (spy through a getter-counting proxy, or count via an injected visitor).
  - **`modalTitle`:** `("transcript","me@x.co")` gives `Share this transcript of "a session"?`.
  - **`modalDetail`:** `redactionSet ["email","phone","token"]` contains `3 kinds of data redacted` and none of the category names. `[]` gives `Nothing redacted`. `destination: null` gives `Kept in Nimbus only`.
  - **`fullPreviewMarkdown`:** fenced JSON, the address replaced, cut at 200,000 characters.
- [ ] **Step 2:** Run `bunx vitest run test/unit/share-create-text.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. There is no `vscode` import.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5:** Commit `feat(share): the share-create text and the consent match rule`.

### Task 4: Share create — the seam and the flow

**Files:**
- Create: `src/share/create-client.ts`, `src/share/create-commands.ts`
- Modify: `test/unit/egress-choke-point.test.ts` (the share describe)
- Test: `test/unit/share-create-commands.test.ts`

**Interfaces:**
- Consumes: Task 1's version gate; Task 3's exports; `SHARE_METHOD`, `SHARE_DEMO`, `SHARE_UNSUPPORTED`, `classifyShareError` and `shareErrorToken` from `src/share/client.ts`; `pickSession` and `SessionSummary`.
- Produces:
  - `create-client.ts`:
    - `export interface ShareCreateClientLike extends VersionReader { sessionList(): Promise<{ sessions: SessionSummary[] }>; shareCreate(...); shareApprovalRespond(...); subscribeShareApprovalRequest(...) }`, with the client's signatures.
    - Wrappers: `createShare(c, params): Promise<ShareCreateResult>` (always `{ timeoutMs: 150_000 }`), `answerShare(c, requestId, approved)`, `onShareRequest(c, handler)`.
  - `create-commands.ts`:
    - `export interface ShareCreateDeps extends CommandUi`, with these members:
      - `client(): ShareCreateClientLike | undefined`
      - `latch: UnsupportedLatch`
      - `versionGate`
      - `platform: NodeJS.Platform`
      - `defaultFolder(): string | undefined`
      - `saveDialog(opts: { defaultPath: string; yaml: boolean }): Thenable<{ scheme: string; fsPath: string } | undefined>`
      - `confirm(title: string, detail: string, ...buttons: string[]): Thenable<string | undefined>` (modal)
      - `prompt(message: string, ...buttons: string[]): Thenable<string | undefined>` (non-modal)
      - `fileExists(path: string): Promise<boolean>`
      - `reveal(path: string): void`
      - `showShares(): void`
      - `pickSession(sessions: readonly SessionSummary[]): Thenable<SessionSummary | undefined>`
    - `export function createShareCreateCommands(deps: ShareCreateDeps): { shareSession(arg?: unknown): Promise<void> }`. A row arg is read with `sessionPayloadOf`.

**Flow order:**
1. The latch.
2. The lock.
3. The client.
4. The version gate.
5. The session, from the arg or `sessionList` + pick. An empty list says *No sessions to share.* and stops; a failed list stops with *Nimbus could not read the sessions.*
6. The kind pick, *Transcript* / *Tool-call recipe*.
7. Where: *Save to a file…* / *Keep it in Nimbus only*. The save dialog's default is `defaultFolder()` joined with `saveFileName`, or the bare name.
8. The expiry pick.
9. Check `deps.client() === pinned`, else the connection-changed sentence.
10. Subscribe, then `createShare` under `withProgress`.
11. Settle: dispose, show the outcome after the prompt closes, and release the lock in a `finally` once both are done.

The outcome toast is not awaited.

- [ ] **Step 1: Failing tests** (a fake client whose `shareCreate` is deferred, and whose `emit` delivers requests).
  - The happy path:
    - `shareCreate` gets exactly `{ sessionId, kind:"transcript", sink:{type:"file", path:"C:\\out.share.json"} }`, with `{ timeoutMs: 150000 }` and no `expiresMs` key.
    - The matching request opens `confirm`, and *Share* calls `answerShare(true)` once.
    - The outcome toast is `Shared. Content hash \`0123456789ab\`.`.
  - *Keep only* with 7 days sends `{type:"file"}` and `expiresMs: 604800000`.
  - Cancel answers false.
  - *Show full preview* opens the tab, then `prompt`. *Share* there answers true, and dismissing it answers false.
  - A foreign request (another sessionId) and a second matching request are never answered.
  - **No late approval:**
    - `shareCreate` settles while `confirm` is open, then *Share*: there is no answer.
    - `deps.client()` changes while `confirm` is open: there is no answer.
    - Both again while `prompt` is open after the preview.
  - The lock:
    - A second `shareSession` while the first waits says `busy` and makes no calls.
    - It is released after settle + prompt close.
    - It is released after a throw.
  - The answer:
    - `{matched:false}` shows `noLongerPending`, then `rejected` shows nothing more.
    - `answerShare` throwing shows `answerFailed`.
  - `rejected` with no request seen shows the `rejected` and `neverReached` sentences.
  - Errors:
    - `-32602` gives `badParams`.
    - `ERR_SHARE_FORBIDDEN_CLIENT` (in `data.code`) gives `forbidden`.
    - `ERR_DEMO_FORBIDDEN` latches `SHARE_METHOD` with `SHARE_DEMO`, and `-32601` latches with `SHARE_UNSUPPORTED`.
    - Any other error gives `failed`, with *Show My Shares* calling `deps.showShares`.
    - The Gateway's error message text never appears in any message or log line (sentinel string).
  - A 12.12.0 Gateway gives `oldGateway` with no pick shown.
  - A non-`file:` dialog result stops with no call.
  - A connection replaced during the picks gives `connectionChanged` and no `shareCreate`.
  - The subscription is disposed on settle (the fake's handler count returns to 0).
  - *Reveal in File Explorer* is offered only when `fileExists` resolves true.
  - **Choke-point:**
    - Replace "no file under src/ names a share write or the share consent". `Prune`, `Replay` and `Pubkey` are forbidden everywhere.
    - `Create`, `ApprovalRespond` and `ApprovalRequest` (including `subscribeShareApprovalRequest` and the wire names `share.create` / `share.approvalRespond` / `share.approvalRequest`) appear only in `src/share/create-client.ts`.
    - Only `src/share/create-commands.ts` imports `create-client`.
- [ ] **Step 2:** Run `bunx vitest run test/unit/share-create-commands.test.ts test/unit/egress-choke-point.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The settled flag and the pinned client are closure state per run.
  - Answer through one `respondOnce(approved)` that checks `!settled && deps.client() === pinned && !answered`.
- [ ] **Step 4:** Run the same command, then `bun run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(share): Share a Session…, answering only its own consent`.

### Task 5: Wiring, manifest, docs, UI suite

**Files:**
- Modify:
  - `src/extension.ts`: create the version gate per extension, pass it to the incident deps, and build `createShareCreateCommands`. The real `saveDialog`, `confirm`, `prompt`, `reveal` and `fileExists` are adapters here, on `deps.window`, and `revealFileInOS`.
  - `src/vscode-shim.ts`: add `showSaveDialog` to `WindowApi` if absent.
  - `package.json`: command `nimbus.shareSession`, *Share a Session…*, category Nimbus.
    - On the palette, `when` is `nimbus.connected`.
    - On the Sessions row menu, `when` is `view == nimbus.sessionsView && viewItem =~ /^nimbusSession/`, group `2_share@1`.
  - `test/ui/fake-gateway.ts`: `diag.getVersion` → `12.13.0`, `session.list`, `share.create` (emits `share.approvalRequest` to the caller, waits for `share.approvalRespond`, resolves `ok`/`rejected`), and `incident.proposals`, recording params.
  - `CLAUDE.md`: the surface paragraphs for shares and Incidents, the choke-point sentences, and the count of `real-*.ts` files only if one was added.
  - `docs/ROADMAP.md`: drop the rows at lines ~118, 281, 292 and 299, and add *A derived proposal carries no reversibility* under Gateway asks.
  - `docs/architecture.md`: a *Approving from the editor* section with the rulings.
  - Delete this plan and the spec once merged (repo rule), in a follow-up PR.
- Create: `test/ui/specs/share-create.test.ts`.

- [ ] **Step 1: Failing UI spec.**
  - Run *Nimbus: Share a Session…* from the palette, pick the fake's session, *Transcript*, *Keep it in Nimbus only*, *Never*.
  - The modal titled `Share this transcript of` appears. Click *Share*.
  - The notification starts `Shared. Content hash`.
  - The fake recorded `share.approvalRespond` with `approved: true`.
  - A second run, with *Cancel* clicked, gives `Not shared.`.
- [ ] **Step 2:** Wire everything above. Then run `bun run test && bun run typecheck && bun run lint && bun run build && bun run check-bundle && bun run check-vsix-contents && bun run check-settings-docs`. Expected: all green.
- [ ] **Step 3:** Run `bun run test:ui`. Expected: the new spec passes, and the existing specs are unchanged.
- [ ] **Step 4:** Commit `feat: wire Share a Session… and record-tab proposals; docs and UI spec`.

---

## Amendments from the plan review (Antigravity, 2026-12-22)

These amendments override the tasks above wherever they differ. Each one is part of the task named.

**A1 (Task 4): progress messages.**
- `ShareCreateDeps` adds `progress<T>(title: string, body: (report: (message: string) => void) => Promise<T>): Promise<T>`. It is wired like the secret scan's progress in `extension.ts`, and the flow uses it instead of `withProgress`.
- Messages in order:
  1. *Waiting for the Gateway's consent request…* as the title;
  2. *Waiting for your answer…* when the match arrives;
  3. *Signing and saving…* after *Share*.
- A test asserts the reported sequence.

**A2 (Task 2): the proposals seam stays in one file.**
- `src/incidents/client.ts` does not import the seam.
- `IncidentCommandDeps.client()` returns `(IncidentsClientLike & ProposalsClientLike & VersionReader) | undefined`. `proposals-client.ts` is still imported only by `commands.ts`.
- `proposals-client.ts` exports `PROPOSALS_METHOD`, which `commands.ts` uses for the latch key; the wire name appears only in the seam.
- The choke-point call regex is anchored at `\.incidentProposals\(` and requires the literal `{ id, store: false }` or `{ id: <ident>, store: false }`. The interface declaration is not a call.

**A3 (Task 3): plain text in dialogs.**
- `modalTitle` and `modalDetail` use `plainLine`, not `proseLine`. Dialogs are plain text.

**A4 (Task 4): no re-ask after a late preview.**
- After `deps.open(preview)` resolves, the same check (`!settled && deps.client() === pinned`) runs before `prompt` opens. If it fails, the prompt is not shown and nothing is answered.
- Tests:
  - settle, and separately a client change, while `open` is pending: no `prompt` and no answer;
  - *Don't share* answers false.

**A5 (Task 4): a rejection after the connection was replaced.**
- If `createShare` rejects with `deps.client() !== pinned`, the flow shows `connectionChanged`, sets no latch and shows no `failed`.
- Test included.

**A6 (Task 4): how the forbidden-client refusal is detected.**
- `forbidden` is detected through `shareErrorToken(e) === "ERR_SHARE_FORBIDDEN_CLIENT"` or a message starting `ERR_SHARE_FORBIDDEN_CLIENT`. The Gateway sends `-32000` with that message prefix.
- Tests cover both shapes.

**A7 (Task 4/5): the save dialog's default location.**
- `defaultFolder()` returns folder 0's path, or `os.homedir()`. It is never undefined.
- The default path is `join(folder, saveFileName(...))`.
- `WindowApi.showSaveDialog` takes a structural options type: `{ defaultUri?: unknown; filters?: Record<string, string[]> }`.

**A8 (Task 4): more tests.**
- A row arg read through `sessionPayloadOf`, which skips the pick.
- An empty `sessionList` gives *No sessions to share.*
- A rejecting `sessionList` gives *Nimbus could not read the sessions.*

**A9 (Task 2): more tests and rules.**
- The `unavailable` group:
  - the reason and `app` escaped, with addresses replaced;
  - capped at 50 rows, with *N more*.
- `renderRecord(d, now, true, {kind:"read", result:{...advisory:true}})` contains the advisory sentence exactly once.
- A rejection after the 30 s timeout raises no unhandled rejection: assert with a `process.on("unhandledRejection")` spy.
- Once `incident.proposals` is latched, `proposals` is `undefined` and the tab is today's.
- With an invalid record id, no command lines are shown, and derived rows read *Stored when you run nimbus incident remediate at the terminal.*

**A10 (Task 3): the preview tab's title.**
- Add `previewTitle(title: string): string`, which gives `Share preview — <safe>.md`.
- `<safe>` comes from the existing `safeTitlePart` in `src/share/render.ts`, exported if it is not already. An e-mail-shaped or empty title gives `Share preview.md`.
- Tests included.

**A11 (Task 5): the fake Gateway.**
- `diag.getVersion` returns `{ version: "12.13.0", commit: null, buildId: null, uptimeMs: 1 }`.
- The `share.approvalRequest` it emits carries `destination` (`null` for keep-only) and `sink: "file"`.
- A pending `share.create` has a 130 s watchdog that resolves `rejected`, and it is cleared in `stop()` / `reset()` like `pendingRuns`.

**A12 (Task 3): preview text without `stripLineControls`.**
- `previewText` redacts each leaf with `redactAddresses` **before** clamping.
- Lines are split with `splitStrippedLines`, and the result is cut with `clampText(…, max)` ending in `…`. It does not use `stripLineControls`, which appends `(cut)`.

**A13 (Task 1): late settles in the version gate.**
- A timed-out read gets a no-op `.catch`.
- A failure deletes the entry only if `cache.get(client)` is still that attempt's promise.
- Tests included.

**A14 (Task 4): when the lock is taken.**
- The lock is taken right after the latch check (step 2), and one outer `try/finally` releases it.
- The flow releases it on any cancel before Send, and holds it to the end after Send.
- A test covers cancelling at the kind pick, then running again.

**A15 (Task 5): the ROADMAP coverage row.**
- ROADMAP line ~118, the *Incident records and timelines* coverage row, is **updated**: it drops the Gateway-ask parenthetical and says the proposals are listed without storing.
- Lines ~281, 292 and 299 are removed.
