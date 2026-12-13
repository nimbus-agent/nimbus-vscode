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
- Mention file cap **5,000**; file rows **8**; index rows **5**; index lookups only at query length **≥ 2**; mention debounce ~**120 ms**; file-list TTL **30 s**; drop max **20** URIs; `query` ≤ **200** chars; each URI ≤ **2,048** chars; key format `/^m\d+:\d+$/`.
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
2. **The same file attached twice from two entry points** (picker then `@`, or drop then suggestion) — expect one chip (Task 3 controller dedup + Task 5 test `attachFilePath is a no-op for an already-attached path`).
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
- Modify: `src/chat/chat-controller.ts` (deps interface ~L36-46; `attach`/`detach`/`newConversation`/`resume` ~L340-385)
- Test: `test/unit/chat-attachment-controller.test.ts`

**Interfaces:**
- Produces: `ChatControllerDeps.onAttachmentsChanged?: () => void`; `ChatController.attach(a): boolean` — returns `false` (and changes nothing, posts nothing) when `a` is a `file` whose `path` equals an attached `file`'s, or an `index` whose `itemId` equals an attached `index`'s; `true` otherwise. Selections always attach.

- [ ] **Step 1: Write the failing tests** — `attach file twice → one chip, second returns false`; `attach index same itemId twice → one`; `two identical selections → two`; `onAttachmentsChanged fires on attach, detach, newConversation, resume; not on a deduped attach`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Existing callers that ignore the return value keep compiling.
- [ ] **Step 4: Run** the controller suites + `bun run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(ask): deduplicate attachments, notify on change`.

### Task 4: Panel seam — `preserveFocus` and the suggestion mount

**Files:**
- Modify: `src/chat/chat-panel.ts` (`ChatPanel.reveal`, `ChatPanelFactory.createOrReveal`, `createNoopChatPanel`), `src/chat/real-chat-panel.ts` (`createWebviewPanel` call, `wrapWebviewPanel` reveal, `CHAT_ROOT`)
- Test: `test/unit/chat-panel.test.ts`

**Interfaces:**
- Produces: `ChatPanel.reveal(opts?: { preserveFocus?: boolean }): void`; `ChatPanelFactory.createOrReveal(opts?: { preserveFocus?: boolean }): ChatPanel`. Real adapter: `createWebviewPanel("nimbus.chat", "Nimbus", { viewColumn: vscode.ViewColumn.Beside, preserveFocus: opts?.preserveFocus ?? false }, …)` and `panel.reveal(undefined, opts?.preserveFocus ?? false)`. `CHAT_ROOT`'s `#attach-row` becomes `<div id="suggest-mount"></div><div id="attach-mount"></div><button …>` in that order.

- [ ] **Step 1: Write the failing test** — the stubbed `vscode.window.createWebviewPanel` receives `{ viewColumn: <Beside>, preserveFocus: true }` when `createOrReveal({ preserveFocus: true })`; the rendered HTML contains `id="suggest-mount"` before `id="attach-mount"`. Extend `test/unit/vscode-stub.ts` if `createWebviewPanel`/`ViewColumn` need it.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** + typecheck — PASS.
- [ ] **Step 5: Commit** `feat(ask): chat panel can reveal without taking focus`.

### Task 5: `attach-entry.ts` — the shared attach path and the host side of every entry point

**Files:**
- Create: `src/chat/attach-entry.ts`
- Test: `test/unit/chat-attach-entry.test.ts`

**Interfaces:**
- Consumes: Task 1 (`findMentionQuery` not needed host-side; `rankFileCandidates`, limits, `MENTION_KEY_RE`), Task 2 (`checkDropUri`, `describeSkips`, `DropSkip`), Task 3 (`attach(): boolean`), `resolveContained` from `src/scm/contain-path.ts`, `isSecretPath` from `src/scm/diff.ts`, `toRepoRelative` / `redactPath` as needed, `IndexItem` from `src/sidebar/index.ts`.
- Produces:

