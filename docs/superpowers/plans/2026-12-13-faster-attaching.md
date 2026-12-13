# Faster Attaching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Four faster ways to attach context to an Ask turn — `@`-mentions in the composer, a suggested chip for the active file, *Attach to Ask* on Search results, and dropping files from the Explorer — all ending in the existing `file` / `index` attachments.

**Architecture:** One new host-side module, `src/chat/attach-entry.ts`, owns every new entry point behind injected deps (no `vscode` import), with the shared `attachFilePath` that the existing picker also moves onto. Two pure helpers (`mention.ts`, `drop.ts`) hold trigger detection, ranking and URI parsing. `src/extension.ts` only wires deps, messages and listeners; the webview gains a dropdown, a suggestion mount and drop handlers.

**Tech Stack:** TypeScript strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), Vitest (jsdom for webview tests via `// @vitest-environment jsdom`), esbuild, Biome, DOMPurify in the webview.

**Spec:** `docs/superpowers/specs/2026-12-13-faster-attaching-design.md` — read it first; it holds the reasons. This plan holds the names.

## Global Constraints

- `vscode` is imported only by `src/extension.ts` and `src/**/real-*.ts`. `attach-entry.ts`, `mention.ts`, `drop.ts` import nothing from `vscode`.
- No `any`, no `console`, no non-null assertions (Biome). Log via the injected `Logger`.
- Optional properties are absent keys, never `undefined` values.
- Single root: folder 0 (`workspace.workspaceFolders?.[0]`) only. No folder open → file sources offer nothing.
- Every webview HTML string goes through `escapeHtml` and then `DOMPurify.sanitize` (as `renderChips` does).
- Mention file cap **5,000**; file rows **8**; index rows **5**; index lookups only at query length **≥ 2**; mention debounce ~**120 ms**; file-list TTL **30 s** (no file watcher); drop max **20** URIs; `query` ≤ **200** chars; each URI ≤ **2,048** chars; key format `/^m\d+:\d+$/`.
- Exclude glob (unchanged from the picker): `**/{node_modules,dist,out,build,.git,coverage}/**`.
- `test/unit/egress-choke-point.test.ts` must pass untouched: nothing new calls `agentInvoke` / `askStream`.
- Run `bun run test` (never `bun test`), `bun run typecheck`, `bun run lint` before each commit.
- Commit messages end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01JmSjrGz7bPEqMt7cKiXcCc
  ```

## Review Focus

1. **A mention picked after the user kept typing** — the key belongs to an older result set; expect nothing attached, no throw (Task 5 test `mentionPick ignores a key from a superseded seq`).
2. **The same file attached twice from two entry points** (picker then `@`, or drop then suggestion) — expect one chip (Task 3 controller dedup + Task 5 test `attachFilePath is a no-op for an already-attached path but still reveals` + Task 6 `every attach entry point reaches the shared path`).
3. **Windows paths whose drive-letter case differs** between the dropped URI and the workspace folder — expect the file to attach (Task 5 test with a `realpath` fake that normalizes case).
4. **Enter pressed in the composer while the dropdown shows only "No matches"** — expect a normal newline, not a swallowed key (Task 8 test `Enter with only inert rows inserts a newline`).
5. **A secret-named file reached via `@`, drop or suggestion** — expect a refused chip and `cacheFile` never called (Task 5 tests per entry point).

---

### Task 1: `mention.ts` — trigger and ranking (pure)

**Files:**
- Create: `src/chat/mention.ts`
- Test: `test/unit/chat-mention.test.ts`

**Interfaces:**
- Produces:
  - `findMentionQuery(text: string, caret: number): { start: number; query: string } | undefined` — `start` is the index of the `@`.
  - `rankFileCandidates(paths: readonly string[], query: string, limit: number, activePath?: string): string[]`
  - `MENTION_FILE_LIMIT = 8`, `MENTION_INDEX_LIMIT = 5`, `MENTION_INDEX_MIN_QUERY = 2`, `MENTION_QUERY_MAX = 200`, `MENTION_KEY_RE = /^m\d+:\d+$/`

- [ ] **Step 1: Write the failing tests**

```ts
describe("findMentionQuery", () => {
  test.each([
    ["@", 1, { start: 0, query: "" }],
    ["fix @src/ch", 11, { start: 4, query: "src/ch" }],
    ["a\n@foo", 6, { start: 2, query: "foo" }],
    ["me@example.com", 14, undefined],
    ["@foo bar", 8, undefined],
    ["@foo bar", 4, { start: 0, query: "foo" }],
    ["x @a", 3, { start: 2, query: "" }],   // caret right after @, before "a"
    ["", 0, undefined],
  ])("%j caret %i", (text, caret, want) => expect(findMentionQuery(text, caret)).toEqual(want));
});
describe("rankFileCandidates", () => {
  const paths = ["src/chat/attachments.ts", "test/unit/attach.test.ts", "src/mention.ts", "docs/ATTACH.md", "src/a/b/attachments.ts"];
  test("all basename-prefix: ties by shorter path, case-insensitive", () => {
    expect(rankFileCandidates(paths, "Att", 8)).toEqual(["docs/ATTACH.md", "src/a/b/attachments.ts", "src/chat/attachments.ts", "test/unit/attach.test.ts"]);
  });
  test("basename prefix beats basename substring beats path substring", () => {
    expect(rankFileCandidates(["x/chat-mention.ts", "mention/a.ts", "y/mention.ts"], "mention", 8)).toEqual(["y/mention.ts", "x/chat-mention.ts", "mention/a.ts"]);
  });
  test("path substring matches last", () => expect(rankFileCandidates(paths, "chat/", 8)).toEqual(["src/chat/attachments.ts"]));
  test("empty query: active path first, then walk order, capped", () =>
    expect(rankFileCandidates(paths, "", 3, "src/mention.ts")).toEqual(["src/mention.ts", "src/chat/attachments.ts", "test/unit/attach.test.ts"]));
  test("active path not in list is ignored", () => expect(rankFileCandidates(paths, "", 1, "nope.ts")).toEqual(["src/chat/attachments.ts"]));
  test("limit applies", () => expect(rankFileCandidates(paths, "a", 2)).toHaveLength(2));
});
```


- [ ] **Step 2: Run** `bunx vitest run test/unit/chat-mention.test.ts` — expect FAIL (module missing).
- [ ] **Step 3: Implement** both functions in `src/chat/mention.ts`. The trigger scans back from `caret` over non-whitespace to an `@`, which must be at index 0 or preceded by whitespace.
- [ ] **Step 4: Run** the test — PASS.
- [ ] **Step 5: Commit** `feat(ask): mention trigger and file ranking`.

### Task 2: `drop.ts` — URI list parsing and pre-disk checks (pure)

**Files:**
- Create: `src/chat/drop.ts`
- Test: `test/unit/chat-drop.test.ts`

**Interfaces:**
- Produces:
  - `parseDroppedUris(uriList: string): string[]` — lines split on `\r?\n`, trimmed, blanks and `#` lines dropped, only those starting `file:` (case-insensitive) kept, first `DROP_MAX` returned.
  - `DROP_MAX = 20`, `DROP_URI_MAX = 2048`
  - `type DropSkip = "not-file" | "remote" | "outside" | "folder" | "unreadable" | "secret" | "no-folder"`
  - `checkDropUri(uri: { scheme: string; authority: string; fsPath: string }, root: string | undefined): { ok: true } | { ok: false; reason: DropSkip }` — scheme ≠ `file` → `not-file`; non-empty authority → `remote`; no root → `no-folder`; lexically outside root (`isWithinRoot`, which is safe here because `root` is defined) → `outside`.
  - `describeSkips(skips: readonly DropSkip[]): string | undefined` — `undefined` for none; else e.g. `"Nimbus: 2 dropped items were not attached (1 folder, 1 outside the workspace)."`

