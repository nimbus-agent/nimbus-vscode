# The Agent-Kit Hint, the Reference Pivot and a Streaming Quick Ask: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish Part 1's three cheap *Later* items:

- a one-time hint, plus a command, pointing to `nimbus agent install vscode --scope project`;
- *Open Referenced Item*, which opens the indexed item behind a URL or a pull-request reference;
- Quick Ask streaming through `askStream`, with Cancel.

**Architecture:** Each item has a pure module that holds its logic and is tested directly. Each item also has a flow module over injected deps.

`vscode` is used only by `src/extension.ts` and by one new adapter, `src/real-stream-doc.ts`. The adapter is a streaming read-only document provider.

The egress choke point stays in `src/egress/gated-client.ts`.

**Tech Stack:** TypeScript (strict), Vitest, `@nimbus-dev/client` 0.24.1.

**Spec:** `docs/superpowers/specs/2026-12-13-later-three-design.md`. Its section **"Revisions after review" is binding** and overrides the sections above it. All user-facing copy is verbatim from the spec.

## Global Constraints

- **`vscode` imports and types.**
  - No `vscode` import outside `src/extension.ts` and `real-*.ts`.
  - No `any`, `console`, or non-null assertions.
  - Optional keys are absent, never set to `undefined`.
  - Indexed reads are `T | undefined`.
- **Commands and files.**
  - Run `bun run test`, never `bun test`.
  - Use LF line endings and write files as UTF-8.
- **Model calls.** `.askStream(` and `.agentInvoke(` appear only in `src/egress/gated-client.ts`. `test/unit/egress-choke-point.test.ts`'s `ALLOWED` list is not widened.
- **Messages.**
  - `showInformationMessage(msg, {}, …items)`: the options argument is required.
  - Not connected (for `openReference` and Quick Ask only): `Nimbus: not connected to the Gateway.`
- **Error copy.**
  - `-32601` gives `Nimbus: this Gateway can't <verb> — update Nimbus.`
  - Any other error gives `Nimbus: couldn't <verb>: <message>.` and a warn log.
  - `noteTransportFailure` is called only for a non-`JsonRpcError`.
- **The install command.** It is exactly `nimbus agent install vscode --scope project`, defined once as `AGENT_KIT_COMMAND`.
- **No new settings.**

## Review Focus

1. **A crafted indexed item must never open a local file or a non-web scheme.** Task 4 tests that a `file:`, `vscode:` and a schemeless URL are each refused with the warning.
2. **Cancel during a stream must stop everything after it.** No diff, no *Show as diff* and no further tab writes may follow. A cancel before the first token opens no tab. Task 5 tests each case.
3. **References must have no false positives in code**, for example `!1`, `#fff`, `#000000`, `a#1`, `HIGH-12`, `doc.md#12`, and a `#12` inside a URL. Task 3 tests each one.
4. **`mcp.json` must not be read outside the folder, and must not be read whole when huge.** An outward symlink and an oversized file both give `unreadable`. Task 2 tests both, through injected readers.
5. **Edit presets after streaming must open exactly one reply tab and one diff.** They must also keep today's refusals: the file changed, untitled, too large. Task 5 tests this.

---

### Task 1: The agent-kit check (pure)

**Files:**
- Create: `src/agent-kit.ts`
- Test: `test/unit/agent-kit.test.ts`

**Interfaces:**
- Produces:
  - `AGENT_KIT_COMMAND = "nimbus agent install vscode --scope project"`.
  - `stripJsonc(text: string): string`. It removes `//` and `/* */` comments outside strings, and trailing commas before `}` or `]`. It keeps string contents intact, including `//` inside a string.
  - `type AgentKitState = "absent" | "drifted" | "ok" | "unreadable"`.
  - `agentKitState(text: string | undefined): AgentKitState`. It follows the spec's A, as revised.
  - `agentKitMessage(state: "absent" | "drifted" | "ok" | "unreadable", opts: { folderName?: string; restricted: boolean }): string`. The copy is verbatim from the spec.
    - The command string inside a message is `"nimbus agent install vscode --scope project"`, in plain quotes, because messages are plain text.
    - With `folderName` set, it appends ` (checked: <folderName>)`.
    - With `restricted` set, it appends ` Setting it up is off in Restricted Mode.`
