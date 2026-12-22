import { join } from "node:path";
import type {
  ShareApprovalRequest,
  ShareCreateParams,
  ShareCreateResult,
} from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { EDITOR_APPROVALS_VERSION, type VersionReader } from "../gateway-version.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import { type SessionSummary, sessionLabel, sessionPayloadOf } from "../sidebar/sessions.js";
import { SHARE_METHOD, shareErrorToken } from "./client.js";
import {
  answerShare,
  createShare,
  onShareRequest,
  type ShareCreateClientLike,
} from "./create-client.js";
import { reportError, reportOk } from "./create-commands/report.js";
import {
  EXPIRY_CHOICES,
  fullPreviewMarkdown,
  isOurRequest,
  modalDetail,
  modalTitle,
  previewTitle,
  type SentShare,
  SHARE_TEXT,
  type ShareKindChoice,
  saveFileName,
} from "./create-text.js";

// *Share a Session…*: the editor starts a signed share and answers the
// Gateway's consent request for it, and only for it. One share at a time per
// window; an answer is sent only while the create is still in flight on the
// connection that started it, so an approval never lands after the call gave
// up or on another Gateway. No Gateway message is shown or logged: a token at
// most. No `vscode`.

export const NO_SESSIONS = "No sessions to share.";
export const SESSIONS_FAILED = "Nimbus could not read the sessions.";
export const NOT_A_FILE = "Nimbus can save a share only to a file on this computer.";
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";

const WAITING_REQUEST = "Waiting for the Gateway's consent request…";

export interface ShareCreateDeps extends CommandUi {
  client(): ShareCreateClientLike | undefined;
  latch: UnsupportedLatch;
  versionGate: { atLeast(c: VersionReader, floor: string): Promise<boolean> };
  platform: NodeJS.Platform;
  /** Folder 0, else the home directory: only the save dialog's default. */
  defaultFolder(): string;
  saveDialog(opts: {
    defaultPath: string;
    yaml: boolean;
  }): Thenable<{ scheme: string; fsPath: string } | undefined>;
  /** A modal with detail text; undefined is Cancel. */
  confirm(title: string, detail: string, ...buttons: string[]): Thenable<string | undefined>;
  /** A non-modal message with buttons. */
  prompt(message: string, ...buttons: string[]): Thenable<string | undefined>;
  fileExists(path: string): Promise<boolean>;
  reveal(path: string): void;
  showShares(): void;
  pickSession(sessions: readonly SessionSummary[]): Thenable<SessionSummary | undefined>;
  progress<T>(title: string, body: (report: (message: string) => void) => Promise<T>): Promise<T>;
}

const WAITING_ANSWER = "Waiting for your answer…";
const SIGNING = "Signing and saving…";

const SHARE = "Share";
const SHOW_FULL = "Show full preview";
const DONT_SHARE = "Don't share";

interface ConsentState {
  /** The create has settled: an answer sent now could land after it gave up. */
  settled: boolean;
  /** This create's request arrived. */
  seen: boolean;
  answered: boolean;
  /** The answer itself already told the user what happened. */
  answerReported: boolean;
  approvedAndMatched: boolean;
  /** The non-modal second prompt is open. */
  onPrompt: boolean;
  /** Progress of the create, once its notification is up. */
  report(message: string): void;
  /** The prompt in flight. */
  asking: Promise<void>;
}

interface ConsentFor {
  pinned: ShareCreateClientLike;
  sent: SentShare;
  /** The session's label. */
  title: string;
  expiryLabel: string;
}

function newConsentState(): ConsentState {
  return {
    settled: false,
    seen: false,
    answered: false,
    answerReported: false,
    approvedAndMatched: false,
    onPrompt: false,
    report: () => {},
    asking: Promise.resolve(),
  };
}

function live(deps: ShareCreateDeps, of: ConsentFor, state: ConsentState): boolean {
  return !state.settled && deps.client() === of.pinned;
}

