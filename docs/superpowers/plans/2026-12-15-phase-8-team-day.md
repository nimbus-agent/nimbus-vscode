# Phase 8 — Your team and your day: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Three gated briefs about you and your services — *My standup*, *My contribution record* (never about anyone else), *How are our services doing?* — plus the Phase 7 `me_person_id` correction (PR 1); then the morning briefing, a tour of the index and the people card as ungated read-only tabs (PR 2) — all on `@nimbus-dev/client` 0.26.0, writing nothing on the Gateway and running nothing at a terminal.

**Architecture:** PR 1 adds two `BriefContext` members and three catalog rows, a lazy `gateTeamDayBriefs` seam in `gated-client.ts` (the `gateOncallBrief` shape, wire objects built from named fields only), pure window and scope picks, three renderers that return `{ markdown, redacted }` after `withoutFlagAdvice`, and one command module over injected deps. PR 2 adds pure `src/briefing/`, `src/tour/` and `src/people/` (client seams, renderers, picks, a person cache and a known-people registry, commands over injected deps), the reviewer rows' id and context value with a host-held row map in *Your branch*, and registry hooks in *Who owns this?* and the PR 1 briefs. No new `vscode`-importing file.

**Tech Stack:** TypeScript strict, `@nimbus-dev/client` ^0.26.0 (and its re-exported `@nimbus-dev/sdk` brief types), Vitest (vscode aliased to `test/unit/vscode-stub.ts`), Biome, esbuild.