- [ ] **Step 1: Write the failing tests.**
  - `stripJsonc('{"a":"//x",/*c*/"b":1,}')` → parses to `{a:"//x",b:1}`.
  - `agentKitState(undefined)` → `absent`.
  - `{"servers":{}}` → `absent`.
  - The exact CLI output (spec A) → `ok`. The same with `"command":"C:\\\\tools\\\\NIMBUS.EXE"` → `ok`.
  - Args missing `--agent` → `drifted`. `"type":"sse"` → `drifted`. `"nimbus": 5` → `drifted`.
  - `[]` → `unreadable`. `{"servers":3}` → `unreadable`. `"{"` → `unreadable`.
  - A JSONC file with comments and a trailing comma → `ok`.
  - `agentKitMessage("absent", { restricted: false })` contains `"nimbus agent install vscode --scope project" adds it`.
  - The drifted message contains `--scope project`.
  - `folderName` appends `(checked: api)`.
- [ ] **Step 2: Run the tests and expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and expect PASS.**
- [ ] **Step 5: Commit** `feat(agent-kit): detect a missing or drifted Nimbus MCP entry`.


**Review corrections (binding — supersede the text above where they conflict):**
- The restricted suffix applies only to `absent` and `drifted`.

### Task 2: The agent-kit hint and command

**Files:**
- Create: `src/agent-kit-commands.ts`
- Modify:
  - `src/extension.ts`: the wiring, the first-connect hook, `onDidGrantWorkspaceTrust`, the terminal and the command.
  - `package.json`: add the command `nimbus.checkAgentKit` titled `Check Agent Kit`, category `Nimbus`, visible in the palette. Also update `capabilities.untrustedWorkspaces.description`.
- Test: `test/unit/agent-kit-commands.test.ts`, `test/unit/extension.test.ts`, and the manifest test.

**Interfaces:**
- Produces `createAgentKit(deps: AgentKitDeps): { maybeHint(): Promise<void>; check(): Promise<void> }`. The deps are:
  - `window`;
  - `readMcpJson(): Promise<{ kind: "missing" } | { kind: "text"; text: string } | { kind: "unreadable" }>`;
  - `folder(): { name: string; multiRoot: boolean } | undefined`;
  - `isTrusted(): boolean`;
  - `workspaceState: MementoLike`, `globalState: MementoLike`;
  - `openTerminalWithCommand(cmd: string): void`;
  - `log`.
- `readMcpJson` is built in `extension.ts` from `resolveContained(folder0, ".vscode/mcp.json")` and `readRegularFile` with a 64 KB cap:
  - `ENOENT` gives `missing`.
  - Anything else gives `unreadable`, including a path outside the folder, a file that is not regular, and a file over the cap.
- `maybeHint()` does nothing when any of these hold:
  - there is no folder;
  - the workspace is untrusted;
  - the flag `nimbus.agentKit.hintDismissed` is set in `workspaceState` or in `globalState`;
  - a hint already ran in this session (an in-memory flag, set only when the check actually ran while trusted);
  - the state is `ok` or `unreadable`.

  Otherwise it shows the info message with the buttons `Open in Terminal`, `Not for This Workspace` and `Never`.
  - `Not for This Workspace` sets the flag in `workspaceState`.
  - `Never` sets it in `globalState`.
- `check()` always reports the state:
  - The `ok` and `unreadable` messages have no buttons.
  - `absent` and `drifted` offer `Open in Terminal` when the workspace is trusted. When it is not, they offer no button and the message carries the restricted suffix.
  - No folder gives `Open a folder first.`