```ts
export type MentionItem = { key: string; kind: "file" | "index"; label: string; description: string };
export type MentionResults = { type: "mentionResults"; seq: number; items: MentionItem[]; indexState: "ok" | "unavailable" | "skipped" };
export type SuggestionMsg = { type: "suggestion"; gen: number; chip?: { label: string } };
export type AttachFileResult = "attached" | "duplicate" | "secret-target" | "outside" | "unresolved" | "no-folder" | "folder";

export interface AttachEntryDeps {
  root(): string | undefined;                       // folder 0 fsPath
  realpath(p: string): Promise<string | undefined>;
  isDirectory(p: string): Promise<boolean>;         // false on any error
  listFiles(): Promise<string[]>;                   // absolute paths, folder 0, exclude glob, cap 5,000
  cacheFile(repoRelative: string): Promise<void>;
  attach(a: Attachment): boolean;                   // the controller's (Task 3); attach-entry must ensure a controller exists via this dep
  attachedFilePaths(): readonly string[];
  attachIndexItem(item: IndexItem, snippet: string): Promise<void>;
  searchRanked(query: string, limit: number): Promise<ReadonlyArray<{ indexPrimaryKey: string; name: string; service: string; itemType?: string; url?: string; semanticSnippet?: string }>> | undefined; // undefined = disconnected
  post(msg: MentionResults | SuggestionMsg): void;
  warn(message: string): void;                      // user-facing warning
  info(message: string): void;                      // user-facing info
  log: Logger;
  now(): number;
}

export interface AttachEntry {
  attachFilePath(absPath: string): Promise<AttachFileResult>;
  mentionQuery(seq: number, query: string): Promise<void>;
  mentionPick(key: string): Promise<void>;
  setActiveEditor(absPath: string | undefined): void;   // undefined ignored
  documentClosed(absPath: string): void;
  postSuggestion(): void;
  acceptSuggestion(gen: number): Promise<void>;
  dropFiles(uris: ReadonlyArray<{ scheme: string; authority: string; fsPath: string }>): Promise<void>;
  invalidateFiles(): void;                              // watcher hook
  reset(): void;                                        // panel dispose / new conversation
}
export function createAttachEntry(deps: AttachEntryDeps): AttachEntry;
```

Behaviour the tests pin (spec §1–§4):
- `attachFilePath`: steps 1–5 of the spec, in order. Secret *target* → `warn("Nimbus: \"<rel>\" looks like it may hold a secret and was not attached.")`, returns `"secret-target"`. A secret-*named* path (not a symlink) still attaches without `cacheFile` (refused chip). `isDirectory` → `"folder"`. Relative path from `relative(realRoot, target)` with `/` separators.
- `mentionQuery`: ignores `seq` lower than the highest seen; ignores `query.length > 200`; file rows from the cached `listFiles()` (refreshed when older than 30 s or after `invalidateFiles()`), converted repo-relative, ranked with `rankFileCandidates(…, 8, activeRel)`; index rows only when `query.length >= 2`, `searchRanked` returns non-undefined, limited to 5; `indexState` `"skipped"` (< 2 chars), `"unavailable"` (disconnected or throw, logged warn), `"ok"`. Posts only if `seq` is still the highest after the awaits. Keys `m<seq>:<n>`.
- `mentionPick`: key must match `MENTION_KEY_RE` and belong to the stored set; file → `attachFilePath(abs)`; index → `attachIndexItem(item, rawSnippet ?? "")` with `itemType` narrowed as the Index view's parser does.
- Suggestion: tracked path only if inside `root()`; `documentClosed` for it clears; `postSuggestion` increments `gen`, omits `chip` when none or already in `attachedFilePaths()`; `acceptSuggestion(gen)` with a stale `gen` attaches nothing and re-posts.
- `dropFiles`: truncate to 20 (log), `checkDropUri` each, then `attachFilePath`; collect skips; `describeSkips` → `info` once if any.
- `reset`: clears the stored mention set and the highest-seq counter.