**Spec:** `docs/superpowers/specs/2026-12-15-phase-8-team-day-design.md` (binding; read it beside this plan — where a step says *the spec's sentence*, the exact copy is there).

## Global Constraints

- Branching: PR 1 is `feat/phase-8-team-day` (holds the spec and this plan). PR 2 is `feat/phase-8-people`, branched from PR 1's tip; once PR 1 merges, `git rebase --onto origin/main <PR 1 tip>`. PR titles: `feat(briefs): your standup, your contribution record, and how your services are doing` and `feat(people): the morning briefing, a tour of the index, and the people card`.
- TypeScript strict, no `any`, no non-null assertions, `exactOptionalPropertyTypes` (an absent optional is a missing key, never `undefined`), `noUncheckedIndexedAccess`. Only `bun run typecheck` reports the last two. Files are UTF-8 with LF.
- Only `src/extension.ts` and the eleven existing `real-*.ts` adapters import `vscode`; this plan adds none. No new setting, view, bundle or `.vsix` change.
- Only `src/egress/gated-client.ts` contains `.agentsStandup(`, `.agentsNegotiate(`, `.agentsExcellence(` (comments included); `extension.ts` names none of the three members. **No file under `src/` that contains `agentsNegotiate` contains `personId`** — so `gated-client.ts` says *a person* in comments, and no other file names the camel-case method (log lines and latch keys use `agents.negotiate`). `briefingRunNow` and `briefing.runNow` appear nowhere in `src/`. No file under `src/briefing/`, `src/tour/`, `src/people/` imports `egress/gated-client`, contains `.agentInvoke(`/`.askStream(`/`.workflowRunStream(`, matches `/\.agents[A-Z]/`, or contains `createTerminal`/`sendText`.
- Sonar: no nested ternaries, including inside template literals (S3358) — build the part in a variable or a small function; no nested template literals; every `.sort()` takes a comparator (`codeUnitCompare` from `src/services/repo-urn.ts` for strings); a label map keyed by a Gateway string is a `Map` or read through `Object.hasOwn`; no un-awaited promise inside `try`.
- Error handling: only the RPC (or gated call) sits inside the `try`; render and `open` run after it, so a render or open failure is logged and shown as *… arrived but could not be shown: <msg>* and never offers *Retry*.
- Rendering (spec *Shared rendering rules*): tab prose `proseLine(s, 200)` for a title or name, `proseLine(s, 500)` otherwise; ids, services, teams, logins, flag keys `inlineCode(oneLine(s))`; a blank id (`s.trim() === ""`) is treated as absent, never rendered as an empty code span; Quick Pick label/description/detail/separator `noCodicons(plainLine(s, 80))`; tree rows `plainLine(s, 80)`; every Gateway string in a notification `plainLine(s, NOTIFY_MAX)` with `NOTIFY_MAX = 80`; links only via `mdLink(text, url, safeExternalUrl)`; tab titles carry Gateway text only through `safeTitlePart`; multi-line third-party blocks through `stripLineControls(text, 64_000)` in a `fenceFor` fence computed on its output; past times `formatTabTime` in a tab and `formatRelativeTime` in a row or pick, future `formatWallTime`, null → `unknown`.
- No e-mail address in names or owners: `isEmailShaped` (Task 4) applies to owner strings and every person name rendered or registered; an e-mail-shaped name becomes the surface's no-name text (*you*, *a reviewer*, *an owner*, *A person with no name recorded*). `PersonView.canonicalEmail` and `metadata` are never read. Free Gateway text is not screened and can contain an address: gap notes, lane reasons, evidence titles, catalog errors and the briefing body.
- Logging: method names, statuses, counts and error codes only; the two exceptions are a mapped error's Gateway message and a redacted flag-advice gap, both at `info`. Nothing is written to `workspaceState`, `globalState` or a file.
- RPC errors: codes via `jsonRpcErrorCode`; tokens via `rpcErrorToken`, matched **before** the code; `-32601` latches in the shared `UnsupportedLatch` (cleared on reconnect by `dropServiceCaches`); a `-32000` is never latched; a latched method is said before any pick, gate or call.
- The Gateway client for a connection is the existing `nimbus()` accessor behind `connection.current().kind === "connected"`; seams resolve it lazily per call, never capture one. The `CommandUi` object at `extension.ts:2490` (whose `info`/`warn`/`error` return the clicked button) is reused by every new command module.
- Disconnected message everywhere: `"Nimbus: not connected to the Gateway."`.
- Values the spec pins: `TEAM_DAY_TIMEOUT_MS = 120_000`; standup windows `{}` / `259_200_000` / `604_800_000`; negotiate windows `{}` / `15_552_000_000` / `31_536_000_000`; excellence `windowDays` none / `7` / `90`; at most 50 teams, 1–256 chars; `briefingList({ limit: 30 })`; `tourPlan({})`; person cache 10 min positive and negative, 200 entries LRU; registry 50 entries; `isSendablePersonId` 1–256 chars.
- Commands (category `Nimbus`, all palette-visible, no `commandPalette` `when`, no `*Focus` anywhere): PR 1 `nimbus.brief.standup` "My standup", `nimbus.brief.negotiate` "My contribution record", `nimbus.brief.excellence` "How are our services doing?"; PR 2 `nimbus.showBriefing` "Show Morning Briefing", `nimbus.showEarlierBriefings` "Show Earlier Briefings…", `nimbus.showTour` "Show a Tour…", `nimbus.showPerson` "Show Person".
- Gate: the three briefs use the existing `"brief"` kind; no new `EgressKind`. Everything in PR 2 is ungated.
- Per task: `bun run typecheck && bun run lint && bun run test` (never plain `bun test`; one file via `npx vitest run <file>`). Each PR's last task runs `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents`.
- Commits end with a blank line and exactly:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01JmSjrGz7bPEqMt7cKiXcCc`

## Review Focus

1. A *Your branch* reviewer row clicked after a reconnect (before the view reloads) must not send the previous Gateway's person id to the new one: it falls back to the pick. → Task 20 test.
2. Escape at any step of a two-step flow — the standup or contribution window, either excellence step — must send nothing and open no preview. → Task 9 test.
3. A service listed both in the repository and in the whole catalog appears once in the excellence scope pick, under the repository separator. → Task 7 test.
4. A tour command for a Windows path with spaces is shown, both as the Gateway emits it (`nimbus why "C:\\Users\\Dana Ruiz\\a.ts" --line 3`, backslashes doubled) and single (`nimbus why "C:\Users\Dana Ruiz\a.ts" --line 3`), while one holding `$env:`, a PowerShell backtick, `%`, `!`, `\"`, or a backslash outside a quoted argument (`nimbus why /tmp/a\b.ts`) is not. → Task 15 test.
5. A brief that arrives but whose tab cannot open (`open` rejects) shows the *arrived but could not be shown* error once, with no *Retry* and no second gated call. → Task 9 test.

---

## PR 1 — `feat(briefs): your standup, your contribution record, and how your services are doing`

### Task 1: The Phase 7 correction — `me_person_id`

**Files:**
- Modify: `src/briefs/oncall-command.ts:43` (`IDENTITY_UNRESOLVED`), `src/briefs/oncall-input.ts:28` (`ME_DETAIL`)
- Test: `test/unit/briefs-oncall-command.test.ts:347-362`, `test/unit/briefs-oncall-input.test.ts`

**Interfaces:**
- Produces: `IDENTITY_UNRESOLVED` reads `'Nimbus could not tell which indexed person you are, so it cannot find the incidents assigned to you. Set me_person_id under [user] in nimbus.toml ("nimbus people list" shows yours), or choose an incident or a service.'`; `ME_DETAIL` reads `"The Gateway works out who you are: me_person_id under [user] in nimbus.toml, else git config user.email on its machine."` (the OS-user-name clause dropped).

- [ ] **Step 1: Write the failing tests.** The identity-unresolved test (retitled: it no longer says *naming mePersonId*; it names `me_person_id`) asserts the warning contains `me_person_id` and does **not** contain `mePersonId`; a new `oncall-input` test asserts the `me` item's detail contains `me_person_id`, not `mePersonId`, and not `OS user name`.
- [ ] **Step 2: Run** `npx vitest run test/unit/briefs-oncall-command.test.ts test/unit/briefs-oncall-input.test.ts` → FAIL.
- [ ] **Step 3: Implement** the two strings.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `fix(briefs): the on-call identity hint names me_person_id, and no OS user name`.

### Task 2: Two brief contexts and three catalog rows

**Files:**
- Modify: `src/briefs/catalog.ts` (`BriefId` + `"standup" | "negotiate" | "excellence"`; `BriefContext` + `"self"` and `"serviceScope"`, each with a doc comment from the spec; the three `gatedBrief` rows appended after `oncall`), `src/context/offers.ts` (`case "self": case "serviceScope": return undefined;` with the spec's reason as a comment), `package.json` (the three command entries only, titles as in *Global Constraints*)
- Test: `test/unit/briefs-catalog.test.ts` (id list gains the three), `test/unit/context-offers.test.ts` (the two catalog filters exclude `"self"` and `"serviceScope"` too), `test/unit/context-protocol.test.ts`, `test/unit/manifest-briefs.test.ts`, `test/unit/agents.test.ts` (unchanged: its built-in group test derives its expectation from `BRIEF_CATALOG`, so it covers the three rows without failing first)

**Interfaces:**
- Produces: `briefSpec("standup")` → `{ label: "My standup", iconId: "calendar", context: "self" }`; `briefSpec("negotiate")` → `{ label: "My contribution record", iconId: "graph", context: "self" }`; `briefSpec("excellence")` → `{ label: "How are our services doing?", iconId: "pulse", context: "serviceScope" }`; each `command: nimbus.brief.<id>`, `gated: true`.

- [ ] **Step 1: Write the failing tests.** The three rows with those contexts; `needsEditor` false for each; `offersFor` returns no offer with `briefId` in the three across a snapshot with a path and line, one with a selection, one with a branch, and an empty one; `validateInbound({ type: "run", command: "nimbus.brief.excellence", args: [{ service: "pay" }] })` is rejected (not in the `{ service }` set), and the same for `nimbus.brief.negotiate` with `[{ personId: "x" }]`; manifest: the three are contributed, palette-visible, not in `editor/context`, not palette-gated on `editorIsOpen`.
- [ ] **Step 2: Run** the five files → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): "self" and "serviceScope" contexts, and the three team-day briefs in the catalog`.

### Task 3: The `gateTeamDayBriefs` seam and the choke-point assertions

**Files:**
- Modify: `src/egress/gated-client.ts` (a section after the on-call seam), `test/unit/egress-choke-point.test.ts`
- Test: `test/unit/egress-gated-client.test.ts`

**Interfaces:**
- Consumes: `GatedBrief<P, B>`, `ProgressRunner`, `EgressCancelled`, `GatewayNotConnected` (same file); `EgressGate` (imported from `./gate.js`); `StandupParams`, `ExcellenceParams`, `StandupBrief`, `NegotiateBrief`, `ExcellenceBrief` from `@nimbus-dev/client`.
- Produces:
  - `TEAM_DAY_TIMEOUT_MS = 120_000`
  - `type NegotiateSelfParams = { readonly sinceMs?: number }`
  - `interface RawTeamDayClient` — the three methods exactly as the spec's *The gate* block.
  - `interface GatedTeamDayBriefs { standup: GatedBrief<StandupParams, StandupBrief>; negotiate: GatedBrief<NegotiateSelfParams, NegotiateBrief>; excellence: GatedBrief<ExcellenceParams, ExcellenceBrief> }`
  - `gateTeamDayBriefs(getClient: () => RawTeamDayClient | undefined, gate: EgressGate, withProgress?: ProgressRunner): GatedTeamDayBriefs` — each member builds its wire object from named fields only — `...p` is forbidden; an optional key is added by a conditional literal of that one named field, `...(p.team === undefined ? {} : { team: p.team })` (the only way to build an optional-key object under `exactOptionalPropertyTypes` without mutation), never a nested ternary — `gate.check("brief", JSON.stringify(wire, null, 2), meta)`, `cancel` → `EgressCancelled`, then `getClient()`, none → `GatewayNotConnected`, then `withProgress(title, () => client.agentsX(wire, { timeoutMs: TEAM_DAY_TIMEOUT_MS }))`.

- [ ] **Step 1: Write the failing tests.**
  - For each member: the preview prompt equals `JSON.stringify(wire, null, 2)` and the client receives that exact wire object and `{ timeoutMs: 120000 }`; `getClient` is called only after `check` resolves (a fake returning client A before and B after sees B called); `undefined` after *Send* → `GatewayNotConnected`; `cancel` → `EgressCancelled` with no client call.
  - Negotiate: a forged `{ sinceMs: 1, personId: "x" } as NegotiateSelfParams` reaches the client as exactly `{ sinceMs: 1 }` and the preview has no `personId`; `{}` reaches it as `{}`.
  - Standup: `{ sinceMs: 259_200_000, extra: 1 }` (forged) reaches it as `{ sinceMs: 259_200_000 }`. Excellence: `{ team: "@payments", windowDays: 7 }` as is; `{ service: "pay" }` as is; an extra key dropped.
  - Choke point: `".agentsStandup("`, `".agentsNegotiate("`, `".agentsExcellence("` join `GATED_BRIEF_CALLS`; a new `describe("the contribution record is about you only")` — no file under `src/` containing `agentsNegotiate` contains `personId`, message `"owner ruling 2026-12-15: agents.negotiate is for you only; never send a person"`, plus a "the scan sees gated-client.ts" companion. Show it fails on a planted `personId` comment in `gated-client.ts`, then remove it.
- [ ] **Step 2: Run** `npx vitest run test/unit/egress-gated-client.test.ts test/unit/egress-choke-point.test.ts` → FAIL.
- [ ] **Step 3: Implement**, as `gateOncallBrief` does.
- [ ] **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(egress): gate the standup, contribution-record and service-health briefs, never with a person`.

### Task 4: The window picks, their meta, and the e-mail test

**Files:**
- Create: `src/email-shaped.ts`, `src/briefs/self-window.ts`
- Modify: `src/briefs/oncall-input.ts` (import `SELF_LOOKUP_OMISSION` instead of its own `ME_OMISSION`)
- Test: `test/unit/email-shaped.test.ts`, `test/unit/briefs-self-window.test.ts`

**Interfaces:**
- Produces:
  - `isEmailShaped(s: string): boolean` — contains a match of `/[^\s@]+@[^\s@]+\.[^\s@]+/` (unanchored).
  - `nameOr(name: string | null, fallback: string): string` (in `email-shaped.ts`) — `fallback` when `name` is null, blank, or e-mail-shaped; else `name`.
  - `SELF_LOOKUP_OMISSION = "The Gateway looks up who you are itself; it may run git config user.email on its own machine to do so."`
  - `type WindowItem = QuickPickItemLike & { params: { sinceMs?: number }; window: string }`
  - `standupWindowItems(): readonly WindowItem[]` — `Last 24 hours` (description `the Gateway's default`, `{}`, window `last 24 hours`), `Last 3 days` (`covers a weekend`, `{ sinceMs: 259_200_000 }`, `last 3 days`), `Last 7 days` (`{ sinceMs: 604_800_000 }`, `last 7 days`).
  - `negotiateWindowItems(): readonly WindowItem[]` — `Last 90 days` (`the Gateway's default`, `{}`, `last 90 days`), `Last 6 months` (`{ sinceMs: 15_552_000_000 }`, window `last 6 months`), `Last 12 months` (`{ sinceMs: 31_536_000_000 }`, window `last 12 months`).
  - `standupMeta(w: WindowItem): EgressMeta` — `action: "My standup (agents.standup)"`, `files: []`, `inputs: ["window: <w.window>"]`, `omissions: [SELF_LOOKUP_OMISSION]`.
  - `negotiateMeta(w: WindowItem): EgressMeta` — `action: "My contribution record (agents.negotiate)"`, `inputs: ["window: <w.window>", "about: you"]`, same omission.

- [ ] **Step 1: Write the failing tests.** `isEmailShaped`: true for `alice@acme.com`, ` alice@acme.com `, `Alice <alice@acme.com>`; false for `@payments`, `group:default/payments`, `a@b` (no dot), `""`. `nameOr`: null, `"  "`, `"x@y.io"` → fallback; `"Dana"` → `"Dana"`. Each window item's params as exact objects; each item's `window` (`last 6 months` and `last 12 months` included); each meta's inputs (`negotiateMeta` of *Last 6 months* → `["window: last 6 months", "about: you"]`); the omission on both; `oncallMeta({ kind: "me" }).omissions` still equal `[SELF_LOOKUP_OMISSION]`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): the standup and contribution-record windows, and one e-mail-shaped test`.

### Task 5: Flag advice, and the standup tab

**Files:**
- Modify: `src/briefs/render.ts` (`withoutFlagAdvice`, `RenderedBrief`, `FLAG_NOTE`)
- Create: `src/briefs/render-standup.ts`, `src/briefs/render-self.ts` (the *Who* section shared with Task 6)
- Test: `test/unit/briefs-render.test.ts`, `test/unit/briefs-render-standup.test.ts`

**Interfaces:**
- Consumes: Task 4 `nameOr`; `proseLine`, `inlineCode`, `oneLine`, `mdLink` (`src/markdown-text.ts`); `formatTabTime`; `gapsFooter`; `GapNote`.
- Produces:
  - `FLAG_NOTE = "The Gateway left a note that refers to a terminal option; it is in the Nimbus log."`
  - `type RenderedBrief = { markdown: string; redacted: string[] }`
  - `withoutFlagAdvice(gaps: readonly GapNote[]): { gaps: GapNote[]; redacted: string[] }` — a gap whose `detail` or `remediation` contains `--person`, `--service` or `--team` becomes `{ category: g.category, detail: FLAG_NOTE }` — the first such gap only; later matching gaps are dropped from `gaps`, so `FLAG_NOTE` appears at most once — and every matching gap's original `oneLine(detail)` (plus ` (<oneLine(remediation)>)` when present) is pushed to `redacted`, in order.
  - `whoLines(name: string | null, source: string, opts: { personRowExists?: boolean }): string[]` (`render-self.ts`) — *About: <proseLine(name, 200)>* or *About: you* via `nameOr`, then the source sentence by a `Map`: `override`, `git`, `os` (the spec's three sentences, *My standup* item 2), else *Identified by: <inline source>.*; `personRowExists === false` adds the spec's *No person record…* sentence.
  - `renderStandup(b: StandupBrief, now: number, safeUrl: (u: string) => string | undefined): RenderedBrief`.

- [ ] **Step 1: Write the failing tests.**
  - Flag advice: a gap naming `--person` in `detail`, one naming `--team` in `remediation`, one naming `--service` → one `FLAG_NOTE` gap in place of the first, the other two dropped (`FLAG_NOTE` once in the output), all three originals in `redacted` in order; a two-line `remediation` reaches `redacted` as one line; a gap naming `nimbus people list` kept unchanged.
  - Standup: header *Since <formatTabTime(now, query.sinceMs)>, up to <formatTabTime(now, query.nowMs)>.* with `query.sinceMs` an absolute instant (a fixture at `now − 86_400_000` renders a time one day back, never *1970*); each `identity.source` sentence and `"weird"` → ``Identified by: `weird`.``; `displayName` `"dana@acme.com"` → *About: you* and the address nowhere in the output; `personRowExists: false` sentence.
  - Sections in order *Pull requests in progress*, *Merged*, *Reviews*, *Tickets opened*, *Incidents*, *Messages*; a row `<time> · <inline service> · <title>`, title linked only when `safeUrl` accepts, `last_touch` adds *(when the index last touched it)*; per section: 2 listed of count 5 → *Showing 2 of 5.*; count 0 → *None in this window.*; count 3, none listed → *3 in the window, none listed.*; messages add *across N threads*.
  - Notes only when non-zero: `approximateCount`, `nonGithubMergedPrs`, `truncatedCount` (the spec's three sentences); all zero → none.
  - Gaps go through `withoutFlagAdvice` then `gapsFooter`; a `--person` gap → `FLAG_NOTE` in the markdown and its text in `redacted`.
  - The identity's `personId` never appears in the output.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): render your standup, identity first, a quiet week told from an unknown one`.

### Task 6: The contribution-record tab

**Files:**
- Create: `src/briefs/render-negotiate.ts`
- Test: `test/unit/briefs-render-negotiate.test.ts`

**Interfaces:**
- Consumes: Task 5 `whoLines`, `withoutFlagAdvice`, `RenderedBrief`; `gapsFooter`, `mdLink`, `proseLine`, `inlineCode`, `formatTabTime`.
- Produces: `OTHER_SUBJECT = "Nimbus returned a contribution record about someone other than you. The editor shows only your own; nothing of it was opened."`; `UNRESOLVED_SELF` (the spec's sentence, *My contribution record* item 2, verbatim); `renderNegotiate(b: NegotiateBrief, now: number, safeUrl: (u: string) => string | undefined): RenderedBrief | undefined` — `undefined` only for `subject.isOther: true`; when `subject.personId === null` the *Who* section is `UNRESOLVED_SELF` in place of `whoLines`, and gaps with `category === "missing_user_identity"` are removed **before** `withoutFlagAdvice`, each pushed to `redacted` in `withoutFlagAdvice`'s format (`oneLine(detail)` plus ` (<oneLine(remediation)>)` when present).

- [ ] **Step 1: Write the failing tests.**
  - `isOther: true` → `undefined` (whatever else the fixture holds).
  - Header *Your contribution record, the last 90 days.* from `query.sinceMs: 7_776_000_000` (a duration; 180 days → *the last 180 days*); the always-present evidence sentence; `unavailableEvidence` → *Not in the index at all: a, b.*, empty → no line.
  - `subject.personId: null` (source `"unresolved"`) → `UNRESOLVED_SELF` (contains `git config user.email`, `GitHub login`, and that `me_person_id` is not read), no `About:` and no `Identified by:` line, no lane heading, and a `missing_user_identity` gap absent from the markdown and present in `redacted` as `<detail> (<remediation>)`; with `personId` set, such a gap is kept.
  - Each lane `null` → *Could not be measured — the data gaps below say why.*; a lane with zeros renders its zeros.
  - Authored: `mergedCoverage { covered: 3, total: 5 }` → *(merge state known for 3 of 5)*, `{ 5, 5 }` → no coverage text; `stats` → *+A −D across F files — a diffstat, not the diff*, with `statsCoverage` partial → its coverage text, complete → none; `stats: null` → *size unknown*.
  - Each other lane's wording with distinct numbers: reviewed (*approved*, *changes requested*, *other or unknown*); tickets (*opened*, *closed by a pull request you authored*); incidents (*resolved*, *assigned*, the `unattributable` and `errorIssuesAssigned` sentences); decisions (*authored*, the `unattributable` sentence); writing (*docs*, *notes*, *messages*).
  - `agentActions`: `{ 0, 0 }` → nothing; `{ 2, 0 }` → *2 excluded as made by an agent*; `{ 0, 1 }` → *1 more may be*; `{ 2, 1 }` → both, `; `-joined.
  - Ownership: directories `/home/x/repo`, `\\\\srv\\share`, `C:\\repo` each → *(a repository root)* and no path in the output; `src/pay` in inline code; `truncated` → *(the first 50)*; `lastPassAt: null` → *The ownership pass has never run.*, an instant → *as of the ownership pass <formatTabTime(now, lastPassAt)>*; `unmappedIdentitiesInIndex` never rendered.
  - Evidence: refs as bullets, linked only when safe; `total` 7 with 5 refs → *and 2 more*.
  - Sources: the `personalDocsConfigured: false` sentence with `personalDocsConfigKey` in inline code; recognised in inline code; unrecognised → *Configured but matched nothing: …*.
  - A blank `subject.displayName` (`" "`) reads *About: you*; so does `"dana@acme.com"`, and the address appears nowhere in the output.
  - A `--person` gap → `FLAG_NOTE` in the markdown, its text in `redacted`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): render your contribution record — a lane that failed is never a zero`.

### Task 7: The excellence scope and window picks

**Files:**
- Create: `src/briefs/excellence-input.ts`
- Test: `test/unit/briefs-excellence-input.test.ts`

**Interfaces:**
- Consumes: `parseServiceArg` (`src/context/protocol.ts`); Task 4 `isEmailShaped`; `noCodicons`, `plainLine`, `oneLine`; `codeUnitCompare`.
- Produces:
  - `type ExcellenceScope = { kind: "all" } | { kind: "service"; service: string } | { kind: "team"; team: string }`
  - `type ScopeList = { ok: true; repo: readonly ServiceView[]; all: readonly ServiceView[] } | { ok: false; reason: string }`
  - `TEAM_LIMIT = 50`; `ALL_SERVICES_LABEL = "$(list-flat) All declared services"`
  - `excellenceScopeItems(list: ScopeList): ReadonlyArray<QuickPickItemLike & { scope?: ExcellenceScope }>` — only separators have no `scope`; the spec's order: *All declared services* (`scope: { kind: "all" }`); separator *Declared services in this repository*, then *Other declared services* (declared only, `parseServiceArg` accepts, each id once — the repository's first); separator *Teams, from the service catalog's owners* with teams (an owner `value` that is one line, 1–256 chars, equal to its trim, not e-mail-shaped; description *owns N services*; most services first, then `codeUnitCompare`; at most 50). `ok: false` → separator *Services could not be listed — <reason>* then only *All declared services*. A separator whose group is empty is omitted (no repository services → no *Declared services in this repository*; likewise the other two). Separators use `kind: -1`; every label, description and separator through `noCodicons(plainLine(…, 80))` (except the fixed `$(list-flat)` icon).
  - `type WindowChoice = QuickPickItemLike & { windowDays?: number; window: string }`; `excellenceWindowItems(): readonly WindowChoice[]` — `Last 30 days` (`the Gateway's default`, no `windowDays`, window `30 days`), `Last 7 days` (`7`, `7 days`), `Last 90 days` (`90`, `90 days`).
  - `excellenceParams(scope: ExcellenceScope, w: WindowChoice): ExcellenceParams` — one of `service`/`team` at most, `windowDays` only when set.
  - `excellenceMeta(scope: ExcellenceScope, w: WindowChoice): EgressMeta` — `action: "How are our services doing? (agents.excellence)"`, `files: []`, `inputs: ["scope: service <id>" | "scope: team <team>" | "scope: all declared services", "window: <w.window>"]`, `omissions: []`.

- [ ] **Step 1: Write the failing tests.** Undeclared services never offered; an id `parseServiceArg` refuses (65 chars) left out; Review Focus 3: `pay` in both `repo` and `all` → one item, under the repository separator; teams `@payments` (2 services) and `group:default/payments` (1) offered and ordered, `@payments` deduped across services with *owns 2 services*; never offered: `alice@acme.com`, `Alice <alice@acme.com>`, `""`, `" @payments"`, `"a\nb"`, a 257-char owner; 60 distinct teams → 50; an owner `"$(alert) ops"` has no `$(` that renders (its label contains `\$(`); each `ok: false` reason under its separator with only *All declared services* after; an empty catalog → only *All declared services*; *All declared services* carries `scope` `{ kind: "all" }` and every non-separator item has a `scope`; `repo` empty with other services → no repository separator, the *Other declared services* separator first after *All*; no teams → no teams separator; `excellenceParams` never has both keys and merges `windowDays`; the meta inputs for each scope.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): the service-health scope pick — declared services, catalog teams, no addresses`.

### Task 8: The excellence tab

**Files:**
- Create: `src/briefs/render-excellence.ts`
- Test: `test/unit/briefs-render-excellence.test.ts`

**Interfaces:**
- Consumes: Task 5 `withoutFlagAdvice`, `RenderedBrief`; Task 4 `isEmailShaped`; `proseLine`, `inlineCode`, `gapsFooter`.
- Produces: `renderExcellence(b: ExcellenceBrief): RenderedBrief`.

- [ ] **Step 1: Write the failing tests** — the spec's sections 1–7 in order:
  - Scope line for `query.service`, `query.team`, neither; *the last N days*; the always-present *Each part is measured…* sentence.
  - Services: inline id, *declared* / *from the catalog only*; owners as prose with source in parentheses; two address owners → *and 2 owners listed by e-mail address* and neither address in the output; none → *no owner recorded*; empty `services` with a team → ``No service in the catalog is owned by `<team>`.``, without → *No service is in scope.*
  - Each lane `ok: false` → *Could not be measured: <reason>.* and nothing else of that lane.
  - Change: `active` with both halves, with `prs: null` → *pull requests unknown (<prGap>)*, with `deploys: null`; `quiet`; `not_measurable` with gaps `; `-joined; an unknown kind → its string; `top` → *Most active: …*.
  - DORA: a metric line *<name>: <value> <unit>*, `value: null` → *<name>: unknown (<gap>)*; the *at most three most active* note when no `service` scope, absent with one; empty value → the spec's *No service in scope was active…* sentence.
  - Flags: `unbound`; `counts` line in the fixed order; `staleKeys` inline; `unsynced`, `zeroRows`, `emptyBindings`, `unboundServices` lines only when non-empty.
  - Incidents: `count` with `capped` (*at least N*), `unknown > 0`, `unsynced` non-empty; `no_bindings`; `no_data` with and without `unsynced`; `unsynced`; an unknown kind → its string.
  - A `--team` gap → `FLAG_NOTE`, original in `redacted`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): render service health — every lane measured or says why`.

### Task 9: The three brief commands and their errors

**Files:**
- Create: `src/briefs/team-day-commands.ts`
- Test: `test/unit/briefs-team-day-commands.test.ts`

**Interfaces:**
- Consumes: Task 3 `GatedTeamDayBriefs`, `GatewayNotConnected`, `isEgressCancelled`; Tasks 4–8; `CommandUi` (`src/command-ui.ts`); `AgentTimeoutError`, `jsonRpcErrorCode` (`@nimbus-dev/client`); `rpcErrorToken`, `isMethodNotFound`, `UnsupportedLatch`.
- Produces:
  - Latch keys `STANDUP_METHOD = "agents.standup"`, `NEGOTIATE_METHOD = "agents.negotiate"`, `EXCELLENCE_METHOD = "agents.excellence"`; the three `-32601` messages verbatim from the spec's *Errors and older Gateways* table; progress titles `"Nimbus: building your standup…"`, `"Nimbus: gathering your contribution record…"`, `"Nimbus: measuring your services…"`; `STANDUP_IDENTITY_UNRESOLVED` (the spec's warning text, plain text with no backticks: `me_person_id`, `[user]`, `nimbus people list` and `git config user.email` written bare); `CHOOSE_SERVICE = "Choose a Service…"`; `teamDayTitle(id: "standup" | "negotiate" | "excellence"): string` → `` `Nimbus — ${briefSpec(id).label}.md` `` (no title literal in any renderer).
  - `interface TeamDayDeps extends CommandUi { gated: GatedTeamDayBriefs; connected(): boolean; latch: UnsupportedLatch; services(): Promise<ScopeList>; onSelf?(self: { personId: string | null; displayName: string | null }): void }`
  - `createTeamDayCommands(deps: TeamDayDeps): { standup(): Promise<void>; negotiate(): Promise<void>; excellence(): Promise<void> }` — none takes an argument.

- [ ] **Step 1: Write the failing tests.**
  - Order: a latched method → its message (warning) before any `pick`, `services` or `gated`; not connected → the disconnected message, nothing else called.
  - Standup/negotiate: the pick offers Task 4's items; the chosen item's `params` and `standupMeta`/`negotiateMeta` reach `gated.standup`/`gated.negotiate` with the progress title; the tab opens as `teamDayTitle("standup")` = `"Nimbus — My standup.md"` / `teamDayTitle("negotiate")` = `"Nimbus — My contribution record.md"` with the renderer's markdown (excellence: `"Nimbus — How are our services doing?.md"`); each `redacted` entry is logged at `info`; `onSelf` is called after the tab opens, with `identity.personId`/`displayName` (standup) and `subject.personId`/`displayName` (negotiate), and not called when `open` rejects.
  - Negotiate `isOther: true` → `warn(OTHER_SUBJECT)`, no `open`, a log line with no name, `onSelf` not called.
  - Excellence: scope pick then window pick; the merged params and `excellenceMeta` reach `gated.excellence`; `services()` is called once per scope pick shown (so a reopen re-reads it).
  - Review Focus 2: Escape at the standup window, the negotiate window, the excellence scope or the excellence window → no `gated` call and no `open`.
  - Review Focus 5: `open` rejects after a successful `gated` → one `error` containing *arrived but could not be shown*, no `"Retry"` item, `gated` called once.
  - Errors, each brief where it applies: `EgressCancelled` silent; `GatewayNotConnected` → disconnected message; `-32000` `ERR_STANDUP_IDENTITY_UNRESOLVED: … [user] mePersonId …` → warning `STANDUP_IDENTITY_UNRESOLVED` containing `me_person_id`, never `mePersonId`, and no `` ` ``, Gateway message logged, no buttons; excellence `-32602` `agents.excellence: "pay" is not a declared service (…)` after `{ service: "pay" }` → info *pay is not declared in the Gateway's config, so Nimbus cannot measure it. Choose another service.* with `CHOOSE_SERVICE`, which reopens the scope pick (the window kept, `services()` called again) and sends the new scope through `gated`; the refused id is absent from the reopened pick, and from any later reopen in that run; any other `-32602` → `plainLine(message, 80)`, no Retry; `-32601` → latched and its message; `AgentTimeoutError` → *My standup did not answer within 2 minutes.* with `"Retry"`; anything else → *Nimbus My standup failed: <msg>* with `"Retry"`, which re-sends the same params through `gated`. A 300-char message is shown clamped to 80 + `…`.
  - `negotiate` ignores any argument passed by a caller (`(commands.negotiate as (a?: unknown) => Promise<void>)({ personId: "x" })` sends `{}`-derived params only).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** Only `gated.x(...)` sits inside the `try`. **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): My standup, My contribution record and How are our services doing? — refusals told apart`.

### Task 10: Wiring PR 1

**Files:**
- Modify: `src/extension.ts`
- Test: `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 7, 9.
- Produces (in `extension.ts`): `gateTeamDayBriefs(() => (connection.current().kind === "connected" ? nimbus() : undefined), egressGate, runWithProgress)`; `services` = one `catalogScope(): Promise<ScopeList>`, which never rejects (`forgeForPath` inside its `try`), over `catalogCache.get()` returning `{ ok: true, repo, all }` (repo via `forgeForPath` → `servicesForRepo`; an empty catalog stays `ok: true`), else `{ ok: false, reason }` with `disconnected` → `"not connected to the Gateway"`, `unsupported` → `"this Gateway has no service catalog"`, `failed` → its `message`; `servicePickCatalog` redefined over it as `r.ok && r.all.length > 0 ? { repo: r.repo, all: r.all } : undefined`, so the catalog-plus-repository logic exists once; `connected`, `latch: unsupportedLatch`, the `commandUi` object; no `onSelf` yet (PR 2). Registered: `nimbus.brief.standup`, `nimbus.brief.negotiate`, `nimbus.brief.excellence`, each as `() => teamDay.x()` (no argument forwarded).

- [ ] **Step 1: Write the failing tests.** The three commands are registered; `nimbus.brief.negotiate` invoked with `{ personId: "x" }` reaches the fake client's `agentsNegotiate` with `{}` after the gate sends; `nimbus.brief.excellence` with a fake catalog lists its declared services; an `unsupported` catalog (`services.list` → `-32601`) shows `"this Gateway has no service catalog"` under the separator, with only *All declared services* after; the existing `servicePickCatalog` tests still pass; a disconnected window shows the disconnected message for each; a `-32601` latched on one connection is gone after a reconnect.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): wire the three team-day briefs`.

### Task 11: PR 1 docs and gates

**Files:**
- Modify: `CLAUDE.md` (surface list: the three briefs among the built-in briefs; the gate paragraph's prompting briefs gain `agentsStandup` / `agentsNegotiate` / `agentsExcellence`; a colleague's `personId` named as never sent, and why; layout: `self-window.ts`, `excellence-input.ts`, `render-standup.ts`, `render-negotiate.ts`, `render-excellence.ts`, `render-self.ts`, `team-day-commands.ts`, `src/email-shaped.ts`), `docs/architecture.md` (the gate kind and rejected own-kind; the lazy seam and why not `gateRawBriefs`; named-field wire objects; the window picks; excellence scope from the catalog with teams never typed and never addresses; `withoutFlagAdvice`; the two `sinceMs`; the negotiate unresolved sentence and why `me_person_id` is said not to apply; the Phase 7 correction), `docs/ROADMAP.md` (Phase 8: remove the *Standup, contribution and excellence briefs* bullet; record from the spec's *Left out*: the standup refusal's config key and `agents.negotiate` reading `[user] me_person_id` under *Gateway asks*, `/standup` and `/excellence` and streamed briefs under *Later (Part 1)*), `docs/development.md` (*Real-editor checks still open*: the spec's F5 checks for the three briefs), `README.md` (feature bullets)

- [ ] **Step 1: Update the docs** as listed, nothing beyond PR 1.
- [ ] **Step 2: Run all gates:** `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents` → all pass.
- [ ] **Step 3: Commit** `docs: Phase 8 PR 1 — your standup, your contribution record, and your services`.

---

## PR 2 — `feat(people): the morning briefing, a tour of the index, and the people card`

### Task 12: A local date-time label, and the briefing client seam

**Files:**
- Modify: `src/sidebar/relative-time.ts` (export `isValidInstant`; add `formatLocalDateTime`, `localDateStamp`)
- Create: `src/briefing/client.ts`
- Test: `test/unit/relative-time.test.ts`, `test/unit/briefing-client.test.ts`

**Interfaces:**
- Produces:
  - `formatLocalDateTime(ms: number): string` — `Ddd D Mmm HH:MM` in the editor's zone from the file's fixed arrays; `unknown` for an invalid instant.
  - `localDateStamp(ms: number): string | undefined` — `YYYY-MM-DD` in the editor's zone; `undefined` for an invalid instant.
  - `interface BriefingClientLike { briefingLatest(): Promise<BriefingLatestResult>; briefingList(p?: BriefingListParams): Promise<BriefingListResult>; briefingGet(id: string): Promise<BriefingGetResult>; briefingStatus(): Promise<BriefingStatusResult> }` — nothing else.
  - `BRIEFING_METHODS = ["briefing.latest", "briefing.list", "briefing.get", "briefing.status"] as const`; `BRIEFING_UNSUPPORTED = "This Gateway has no morning briefing — update the Nimbus Gateway (10.53 or later)."`
  - `type BriefingFailure = { kind: "unsupported"; message: string } | { kind: "notFound" } | { kind: "failed"; message: string }`
  - `classifyBriefingError(e: unknown, latch: UnsupportedLatch, log: Logger): BriefingFailure` — `-32601` latches all four methods; token `ERR_BRIEFING_NOT_FOUND` (on any code) → `notFound`, message logged; else `failed` with the message.
  - `latchedBriefing(latch: UnsupportedLatch): string | undefined`.

- [ ] **Step 1: Write the failing tests.** Local `new Date(2026, 11, 14, 7, 30).getTime()` → `"Mon 14 Dec 07:30"` with the clock set two days later by `vi.setSystemTime` (the label ignores it: never `2d ago`); `NaN` → `"unknown"`; `localDateStamp` of that instant → `"2026-12-14"`, `NaN` → `undefined`. One `-32601` on `briefing.get` → `latch.get` set for all four; `-32602` `ERR_BRIEFING_NOT_FOUND: no briefing run "x"` → `notFound`; a `-32000` → `failed`, nothing latched.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefing): the briefing client seam, and a local date-time label for past instants`.

### Task 13: The briefing tab and the no-run messages

**Files:**
- Create: `src/briefing/render.ts`
- Test: `test/unit/briefing-render.test.ts`

**Interfaces:**
- Consumes: Task 12; `stripLineControls`, `fenceFor`, `proseLine`, `formatTabTime`, `formatWallTime`, `formatRelativeTime`, `plainLine`.
- Produces: `briefingTitle(firedAt: number): string` (`Morning briefing — <localDateStamp>.md`, else `Morning briefing.md`); `renderBriefing(run: BriefingRun, status: BriefingStatusResult | undefined, opts: { now: number; laterRunLine: boolean }): string`; `noRunMessage(status: BriefingStatusResult | undefined, now: number): string` — plain text, no backticks (`[briefing]` and `nimbus briefing status` written bare); `RUN_NOW_NOTE = "The editor does not run it: it composes a new briefing and may raise a desktop notification."`.

- [ ] **Step 1: Write the failing tests.**
  - Header: `# Morning briefing`; *<formatTabTime(firedAt)> · by schedule* / *run by hand* / an unknown `firedBy` escaped (a `Map`); headline as prose; `counts` in the fixed order with zeros kept (*0 meetings · 2 on-call shifts · …*), `counts: null` → no counts line; the always-present *Built from the local index…* sentence.
  - Freshness: a run from yesterday local (local `Date` constructors) → *This briefing is from <formatLocalDateTime(firedAt)>, not today.*, today → no line; `status.lastRun` later and `failed` with `laterRunLine: true` → *A later run, <relative>, failed: <errorMsg>.*; later but `ok`, earlier, or `laterRunLine: false` → no line; `nextFireMs` → *The next is due <formatWallTime>.*; `status` undefined → none of the status lines.
  - Body under *As the Gateway composed it:* in a `markdown` fence longer than a 5-backtick run inside it; a `\u202e` and a `\u0000` gone; 70,000 chars → ends `… (cut)`; `markdown: null` → *This run stored no text.*
  - The run-now section: a fenced `sh` block holding exactly `nimbus briefing now`, then `RUN_NOW_NOTE`.
  - `briefingTitle` for a valid instant and `NaN`.
  - The status word and `errorMsg` in both *later run* and `noRunMessage`: the status through `proseLine` in the tab and `plainLine(…, NOTIFY_MAX)` in the message (an unknown status string escaped); an `errorMsg` that is `null` or blank drops `: <errorMsg>` and the sentence ends after the status (*A later run, 2h ago, failed.*); a test for each.
  - `noRunMessage`: `demo`; `!enabled` (contains `[briefing]` and `nimbus briefing status`, and no `` ` ``); `lastRun` `skipped` with `errorMsg` (clamped to 80); never run with `nextFireMs` and without; `undefined` status → *No briefing has run yet.*
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefing): the morning briefing tab — our header, the Gateway's Markdown fenced`.

### Task 14: The briefing commands and the earlier-briefings pick

**Files:**
- Create: `src/briefing/pick.ts`, `src/briefing/commands.ts`
- Test: `test/unit/briefing-commands.test.ts`

**Interfaces:**
- Consumes: Tasks 12, 13; `CommandUi`.
- Produces:
  - `briefingPickItems(runs: readonly BriefingRunSummary[]): ReadonlyArray<QuickPickItemLike & { runId: string }>` — label `formatLocalDateTime(firedAt)`; description *run by hand* for `manual`, plus *skipped* / *failed* (a non-`ok` status as its string), `" · "`-joined; detail the headline, or `errorMsg` when not `ok` and not null or blank; all three through `noCodicons(plainLine(…, 80))`; a blank `id` skipped.
  - `interface BriefingCommandDeps extends CommandUi { client(): BriefingClientLike | undefined; latch: UnsupportedLatch }`
  - `createBriefingCommands(deps: BriefingCommandDeps): { showLatest(): Promise<void>; showEarlier(): Promise<void> }`

- [ ] **Step 1: Write the failing tests.**
  - `showLatest`: `briefingLatest` and `briefingStatus` called together under `"Reading the briefing…"`; a run → opens `briefingTitle(firedAt)` with `laterRunLine: true`; `run: null` → info `noRunMessage(status, now)`, no tab; a rejecting status read → logged, tab rendered with `status` undefined; a rejecting latest read → the error path.
  - `showEarlier`: `briefingList({ limit: 30 })` under `"Reading the briefings…"`; no items after `briefingPickItems` (no runs, or every `id` blank) → info *No briefing has run yet.* and no pick; pick labels for `manual`, `skipped`, `failed`, a headline with a newline, `$(x)` and 300 chars; a pick → `briefingGet(id)` and `briefingStatus()` together, the tab with `laterRunLine: false`; `notFound` → info *That briefing is no longer stored; the Gateway keeps briefings for 14 days.* with a fixture `retentionDays: 14` (the clause dropped when the status read failed), not awaited (`void deps.info(…)`), and the list is read and picked again — the test keeps `info` pending and sees the second `briefingList` and the reopened pick; Escape → nothing.
  - Errors: latched → `BRIEFING_UNSUPPORTED` before any call; `-32601` → latched and shown; other → *Nimbus could not read the briefing: <msg>* with `"Retry"`, which repeats the read; disconnected → the disconnected message. A rejecting `open` → *arrived but could not be shown*, no Retry.
  - No log line contains a headline or Markdown sentinel.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefing): Show Morning Briefing and Show Earlier Briefings…`.

### Task 15: The tour tab

**Files:**
- Create: `src/tour/render.ts`
- Test: `test/unit/tour-render.test.ts`

**Interfaces:**
- Consumes: `stripLineControls`, `proseLine`, `inlineCode`, `formatTabTime`.
- Produces: `TOUR_TITLE = "Nimbus tour.md"`; `COMMAND_HIDDEN` (the spec's *This step's command is not shown…* sentence); `commandBlock(command: string): string` — after `stripLineControls(command, 1_000)`, one line, starts `nimbus `, passes the allowlist in the spec's *A step's command* (outside quotes only `[A-Za-z0-9._\-/:+@= ]`, no word starting `@` or `=`; inside quotes the same plus a backslash, only in a quoted `X:\` drive path; balanced quotes, no `\"`; smart quotes and any non-ASCII refused) → a fenced `sh` block; else `COMMAND_HIDDEN`; `renderTour(r: TourPlanResult, now: number): string`.

- [ ] **Step 1: Write the failing tests.**
  - Header `# A tour of what Nimbus has indexed`, *Planned <formatTabTime(t0)>.*, and the owner's statement verbatim, present even with no steps.
  - Steps `### 1. <title>`, reason as prose, then `commandBlock`; `more` under *More, if you want them:* with numbering continued (2 steps + 1 more → `### 3.`); `skipped` under *Not in this tour:* with each kind label (a `Map`) and an unknown kind in inline code.
  - An `oncall` reason `"incident: [x](command:nimbus.evil)\n```"` → escaped, one line, no live link.
  - `commandBlock` accepts `nimbus why /a/b.ts --line 3` and (Review Focus 4) both `nimbus why "C:\\Users\\Dana Ruiz\\a.ts" --line 3` (the Gateway's `quoteForDisplay` form, backslashes doubled) and `nimbus why "C:\Users\Dana Ruiz\a.ts" --line 3`; refuses `nimbus why "%USERPROFILE%\a.ts"`, `nimbus why "a!!b"`, `nimbus why "a\" & calc & \"b"`, `` nimbus why `id` ``, `nimbus why $(id)`, `nimbus why $HOME`, `nimbus why "$env:USERPROFILE"`, `"nimbus why a\nrm -rf x"`, `rm -rf x`, `nimbusx why`, and `nimbus why /tmp/a\b.ts` (a backslash outside a quoted argument — shown as `COMMAND_HIDDEN`'s text, never as a command).
  - `args` is never read (a getter that throws is not triggered).
  - No steps, no `more` → *Nimbus found nothing to tour yet.*, with *Each skipped step above says why.* only when `skipped` is non-empty.
  - Footer *The whole tour, at the terminal:* and a fenced `sh` `nimbus wow`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tour): the tour tab — every command text to copy, never one a shell would expand`.

### Task 16: The tour command

**Files:**
- Create: `src/tour/client.ts`, `src/tour/commands.ts`
- Test: `test/unit/tour-commands.test.ts`

**Interfaces:**
- Consumes: Task 15; `CommandUi`; `UnsupportedLatch`.
- Produces: `interface TourClientLike { tourPlan(p?: TourPlanParams): Promise<TourPlanResult> }`; `TOUR_METHOD = "tour.plan"`; `TOUR_UNSUPPORTED` and `TOUR_NO_INDEX` (the spec's two sentences, *A tour of the index* → *Errors*); `interface TourCommandDeps extends CommandUi { client(): TourClientLike | undefined; latch: UnsupportedLatch }`; `createTourCommands(deps: TourCommandDeps): { show(): Promise<void> }`.

- [ ] **Step 1: Write the failing tests.** `tourPlan` called with exactly `{}` under `"Planning a tour of your index…"`; opens `TOUR_TITLE`; `-32601` → latched, `TOUR_UNSUPPORTED`, and the next `show` says it with no call; `-32603` → `TOUR_NO_INDEX`, not latched, no Retry; `-32602` → `plainLine(message, 80)`, no Retry; other → *Nimbus could not plan a tour: <msg>* with `"Retry"`, which calls again; disconnected → the disconnected message; a rejecting `open` → no Retry.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(tour): Show a Tour…`.