- [ ] **Step 1: Write the failing tests** — `parseDroppedUris("file:///a/x.ts\r\n# c\r\n\r\nhttps://e.com\nFILE:///b/y.ts")` → `["file:///a/x.ts", "FILE:///b/y.ts"]`; 25 lines → 20; `checkDropUri` table covering each reason plus an inside path → `{ ok: true }`; `describeSkips([])` → `undefined`; `describeSkips(["folder","outside"])` contains `"2 dropped items"`, `"1 folder"`, `"1 outside the workspace"`; a single skip reads `"1 dropped item was not attached"`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/chat-drop.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(ask): dropped-URI parsing and checks`.

### Task 3: Controller — dedup and an attachments-changed hook

**Files:**
- Modify: `src/chat/chat-controller.ts` (`ChatControllerDeps` ~L24-34; `leaveConversation` ~L236-244, shared by `newConversation`/`resume`; `attach`/`detach` ~L376-384)
- Test: `test/unit/chat-attachment-controller.test.ts`

**Interfaces:**
- Produces: `ChatControllerDeps.onAttachmentsChanged?: () => void`; `ChatController.attach(a): boolean` — returns `false` (and changes nothing, posts nothing) when `a` is a `file` whose `path` equals an attached `file`'s, or an `index` whose `itemId` equals an attached `index`'s; `true` otherwise. Selections always attach.

- [ ] **Step 1: Write the failing tests** — `attach file twice → one chip, second returns false`; `attach index same itemId twice → one`; `two identical selections → two`; `onAttachmentsChanged fires on attach, detach of a known id, newConversation and resume (even with nothing attached); not on a deduped attach or a detach of an unknown id`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Existing callers that ignore the return value keep compiling.
- [ ] **Step 4: Run** the controller suites + `bun run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(ask): deduplicate attachments, notify on change`.

### Task 4: Panel seam — `preserveFocus` and the webview mounts

**Files:**
- Modify: `src/chat/chat-panel.ts` (`WebviewPanelLike.reveal`, `ChatPanel.reveal`, `ChatPanelFactory.createOrReveal`, `createNoopChatPanel`), `src/chat/real-chat-panel.ts` (`createOrReveal` both branches, `createWebviewPanel` call, `wrapWebviewPanel` reveals, `CHAT_ROOT`), `test/unit/vscode-stub.ts` (`createWebviewPanel` accepts `number | { viewColumn: number; preserveFocus?: boolean }`; panel `reveal(col?, preserveFocus?)` records its args), `test/unit/webview-interactions.test.ts` (`CHAT_SHELL` gains the two new mounts)
- Test: `test/unit/chat-panel.test.ts`

**Interfaces:**
- Produces: `ChatPanel.reveal(opts?: { preserveFocus?: boolean }): void`; `ChatPanelFactory.createOrReveal(opts?: { preserveFocus?: boolean }): ChatPanel`. Real adapter: new panel → `createWebviewPanel("nimbus.chat", "Nimbus", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: opts?.preserveFocus ?? false }, …)`; existing panel → `current.reveal(opts)` (forward the object as-is, never rebuild it with a possibly-`undefined` key); `wrapWebviewPanel`'s reveal → `panel.reveal(undefined, opts?.preserveFocus ?? false)`.
- `CHAT_ROOT`: `#attach-row` becomes `<div id="suggest-mount"></div><div id="attach-mount"></div><button …Attach…>`; a `<div id="mention-mount"></div>` is added inside `#footer` between `#attach-row` and `#input-form` (the dropdown renders there, positioned to open **upward** over the transcript — the footer sits at the bottom of the viewport, so there is no "below" case).