- `extension.ts` wiring:
  - Call `maybeHint()` on the first `connected` state.
  - Call it again from `workspace.onDidGrantWorkspaceTrust`, adding `onDidGrantWorkspaceTrust` to the `WorkspaceApi` shim and the stub.
  - `openTerminalWithCommand` runs `vscode.window.createTerminal({ name: "Nimbus", cwd: folder0 })`, then `sendText(cmd, false)` and `show()`.
- [ ] **Step 1: Write the failing tests.**
  - The hint shows once per session.
  - The hint is not shown when untrusted, when either flag is set, or when the state is `ok` or `unreadable`.
  - `Never` writes `globalState`; `Not for This Workspace` writes `workspaceState`.
  - `Open in Terminal` calls `openTerminalWithCommand` with `AGENT_KIT_COMMAND`.
  - `check()` when untrusted offers no terminal button and includes the restricted suffix.
  - Multi-root names the folder.
  - `extension.test.ts`:
    - the first connect calls the reader once;
    - a second connect does not call it again;
    - when untrusted at connect, granting trust later runs the check.
  - The manifest test covers the command and its palette visibility.
- [ ] **Step 2: Run the tests and expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and expect PASS.**
- [ ] **Step 5: Commit** `feat(agent-kit): one-time hint and Check Agent Kit`.


**Review corrections (binding — supersede the text above where they conflict):**
- `readMcpJson` in `extension.ts`: `abs = join(folder0, ".vscode", "mcp.json")`; `lstat` first — ENOENT → `missing`; otherwise `resolveContained(realpath, folder0, abs)` (its real 3-arg signature) — anything but inside → `unreadable`; then `readRegularFile(target, 64 * 1024 + 1)` and `bytes.length > 65_536` → `unreadable`; any thrown error → `unreadable`. Add optional `readMcpJson` and `openTerminalWithCommand` to `ActivateDeps` so tests inject them; `makeFixture` captures an `onDidGrantWorkspaceTrust` listener and exposes `fireTrustGranted()`.
- `onDidGrantWorkspaceTrust` is **optional** on `WorkspaceApi` (the stub implements it); `WorkspaceFolderLike.name` is optional — fall back to the basename of `uri.fsPath`. Add `createTerminal` / `onDidGrantWorkspaceTrust` to `vscode-stub.ts` as needed.
- `AgentKitDeps` gains `isConnected(): boolean`; `maybeHint()` returns early when disconnected (a trust grant while disconnected must not consume the once-per-session flag).
- `check()` on absent/drifted offers only `Open in Terminal` (trusted) — the dismiss buttons belong to the unsolicited hint; record that in the report.

### Task 3: Reference detection (pure)

**Files:**
- Create: `src/references.ts`
- Modify: `src/scm/pr-url.ts`, to export `forgeItemUrl(remote: { host: string; service: "github" | "gitlab" | string; repo: string }, n: number): string | undefined`. It reuses that file's host and encoded-path rules. It returns undefined for Bitbucket or an unknown service.
- Test: `test/unit/references.test.ts`, `test/unit/pr-url.test.ts`

**Interfaces:**
- Produces:
  - `type Reference = { kind: "url"; url: string } | { kind: "number"; n: number; repo?: string; style: "hash" | "gh" | "bang" }`.
  - `findReferenceAt(line: string, character: number, ctx: { languageId: string; forge: "github" | "gitlab" | "other" | "none" }): Reference | undefined`.
  - `parseReferenceText(text: string, ctx): Reference | undefined`, for a single-line selection.