async function respondOnce(
  deps: ShareCreateDeps,
  of: ConsentFor,
  state: ConsentState,
  requestId: string,
  approved: boolean,
): Promise<void> {
  if (!live(deps, of, state) || state.answered) return;
  state.answered = true;
  try {
    const r = await answerShare(of.pinned, requestId, approved);
    if (!r.matched) {
      state.answerReported = true;
      deps.log.info("share: the Gateway no longer had the consent request");
      void deps.warn(SHARE_TEXT.noLongerPending);
      return;
    }
    if (approved) {
      state.approvedAndMatched = true;
      state.report(SIGNING);
    }
  } catch (e) {
    state.answerReported = true;
    deps.log.warn(`share: answering the consent failed (${shareErrorToken(e) ?? "no token"})`);
    void deps.error(SHARE_TEXT.answerFailed);
  }
}

async function ask(
  deps: ShareCreateDeps,
  of: ConsentFor,
  state: ConsentState,
  req: ShareApprovalRequest,
): Promise<void> {
  state.report(WAITING_ANSWER);
  const heading = modalTitle(of.sent.kind, of.title);
  const choice = await deps.confirm(heading, modalDetail(req, of.expiryLabel), SHARE, SHOW_FULL);
  if (choice !== SHOW_FULL) {
    await respondOnce(deps, of, state, req.requestId, choice === SHARE);
    return;
  }
  await deps.open(previewTitle(of.title), fullPreviewMarkdown(req.preview));
  if (!live(deps, of, state)) return;
  // A non-modal prompt can hide in the Notification Center unanswered, so
  // a settled create does not wait for it.
  state.onPrompt = true;
  const again = await deps.prompt(heading, SHARE, DONT_SHARE);
  state.onPrompt = false;
  await respondOnce(deps, of, state, req.requestId, again === SHARE);
}

/** Asks for this create's request when it arrives, and for no other. */
function watchConsent(deps: ShareCreateDeps, of: ConsentFor, state: ConsentState) {
  return onShareRequest(of.pinned, (req) => {
    if (state.seen || state.settled || !isOurRequest(req, of.sent, deps.platform)) return;
    state.seen = true;
    state.asking = ask(deps, of, state, req).catch((e: unknown) => {
      deps.log.warn(`share: the consent prompt failed (${shareErrorToken(e) ?? "no token"})`);
    });
  });
}

type Where = { path?: string };

type Chosen = {
  session: SessionSummary;
  kind: ShareKindChoice;
  where: Where;
  expiry: { label: string; ms?: number };
};

async function chooseSession(
  deps: ShareCreateDeps,
  arg: unknown,
  c: ShareCreateClientLike,
): Promise<SessionSummary | undefined> {
  const fromRow = sessionPayloadOf(arg);
  if (fromRow !== undefined) return fromRow;
  let sessions: SessionSummary[];
  try {
    sessions = (await c.sessionList()).sessions;
  } catch (e) {
    deps.log.warn(`share: listing sessions failed (${shareErrorToken(e) ?? "no token"})`);
    void deps.error(SESSIONS_FAILED);
    return undefined;
  }
  if (sessions.length === 0) {
    void deps.info(NO_SESSIONS);
    return undefined;
  }
  return deps.pickSession(sessions);
}

async function chooseKind(deps: ShareCreateDeps): Promise<ShareKindChoice | undefined> {
  const picked = await deps.pick(
    [
      { label: "Transcript", shareKind: "transcript" as const },
      { label: "Tool-call recipe", shareKind: "recipe" as const },
    ],
    { placeHolder: "Share the transcript, or a recipe of its tool calls?" },
  );
  return picked?.shareKind;
}

async function chooseWhere(
  deps: ShareCreateDeps,
  session: SessionSummary,
  kind: ShareKindChoice,
): Promise<Where | undefined> {
  const picked = await deps.pick(
    [
      { label: "Save to a file…", file: true },
      { label: "Keep it in Nimbus only", file: false },
    ],
    { placeHolder: "Where should the signed share go?" },
  );
  if (picked === undefined) return undefined;
  if (!picked.file) return {};
  const uri = await deps.saveDialog({
    defaultPath: join(deps.defaultFolder(), saveFileName(sessionLabel(session), kind)),
    yaml: kind === "recipe",
  });
  if (uri === undefined) return undefined;
  if (uri.scheme !== "file") {
    void deps.warn(NOT_A_FILE);
    return undefined;
  }
  return { path: uri.fsPath };
}