### Task 17: Sendable person ids and the known-people registry

**Files:**
- Create: `src/people/person-id.ts`, `src/people/known-people.ts`
- Test: `test/unit/people-known.test.ts`

**Interfaces:**
- Consumes: Task 4 `nameOr`; `plainLine`.
- Produces:
  - `isSendablePersonId(id: string): boolean` — 1–256 chars, no whitespace, no `\p{Cc}` / `\p{Cf}`, not starting `git:`.
  - `type KnownSource = "reviewer" | "owner" | "you"`; `interface KnownPerson { readonly personId: string; readonly label: string; readonly from: KnownSource }`
  - `interface KnownPeople { replace(from: KnownSource, people: ReadonlyArray<{ personId: string | null; name: string | null }>): void; list(): readonly KnownPerson[]; clear(): void }`; `createKnownPeople(): KnownPeople` — `replace` drops the source's previous entries and any unsendable id; label `plainLine(nameOr(name, FALLBACK[from]), 80)` with fallbacks *a reviewer*, *an owner*, *you*; `list()` in source order `reviewer`, `owner`, `you`, deduped by id (first kept), at most 50.
  - `ownershipPeople(b: OwnershipBrief): Array<{ personId: string; name: string }>` — owners of `target` and `parentDirectory` (never `service` or `codeowners`) with `resolved: true` and a sendable `externalId`.

