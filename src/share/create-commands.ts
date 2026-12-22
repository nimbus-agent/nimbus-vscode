import { join } from "node:path";
import type {
  ShareApprovalRequest,
  ShareCreateParams,
  ShareCreateResult,
} from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { EDITOR_APPROVALS_VERSION, type VersionReader } from "../gateway-version.js";
import { errMsg } from "../logging.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import { type SessionSummary, sessionLabel, sessionPayloadOf } from "../sidebar/sessions.js";
import {
  classifyShareError,
  SHARE_DEMO,
  SHARE_METHOD,
  SHARE_UNSUPPORTED,
  shareErrorToken,
} from "./client.js";
import {
  answerShare,
  createShare,
  onShareRequest,
  type ShareCreateClientLike,
} from "./create-client.js";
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
const WAITING_ANSWER = "Waiting for your answer…";
const SIGNING = "Signing and saving…";

const SHARE = "Share";
const SHOW_FULL = "Show full preview";
const DONT_SHARE = "Don't share";
const SHOW_SHARES = "Show My Shares";
const REVEAL = "Reveal in File Explorer";
const FORBIDDEN_TOKEN = "ERR_SHARE_FORBIDDEN_CLIENT";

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

type Where = { path?: string };

export function createShareCreateCommands(deps: ShareCreateDeps): {
  shareSession(arg?: unknown): Promise<void>;
} {
  let busy = false;

  async function chooseSession(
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

  async function chooseKind(): Promise<ShareKindChoice | undefined> {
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

  async function chooseExpiry(): Promise<{ label: string; ms?: number } | undefined> {
    return deps.pick(
      EXPIRY_CHOICES.map((c) => ({ ...c })),
      { placeHolder: "When should the share expire?" },
    );
  }

  function isForbidden(e: unknown): boolean {
    return shareErrorToken(e) === FORBIDDEN_TOKEN || errMsg(e).startsWith(FORBIDDEN_TOKEN);
  }

  /** A failed create, as one sentence; the Gateway's message is never shown or logged. */
  function reportError(e: unknown, pinned: ShareCreateClientLike, approved: boolean): void {
    const token = shareErrorToken(e) ?? "no token";
    // Once the Gateway took an approval it may have signed the share, whatever
    // happened to the connection since: point at the list, never "not approved".
    if (approved) {
      deps.log.warn(`share: create failed after it was approved (${token})`);
      void deps.error(SHARE_TEXT.failed, SHOW_SHARES).then((choice) => {
        if (choice === SHOW_SHARES) deps.showShares();
      });
      return;
    }
    if (deps.client() !== pinned) {
      deps.log.info(`share: create failed after the connection changed (${token})`);
      void deps.warn(SHARE_TEXT.connectionChanged);
      return;
    }
    const kind = classifyShareError(e);
    if (kind === "demo") {
      deps.latch.set(SHARE_METHOD, SHARE_DEMO);
      void deps.info(SHARE_DEMO);
      return;
    }
    if (kind === "unsupported") {
      deps.latch.set(SHARE_METHOD, SHARE_UNSUPPORTED);
      void deps.warn(SHARE_UNSUPPORTED);
      return;
    }
    if (isForbidden(e)) {
      deps.log.info(`share: the Gateway refuses creates from the editor (${FORBIDDEN_TOKEN})`);
      void deps.warn(SHARE_TEXT.forbidden);
      return;
    }
    if (jsonRpcErrorCode(e) === -32602) {
      deps.log.info(`share: the Gateway refused the share's settings (${token})`);
      void deps.error(SHARE_TEXT.badParams);
      return;
    }
    deps.log.warn(`share: create failed (${token})`);
    void deps.error(SHARE_TEXT.failed, SHOW_SHARES).then((choice) => {
      if (choice === SHOW_SHARES) deps.showShares();
    });
  }

  async function reportOk(hash: string, path: string | undefined): Promise<void> {
    const canReveal = path !== undefined && (await deps.fileExists(path).catch(() => false));
    const items = canReveal ? [SHOW_SHARES, REVEAL] : [SHOW_SHARES];
    void deps.info(SHARE_TEXT.shared(hash), ...items).then((choice) => {
      if (choice === SHOW_SHARES) deps.showShares();
      else if (choice === REVEAL && path !== undefined) deps.reveal(path);
    });
  }

  async function send(
    pinned: ShareCreateClientLike,
    session: SessionSummary,
    kind: ShareKindChoice,
    where: Where,
    expiry: { label: string; ms?: number },
  ): Promise<void> {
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
    const title = sessionLabel(session);

    let settled = false;
    let seen = false;
    let answered = false;
    let answerReported = false;
    let approvedAndMatched = false;
    let onPrompt = false;
    let report: (message: string) => void = () => {};
    let asking: Promise<void> = Promise.resolve();

    const live = (): boolean => !settled && deps.client() === pinned;

    async function respondOnce(requestId: string, approved: boolean): Promise<void> {
      if (!live() || answered) return;
      answered = true;
      try {
        const r = await answerShare(pinned, requestId, approved);
        if (!r.matched) {
          answerReported = true;
          deps.log.info("share: the Gateway no longer had the consent request");
          void deps.warn(SHARE_TEXT.noLongerPending);
          return;
        }
        if (approved) {
          approvedAndMatched = true;
          report(SIGNING);
        }
      } catch (e) {
        answerReported = true;
        deps.log.warn(`share: answering the consent failed (${shareErrorToken(e) ?? "no token"})`);
        void deps.error(SHARE_TEXT.answerFailed);
      }
    }

    async function ask(req: ShareApprovalRequest): Promise<void> {
      report(WAITING_ANSWER);
      const heading = modalTitle(kind, title);
      const choice = await deps.confirm(heading, modalDetail(req, expiry.label), SHARE, SHOW_FULL);
      if (choice !== SHOW_FULL) {
        await respondOnce(req.requestId, choice === SHARE);
        return;
      }
      await deps.open(previewTitle(title), fullPreviewMarkdown(req.preview));
      if (!live()) return;
      // A non-modal prompt can hide in the Notification Center unanswered, so
      // a settled create does not wait for it (see the await below).
      onPrompt = true;
      const again = await deps.prompt(heading, SHARE, DONT_SHARE);
      onPrompt = false;
      await respondOnce(req.requestId, again === SHARE);
    }

    const sub = onShareRequest(pinned, (req) => {
      if (seen || settled || !isOurRequest(req, sent, deps.platform)) return;
      seen = true;
      asking = ask(req).catch((e: unknown) => {
        deps.log.warn(`share: the consent prompt failed (${shareErrorToken(e) ?? "no token"})`);
      });
    });

    let result: ShareCreateResult | undefined;
    let failure: { e: unknown } | undefined;
    try {
      result = await deps.progress(WAITING_REQUEST, (r) => {
        report = r;
        return createShare(pinned, params);
      });
    } catch (e) {
      failure = { e };
    } finally {
      settled = true;
      sub.dispose();
    }
    // The lock holds until the modal has closed too; a non-modal prompt still
    // open is left behind, since answering it now does nothing (`live()`).
    if (!onPrompt) await asking;

    if (failure !== undefined) {
      if (answerReported) {
        deps.log.info(
          `share: create failed after the answer did (${shareErrorToken(failure.e) ?? "no token"})`,
        );
        return;
      }
      reportError(failure.e, pinned, approvedAndMatched);
      return;
    }
    if (result?.status === "ok") {
      await reportOk(result.contentHash, where.path);
      return;
    }
    if (answerReported) return;
    void deps.info(
      seen ? SHARE_TEXT.rejected : `${SHARE_TEXT.rejected} ${SHARE_TEXT.neverReached}`,
    );
  }

  async function run(arg: unknown): Promise<void> {
    const pinned = deps.client();
    if (pinned === undefined) {
      void deps.info(NOT_CONNECTED);
      return;
    }
    if (!(await deps.versionGate.atLeast(pinned, EDITOR_APPROVALS_VERSION))) {
      void deps.info(SHARE_TEXT.oldGateway);
      return;
    }
    const session = await chooseSession(arg, pinned);
    if (session === undefined) return;
    const kind = await chooseKind();
    if (kind === undefined) return;
    const where = await chooseWhere(session, kind);
    if (where === undefined) return;
    const expiry = await chooseExpiry();
    if (expiry === undefined) return;
    if (deps.client() !== pinned) {
      void deps.warn(SHARE_TEXT.connectionChanged);
      return;
    }
    await send(pinned, session, kind, where, expiry);
  }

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
      await run(arg);
    } finally {
      busy = false;
    }
  }

  return { shareSession };
}