- [ ] **Step 1: Write the failing tests** (fakes for every dep; one `describe` per method). Must include, by name: `attachFilePath refuses a symlink whose target is outside the root`, `attachFilePath refuses a symlink to a secret target and warns`, `attachFilePath attaches a secret-named file without reading it`, `attachFilePath is a no-op for an already-attached path`, `attachFilePath resolves a drive-letter case mismatch` (realpath fake lower-cases), `attachFilePath with no folder attaches nothing`, `mentionQuery skips the index under 2 chars`, `mentionQuery reports unavailable when disconnected and when searchRanked throws`, `a slower older mentionQuery neither posts nor replaces the newer set`, `mentionPick ignores a key from a superseded seq`, `mentionPick rejects a malformed key`, `mention via @ of a secret file never calls cacheFile`, `suggestion ignores undefined and files outside the root`, `suggestion clears when its document closes`, `suggestion omitted when already attached`, `acceptSuggestion with a stale gen attaches nothing and re-posts`, `dropFiles skips remote, non-file, outside, folder and reports once`, `dropFiles truncates to 20`.
- [ ] **Step 2: Run** `bunx vitest run test/unit/chat-attach-entry.test.ts` — FAIL.
- [ ] **Step 3: Implement** `createAttachEntry`.
- [ ] **Step 4: Run** + typecheck + lint — PASS.
- [ ] **Step 5: Commit** `feat(ask): shared attach path and the host side of mentions, suggestion and drop`.

### Task 6: Protocol, shim and `extension.ts` wiring

**Files:**
- Modify: `src/chat/chat-protocol.ts`, `src/vscode-shim.ts`, `test/unit/vscode-stub.ts`, `src/extension.ts` (attach section ~L485-870; `handleWebviewMessage` ~L871; editor listeners), `test/unit/extension.test.ts` (fake deps ~L340-540)
- Test: `test/unit/extension.test.ts`

**Interfaces:**
- Consumes: Task 3, 4, 5.
- Produces:
  - Protocol per the spec's *Protocol summary* (types reuse `MentionResults`/`SuggestionMsg` shapes from Task 5).
  - Shim: `WindowApi.onDidChangeActiveTextEditor(listener: (e: TextEditorLike | undefined) => void)` (widened; existing listeners ignore the arg), `WorkspaceApi.onDidCloseTextDocument(l: (d: { uri: { fsPath: string; scheme: string } }) => void): DisposableLike`, `WorkspaceApi.findFiles(include: string | object, …)` (the real `RelativePattern` is built in `extension.ts`), `WorkspaceApi.createFileSystemWatcher?(pattern: object): { onDidCreate(l: () => void): DisposableLike; onDidDelete(l: () => void): DisposableLike; dispose(): void }` (optional so older fakes compile).
  - `extension.ts`: one `createAttachEntry` instance, deps wired (`realpath` via `nodeRealpath` returning `undefined` on error, `isDirectory` via `node:fs/promises` `stat`, `listFiles` via `findFiles(new vscode.RelativePattern(folder0.uri, "**/*"), EXCLUDE, 5000)` — log once at info when exactly 5,000 come back, `searchRanked` returning `undefined` when `nimbus()` is undefined, `post` to the current panel). The picker's file branch calls `attachEntry.attachFilePath(f.fsPath)` (keep the absolute path on the pick item). `attachIndexItem` gains `opts?: { preserveFocus?: boolean }`, an `itemId` dedup (via `attach()`'s return), and passes the option to `reveal`. Messages: `mentionQuery` (validate `seq` finite int ≥ 0, `query` string), `mentionPick` (key string), `acceptSuggestion` (gen finite int), `dropFiles` (array of ≤ 20 strings ≤ 2,048 chars, each parsed `vscode.Uri.parse(s, true)` inside try/catch, mapped to `{ scheme, authority, fsPath }`). `ready` also calls `postSuggestion()`. Controller `onAttachmentsChanged` → `postSuggestion()`. Panel dispose and New Conversation → `attachEntry.reset()`. Active-editor listener: `file:` scheme only → `setActiveEditor(fsPath)`; seeded once at activation. File watcher on folder 0 → `invalidateFiles()`, disposed via `ctx.subscriptions`.

