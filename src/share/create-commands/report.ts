// How a create ended, as one sentence. The Gateway's message is never shown or logged.

import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../../command-ui.js";
import { errMsg } from "../../logging.js";
import type { UnsupportedLatch } from "../../rpc-errors.js";
import {
  classifyShareError,
  SHARE_DEMO,
  SHARE_METHOD,
  SHARE_UNSUPPORTED,
  shareErrorToken,
} from "../client.js";
import { SHARE_TEXT } from "../create-text.js";

export interface ShareReportDeps extends CommandUi {
  latch: UnsupportedLatch;
  /** Compared by identity with the connection the create started on. */
  client(): unknown;
  fileExists(path: string): Promise<boolean>;
  reveal(path: string): void;
  showShares(): void;
}

const SHOW_SHARES = "Show My Shares";
const REVEAL = "Reveal in File Explorer";
const FORBIDDEN_TOKEN = "ERR_SHARE_FORBIDDEN_CLIENT";

function isForbidden(e: unknown): boolean {
  return shareErrorToken(e) === FORBIDDEN_TOKEN || errMsg(e).startsWith(FORBIDDEN_TOKEN);
}

/** The share may exist: say the create failed and offer the list. */
function failedOfferingList(deps: ShareReportDeps): void {
  void deps.error(SHARE_TEXT.failed, SHOW_SHARES).then((choice) => {
    if (choice === SHOW_SHARES) deps.showShares();
  });
}

/** A refusal the Gateway's answer names; false when it names none. */
function refused(deps: ShareReportDeps, e: unknown, token: string): boolean {
  const kind = classifyShareError(e);
  if (kind === "demo") {
    deps.latch.set(SHARE_METHOD, SHARE_DEMO);
    void deps.info(SHARE_DEMO);
    return true;
  }
  if (kind === "unsupported") {
    deps.latch.set(SHARE_METHOD, SHARE_UNSUPPORTED);
    void deps.warn(SHARE_UNSUPPORTED);
    return true;
  }
  if (isForbidden(e)) {
    deps.log.info(`share: the Gateway refuses creates from the editor (${FORBIDDEN_TOKEN})`);
    void deps.warn(SHARE_TEXT.forbidden);
    return true;
  }
  if (jsonRpcErrorCode(e) === -32602) {
    deps.log.info(`share: the Gateway refused the share's settings (${token})`);
    void deps.error(SHARE_TEXT.badParams);
    return true;
  }
  return false;
}

export function reportError(
  deps: ShareReportDeps,
  e: unknown,
  pinned: unknown,
  approved: boolean,
): void {
  const token = shareErrorToken(e) ?? "no token";
  // Once the Gateway took an approval it may have signed the share, whatever
  // happened to the connection since: point at the list, never "not approved".
  if (approved) {
    deps.log.warn(`share: create failed after it was approved (${token})`);
    failedOfferingList(deps);
    return;
  }
  if (deps.client() !== pinned) {
    deps.log.info(`share: create failed after the connection changed (${token})`);
    void deps.warn(SHARE_TEXT.connectionChanged);
    return;
  }
  if (refused(deps, e, token)) return;
  deps.log.warn(`share: create failed (${token})`);
  failedOfferingList(deps);
}

export async function reportOk(
  deps: ShareReportDeps,
  hash: string,
  path: string | undefined,
): Promise<void> {
  const canReveal = path !== undefined && (await deps.fileExists(path).catch(() => false));
  const items = canReveal ? [SHOW_SHARES, REVEAL] : [SHOW_SHARES];
  void deps.info(SHARE_TEXT.shared(hash), ...items).then((choice) => {
    if (choice === SHOW_SHARES) deps.showShares();
    else if (choice === REVEAL && path !== undefined) deps.reveal(path);
  });
}