async function chooseExpiry(
  deps: ShareCreateDeps,
): Promise<{ label: string; ms?: number } | undefined> {
  return deps.pick(
    EXPIRY_CHOICES.map((c) => ({ ...c })),
    { placeHolder: "When should the share expire?" },
  );
}

type Created = { result: ShareCreateResult | undefined; failure: { e: unknown } | undefined };

/** The create, under its progress, with the consent listener up for as long as it runs. */
async function createUnderConsent(
  deps: ShareCreateDeps,
  of: ConsentFor,
  state: ConsentState,
  params: ShareCreateParams,
): Promise<Created> {
  const sub = watchConsent(deps, of, state);
  try {
    const result = await deps.progress(WAITING_REQUEST, (report) => {
      state.report = report;
      return createShare(of.pinned, params);
    });
    return { result, failure: undefined };
  } catch (e) {
    return { result: undefined, failure: { e } };
  } finally {
    state.settled = true;
    sub.dispose();
  }
}

/** Says how the create ended, unless the answer already did. */
async function conclude(
  deps: ShareCreateDeps,
  of: ConsentFor,
  state: ConsentState,
  created: Created,
): Promise<void> {
  const { result, failure } = created;
  if (failure !== undefined) {
    if (state.answerReported) {
      deps.log.info(
        `share: create failed after the answer did (${shareErrorToken(failure.e) ?? "no token"})`,
      );
      return;
    }
    reportError(deps, failure.e, of.pinned, state.approvedAndMatched);
    return;
  }
  if (result?.status === "ok") {
    await reportOk(deps, result.contentHash, of.sent.path);
    return;
  }
  if (state.answerReported) return;
  void deps.info(
    state.seen ? SHARE_TEXT.rejected : `${SHARE_TEXT.rejected} ${SHARE_TEXT.neverReached}`,
  );
}

async function sendShare(
  deps: ShareCreateDeps,
  pinned: ShareCreateClientLike,
  chosen: Chosen,
): Promise<void> {
  const { session, kind, where, expiry } = chosen;
  const sent: SentShare = {
    sessionId: session.sessionId,
    kind,
    ...(where.path === undefined ? {} : { path: where.path }),
  };
  const params: ShareCreateParams = {
    sessionId: session.sessionId,
    kind,
    sink: where.path === undefined ? { type: "file" } : { type: "file", path: where.path },
    ...(expiry.ms === undefined ? {} : { expiresMs: expiry.ms }),
  };
  const of: ConsentFor = { pinned, sent, title: sessionLabel(session), expiryLabel: expiry.label };
  const state = newConsentState();
  const created = await createUnderConsent(deps, of, state, params);
  // The lock holds until the modal has closed too; a non-modal prompt still
  // open is left behind, since answering it now does nothing.
  if (!state.onPrompt) await state.asking;
  await conclude(deps, of, state, created);
}

async function run(deps: ShareCreateDeps, arg: unknown): Promise<void> {
  const pinned = deps.client();
  if (pinned === undefined) {
    void deps.info(NOT_CONNECTED);
    return;
  }
  if (!(await deps.versionGate.atLeast(pinned, EDITOR_APPROVALS_VERSION))) {
    void deps.info(SHARE_TEXT.oldGateway);
    return;
  }
  const session = await chooseSession(deps, arg, pinned);
  if (session === undefined) return;
  const kind = await chooseKind(deps);
  if (kind === undefined) return;
  const where = await chooseWhere(deps, session, kind);
  if (where === undefined) return;
  const expiry = await chooseExpiry(deps);
  if (expiry === undefined) return;
  if (deps.client() !== pinned) {
    void deps.warn(SHARE_TEXT.connectionChanged);
    return;
  }
  await sendShare(deps, pinned, { session, kind, where, expiry });
}

export function createShareCreateCommands(deps: ShareCreateDeps): {
  shareSession(arg?: unknown): Promise<void>;
} {
  let busy = false;

  async function shareSession(arg?: unknown): Promise<void> {
    const latched = deps.latch.get(SHARE_METHOD);
    if (latched !== undefined) {
      void deps.warn(latched);
      return;
    }
    if (busy) {
      void deps.info(SHARE_TEXT.busy);
      return;
    }
    busy = true;
    try {
      await run(deps, arg);
    } finally {
      busy = false;
    }
  }

  return { shareSession };
}
