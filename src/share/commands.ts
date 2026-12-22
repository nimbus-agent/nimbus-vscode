import type { ShareInboxRow, ShareRecord } from "@nimbus-dev/client";
import { RETRY, readWithRetry, readyClient, tellRefusal } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import {
  classifyShareError,
  SHARE_DEMO,
  SHARE_METHOD,
  SHARE_UNSUPPORTED,
  type ShareClientLike,
  shareErrorToken,
} from "./client.js";
import { inboxItems, shareItems } from "./picks.js";
import {
  receivedTitle,
  renderReceived,
  renderShare,
  renderVerify,
  shareTitle,
  verifyTitle,
} from "./render.js";

// The three share reads, over injected deps: the shares this Gateway made, the
// ones peers sent it, and verifying a file's bytes. Creating a share is not
// here: on Gateway 12.7.4 nothing an editor or the CLI shows can answer the
// owner's consent it waits on. Logs carry a token or a kind, never a Gateway
// message. No `vscode`.

const CONNECTION_CHANGED = "The Gateway connection changed. Run the command again.";
const FAILED = "Nimbus could not read the shares.";
const INCLUDE_EXPIRED = "Include expired…";
const VERIFY_MAX = 2 * 1024 * 1024;
const VERIFY_TIMEOUT_MS = 30_000;

export interface ShareCommandDeps extends CommandUi {
  client(): ShareClientLike | undefined;
  latch: UnsupportedLatch;
  fileFromArg(arg: unknown): { path: string; name: string; dirty: boolean } | undefined;
  readFile(path: string, max: number): Promise<Uint8Array | "not-file" | undefined>;
}

function ready(deps: ShareCommandDeps): ShareClientLike | undefined {
  return readyClient(deps, SHARE_METHOD, SHARE_DEMO);
}

/** Tells the user about a failed read; true when they asked to retry. */
async function failed(
  deps: ShareCommandDeps,
  e: unknown,
  origin: ShareClientLike,
): Promise<boolean> {
  const kind = classifyShareError(e);
  const replaced = deps.client() !== origin;
  deps.log.warn(
    `share read failed (${shareErrorToken(e) ?? kind}${replaced ? ", connection replaced" : ""})`,
  );
  if (replaced) {
    void deps.warn(CONNECTION_CHANGED);
    return false;
  }
  if (kind === "demo" || kind === "unsupported") {
    const message = kind === "demo" ? SHARE_DEMO : SHARE_UNSUPPORTED;
    deps.latch.set(SHARE_METHOD, message);
    tellRefusal(deps, message, SHARE_DEMO);
    return false;
  }
  return (await deps.error(FAILED, RETRY)) === RETRY;
}

/** True, after saying so, when `origin` is no longer the connection. */
function replaced(deps: ShareCommandDeps, origin: ShareClientLike): boolean {
  if (deps.client() === origin) return false;
  void deps.warn(CONNECTION_CHANGED);
  return true;
}

/** One read through `origin`, never re-sent to a connection that replaced it. */
async function read<T>(
  deps: ShareCommandDeps,
  origin: ShareClientLike,
  title: string,
  call: () => Promise<T>,
): Promise<T | undefined> {
  if (replaced(deps, origin)) return undefined;
  return readWithRetry(
    deps,
    title,
    call,
    async (e) => (await failed(deps, e, origin)) && !replaced(deps, origin),
  );
}

type ShareItem = { label: string; description: string; detail: string; share?: ShareRecord };