- [ ] **Step 1: Write the failing tests.** `isSendablePersonId` refuses `""`, 257 chars, `"a b"`, `"a\u202eb"`, `"git:a@b.c"`, and accepts `"p_123"`; `replace("reviewer", [...])` twice keeps only the second set; an `owner` entry survives a `reviewer` replace; `replace("reviewer", [])` empties reviewers; the same id from `reviewer` and `owner` listed once with the reviewer label; 60 entries → 50; label `"dana@acme.com"` → `"a reviewer"`, null for `you` → `"you"`; `clear()` empties; `ownershipPeople` keeps a resolved sendable owner of `target` and of `parentDirectory`, drops `resolved: false`, a `git:` id and a blank id, and never reads `service`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(people): sendable person ids, and the people the editor has met in this window`.

### Task 18: The person cache

**Files:**
- Create: `src/people/client.ts`, `src/people/person-cache.ts`
- Test: `test/unit/people-cache.test.ts`

**Interfaces:**
- Produces:
  - `interface PeopleClientLike { peopleGet(id: string): Promise<PeopleGetResult> }`
  - `PERSON_TTL_MS = 600_000`; `PERSON_CACHE_MAX = 200`; `class PeopleNotConnected extends Error`
  - `type PersonRead = { kind: "person"; person: PersonView } | { kind: "none" }`
  - `interface PersonCache { get(id: string): Promise<PersonRead>; clear(): void }`; `createPersonCache(deps: { client(): PeopleClientLike | undefined; now(): number }): PersonCache` — `clear()` empties the entries **and** the in-flight map, and a read started before it is not stored; `get` rejects with `PeopleNotConnected` when `client()` is undefined and with the client's error on failure.

- [ ] **Step 1: Write the failing tests.** A person and a `null` are each served from the cache for 600,000 ms (no second call at 599,999, a call at 600,001); two concurrent `get`s for one id make one call; a rejection is not cached (the next `get` calls); 201 ids → the least recently used dropped (a `get` refreshes recency); `clear()` also drops the in-flight map: `get(a)` pending, then `clear()`, then `get(a)` → a second client call (it does not join the old read), and resolving the first read does not populate the cache; `client()` undefined → `PeopleNotConnected`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(people): cache people.get for ten minutes, misses included`.