- [ ] **Step 1: Write the failing tests** in `extension.test.ts`: `mentionQuery message posts mentionResults`, `mentionQuery with a non-integer seq is ignored`, `dropFiles with a malformed URI does not throw and attaches the valid ones`, `dropFiles with 25 entries handles 20`, `ready posts a suggestion for the active file`, `attach picker attaches through attachFilePath (duplicate pick yields one chip)`, `New Conversation resets mention keys`. Update existing picker tests whose expectations change (absolute path on pick item; `findFiles` for the picker is unchanged — still `"**/*"`, 200).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full `bun run test`, typecheck, lint — PASS.
- [ ] **Step 5: Commit** `feat(ask): wire mentions, suggestion and drop into the extension`.

### Task 7: *Attach to Ask* on Search results

**Files:**
- Modify: `src/search.ts` (`RankedResult`, `parseRankedItem`, `SearchPick`, `rankedResultToPick`), `src/vscode-shim.ts` (`QuickPickItemLike.buttons?`, `QuickPickLike.onDidTriggerItemButton`), `test/unit/vscode-stub.ts`, `src/extension.ts` (`runSearch` ~L1888)
- Test: `test/unit/search.test.ts`, `test/unit/extension.test.ts`

**Interfaces:**
- Produces: `RankedResult.id?: string` (from `indexPrimaryKey`), `RankedResult.rawSnippet?: string` (un-normalized `semanticSnippet`); `SearchPick.canAttach: boolean` (true iff `id` present and not a status row), `SearchPick.result?: RankedResult`. `QuickPickItemLike.buttons?: ReadonlyArray<{ iconPath: unknown; tooltip?: string }>`; `QuickPickLike.onDidTriggerItemButton(cb: (e: { item: T; button: unknown }) => void): DisposableLike`. In `runSearch`, picks with `canAttach` get `buttons: [{ iconPath: new vscode.ThemeIcon("add"), tooltip: "Attach to Ask" }]`; the handler builds an `IndexItem` (narrowed `itemType`) and calls `attachIndexItem(ctl, item, rawSnippet ?? "", { preserveFocus: true })` after `ensureChatController` — the latter via `createOrReveal({ preserveFocus: true })` when no panel exists. The pick stays open.

- [ ] **Step 1: Write the failing tests** — `parseRankedItem keeps indexPrimaryKey as id and the raw snippet`, `status picks and id-less picks have canAttach false`; in extension tests: `search item button attaches the row and does not hide the pick`, `search item button reveals the panel with preserveFocus`, `Find related rows carry the button too`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** full suite + typecheck + lint — PASS.
- [ ] **Step 5: Commit** `feat(search): Attach to Ask button on results`.

### Task 8: Webview — dropdown, suggestion chip, drop

**Files:**
- Modify: `src/chat/webview/render.ts`, `src/chat/webview/main.ts`, `src/chat/webview/styles.css`
- Test: `test/unit/webview-render.test.ts`, `test/unit/webview-interactions.test.ts` (jsdom)

**Interfaces:**
- Consumes: Task 1 (`findMentionQuery` — imported into the webview bundle; it is pure), Task 2 (`parseDroppedUris`, `DROP_MAX`), protocol from Task 6.
- Produces: `renderMentionList(items: readonly MentionItem[], indexState: MentionResults["indexState"], activeIndex: number): string` (`role="listbox"` `id="mention-list"`, rows `role="option"` `id="mention-opt-<n>"` `data-key`, inert rows have no `data-key` and `aria-disabled="true"`, a `from index` separator before index rows, "No matches" when `items` is empty, "Index unavailable" row when `indexState === "unavailable"`); `renderSuggestion(chip: { label: string } | undefined): string` (`""` when undefined; a `button.chip-suggest` with `title="Attach this file"` showing `+ <label>`). Both escape + `DOMPurify.sanitize`.