/** The share to open; "expired" to list again with the expired ones; undefined to stop. */
async function pickShare(
  deps: ShareCommandDeps,
  shares: readonly ShareRecord[],
  expired: boolean,
): Promise<ShareRecord | "expired" | undefined> {
  if (shares.length === 0 && expired) {
    void deps.info("You have not shared anything.");
    return undefined;
  }
  if (shares.length === 0) {
    // With nothing current there is no pick to carry the Include expired
    // row, so the message carries it as a button.
    const choice = await deps.info("You have no current shares.", INCLUDE_EXPIRED);
    return choice === INCLUDE_EXPIRED ? "expired" : undefined;
  }
  const items: ShareItem[] = [...shareItems(shares, deps.now())];
  if (!expired)
    items.push({
      label: INCLUDE_EXPIRED,
      description: "",
      detail: "Also list shares that have expired",
    });
  const picked = await deps.pick(items, { placeHolder: "Which share?" });
  if (picked === undefined) return undefined;
  return picked.share ?? "expired";
}

async function showShares(deps: ShareCommandDeps): Promise<void> {
  const origin = ready(deps);
  if (origin === undefined) return;
  let expired = false;
  for (;;) {
    const res = await read(deps, origin, "Reading your shares…", () =>
      origin.shareList(expired ? { includeExpired: true } : {}),
    );
    if (res === undefined) return;
    const share = await pickShare(deps, res.shares, expired);
    if (share === undefined) return;
    if (share === "expired") {
      expired = true;
      continue;
    }
    await deps.open(shareTitle(share), renderShare(share, deps.now()));
    return;
  }
}

function noInboxMessage(invalid: number): string {
  if (invalid === 0) return "No shares received.";
  const noun = invalid === 1 ? "share" : "shares";
  return `${invalid} received ${noun} could not be read.`;
}

async function showInbox(deps: ShareCommandDeps): Promise<void> {
  const origin = ready(deps);
  if (origin === undefined) return;
  const res = await read(deps, origin, "Reading the shares you received…", () =>
    origin.shareInbox({}),
  );
  if (res === undefined) return;
  const invalid = res.invalid.length;
  if (res.inbox.length === 0) {
    void deps.info(noInboxMessage(invalid));
    return;
  }
  const unread = invalid > 0 ? ` (${invalid} could not be read)` : "";
  const picked = await deps.pick(inboxItems(res.inbox, deps.now()), {
    placeHolder: `Which received share?${unread}`,
  });
  if (picked === undefined) return;
  const row: ShareInboxRow = picked.row;
  await deps.open(receivedTitle(row), renderReceived(row, deps.now()));
}

/** The file's bytes, or undefined once the user has been told why they cannot be verified. */
async function shareBytes(deps: ShareCommandDeps, path: string): Promise<Uint8Array | undefined> {
  const bytes = await deps.readFile(path, VERIFY_MAX + 1);
  if (bytes === "not-file") {
    void deps.warn("That is not a regular file.");
    return undefined;
  }
  if (bytes === undefined) {
    void deps.warn("Nimbus could not read that file.");
    return undefined;
  }
  if (bytes.length > VERIFY_MAX) {
    void deps.warn("That file is larger than 2 MB, more than a share file holds.");
    return undefined;
  }
  return bytes;
}

async function verify(deps: ShareCommandDeps, arg: unknown): Promise<void> {
  const origin = ready(deps);
  if (origin === undefined) return;
  const file = deps.fileFromArg(arg);
  if (file === undefined) {
    void deps.info("Open a share file (.json or .yaml), or run this on one in the Explorer.");
    return;
  }
  const bytes = await shareBytes(deps, file.path);
  if (bytes === undefined) return;
  const bytesB64 = Buffer.from(bytes).toString("base64");
  const res = await read(deps, origin, "Verifying the share…", () =>
    origin.shareVerify({ bytesB64 }, { timeoutMs: VERIFY_TIMEOUT_MS }),
  );
  if (res === undefined) return;
  await deps.open(verifyTitle(file.name), renderVerify(res, file.name, file.dirty));
}

export function createShareCommands(deps: ShareCommandDeps): {
  showShares(): Promise<void>;
  showInbox(): Promise<void>;
  verify(arg?: unknown): Promise<void>;
} {
  return {
    showShares: () => showShares(deps),
    showInbox: () => showInbox(deps),
    verify: (arg?: unknown) => verify(deps, arg),
  };
}