### Task 19: The person card

**Files:**
- Create: `src/people/render.ts`
- Test: `test/unit/people-render.test.ts`

**Interfaces:**
- Consumes: Task 4 `isEmailShaped`; `proseLine`, `inlineCode`, `oneLine`, `safeTitlePart`.
- Produces: `renderPerson(p: PersonView): string`; `personTitle(p: PersonView, fallbackLabel: string): string` (`Person — <safeTitlePart(name)>.md`, `name` the `displayName` unless null, blank or e-mail-shaped, else `fallbackLabel`; `Person.md` when the part is empty).

- [ ] **Step 1: Write the failing tests.** The heading, and `# A person with no name recorded` for null and for `"x@y.io"`; *Accounts* with each of GitHub, GitLab, Slack only when set (a blank or e-mail-shaped handle treated as absent: a `slackHandle` of `"dana@acme.com"` is not rendered and the address appears nowhere), none → *No account handle recorded.*; *Also known to:* service names only, never the Jira/Linear/Notion/Bitbucket/Microsoft/Discord id values; both `linked` sentences; *Authored N items in the local index.*; the person id in inline code; the always-present closing sentence; a sentinel `canonicalEmail` and a sentinel inside `metadata` absent from `renderPerson` and `personTitle`; `personTitle` for an e-mail-shaped `displayName` uses the fallback.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(people): the person card — handles, never an e-mail address`.

### Task 20: Reviewer rows carry their person, and the view's row map

**Files:**
- Modify: `src/branch/rows.ts` (`reviewRows` returns rows and people in one pass; `branchRowsAndReviewers`), `src/branch/branch-view.ts` (the map, `reviewer(arg)`, `onReviewers`, the map cleared through `deps.connection.onState`)
- Test: `test/unit/branch-rows.test.ts` (both the rows and its existing `describe("createBranchView")`; there is no `branch-view.test.ts`)

**Interfaces:**
- Consumes: Task 17 `isSendablePersonId`; Task 4 `nameOr`; `plainLine`.
- Produces:
  - `REVIEWER_CONTEXT = "nimbus.branch.reviewer"`; `reviewerRowId(generation: number, reviewId: string): string` → `nimbus.branch.reviewer:<generation>:<reviewId>`, where `generation` is the view's connection generation: a counter bumped by the same `deps.connection.onState` subscription that clears the map, so a row from before a reconnect misses the new map even when the new load holds the same review. (A connection generation, not a per-load one: a load generation would change every reviewer row's `TreeItem.id` on each refresh.)
  - `type ReviewerPerson = { rowId: string; personId: string; label: string }` (`label` = `plainLine(nameOr(authorName, "a reviewer"), 80)`)
  - `branchRowsAndReviewers(s: BranchState, now: number, view?: CommentView, deployServices?: readonly ServiceView[], generation = 0): { rows: SidebarItem[]; reviewers: ReviewerPerson[] }` (the view passes its current connection generation); `branchRows(...)` keeps its signature and returns `.rows`.
  - A row gets `id` and `contextValue` only when `authorId` is sendable **and** `review.id.trim() !== ""`; a row id already used in this load is not given again (that row keeps neither key, and no second person).
  - `createBranchView` gains dep `onReviewers?(people: readonly ReviewerPerson[]): void` and returns `reviewer(arg: unknown): { personId: string; label: string } | undefined` — only for an object whose own `id` is a key of the last load's map. Inside `createBranchView`, a subscription through the existing `deps.connection.onState` clears the map on any state change; the view's returned `dispose` is wrapped to dispose that subscription too (since `Object.assign` keeps `createDataView`'s `dispose`).

- [ ] **Step 1: Write the failing tests.**
  - A review with a sendable `authorId` → its row has `id` `nimbus.branch.reviewer:<generation>:<review id>` and `contextValue` `nimbus.branch.reviewer`, its label unchanged; a null, blank or `git:` `authorId` → neither key; a blank review `id` (`" "`) with a sendable `authorId` → neither key and no person; two reviews sharing an `id` → one row with the id, the other with neither key; a review skipped for `verb === undefined` → no row and no person.
  - The view: `reviewer(row)` for a row of the last load → its person; a forged `{ id: "p_1" }`, a string and `undefined` → `undefined`; a row id from an earlier load whose review is not in this one → `undefined` even when this load has reviewers; `onReviewers` receives the load's people, and `[]` for an idle state, no PR, or no reviews.
  - Review Focus 1: after a connection change (the fake `connection.onState` in `branch-rows.test.ts` captures its listener instead of returning a no-op, and the test fires it), `reviewer(row)` for a row of the earlier load → `undefined`, and still `undefined` after the view reloads with the **same** review (its row id now carries the next generation, so the old row misses the new map); the view's `dispose` disposes the `onState` subscription.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(branch): reviewer rows carry their person, resolved only through the view`.