- [ ] **Step 1: Write the failing tests** — `createOrReveal({ preserveFocus: true })` on a fresh factory passes `{ viewColumn: <Beside>, preserveFocus: true }`; on an existing panel calls its reveal with `(undefined, true)`; the HTML contains `id="suggest-mount"` before `id="attach-mount"`, and `id="mention-mount"` before `id="input-form"`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** + typecheck — PASS.
- [ ] **Step 5: Commit** `feat(ask): chat panel can reveal without taking focus`.

### Task 5: `attach-entry.ts` — the shared attach path and the host side of every entry point

**Files:**
- Modify: `src/chat/chat-protocol.ts` (the wire types below go here **first**, so the webview and the host share them and `chat-protocol.ts` never imports host code)
- Create: `src/chat/attach-entry.ts`
- Test: `test/unit/chat-attach-entry.test.ts`

**Interfaces:**
- Consumes: Task 1 (`rankFileCandidates`, limits, `MENTION_KEY_RE`), Task 2 (`checkDropUri`, `describeSkips`, `DropSkip`), Task 3 (`attach(): boolean`), `isSecretPath` (`src/scm/diff.ts`), `IndexItem` (`src/sidebar/index.ts` — its `itemType` is `NimbusItem["itemType"]`, an open `string`, so a `string` assigns directly; omit the key when absent), `Logger`.
- Produces, in `chat-protocol.ts`:

```ts
export type MentionItem = { key: string; kind: "file" | "index"; label: string; description: string }; // description "" for a file, "service · itemType" (or service) for index
export type IndexState = "ok" | "unavailable" | "skipped";
// ExtensionToWebview gains:
//   { type: "mentionResults"; seq: number; items: MentionItem[]; indexState: IndexState }
//   { type: "suggestion"; gen: number; chip?: { label: string } }
// WebviewToExtension gains:
//   { type: "mentionQuery"; seq: number; query: string } | { type: "mentionPick"; key: string }
//   { type: "acceptSuggestion"; gen: number } | { type: "dropFiles"; uris: string[] }
```

- Produces, in `attach-entry.ts`:

```ts
export type AttachFileResult = "attached" | "duplicate" | "secret-target" | "outside" | "unresolved" | "no-folder" | "folder" | "no-controller";
export interface ControllerLike { attach(a: Attachment): boolean; attachments(): readonly Attachment[] }
export type DropEntry = { scheme: string; authority: string; fsPath: string } | "invalid";
export type IndexHit = { indexPrimaryKey: string; name: string; service: string; itemType?: string; url?: string; semanticSnippet?: string };

export interface AttachEntryDeps {
  root(): string | undefined;                                   // folder 0 fsPath
  realpath(p: string): Promise<string | undefined>;             // undefined on any error
  isDirectory(p: string): Promise<boolean>;                     // false on any error
  listFiles(): Promise<string[]>;                               // absolute paths (all folders; attach-entry keeps folder 0's)
  cacheFile(repoRelative: string): Promise<void>;
  controller(): ControllerLike | undefined;                     // ensureChatController(); undefined = can't attach (it already told the user)
  attachedPaths(): readonly string[];                           // current controller's file paths, [] if no panel; never creates one
  reveal(opts?: { preserveFocus?: boolean }): void;
  attachIndexItem(item: IndexItem, snippet: string): Promise<void>;
  searchRanked(query: string, limit: number): Promise<readonly IndexHit[] | undefined>; // undefined = disconnected
  post(msg: Extract<ExtensionToWebview, { type: "mentionResults" | "suggestion" }>): void;
  warn(message: string): void;
  info(message: string): void;
  log: Logger;
  now(): number;
}

export interface AttachEntry {
  attachFilePath(absPath: string, ctl?: ControllerLike): Promise<AttachFileResult>;
  mentionQuery(seq: number, query: string): Promise<void>;
  mentionPick(key: string): Promise<void>;
  setActiveEditor(absPath: string): void;     // calls postSuggestion(); a path outside root clears the suggestion
  documentClosed(absPath: string): void;      // clears and posts if it was the tracked one
  postSuggestion(): void;
  acceptSuggestion(gen: number): Promise<void>;
  dropFiles(entries: readonly DropEntry[]): Promise<void>;
  reset(): void;
}
export function createAttachEntry(deps: AttachEntryDeps): AttachEntry;
```

