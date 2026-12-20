# Signed shares: create at the terminal, read in the editor — design

Roadmap item: *Later (Part 1)* → **Share a session or an answer** · *reachable* —
`share.create` and its reads; sending it is an outbound action, so it goes
through the pre-flight gate.

## Intent

Nimbus can turn a session into a **signed share** — its transcript or its
tool-call recipe, redacted, approved by the owner, signed with the Gateway's key,
and written to a file, POSTed to a configured HTTP sink, or sent to a federation
peer. Colleagues' Gateways can send shares back, into an inbox. A developer in
the editor should be able to share the conversation they just had, see what they
have shared and received, and check that a share file someone handed them is
genuine.

## Facts (client 0.26.0, `share.d.ts`; CLI reference)

- `shareCreate({ sessionId, kind?: transcript|recipe, sink?: file{path?} |
  http | peer{peerId}, expiresMs?, redact?: string[] }, { timeoutMs })` **waits on
  the owner's consent**. The consent request goes out as the
  `share.approvalRequest` notification, which the client does not type, and is
  answered with `share.approvalRespond`, which it deliberately does not expose;
  the CLI answers it with `nimbus share approve|reject <request-id>`, the id being
  printed by `nimbus share create` and shown in the TUI consent panel, together
  with **the exact redacted content that will leave**. A denial resolves
  `{ status: "rejected" }`; an error can arrive after the share was already
  signed and stored. Refused over the LAN.
- `shareList({ includeExpired? })` → `{ shares: ShareRecord[] }` (newest first,
  at most 100; `bodyJson` and `sigJson` are JSON text). `shareGet(contentHash)`.
- `shareInbox({ all? })` → `{ inbox: ShareInboxRow[], invalid: [...] }` — rows
  received from federation peers, each carrying a `ShareFile` (`body.turns`,
  `body.toolCalls`, `origin.label`, `forwarding`).
- `shareVerify({ input } | { bytesB64 })` → `{ ok, signatureValid,
  contentHashValid, expired, errors[], origin?, forwarding? }`; `input` is a path
  on the Gateway's machine or a URL the Gateway fetches; `bytesB64` fetches
  nothing.
- `shareReplay` re-runs a share's tool calls against the owner's connectors;
  `sharePrune` deletes expired records; `sharePubkey` creates a keypair on first
  call.
- CLI: `nimbus share create <session-id> [--out <file>] [--http] [--to-peer
  <peerId>] [--expires <dur>] [--redact <field>]... [--as-recipe]`.

## The decision: create stays at the terminal

The roadmap planned `share.create` from the editor behind the pre-flight gate.
That does not work with client 0.26.0: the call blocks on a consent the editor
cannot see or answer (no typed `share.approvalRequest`, no typed respond), and
the place that *does* answer it also shows the one preview that matters — the
redacted content the Gateway will actually sign. A modal in the editor could
only list the parameters, which is a weaker preview than the CLI's, followed by
a wait with no request id to approve. So:

- **Create** is a command the editor *builds* from picks and **types into a
  `Nimbus` terminal without running** (the agent-kit pattern), or copies. The
  user presses Enter; the CLI shows the redacted preview and asks.
- **Reads** are in the editor.
- `shareReplay` (runs tools against credentialed connectors), `sharePrune`
  (deletes) and `sharePubkey` (creates a key on first call) are not used.
- The roadmap gets a *Client asks* row: a typed `share.approvalRequest` plus a
  way for the editor to show the redacted preview, which would let the editor
  create a share itself.

## Approaches

1. **Terminal create + editor reads** — *chosen*, for the reason above.
2. **`shareCreate` behind the gate, waiting on a consent answered elsewhere.**
   Rejected: the wait has no request id to show, the gate's preview would be
   weaker than the Gateway's, and a failed call may already have published.
3. **Reads only.** Rejected: sharing the session you just had is the point; a
   typed command costs nothing and keeps consent where it lives.

## Design

### *Share Session…* — `nimbus.shareSession`

From a Sessions row's menu, or the palette (a pick of sessions, pinned first,
then newest). Picks, each cancellable:

1. *What*: *Transcript* (the conversation) / *Recipe* (the tool calls, as a
   replayable plan) → `--as-recipe`.
2. *Where*: *A file in this folder* (`--out ./nimbus-share-<first 8 of the
   session id>.json`, `.yaml` with the recipe), *The configured HTTP sink*
   (`--http`), *A federation peer…* (an input box, `--to-peer <id>`).
3. *Expires*: *In a day* (`1d`), *In a week* (`7d`, default first), *In 30 days*
   (`30d`), *Never* (no flag).

Then a message: *Nimbus will show you the redacted share and ask before it
leaves.* with *Open in Terminal* (types the command, never runs it) and *Copy*.
Built only when the session id matches `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`
and a peer id `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` (else *This session's id
cannot be quoted safely; run `nimbus share create` yourself*). *Open in
Terminal* is withheld in Restricted Mode (a file sink writes into the folder);
*Copy* stays. No folder open → *A file in this folder* is not offered.

### *Show My Shares* — `nimbus.showShares`