- The rules are those of the spec's B, as revised:
  - URLs come first, and a trailing `)` is trimmed only when unbalanced.
  - `#n` is recognised only on GitHub. `GH-n` is recognised only on GitHub. `!n` is recognised only on GitLab, and only on comment-like lines or in `markdown`, `plaintext`, `git-commit` and `scminput` documents.
  - `owner/repo#n` is recognised on GitHub, and `group/sub/repo!n` on GitLab.
  - A reference needs a boundary before it. `#` must not follow `/` or `.`.
  - A number must not have a leading `0`, and must be below 10⁹.
  - `#n` is never recognised in the languages `css`, `scss`, `less`, `html` and `svg`.
  - On `forge: "none"` or `"other"`, a numeric reference shape is still returned with a marker. Return `{ kind: "number", …, style }`, and the flow decides the "no remote" copy.

    **Pin:** detection is forge-independent except for the GitHub-only and GitLab-only shapes. With `forge: "none"`, return `#n`, `GH-n` and `owner/repo#n` as numbers. The flow then says there is no recognised remote. `!n` is never returned without GitLab.
- [ ] **Step 1: Write the failing tests.** Each assertion names its input and cursor column.
  - A URL under the cursor, including a trailing `.` trimmed and a balanced `(bar)` kept.
  - `see #142` → `{n:142, style:"hash"}`.
  - `Refs: GH-7` → `{n:7, style:"gh"}`.
  - `o/r#3` → `repo "o/r"`.
  - GitLab `// see !12` → `bang`; GitLab `if (!1)` → undefined; GitHub `!12` → undefined.
  - Each of these → undefined: `#fff` in css, `#000000`, `a#1`, `HIGH-12`, `doc.md#12`, `x/#12`.
  - `https://x/y#12` → the URL.
  - A GitLab nested `g/s/r!4` → `repo "g/s/r"`.
  - `forgeItemUrl` gives `https://github.com/o/r/pull/5` and `https://gitlab.example.com/g/s/r/-/merge_requests/5`, and undefined for Bitbucket.
- [ ] **Step 2: Run the tests and expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and expect PASS.**
- [ ] **Step 5: Commit** `feat(references): find a URL or pull-request reference at the cursor`.


**Review corrections (binding — supersede the text above where they conflict):**
- Hex colours: in `css`/`scss`/`less`/`html`/`svg`, a `#` followed by exactly 3, 4, 6 or 8 digits is not a reference; other lengths are (`#12` matches in css; `#123` and `#123456` do not). Test both.
- `forgeItemUrl(remote: ForgeRepo-like { host; service: string; repo }, n)`; tests go in the existing `test/unit/scm-pr-url.test.ts`.

### Task 4: Open Referenced Item

**Files:**
- Create: `src/reference-commands.ts`
- Modify:
  - `src/vscode-shim.ts` and `test/unit/vscode-stub.ts`: `TextEditorLike` gains `selection.active.character` and `document.lineAt(line: number): { text: string }`. The selected text comes through the existing `getText(range)`, with the selection passed as the range.
  - `src/extension.ts`.
  - `package.json`: add `nimbus.openReference` titled `Open Referenced Item`, category `Nimbus`. It shows in the palette with `editorIsOpen`, and in `editor/context` in the group the editor's other Nimbus entries use.
- Test: `test/unit/reference-commands.test.ts`, `test/unit/extension.test.ts`, and the manifest test.

**Interfaces:**
- Produces `createOpenReference(deps): () => Promise<void>`. The deps are:
  - `window`;
  - `activeEditor()`;
  - `client(): Pick<NimbusClient, "itemsResolveUrl" | "itemsResolveRef" | "itemsFetch"> | undefined`;
  - `forgeFor(fileName: string): Promise<{ service: string; host: string; repo: string } | undefined>`, which wraps the active file's repository remote through `src/branch/remote.ts` and the forge-hosts setting;
  - `openExternalUrl(url: string): Promise<void>`;
  - `noteTransportFailure`;
  - `log`.