`attachFilePath(abs, ctl?)` — in this order, touching the disk only from step 3 (this replaces the spec's use of `resolveContained`, which cannot tell a secret-*named* file from a link *to* a secret):
1. `root()` undefined → `"no-folder"`.
2. `ctl ?? controller()` undefined → `"no-controller"` (no read).
3. `realRoot = realpath(root)`, `target = realpath(abs)`; either undefined → `"unresolved"`.
4. `realRel = relative(realRoot, target)`; `""`, `".."`, starts with `../` (either separator) or absolute → `"outside"` — except `""` (the root itself) → `"folder"`.
5. `isDirectory(target)` → `"folder"`.
6. `lexRel = relative(root, abs)`. If `isSecretPath(realRel)` and **not** `isSecretPath(lexRel)` → a link with an innocent name to a secret: `warn('Nimbus: "<lexRel>" points to a file that may hold a secret and was not attached.')`, `"secret-target"`.
7. `rel = realRel` with `/` separators. Already attached as a `file` with `path === rel` → `reveal()`, `"duplicate"`.
8. `isSecretPath(rel)` → no `cacheFile` (the assembler refuses it: `possible secret · not sent`); else `await cacheFile(rel)`. Then `ctl.attach({ kind: "file", path: rel })`, `reveal()`, `"attached"`.

Other behaviour the tests pin (spec §1–§4):
- `mentionQuery`: ignore `seq` lower than the highest seen, or `query.length > 200`; file rows from `listFiles()` cached for 30 s (`now()`), kept only when lexically inside `root()` and converted to repo-relative `/` paths, ranked by `rankFileCandidates(paths, query, 8, activeRel)`; no root → no file rows. Index rows only when `query.length >= 2` and `searchRanked` resolves non-undefined, first 5; `indexState` `"skipped"` / `"unavailable"` (undefined, or a throw logged at warn) / `"ok"`. After the awaits, post and store the set **only if `seq` is still the highest**. Keys `m<seq>:<n>`.
- `mentionPick`: key must match `MENTION_KEY_RE` and exist in the stored set; file → `attachFilePath(join(root, rel))`; index → `attachIndexItem({ id, name, service, ...(itemType ? { itemType } : {}), ...(url ? { url } : {}) }, semanticSnippet ?? "")`.
- Suggestion: label = the tracked file's repo-relative path; `postSuggestion` increments `gen` and omits `chip` when none tracked or when `attachedPaths()` contains that path (`attachedPaths` reads the current controller's `file` attachments without creating a panel — `[]` when there is none). `acceptSuggestion(gen)`: stale `gen` → attach nothing, `postSuggestion()`; current → `attachFilePath(tracked)`.
- `dropFiles`: entries are at most 20 (the extension truncates); `"invalid"` → skip reason `"not-file"`; `checkDropUri`; then **one** `controller()` call for the batch (undefined → stop); `attachFilePath(fsPath, ctl)`; map results `outside|unresolved` → `"outside"`, `folder` → `"folder"`, `secret-target` → `"secret"` (warned already, not counted twice: exclude it from the summary), `duplicate` → not a skip; `describeSkips` → `info` once if any.
- `reset`: clears the stored mention set and the highest-seq counter.