Behaviour (spec §1, §2, §4): on `input`/`keyup`/`click` in the textarea run `findMentionQuery(value, selectionStart)`; when active and not dismissed for that `start`, debounce 120 ms and post `mentionQuery { seq: ++seq, query }`; render `mentionResults` only if `seq ≥` last rendered; ↑/↓ cycle selectable rows; Enter/Tab with a highlighted selectable row → splice out `@query` (from `start` to caret), set caret at `start`, post `mentionPick { key }`, close; Enter/Tab with none → default behaviour; Esc → close and remember `start` as dismissed; Ctrl/Cmd+Enter → close then submit as today; `mousedown` on a row → `preventDefault()` then accept; textarea `blur` → close. ARIA attributes on the textarea per spec. `suggestion` → `#suggest-mount.innerHTML = renderSuggestion(chip)`, remember `gen`; clicking `.chip-suggest` posts `acceptSuggestion { gen }`. Drop: `dragenter`/`dragover`/`dragleave`/`drop` on `#footer` with a depth counter adding `.drop-hover` (hint text "Drop to attach" via CSS `::after` or an element); `drop` → `preventDefault()`, read `text/uri-list` (fallback `application/vnd.code.uri-list`), `parseDroppedUris`, post `dropFiles { uris }` if non-empty.

- [ ] **Step 1: Write the failing tests** — render: escaping (`<img src=x>` label rendered inert), separator only when index rows exist, inert rows lack `data-key`, `renderSuggestion(undefined) === ""`. Interactions (jsdom, existing harness in `webview-interactions.test.ts`): `typing @at posts mentionQuery after the debounce`, `email address posts nothing`, `ArrowDown+Enter posts mentionPick and removes @at from the text`, `Enter with only inert rows inserts a newline` (no `preventDefault`, no post), `Esc dismisses until a new @`, `stale mentionResults (lower seq) is ignored`, `Ctrl+Enter submits and does not pick`, `mousedown on a row picks without blurring`, `suggestion click posts acceptSuggestion with its gen`, `drop with a uri-list posts dropFiles and does not change the textarea`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** + styles (theme variables: `--vscode-editorSuggestWidget-*` for the list, `--vscode-focusBorder` for the drop outline, dashed border for `.chip-suggest`).
- [ ] **Step 4: Run** full suite, typecheck, lint, `bun run build`, `bun run check-bundle` — PASS.
- [ ] **Step 5: Commit** `feat(ask): @-mention dropdown, suggested chip and drop in the composer`.

### Task 9: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (Ask paragraph: the four entry points, `attach-entry.ts` in *Layout*, the `#suggest-mount`), `docs/architecture.md` (new subsection under the Ask/attachments section: mention keys resolved host-side per latest seq; `attachFilePath` realpath containment now shared with the picker; dedup; the drop trust boundary and that Shift behaviour is decided in the F5 round), `README.md` (feature list), `docs/ROADMAP.md` (remove *Faster attaching*; keep "whether a `from index` chip should say how stale the indexed snippet is" as its own Phase 2 line), `docs/development.md` (*Real-editor checks still open*: `@` dropdown in VS Code and Antigravity, drop with/without Shift and the hint text, search button keeps the pick open including first panel creation, suggestion after closing the last editor, Windows drive-letter case).

- [ ] **Step 1: Edit the docs.**
- [ ] **Step 2: Run the full gate:** `bun run test && bun run typecheck && bun run lint && bun run check-settings-docs && bun run build && bun run check-bundle && bun run check-vsix-contents` — all PASS.
- [ ] **Step 3: Commit** `docs: faster attaching`.