### Task 21: The *Show Person* command

**Files:**
- Create: `src/people/commands.ts`
- Test: `test/unit/people-commands.test.ts`

**Interfaces:**
- Consumes: Tasks 17–20; `CommandUi`; `UnsupportedLatch`, `isMethodNotFound`, `jsonRpcErrorCode`.
- Produces: `PEOPLE_METHOD = "people.get"`; `PEOPLE_UNSUPPORTED = "This Gateway has no people index — it was started without a local index."`; `NO_KNOWN_PEOPLE` (the spec's *Nimbus can show a person it has met…* sentence); `interface PeopleCommandDeps extends CommandUi { cache: PersonCache; known(): readonly KnownPerson[]; resolveReviewer(arg: unknown): { personId: string; label: string } | undefined; connected(): boolean; latch: UnsupportedLatch }`; `createPeopleCommands(deps: PeopleCommandDeps): { showPerson(arg?: unknown): Promise<void> }`.

- [ ] **Step 1: Write the failing tests.**
  - A row argument resolved by `resolveReviewer` → `cache.get(personId)` with no pick; an unresolved argument → the pick.
  - The pick: separators *Reviewers on this branch's pull request*, *Owners from your last Who owns this?*, *You*, each entry's description its group, a label `"$(x) Dana"` drawing no icon; empty → info `NO_KNOWN_PEOPLE`, no pick; Escape → nothing.
  - `cache.get` under `"Reading the person from the index…"`; a person → opens `personTitle(person, label)` with `renderPerson`; `none` → info *Nimbus has no person record for <label> any more.*
  - Errors: latched → `PEOPLE_UNSUPPORTED` before any pick; disconnected (or `PeopleNotConnected`) → the disconnected message; `-32601` → latched and shown; `-32602` → `plainLine(message, 80)`, no Retry; other → *Nimbus could not read that person: <msg>* with `"Retry"`; a rejecting `open` → no Retry.
  - No log or notification contains a `canonicalEmail` sentinel.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(people): Show Person, from a reviewer row or the people met in this window`.

### Task 22: *Who owns this?* hands its owners on

**Files:**
- Modify: `src/briefs/commands.ts` (`BriefCommandDeps.onOwnership?(brief: OwnershipBrief): void`, called after a successful render and open)
- Test: `test/unit/briefs-commands.test.ts`

**Interfaces:**
- Produces: `onOwnership` — called once per successful *Who owns this?*, with the brief; not called on cancel, error or a failed open.

- [ ] **Step 1: Write the failing tests.** A successful ownership brief calls `onOwnership` with it; `EgressCancelled`, a Gateway error and a rejecting open do not.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(briefs): Who owns this? hands its owners to the editor's people`.

### Task 23: Wiring PR 2, the manifest, and the choke point

**Files:**
- Modify: `src/extension.ts`, `package.json`, `test/unit/egress-choke-point.test.ts`
- Create: `test/unit/manifest-people.test.ts`
- Test: those, `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: Tasks 12–22; Task 9 `onSelf`.
- Produces (in `extension.ts`): one `KnownPeople` and one `PersonCache` (client = `nimbus()` when connected), both cleared in `dropServiceCaches`; `createBranchView({ …, onReviewers: (p) => known.replace("reviewer", p.map((r) => ({ personId: r.personId, name: r.label }))) })`; `onOwnership: (b) => known.replace("owner", ownershipPeople(b))`; `onSelf: (s) => known.replace("you", [{ personId: s.personId, name: s.displayName }])`; the briefing, tour and people commands over the `commandUi` object and `unsupportedLatch`, `resolveReviewer` = `branchView.reviewer`; registered `nimbus.showBriefing`, `nimbus.showEarlierBriefings`, `nimbus.showTour`, `nimbus.showPerson` (the last forwarding its argument). `package.json`: the four commands and `view/item/context` *Show Person* on `view == nimbus.branchView && viewItem == nimbus.branch.reviewer`.

- [ ] **Step 1: Write the failing tests.**
  - Manifest: the four commands with their titles, category `Nimbus`, palette-visible, no `Focus`; the reviewer menu entry's `when` exactly as above.
  - Extension: the four commands registered; `nimbus.showPerson` on a reviewer row of the fake branch state calls `peopleGet` with that review's `authorId`; a second call within 10 minutes makes no call; after a reconnect, the branch view re-loaded (`getChildren`) and the **new** load's row clicked → `peopleGet` called again (the cache was cleared), and the **old** row object — the same review, but its id carrying the earlier connection generation (`nimbus.branch.reviewer:<generation>:<reviewId>`) — now opens the pick; *Show Person* from the palette after a standup lists *you*; after a reconnect with no view reload, *Show Person* from the palette shows `NO_KNOWN_PEOPLE` (the registry was cleared).
  - Choke point: `describe("briefing, tour and people reach no gated call")` — no file under `src/briefing/`, `src/tour/`, `src/people/` imports the gate, contains a `CALLS` shape or matches `/\.agents[A-Z]/`; none contains `createTerminal` or `sendText`; `describe("a briefing is never run")` — neither `["briefing", "RunNow"].join("")` nor `["briefing", "runNow"].join(".")` appears in any file under `src/`, message `"owner ruling 2026-12-15: running a briefing stays at the terminal"`; each with a "the scan sees the files" companion. Show each fails on a planted offender, then remove it.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run the full suite** → PASS.
- [ ] **Step 5: Commit** `feat(people): wire the briefing, the tour and Show Person`.

### Task 24: PR 2 docs and gates

**Files:**
- Modify: `CLAUDE.md` (surface list: the morning briefing, earlier briefings, the tour, the people card among the ungated local reads; `briefing.runNow` named as never called and why — in CLAUDE.md only, never in `src/`; the reviewer row's *Show Person*; layout: `src/briefing/`, `src/tour/`, `src/people/`), `docs/architecture.md` (the card as a tab not a hover, and why; the registry as exactly owner ruling 1's set; the person cache and its negative entries; the briefing header ours and the Markdown fenced; the tour's command rule; the reviewer row map; the measured `people.get` time from the F5 pass, when known), `docs/ROADMAP.md` (remove Phase 8; the coverage map's *run a briefing now* row still points at the terminal; record from the spec's *Left out*: an author→person lookup and an index on `item(author_id)` and a tour of one repository under *Gateway asks*, a typed `briefing.ready` subscriber and `people.search` under *Client asks*), `docs/development.md` (PR 2's F5 checks from the spec), `README.md` (feature bullets)

- [ ] **Step 1: Update the docs** as listed.
- [ ] **Step 2: Run all gates:** `bun run typecheck && bun run lint && bun run test && bun run build && bun run check-bundle && bun run check-settings-docs && bun run package && bun run check-vsix-contents` → all pass.
- [ ] **Step 3: Commit** `docs: Phase 8 PR 2 — the morning briefing, a tour, and the people card`.

---

## After both PRs

The F5 pass in the spec's *F5 checks* against a live Gateway 12.7.4+. Then retire this plan and the spec once their decisions are in `docs/architecture.md`.

## Decisions this plan makes that the spec leaves open

- The three briefs check `connected()` before their pick, as the on-call brief does, so no preview opens for a call that cannot be sent; the seam still throws `GatewayNotConnected` for a disconnect during the preview.
- *Choose a Service…* reopens the scope pick and keeps the chosen window; the reopened pick re-reads the catalog and leaves out the refused service for the rest of that run, since the catalog's stale `declared` is what offered it.
- The briefing's not-today line uses `formatLocalDateTime` (weekday, date and time), not a date alone.
- The briefing, tour and people *other* errors read *Nimbus could not read the briefing: …*, *Nimbus could not plan a tour: …* (spec) and *Nimbus could not read that person: …* (spec); the first is this plan's wording.
- After `ERR_BRIEFING_NOT_FOUND` the list is read again before the pick reopens, so the pruned run is gone from it.
- A person-cache read that started before a reconnect still settles for its caller; it is only not stored.
- `isEmailShaped`/`nameOr` live in a new top-level `src/email-shaped.ts`, shared by PR 1's renderers and pick and PR 2's people code.
- An unresolved contribution-record subject shows `UNRESOLVED_SELF` in place of the *About* and source lines, which would otherwise read *About: you* and ``Identified by: `unresolved`.`` above it.
- A briefing run's `errorMsg` that is null or blank is left out of the *later run* line, the no-run message and the pick's detail (which then shows the headline); the status word is escaped like any Gateway string.

## Plan review findings not applied

- Plan review (2026-12-15): none. All 7 findings held up against the code and the spec and are applied above.
- Pre-flight scan (2026-12-15): F1–F18 and F21–F23 applied above (F8 and F15, and F9's handle rule, amend the spec too). Rejected:
  - F19 (`gapsFooter` does not clamp): `gapsFooter` is existing shared code the spec mandates.
  - F20 (three near-identical error mappers): the mappers' messages differ, and Phase 7 set the precedent of one mapper per surface.
  - F24 (a truncated catalog is silently partial): the spec says nothing about the 1,000-service catalog cut, and it is rare.

## Self-review

1. **Spec coverage.** Goals 1–3 → Tasks 2–10; goal 4 → Tasks 12–14; goal 5 → Tasks 15–16; goal 6 → Tasks 17–23; Phase 7 correction → Task 1; anti-goals: e-mail → Tasks 4, 6–8, 17, 19, 20; nobody vs nothing → Tasks 5, 6, 8; `isOther` → Tasks 6, 9; flag advice → Task 5; tour command rule → Task 15; people scan cost → Tasks 18, 20; choke point → Tasks 3, 23; manifest → Tasks 2, 23; docs → Tasks 11, 24.
2. **Step scan.** Long copy is cited to the spec section that fixes it; no step writes a body the signature and test determine.
3. **Type consistency.** `RenderedBrief`, `WindowItem`, `WindowChoice`, `ExcellenceScope`, `ScopeList`, `GatedTeamDayBriefs`, `KnownPeople`, `PersonCache`, `ReviewerPerson` are each defined once and used by those names.
4. **Review Focus.** Five lines, each pinned to its owning task's test.
5. **Proportion.** The plan is about half the spec's length; code appears only as signatures and test values.