- Behaviour follows the spec's B, as revised:
  - Not connected → the connect error.
  - No reference → the no-reference copy.
  - A numeric reference with no GitHub or GitLab forge → the no-remote copy.
  - `found` → `safeExternalUrl(url)`. When it passes, the URL opens. When it fails, the user gets the warning. An item with a null URL gets an info message naming its `title` and `service`.
  - `ambiguous` with candidates → a Quick Pick titled `title · service · type`, whose pick goes through the same `found` handling.
  - `ambiguous` with an empty candidates list → the "too many matches" message, plus *Open in Browser* for a URL reference.
  - A URL that is not found:
    - when it is fetchable, *Fetch It Now* runs under `withProgress` "Fetching…", then resolves again;
    - otherwise the user gets *Open in Browser*.
  - A number that is not found → the not-found copy, plus *Open in Browser* via `forgeItemUrl`.
  - Errors: the verbs are `open that reference` for resolving and `fetch that item` for fetching. `ERR_ITEMS_FETCH_FORBIDDEN_CLIENT` shows its own message through the generic couldn't-copy path.
- [ ] **Step 1: Write the failing tests.** Use a fake client and window.
  - Each `found` path is covered, including the `file:`, `vscode:` and schemeless refusals (Review Focus 1).
  - `ambiguous` with candidates → Quick Pick; with none → the message.
  - Fetch: `indexed`, then found → opens; `indexed`, then still not found → the fallback; `not_found` → one sentence.
  - The number paths: found, not found with a browser URL, and no remote.
  - Not connected.
  - `-32601` copy.
  - `extension.test.ts`: the command is registered and returns its promise.
- [ ] **Step 2: Run the tests and expect FAIL.**
- [ ] **Step 3: Implement**, including the shim and stub additions.
- [ ] **Step 4: Run the tests and expect PASS.**
- [ ] **Step 5: Commit** `feat(references): Open Referenced Item`.


**Review corrections (binding — supersede the text above where they conflict):**
- `TextEditorLike` additions land with their fixture updates in the same commit: `makeFixture` in `extension.test.ts` and `vscode-stub.ts`'s `lineAt` (return `{ text, range }`).
- `ambiguous` with candidates **and** `truncated` adds the non-selectable row `More matches than shown — narrow the reference.`
- The not-indexed-but-fetchable message includes the spec's sentence `Fetching asks the service for this one item; the Gateway records it in the egress ledger.`
- A cross-repo reference (`owner/repo#n`, `g/s/r!n`) uses `ref.repo` for the lookup, the not-found copy and `forgeItemUrl`.
- `forgeFor` awaits the git API (not a possibly-unset cached handle) and returns undefined for a non-`file:` document; no active editor → the no-reference copy.

### Task 5: Streaming, cancellable Quick Ask

**Files:**
- Create:
  - `src/quick-ask-stream.ts` (pure consumer);
  - `src/real-stream-doc.ts` (the adapter: a content provider for a unique scheme from `unique-scheme.ts`, holding a `Map<uri, string>` and firing `onDidChange`).
- Modify:
  - `src/egress/gated-client.ts`: add `gateCheckedAskStream`.
  - `src/extension.ts`: the `nimbus.quickAsk` flow, around lines 2941–3090.
- Test: `test/unit/quick-ask-stream.test.ts`, `test/unit/gated-client.test.ts` (or the existing egress test file), `test/unit/extension.test.ts`