`shareList({})` → a pick (kind · sink · created · expires, newest first; an
item *Include expired…* re-reads with `includeExpired: true`) → a read-only
`Share — <kind> <created date>.md`: content hash, session id, kind, sink,
created, expires, the redaction set (count, not the strings — they are what was
hidden), and the signed body rendered from `bodyJson`: each turn's role and
time, its text **fenced** with addresses replaced; each tool call's tool and
service, its params as fenced redacted JSON; a recipe as fenced redacted JSON;
every block cut at 4,000 characters, the whole tab at 200,000. An unparsable
`bodyJson` → *The signed body could not be read.*

### *Show Shares Received* — `nimbus.showShareInbox`

`shareInbox({})` → a pick (origin label, hops, kind, received; `invalid` rows
counted in the placeholder) → `Received share — <origin>.md`: **untrusted**
banner first (*Sent by a peer. Its origin is what the share claims; verify the
file before you trust it*), origin label and key fingerprint (first 16 of the
pubkey), hops and the forwarding chain's labels, then the body as above. No
`Replay` offer: replay is the terminal's (`nimbus verify-share <file> --replay`
is named, not built).

### *Verify a Share File* — `nimbus.verifyShareFile`

Palette and the Explorer/editor context menu on `.json`/`.yaml`/`.yml` files.
Reads the file's bytes on the editor's side (the active editor's file, or the
Explorer's), at most 2 MB, and sends `shareVerify({ bytesB64 })` — the Gateway
fetches nothing. Opens `Share verification — <file name>.md`: *Valid* or *Not
valid* first, then signature, content hash, expiry, each error (escaped, one
line, at most 20), the claimed origin labelled *claimed* unless the signature is
valid, and the forwarding chain (*advisory*). A URL is not verified from the
editor.

### Errors

- `ERR_DEMO_FORBIDDEN` (by `data.kind` or token) → information *Shares are not
  available on a demo Gateway.*, latched; `-32601` → warning, latched.
- Others → error with Retry; a replaced client stops and latches nothing; a
  Gateway message is logged at debug only, never shown.

### Boundaries

- New `src/share/` (client seam with `shareList`, `shareInbox`, `shareGet`,
  `shareVerify` only; pure command-building, picks and render; commands over
  injected deps — the terminal and the file read injected); no `vscode`.
- `egress-choke-point.test.ts`: `src/share/` joins the scan for terminals except
  through the injected typer, and no file under `src/` names `shareCreate`,
  `shareReplay`, `sharePrune`, `sharePubkey`, `shareApprovalRespond` or their
  wire names (`share.create`, …).
- Docs: `CLAUDE.md` (the share surface is no longer "not implemented"),
  `docs/architecture.md` (*Signed shares* — the decision above), `docs/ROADMAP.md`
  (item removed; a *Client asks* row), `docs/development.md`, README.

## Left to the builder

- Copy, the pick details, the file-size message.

## Review (Antigravity, 2026-12-20) — binding corrections

1. **`--out` slug** is the session id's first 8 characters with anything outside
   `[A-Za-z0-9._-]` replaced by `-` (`share` when empty). The session id is
   validated before the picks; the peer id inside the input's `validateInput`.
2. **Verify by bytes only.** The seam types `shareVerify(params: { bytesB64:
   string }, opts?)`, so `input` cannot be sent. Bytes are read from disk raw
   (`readRegularFile`, at most 2 MB + 1 to detect too large), never decoded;
   only a `file:` resource. The palette uses the active editor's file and,
   without one, says to run it on a file (no open dialog). A dirty editor gets a
   note that the saved file is what was verified.
3. **Every third-party or Gateway string** — origin labels, forwarding labels,
   verify errors, pick text, tab titles — is redacted (`isEmailShaped` →
   *(not shown)*, `redactAddresses` in prose) and escaped; picks through
   `noCodicons(plainLine(…))`; titles through `safeTitlePart`. Every fenced block
   is `stripLineControls(…, 4_000)` + `fenceFor`; the 200,000 cap stops between
   blocks, never inside one. The redaction set is a count only, for inbox shares
   too.
4. **Inbox banner:** *Received from a peer and not verified: its origin is what
   the share claims.* The origin's key is shown as a *claimed key prefix*; a
   mismatch between `body.origin.pubkey` and `sig.pubkey` is called out. An inbox
   with only invalid rows says how many could not be read instead of an empty
   pick.
5. **Errors:** a local reader takes `jsonRpcErrorData(e)` for `data.kind` and
   `data.code`, then the message token. One latch key for the namespace
   (`share.list`). Not connected → information, no Retry.
6. **No `shareGet`** in the seam. `bodyJson` is parsed defensively (`turns`,
   `toolCalls`, `recipe` each checked), `sessionId: null` reads *no session*.
7. The roadmap ask is a **Gateway and client** ask (the Gateway has no
   connection-kind gate on `share.approvalRespond`). `capabilities.untrustedWorkspaces.description`
   mentions *Share Session…*'s terminal being withheld.
8. `src/share/` joins the no-gate / no-`agents*` scan; `shareApprovalRequest` /
   `share.approvalRequest` join the forbidden names. The Explorer and editor
   context entries: `resourceScheme == file && resourceExtname =~ /^\.(json|ya?ml)$/`.
   *Show My Shares* and *Show Shares Received* also go on the Sessions view's
   title overflow, beside memory. Palette entries stay visible (the commands say
   when not connected).
