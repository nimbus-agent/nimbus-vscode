import type { ShareInboxRow, ShareRecord } from "@nimbus-dev/client";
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

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed. Run the command again.";
const FAILED = "Nimbus could not read the shares.";
const RETRY = "Retry";
const INCLUDE_EXPIRED = "Include expired…";
const VERIFY_MAX = 2 * 1024 * 1024;
const VERIFY_TIMEOUT_MS = 30_000;

export interface ShareCommandDeps extends CommandUi {
  client(): ShareClientLike | undefined;
  latch: UnsupportedLatch;
  fileFromArg(arg: unknown): { path: string; name: string; dirty: boolean } | undefined;
  readFile(path: string, max: number): Promise<Uint8Array | "not-file" | undefined>;
}

export function createShareCommands(deps: ShareCommandDeps): {
  showShares(): Promise<void>;
  showInbox(): Promise<void>;
  verify(arg?: unknown): Promise<void>;
} {
  function tell(message: string): void {
    if (message === SHARE_DEMO) void deps.info(message);
    else void deps.warn(message);
  }

  function ready(): ShareClientLike | undefined {
    const latched = deps.latch.get(SHARE_METHOD);
    if (latched !== undefined) {
      tell(latched);
      return undefined;
    }
    const c = deps.client();
    if (c === undefined) void deps.info(NOT_CONNECTED);
    return c;
  }

  /** Tells the user about a failed read; true when they asked to retry. */
  async function failed(e: unknown, origin: ShareClientLike): Promise<boolean> {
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
      tell(message);
      return false;
    }
    return (await deps.error(FAILED, RETRY)) === RETRY;
  }

  async function read<T>(
    origin: ShareClientLike,
    title: string,
    call: () => Promise<T>,
  ): Promise<T | undefined> {
    for (;;) {
      if (deps.client() !== origin) {
        void deps.warn(CONNECTION_CHANGED);
        return undefined;
      }
      try {
        return await deps.withProgress(title, call);
      } catch (e) {
        if (!(await failed(e, origin))) return undefined;
      }
    }
  }

  return {
    async showShares(): Promise<void> {
      const origin = ready();
      if (origin === undefined) return;
      let expired = false;
      for (;;) {
        const res = await read(origin, "Reading your shares…", () =>
          origin.shareList(expired ? { includeExpired: true } : {}),
        );
        if (res === undefined) return;
        if (res.shares.length === 0 && expired) {
          void deps.info("You have not shared anything.");
          return;
        }
        if (res.shares.length === 0) {
          // With nothing current there is no pick to carry the Include expired
          // row, so the message carries it as a button.
          const choice = await deps.info("You have no current shares.", INCLUDE_EXPIRED);
          if (choice !== INCLUDE_EXPIRED) return;
          expired = true;
          continue;
        }
        type Item = { label: string; description: string; detail: string; share?: ShareRecord };
        const items: Item[] = [...shareItems(res.shares, deps.now())];
        if (!expired)
          items.push({
            label: INCLUDE_EXPIRED,
            description: "",
            detail: "Also list shares that have expired",
          });
        const picked = await deps.pick(items, { placeHolder: "Which share?" });
        if (picked === undefined) return;
        if (picked.share === undefined) {
          expired = true;
          continue;
        }
        await deps.open(shareTitle(picked.share), renderShare(picked.share, deps.now()));
        return;
      }
    },

    async showInbox(): Promise<void> {
      const origin = ready();
      if (origin === undefined) return;
      const res = await read(origin, "Reading the shares you received…", () =>
        origin.shareInbox({}),
      );
      if (res === undefined) return;
      const invalid = res.invalid.length;
      if (res.inbox.length === 0) {
        void deps.info(
          invalid > 0
            ? `${invalid} received ${invalid === 1 ? "share" : "shares"} could not be read.`
            : "No shares received.",
        );
        return;
      }
      const picked = await deps.pick(inboxItems(res.inbox, deps.now()), {
        placeHolder: `Which received share?${invalid > 0 ? ` (${invalid} could not be read)` : ""}`,
      });
      if (picked === undefined) return;
      const row: ShareInboxRow = picked.row;
      await deps.open(receivedTitle(row), renderReceived(row, deps.now()));
    },

    async verify(arg?: unknown): Promise<void> {
      const origin = ready();
      if (origin === undefined) return;
      const file = deps.fileFromArg(arg);
      if (file === undefined) {
        void deps.info("Open a share file (.json or .yaml), or run this on one in the Explorer.");
        return;
      }
      const bytes = await deps.readFile(file.path, VERIFY_MAX + 1);
      if (bytes === "not-file") {
        void deps.warn("That is not a regular file.");
        return;
      }
      if (bytes === undefined) {
        void deps.warn("Nimbus could not read that file.");
        return;
      }
      if (bytes.length > VERIFY_MAX) {
        void deps.warn("That file is larger than 2 MB, more than a share file holds.");
        return;
      }
      const bytesB64 = Buffer.from(bytes).toString("base64");
      const res = await read(origin, "Verifying the share…", () =>
        origin.shareVerify({ bytesB64 }, { timeoutMs: VERIFY_TIMEOUT_MS }),
      );
      if (res === undefined) return;
      await deps.open(verifyTitle(file.name), renderVerify(res, file.name, file.dirty));
    },
  };
}