**Interfaces:**
- Produces:
  - `gateCheckedAskStream<H, O>(getClient: () => { askStream(i: string, o?: O): H } | undefined, gate: GateLike, kind: EgressKind): (input: string, opts: O, meta: EgressMeta) => Promise<H>`. It awaits `gate.check(kind, input, meta)`. On `cancel` it throws `EgressCancelled`. It then resolves `getClient()`; if there is none, it throws `Error("not connected")`. Then it calls `.askStream`.
  - `type StreamWriter = { open(initial: string): Promise<void>; append(text: string): void; replace(text: string): Promise<void>; flush(): void; isOpen(): boolean }`. Opening goes through a single `opening` promise.
  - `consumeQuickAskStream(handle: AsyncIterable<StreamEvent>, deps: { writer: StreamWriter; cancelled(): boolean; onHitl(): void }): Promise<{ outcome: "done"; reply: string } | { outcome: "cancelled" } | { outcome: "error"; code: string; message: string }>`. Its rules:
    - The first `token` opens the writer, with that token as the initial text. Later tokens append.
    - A `done` with no tokens and a non-empty reply opens the writer with the reply.
    - A `done` with an empty reply and no tokens returns `{ outcome: "done", reply: "" }`, and the caller shows `NO_REPLY_NOTICE`.
    - `hitlBatch` → `onHitl()`. `subTaskProgress` is ignored.
    - `error` → append `\n\n— error: <message> —` only if the writer is open, then return `error`.
    - When `cancelled()` is true, it stops reading. It appends `\n\n— stopped —` only if the writer is open, then returns `cancelled`.
    - It flushes on every terminal outcome.
  - `createStreamDocs(): { writerFor(title: string): StreamWriter } & DisposableLike`, in `src/real-stream-doc.ts`. The writer:
    - throttles `onDidChange` to 100 ms;
    - opens with `showTextDocument(doc, { viewColumn: Beside, preserveFocus: true, preview: false })`;
    - creates the document's URI as `<scheme>:/<seq>/<title>`, so the title stays the tab label.
- The Quick Ask flow:
  1. The prompt is built as today.
  2. `stream = gateCheckedAskStream(() => nimbus(), gate, <today's Quick Ask kind>)`, called with `(input, { agent?, signal: ac.signal }, meta)`. The kind passes through unchanged.
  3. After the gate resolves, start `withProgress({ location: notification, title: "Nimbus is answering…", cancellable: true })`.
  4. The token's cancel calls `ac.abort()` and sets `cancelled = true`. The listener is disposed in `finally`.
  5. `consumeQuickAskStream` runs.
  6. On `done`:
     - an empty reply → `NO_REPLY_NOTICE`;
     - an edit preset → `planEditReply` as today, then `writer.replace(plan.prose or the full reply)` instead of opening a second tab, then the diff;
     - otherwise, today's *Show as diff* offer when the reply carries code.
  7. On `cancelled` → nothing more.
  8. On `error`:
     - `transport_closed` → `noteTransportFailure(new Error(message))`;
     - `stream_start_failed` with a message matching `/method not found|-32601/i` → the update copy with the verb `answer`;
     - otherwise `Nimbus: couldn't answer: <message>.`

  The reply tab's title stays today's, `Nimbus reply.md`.
- [ ] **Step 1: Write the failing tests.**
  - `quick-ask-stream`:
    - tokens open the writer once, then append;
    - a token-free `done` with a reply opens it with the reply;
    - an empty `done` opens nothing;
    - a cancel mid-stream appends stopped and ignores a later `done`;
    - a cancel before any token opens nothing;
    - an error after tokens appends the error, and an error before any token does not;
    - `hitlBatch` calls `onHitl`.
  - Gate:
    - `gateCheckedAskStream` does not call `askStream` when the gate cancels;
    - it resolves the client after the gate: the test swaps the client during an awaited check;
    - it throws `not connected` when none is left.
  - `extension.test.ts`, Quick Ask with a fake `askStream` handle:
    - the progress starts only after the gate;
    - cancel → no diff and no *Show as diff*;
    - an edit preset → exactly one reply-tab open and one diff;
    - the edit preset's refusal for a changed file still applies.
  - The choke-point test still passes unchanged.
- [ ] **Step 2: Run the tests and expect FAIL.**
- [ ] **Step 3: Implement.** Remove the now-unused `agentInvoke` Quick Ask path only where Quick Ask alone used it. The SCM trio and the other `agentInvoke` callers are untouched.
- [ ] **Step 4: Run the tests and expect PASS.** Run the focused files plus `egress-choke-point.test.ts`.
- [ ] **Step 5: Commit** `feat(quick-ask): stream the reply through askStream, with Cancel`.


