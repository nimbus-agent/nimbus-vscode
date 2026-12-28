# Real-editor checks still open

Part of [Development](./development.md).

Shipped surfaces whose real-editor pass left something unchecked. Unit tests
cover the logic; these are the cases only a running editor can answer. Moved
here from the roadmap, which now holds only work that is not built.

The round of 2026-12-14 ran in an Extension Development Host of **Antigravity
IDE** (a VS Code fork), not VS Code itself, against Gateway 12.7.4. Where an
item below says only "VS Code" is unchecked, that is why.

- **Ambient context panel.** The passes of 2026-08-17 and 2026-08-18 against
  Gateway 2.2.0 confirmed the panel's fixes. Not checked in a real editor:
  - multi-root windows;
  - a second repository opened mid-session;
  - focus surviving a re-render;
  - screen-reader announcements;
  - an unindexed repository;
  - commit invalidation;
  - Ctrl+A over a large file;
  - the selected text checked against the egress ledger;
  - Related refreshing on save.

  A profile carrying a layout stored by an earlier version can still show the
  view short. No manifest default can rewrite a stored layout, so the fix there
  is the user's: collapse the other views, or drag the sash. A fresh profile
  opens the view with room for every row, because that is VS Code's own default
  for a webview view placed first in its container.
- **Your branch.** The pass of 2026-12-08 against Gateway 12.3.0, on a
  GitHub fixture PR, drove the view's rows, the build status-bar item and its
  setting, *Sync Branch Now*, the walkthrough (stepping, the highlight, the
  two-part hover, handled marks and their re-opening, the drift note), and
  *Suggest a fix* / *Draft reply* through the `"review"` gate (the modal and
  *Show full text*, cancel, the fix diff, the draft buffer, *Copy and open on
  GitHub*). What it found and fixed is in [`your-branch.md`](./architecture/your-branch.md#the-real-editor-pass). A second pass
  that day drove the build-finished notification, the blame hover yielding on
  the step's line, and a secret, binary and symlinked file refusing. The round
  of 2026-12-14 against Gateway 12.7.4 drove the Phase 1 polish: no draft label
  on a non-draft PR, a handled mark dropping the count, the unsaved-edit drift
  note. A second pass that day converted a draft PR to ready: the draft label
  went after *Sync Branch Now*. On a GitLab remote the view resolves the repo
  and, with no merge request indexed, now says so in GitLab's words; on a
  Bitbucket remote it says no pull request is indexed. Not checked:
  - a GitLab or Bitbucket remote with an indexed merge or pull request;
  - a new reply on the forge re-opening a handled thread.
- **Draft Pull Request Description.** Not checked: whether a GitLab fork's
  merge request link lands on the right target project on a real fork. A
  Bitbucket fork's cross-repository link is a roadmap item, not a check.
- **Quick Ask as a diff.** The round of 2026-12-14 confirmed *Fix* opening a
  diff against the real file and writing nothing, *Fix* on a CRLF file
  diffing only the changed line, *Docstring* with no selection giving a
  whole-file diff that keeps every line of code, *Explain* with no code in its
  reply offering nothing, a custom question whose reply had code offering
  *Show as diff* — and an edit made before the click refusing it ("changed
  while Nimbus was answering") — and an untitled buffer opening the reply as
  text with a note saying why. Nothing here is left unchecked.
- **Ask Nimbus lens.** The round of 2026-12-14 confirmed a click attaching the
  right lines and found `export const f = () => …` getting no lens, closed on
  2026-12-20 (`arrow-const.ts`). The round of 2026-12-21 (Antigravity, demo
  Gateway) confirmed: lenses on `const`, `export const`, an `async` arrow and
  a generic `<T,>(x: T) => …` in a `.tsx` file; none on an object, a
  destructuring default, a getter, `useRef<{ focus: () => void }>`'s member,
  an `abstract` or `declare` field or a class expression's arrow field; one
  lens for `const a = () => 1, b = () => 2`; lenses on `handle = () => {}`,
  `@Input() h = async () => {}` and `{ onClick: () => {} }`; *Attach Enclosing
  Function to Ask* inside an async arrow const attaching its three lines; and,
  in a 9,000-line file, lenses at line 4,500 and one appearing on a line typed
  at the end. `const cb = useCallback(() => 2, [])` shows a lens, but it is the
  callback's: TypeScript reports the argument as a function of its own
  (`useCallback() callback`), and the click attaches it, not the `const`. That
  round found an interface's method signature lensed, now fixed (see
  [`asking.md`](./architecture/asking.md#the-ask-nimbus-lens), *Class fields*); `declare function` still gets one.
  Nothing else is left unchecked.
- **Faster attaching.** The round of 2026-12-14 drove the `@` dropdown, the
  suggested chip and Search's *Attach to Ask*, in Antigravity. Not yet
  checked:
  - the `@` dropdown in VS Code itself (keys, scrolling, focus staying in the
    textarea);
  - dropping files from the Explorer with and without Shift. The result
    decides the hint: reaching the panel without Shift → *Drop files here*;
    only with Shift → *Hold Shift to drop files here*; never → the drop
    handlers and the `dropFiles` message are removed, the finding goes in
    [`asking.md`](./architecture/asking.md#faster-attaching) and a roadmap note is left;
  - the Search *Attach to Ask* button keeping the Quick Pick open, including
    when the click is what creates the Ask panel;
  - the suggested chip after the last editor is closed (it should go);
  - Windows drive-letter case (`c:` against `C:`) in a dropped path, a mention
    and the suggestion;
  - pressing Enter while a newer mention query is still pending;
  - IME composition: Enter commits the composition and does not pick a row.
- **Search preview, filters and history.** The round of 2026-12-14 drove, in
  Antigravity, the filters, the preview following the highlight with the
  picker open, a saved search and *Attach to Ask*. Not yet checked:
  - any of it in VS Code itself;
  - the preview tab closing when the search is hidden, including when a hit
    was accepted (one with an https URL or no source as well as a file);
  - `workbench.editor.enablePreview: false` still yielding a single preview
    tab, and closing it on hide;
  - the Filter round-trip (hide, pick, re-open with the query and seen
    services and types intact) leaving the preview tab alone;
  - when a warning row leads the list, the top hit is not auto-previewed (the
    first active row is the warning, not a result).
- **Index view filters and paging.** The round of 2026-12-14 drove *Load more*
  and *Filter Index…*. Not yet checked:
  - *Load more* keeping expanded service groups expanded, and focus in place;
  - keyboard focus staying on the *Load more* row when it turns into
    *Loading more…*;
  - against a pre-12.3.0 Gateway, whether it honours the `services` / `types`
    / `sinceMs` / `untilMs` filters on `index.queryItems` (if it ignores them
    the view would say *Filtered:* over unfiltered rows);
  - the `Showing the first 100 items` note against a Gateway older than
    12.3.0;
  - Esc at any step of the *Filter Index…* picker keeping the loaded pages;
  - the transient *Failed to load index* row during *Reconnect*, and the view
    returning to page one afterwards.
- **Sessions.** The round of 2026-12-14 drove rename, pin, search, *Clear All*
  keeping a pin, and clear, and chat creating sessions. Export and resume
  could not be judged: Gateway 12.7.4 stores streamed replies empty (see
  [`asking.md`](./architecture/asking.md#sessions-name-pin-search-export-clear)). Not yet checked:
  - renaming or pinning a session created from the CLI shows the Gateway's
    refusal as an info message, in its own words, and refreshes the view;
  - clearing the session the chat panel is on while a reply is streaming stops
    the reply and leaves the panel on a new conversation, with nothing written
    back into the cleared session;
  - clear all during a new chat's first reply; close the panel mid-reply then
    clear — in both, the next turn must start a new session rather than write
    into a cleared one;
  - whether a truncated export (`hasMore`, more than 500 turns) holds the first
    or the latest turns — the *Incomplete* note should then say which.
- **Trust you can see.** The round of 2026-12-14 drove approval history,
  tool calls, *Verify Audit Chain*, the troubleshooter's index health, and the
  Egress view's newest rows and live append, and the status-bar badge moving
  on an append without a refresh. Not yet checked:
  - against an older Gateway that never sends `egress.appended`, the badge
    still polls;
  - *Show Approval History…* listing a decision made by a standing rule;
  - the order the Gateway returns tool-call pages in (newest or oldest
    first), and that a session with more than 100 calls pages through to the
    end rather than stopping at the first page;
  - the *Calls mentioning this file* scope, on a file a tool read, and its
    no-match message;
  - the troubleshooter with an empty index, with a consent request pending,
    and against a wedged Gateway (it should open within about 9 s).
- **Agent-kit hint.** The round of 2026-12-14 confirmed the hint, *Open in
  Terminal* typing the command without running it, and *Check Agent Kit*. Not
  yet checked:
  - the hint not showing again after a reconnect;
  - where *Open in Terminal*'s terminal opens in a remote window;
  - *Not for This Workspace* and *Never* each keeping it away next session;
  - a workspace opened untrusted: no hint until trust is granted, then one;
    and *Check Agent Kit* there reporting with no *Open in Terminal*;
  - *Check Agent Kit* while disconnected, and with a hand-edited (drifted)
    `.vscode/mcp.json`. A broken one ("couldn't be parsed, so Nimbus can't
    tell") and one with comments, a trailing comma and no Nimbus entry (the
    hint, with *Open in Terminal*) were confirmed on 2026-12-14.
- **Open Referenced Item.** The round of 2026-12-14 opened GitHub references,
  ran *Fetch It Now* to an opened item, and opened a cross-repository
  reference in the browser. A second pass on a GitLab remote resolved `!12` in
  a comment and `other-group/sub/proj!7`, offered the forge page for each
  (`…/-/merge_requests/12`, which the editor's own trusted-domain prompt then
  guarded), and treated `!12` in code as negation. Its message said "pull
  request #12"; it now says "merge request !12". A Bitbucket remote offers no
  `!n`, as designed. Not yet checked:
  - an ambiguous reference's Quick Pick.
  Right after startup, `#n` may read *no GitHub or GitLab remote* until the
  git extension finishes scanning the repository; trying again a moment later
  should resolve it.
- **Streaming Quick Ask.** The round of 2026-12-14 confirmed the reply
  streaming into its tab, *Cancel* before and after the first token, an edit
  preset's streaming tab becoming its prose beside the diff (no second
  `Nimbus reply.md`), and that a Quick Ask adds no Sessions row. Not yet
  checked: *Waiting for your approval…* on the notification when a tool call
  needs consent (unreachable on Gateway 12.7.4, whose consent requests never
  reach the editor).
- **Diagnostic actions.** The pass of 2026-08-13 against Gateway 2.2.0
  confirmed three entries on an error (never three per diagnostic), none from
  Auto Fix, and none on a Hint. Not checked: the labelling when two diagnostics
  share a line.
