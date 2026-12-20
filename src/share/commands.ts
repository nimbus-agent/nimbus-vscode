import type { ShareInboxRow, ShareRecord } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { noCodicons, plainLine } from "../markdown-text.js";
import type { UnsupportedLatch } from "../rpc-errors.js";
import {
  type SessionSummary,
  sessionDescription,
  sessionLabel,
  sortSessions,
} from "../sidebar/sessions.js";
import {
  classifyShareError,
  SHARE_DEMO,
  SHARE_METHOD,
  SHARE_UNSUPPORTED,
  type ShareClientLike,
  shareErrorToken,
} from "./client.js";
import {
  isQuotableSessionId,
  type ShareExpiry,
  type ShareWhere,
  shareCommand,
  validatePeerId,
} from "./command.js";
import { inboxItems, shareItems } from "./picks.js";
import {
  receivedTitle,
  renderReceived,
  renderShare,
  renderVerify,
  shareTitle,
  verifyTitle,
} from "./render.js";

// The four share commands, over injected deps. *Share Session…* builds the
// `nimbus share create` line and hands it to the user — typed into a terminal
// without running, or copied — since the owner's consent, and the redacted
// preview it shows, live at the terminal. The other three only read. Logs carry
// a token or a kind, never a Gateway message. No `vscode`.

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const CONNECTION_CHANGED = "The Gateway connection changed. Run the command again.";
const FAILED = "Nimbus could not read the shares.";
const RETRY = "Retry";
const OPEN_TERMINAL = "Open in Terminal";
const COPY = "Copy";
const INCLUDE_EXPIRED = "Include expired…";
const VERIFY_MAX = 2 * 1024 * 1024;
const VERIFY_TIMEOUT_MS = 30_000;
const UNQUOTABLE = "This session's id cannot be quoted safely; run `nimbus share create` yourself.";

export interface ShareCommandDeps extends CommandUi {
  client(): ShareClientLike | undefined;
  latch: UnsupportedLatch;
  sessionFromNode(node: unknown): { sessionId: string; title: string | null } | undefined;
  listSessions(): Promise<SessionSummary[]>;
  typeInTerminal(cmd: string): void;
  copy(text: string): Promise<void>;
  isTrusted(): boolean;
  hasFolder(): boolean;
  fileFromArg(arg: unknown): { path: string; name: string; dirty: boolean } | undefined;
  readFile(path: string, max: number): Promise<Uint8Array | "not-file" | undefined>;
}

type Choice<T> = { label: string; description: string; value: T };

const WHAT: Choice<"transcript" | "recipe">[] = [
  { label: "Transcript", description: "the conversation", value: "transcript" },
  { label: "Recipe", description: "the tool calls, as a replayable plan", value: "recipe" },
];

const EXPIRES: Choice<ShareExpiry>[] = [
  { label: "In a week", description: "7d", value: "7d" },
  { label: "In a day", description: "1d", value: "1d" },
  { label: "In 30 days", description: "30d", value: "30d" },
  { label: "Never", description: "the share does not expire", value: undefined },
];

type WhereKind = "file" | "http" | "peer";

export function createShareCommands(deps: ShareCommandDeps): {
  share(node?: unknown): Promise<void>;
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

  async function pickSession(): Promise<{ sessionId: string } | undefined> {
    if (deps.client() === undefined) {
      void deps.info(NOT_CONNECTED);
      return undefined;
    }
    let sessions: SessionSummary[];
    try {
      sessions = await deps.listSessions();
    } catch (e) {
      deps.log.warn(`session list failed (${shareErrorToken(e) ?? "no token"})`);
      void deps.error("Nimbus could not list the sessions.");
      return undefined;
    }
    if (sessions.length === 0) {
      void deps.info("Nimbus: no sessions yet.");
      return undefined;
    }
    const now = deps.now();
    const picked = await deps.pick(
      sortSessions(sessions).map((s) => ({
        label: noCodicons(plainLine(sessionLabel(s), 80)),
        description: noCodicons(sessionDescription(s, now)),
        session: s,
      })),
      { placeHolder: "Which session to share?" },
    );
    return picked?.session;
  }

  async function chooseWhere(): Promise<ShareWhere | undefined> {
    const options: Choice<WhereKind>[] = [];
    if (deps.hasFolder()) {
      options.push({ label: "A file in this folder", description: "--out", value: "file" });
    }
    options.push(
      { label: "The configured HTTP sink", description: "--http", value: "http" },
      { label: "A federation peer…", description: "--to-peer", value: "peer" },
    );
    const where = await deps.pick(options, { placeHolder: "Where should the share go?" });
    if (where === undefined) return undefined;
    if (where.value !== "peer") return { type: where.value };
    const typed = await deps.input({
      prompt: "The peer's id",
      value: "",
      validateInput: validatePeerId,
    });
    if (typed === undefined) return undefined;
    const peerId = typed.trim();
    return validatePeerId(peerId) === undefined ? { type: "peer", peerId } : undefined;
  }

  return {
    async share(node?: unknown): Promise<void> {
      const target = deps.sessionFromNode(node) ?? (await pickSession());
      if (target === undefined) return;
      if (!isQuotableSessionId(target.sessionId)) {
        void deps.warn(UNQUOTABLE);
        return;
      }
      const what = await deps.pick(WHAT, { placeHolder: "What should the share hold?" });
      if (what === undefined) return;
      const where = await chooseWhere();
      if (where === undefined) return;
      const expires = await deps.pick(EXPIRES, { placeHolder: "When should it expire?" });
      if (expires === undefined) return;
      const cmd = shareCommand({
        sessionId: target.sessionId,
        kind: what.value,
        where,
        expires: expires.value,
      });
      if (cmd === undefined) {
        void deps.warn(UNQUOTABLE);
        return;
      }
      const buttons = deps.isTrusted() ? [OPEN_TERMINAL, COPY] : [COPY];
      const choice = await deps.info(
        `Nimbus will show you the redacted share and ask before it leaves. Run: ${cmd}`,
        ...buttons,
      );
      if (choice === OPEN_TERMINAL) deps.typeInTerminal(cmd);
      else if (choice === COPY) await deps.copy(cmd);
    },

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
          void deps.info(
            "You have no current shares. Expired ones are listed with Include expired.",
          );
          return;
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