**Review corrections (binding — supersede the text above where they conflict):**
- **Existing tests:** the Quick Ask tests in `extension.test.ts` (~lines 2699–3293 and others asserting `agentInvoke` for Quick Ask, `{ stream: false }`, `"quick ask failed"`, empty `openedDocs` for prose-less edits) must be migrated in this task to `askStream` + the injected writer. Add `streamDocs?` (a `writerFor(title)` factory) to `ActivateDeps`; make `makeFakeClient`'s default `askStream` return a minimal async-iterable handle that yields one `done`.
- **Cancel:** on progress cancel set `cancelled = true`, call `ac.abort()` **and** `void handle.cancel()` (the client registers the abort listener only after the stream id resolves; `cancel()` finishes the iterator before that). `consumeQuickAskStream` checks `cancelled()` at the top of each iteration **and after the loop exits** (an aborted iterator ends without yielding).
- **Transport:** `transport_closed` calls `noteTransportFailure(new Error(`socket closed: ${message}`))` so the manager's dead-transport test matches.
- **HITL progress:** call `deps.window.withProgress` directly with `(progress, token)`; `onHitl` reports `Waiting for your approval…`, the next token clears it (report `{ message: "" }`).
- **One tab:** today's `refuse()` and the diff-failure path that call `openReadonlyJson("Nimbus reply.md", reply)` instead `await writer.replace(reply)` (opening the writer if not open). An edit preset whose `plan.prose` is empty and whose diff opens: `writer.replace` with the note `The suggested change is open as a diff.` when the writer is open; open nothing when it isn't.
- **Writer:** `flush(): Promise<void>` (awaits `opening`); `real-stream-doc.ts` keys documents by a sequence number (URI `<scheme>:/<seq>/<title>`, map keyed on seq, as `createReadonlyJsonOpener` does), caps at 50 documents (evict oldest), clears throttle timers on `dispose()`.
- **Types:** `gateCheckedAskStream` uses the file's real `EgressGate` and `RawAskStreamer<H, O>` names; omit `agent` when blank; a missing client after the gate throws an error the flow maps to `Nimbus: not connected to the Gateway.`; also fix Quick Ask's existing `"not connected to Gateway."` wording to include "the".
- Tests for the egress side go in the existing `test/unit/egress-gated-client.test.ts`. Remove `oneShotInvokeOptions` / `replyOrNotify` imports from `extension.ts` if Quick Ask was their only user there (keep the exports).
- If Quick Ask turns out to add Sessions rows (F5), refreshing the Sessions view on `done` is a follow-up; note it in `docs/development.md`'s check.

### Task 6: Docs and the full gate

**Files:** `CLAUDE.md`, `docs/architecture.md`, `README.md`, `docs/ROADMAP.md`, `docs/development.md`

- [ ] **Step 1: Update the docs.**
  - `CLAUDE.md`, surgically:
    - Quick Ask: it now streams, is cancellable, and goes through `askStream` behind `gateCheckedAskStream`.
    - The reference pivot, as a new surface sentence.
    - The agent-kit hint and command.
    - The count of files that import `vscode` becomes **eleven**, with `real-stream-doc.ts` added, in the conventions bullet and the Layout.
    - The gate paragraph: Quick Ask's call is now `askStream`, still prompting.
  - `docs/architecture.md` gets the spec's decisions and rejected alternatives, including the February 2027 `mcp.json` caveat.
  - README.
  - ROADMAP: remove the three *Later* bullets.
  - `development.md`: the spec's real-editor checks.
- [ ] **Step 2: Run the full gate.** `bun run test`, `typecheck`, `lint`, `check-settings-docs`, `build`, `check-bundle` and `check-vsix-contents` must all pass.
- [ ] **Step 3: Commit** `docs: agent-kit hint, reference pivot, streaming Quick Ask`.