- [ ] **Step 1: Write the failing tests** (fakes for every dep; one `describe` per method). By name: `attachFilePath refuses a symlink whose target is outside the root`, `attachFilePath refuses a link with an innocent name to a secret and warns`, `attachFilePath attaches a secret-named regular file without reading it`, `attachFilePath is a no-op for an already-attached path but still reveals`, `attachFilePath resolves a drive-letter case mismatch` (the realpath fake upper-cases the drive), `attachFilePath with no folder attaches nothing`, `attachFilePath with no controller never reads`, `attachFilePath on the root itself or a directory returns folder without reading`, `mentionQuery skips the index under 2 chars`, `mentionQuery reports unavailable when disconnected and when searchRanked throws`, `mentionQuery keeps only folder-0 files`, `a slower older mentionQuery neither posts nor replaces the newer set`, `mentionPick ignores a key from a superseded seq`, `mentionPick rejects a malformed key`, `mention of a secret file never calls cacheFile`, `index mention carries service · itemType description and omits absent keys`, `suggestion clears for a file outside the root`, `suggestion clears when its document closes`, `suggestion omitted when already attached`, `acceptSuggestion with a stale gen attaches nothing and re-posts`, `dropFiles skips invalid, remote, non-file, outside and folder entries and reports once`, `dropFiles asks for the controller once`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/chat-attach-entry.test.ts` — FAIL.
- [ ] **Step 3: Implement** the protocol types, then `createAttachEntry`. Every index read (`parts[n]`, `.at(-1)`) is narrowed, no `!`.
- [ ] **Step 4: Run** + typecheck + lint — PASS.
- [ ] **Step 5: Commit** `feat(ask): shared attach path and the host side of mentions, suggestion and drop`.

### Task 6: Shim, stub and `extension.ts` wiring

**Files:**
- Modify: `src/vscode-shim.ts`, `test/unit/vscode-stub.ts`, `src/extension.ts` (`ActivateDeps` ~L201-237; attach section ~L485-870; `handleWebviewMessage` ~L871; every `newConversation(` / `resume(` call site — grep for them, at least `nimbus.newConversation`, `nimbus.openSession` ~L2515 and `nimbus.openAgentChat` ~L2381), `test/unit/extension.test.ts` (fake deps ~L340-540)
- Test: `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: Tasks 3, 4, 5.
- Produces:
  - `ActivateDeps.fs?: { realpath(p: string): Promise<string | undefined>; isDirectory(p: string): Promise<boolean> }` — defaults wrap `node:fs/promises` `realpath` / `stat` and return `undefined` / `false` on error. `extension.test.ts`'s fake deps supply an in-memory version (realpath = identity for known paths, so existing picker tests keep passing).
  - Shim: `WorkspaceApi.onDidCloseTextDocument?(l: (d: { uri: { fsPath: string; scheme: string } }) => void): DisposableLike` (optional, like any addition older fakes lack). **No** `findFiles` widening, **no** `RelativePattern`, **no** file watcher: `listFiles` calls the existing `findFiles("**/*", EXCLUDE, 5000)` and attach-entry filters to folder 0; the 30 s TTL is the only refresh (the spec left watcher-vs-TTL to the builder).
  - Stub: `Uri.parse(value, strict?)` returns `{ scheme, authority, path, fsPath, query, fragment, toString }` and throws on a strict parse of a scheme-less string; `ThemeIcon` class (`constructor(public id: string)`); `createQuickPick()` fakes gain `onDidTriggerItemButton` (Task 7 uses it; add here so both tasks' fakes agree).
  - `extension.ts`: `ensureChatController(opts?: { preserveFocus?: boolean })` passes `opts` to `createOrReveal`. One `createAttachEntry` instance. The active editor is read as `editor.document.fileName` when `editor.document.uri.scheme === "file"` (`TextEditorLike.document.uri` has no `fsPath`), seeded once at activation and on `onDidChangeActiveTextEditor` (the listener reads `deps.window.activeTextEditor`; `undefined` ignored). The picker's file pick keeps the absolute `f.fsPath` and calls `attachEntry.attachFilePath(abs)` (its `reveal` now comes from attach-entry). `attachIndexItem(ctl, item, known, opts?: { preserveFocus?: boolean })`: checks `ctl.attachments()` for the same `itemId` **before** the snippet lookup (duplicate → reveal only, no RPC), passes `opts` to `reveal`. Messages: `mentionQuery` (`seq` finite integer ≥ 0, `query` string — else ignored), `mentionPick` (string), `acceptSuggestion` (`gen` finite integer), `dropFiles` (non-array → ignored; take the first 20; an element that is not a string, longer than 2,048, or whose `vscode.Uri.parse(s, true)` throws → `"invalid"`). `ready` also calls `postSuggestion()`. Controller `onAttachmentsChanged` → `postSuggestion()`. Panel dispose, New Conversation, open session (resume) and open agent chat → `attachEntry.reset()`.

- [ ] **Step 1: Write the failing tests** in `extension.test.ts`: `mentionQuery message posts mentionResults`, `mentionQuery with a non-integer seq is ignored`, `mentionPick message attaches the picked file`, `acceptSuggestion message attaches the active file`, `dropFiles with a malformed URI does not throw and attaches the valid ones`, `dropFiles with 25 entries handles 20`, `ready posts a suggestion for the active file`, `attach picker picks the same file twice: one chip`, `attaching an already-attached index item makes no searchRanked call`, `New Conversation and open session reset mention keys`, and one table test **`every attach entry point reaches the shared path`** — picker file, `@` file, suggestion and drop all call the fake `fs.realpath` (i.e. went through `attachFilePath`), and picker index, `@` index and the search button all go through `attachIndexItem` (observe its dedup: a second attach of the same item from a different entry point yields one chip). Update existing picker tests whose expectations change.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full `bun run test`, typecheck, lint — PASS.
- [ ] **Step 5: Commit** `feat(ask): wire mentions, suggestion and drop into the extension`.

### Task 7: *Attach to Ask* on Search results

**Files:**
- Modify: `src/search.ts` (`RankedResult`, `parseRankedItem`, `SearchPick`, `rankedResultToPick`, `statusPick`), `src/vscode-shim.ts` (`QuickPickItemLike.buttons?`, `QuickPickLike.onDidTriggerItemButton`), `src/extension.ts` (`runSearch` ~L1888), `test/unit/extension.test.ts` (`makeFakeQuickPick` ~L449 gets `onDidTriggerItemButton` and a way to fire it)
- Test: `test/unit/search.test.ts`, `test/unit/extension.test.ts`

**Interfaces:**
- Produces: `RankedResult.id?: string` (from `indexPrimaryKey`), `RankedResult.rawSnippet?: string` (un-normalized `semanticSnippet`); `SearchPick.canAttach?: true` (present only when `id` is present; never on `statusPick`), `SearchPick.result?: RankedResult`, `SearchPick.buttons?: ReadonlyArray<{ iconPath: unknown; tooltip?: string }>` (set by `extension.ts`, not `search.ts`). `QuickPickItemLike.buttons?` with the same type; `QuickPickLike.onDidTriggerItemButton(cb: (e: { item: T; button: unknown }) => void): DisposableLike`. In `runSearch`, picks with `canAttach` get `buttons: [{ iconPath: new vscode.ThemeIcon("add"), tooltip: "Attach to Ask" }]`; the handler calls `ensureChatController({ preserveFocus: true })`, builds the `IndexItem` (omitting absent keys) and calls `attachIndexItem(ctl, item, result.rawSnippet ?? "", { preserveFocus: true })`. It never hides the pick.

- [ ] **Step 1: Write the failing tests** — `parseRankedItem keeps indexPrimaryKey as id and the raw snippet`, `id-less picks and status picks have no canAttach`; extension: `search item button attaches the row and does not hide the pick`, `search item button opens the panel with preserveFocus`, `Find related rows carry the button too`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite + typecheck + lint — PASS.
- [ ] **Step 5: Commit** `feat(search): Attach to Ask button on results`.

### Task 8: Webview — dropdown, suggestion chip, drop

**Files:**
- Modify: `src/chat/webview/render.ts`, `src/chat/webview/main.ts`, `src/chat/webview/styles.css`
- Test: `test/unit/webview-render.test.ts`, `test/unit/webview-interactions.test.ts` (jsdom; `CHAT_SHELL` already updated in Task 4)

**Interfaces:**
- Consumes: Task 1 (`findMentionQuery` — pure, safe to bundle into the webview), Task 2 (`parseDroppedUris`), Task 4 (mounts), Task 5 (protocol types).
- Produces: `renderMentionList(items: readonly MentionItem[], indexState: IndexState, activeIndex: number): string` — `<ul role="listbox" id="mention-list">`; file rows first; a `from index` separator `<li role="presentation">` when there are index rows **or** `indexState === "unavailable"`; index rows; an inert `Index unavailable` row when unavailable; when `items` is empty and `indexState !== "unavailable"`, one inert `No matches` row. Selectable rows: `role="option"` `id="mention-opt-<n>"` `data-key`; `aria-selected="true"` on `activeIndex`; inert rows: no `data-key`, `aria-disabled="true"`. `renderSuggestion(chip: { label: string } | undefined): string` — `""` for undefined, else `<button type="button" class="chip-suggest" title="Attach this file">+ <label></button>`. Both `escapeHtml` + `DOMPurify.sanitize`.

Behaviour: on textarea `input` / `keyup` (non-navigation keys) / `click`, run `findMentionQuery(value, selectionStart)`; active and `start` not dismissed → debounce 120 ms, post `mentionQuery { seq: ++seq, query }`; inactive → close. Render a `mentionResults` into `#mention-mount` only if its `seq ≥` the last rendered and the trigger is still active. Keydown while open: ↑/↓ move among selectable rows (wrap); Enter/Tab with a selectable highlighted row → `preventDefault`, splice out `value.slice(start, caret)`, caret to `start`, post `mentionPick { key }`, close; Enter/Tab otherwise → untouched default; Esc → `preventDefault`, close, dismissed = `start` (cleared when the trigger becomes inactive or a different `start` appears); Ctrl/Cmd+Enter → close, then the existing submit. Row `mousedown` → `preventDefault()` + accept. Textarea `blur` → close. Textarea ARIA: `aria-autocomplete="list"`, `aria-controls="mention-list"`, `aria-expanded` true/false, `aria-activedescendant` set/removed. On `reset`: close the dropdown, clear the timer, `lastRenderedSeq`, dismissed state, suggestion. `suggestion` → `#suggest-mount.innerHTML = renderSuggestion(chip)`, remember `gen`; click on `.chip-suggest` → `acceptSuggestion { gen }`. Drop on `#footer`: `dragenter` depth+1 / `dragleave` depth−1 toggling `.drop-hover` (CSS shows "Drop to attach"); `dragover` and `drop` `preventDefault()` (the textarea included); `drop` reads `text/uri-list`, else `application/vnd.code.uri-list`, `parseDroppedUris`, posts `dropFiles { uris }` when non-empty, resets depth.

- [ ] **Step 1: Write the failing tests** — render: escaping (`<img src=x onerror=1>` label rendered inert), separator when index rows exist and when unavailable, not otherwise; inert rows lack `data-key`; `No matches` only when empty and not unavailable; `renderSuggestion(undefined) === ""`. Interactions: `typing @at posts mentionQuery after the debounce`, `email address posts nothing`, `ArrowDown+Enter posts mentionPick and removes @at from the text`, `Enter with only inert rows inserts a newline` (event not default-prevented, nothing posted), `Esc dismisses until a new @`, `stale mentionResults (lower seq) is ignored`, `Ctrl+Enter submits and does not pick`, `mousedown on a row picks without blurring`, `reset closes an open dropdown`, `suggestion click posts acceptSuggestion with its gen`, `drop with a uri-list posts dropFiles and leaves the textarea unchanged`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** + styles (`--vscode-editorSuggestWidget-background/-border/-selectedBackground` for the list, `--vscode-focusBorder` for the drop outline, a dashed border and reduced opacity for `.chip-suggest`).
- [ ] **Step 4: Run** full suite, typecheck, lint, `bun run build`, `bun run check-bundle` — PASS.
- [ ] **Step 5: Commit** `feat(ask): @-mention dropdown, suggested chip and drop in the composer`.

### Task 9: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Ask paragraph: the four entry points, `attach-entry.ts` in *Layout*, the `#suggest-mount`), `docs/architecture.md` (new subsection under the Ask/attachments section: mention keys resolved host-side per latest seq; `attachFilePath` realpath containment now shared with the picker; dedup; the drop trust boundary and that Shift behaviour is decided in the F5 round), `README.md` (feature list), `docs/ROADMAP.md` (remove *Faster attaching*; keep "whether a `from index` chip should say how stale the indexed snippet is" as its own Phase 2 line), `docs/development.md` (*Real-editor checks still open*: `@` dropdown in VS Code and Antigravity, drop with/without Shift and the hint text, search button keeps the pick open including first panel creation, suggestion after closing the last editor, Windows drive-letter case).

- [ ] **Step 1: Edit the docs.**
- [ ] **Step 2: Run the full gate:** `bun run test && bun run typecheck && bun run lint && bun run check-settings-docs && bun run build && bun run check-bundle && bun run check-vsix-contents` — all PASS.
- [ ] **Step 3: Commit** `docs: faster attaching`.
