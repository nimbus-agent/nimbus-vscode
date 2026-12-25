import type { ApprovalsGetResult } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import {
  APPROVALS_FORBIDDEN,
  APPROVALS_UNSUPPORTED,
  type ApprovalsClientLike,
  approvalsErrorToken,
  classifyApprovalsError,
} from "./client.js";
import { waiting } from "./item.js";
import { type ApprovalsNotice, noticeText } from "./notify.js";
import type { ApprovalsRead } from "./queue-cache.js";
import { approveCommand, detailTitle, pickItems, renderDetail } from "./render.js";

// *Show Waiting Approvals* and one proposal's read-only tab. The approve
// command is offered as text to copy, or typed into a terminal without being
// run: approving is the person's, at the Gateway's own prompt.

export const COPY_APPROVE = "Copy Approve Command";
export const OPEN_IN_TERMINAL = "Open in Terminal";
export const SHOW = "Show";
export const SHOW_ALL = "Show All";

const NOT_CONNECTED = "Nimbus is not connected to the Gateway.";
const EMPTY = "No agent proposals are waiting for your approval.";
const GONE = "That proposal is no longer waiting — it was answered or expired.";

export interface ApprovalsCommandDeps extends CommandUi {
  readNow(opts?: { fresh?: true }): Promise<ApprovalsRead>;
  client(): ApprovalsClientLike | undefined;
  writeClipboard(text: string): Promise<void>;
  /** Types the command into a terminal without running it. */
  openTerminalWithCommand(cmd: string): void;
  isTrusted(): boolean;
}

type GetOutcome =
  | { kind: "waiting"; detail: ApprovalsGetResult }
  | { kind: "gone" }
  | { kind: "message"; level: "info" | "warn" | "error"; text: string };

export function createApprovalsCommands(deps: ApprovalsCommandDeps): {
  showApprovals(): Promise<void>;
  showOne(id: string): Promise<void>;
  onNotice(n: ApprovalsNotice): Promise<void>;
} {
  const say = (level: "info" | "warn" | "error", text: string): void => {
    void deps[level](text);
  };

  async function fetchOne(id: string): Promise<GetOutcome> {
    const client = deps.client();
    if (client === undefined) return { kind: "message", level: "warn", text: NOT_CONNECTED };
    try {
      const d = await deps.withProgress("Reading the proposal…", () => client.approvalsGet(id));
      const expired = d.expiresAt !== null && d.expiresAt <= deps.now();
      return d.state !== "proposed" || expired ? { kind: "gone" } : { kind: "waiting", detail: d };
    } catch (e) {
      if (approvalsErrorToken(e) === "ERR_CAPTURE_NOT_FOUND") return { kind: "gone" };
      const kind = classifyApprovalsError(e);
      if (kind === "unsupported")
        return { kind: "message", level: "info", text: APPROVALS_UNSUPPORTED };
      if (kind === "forbidden")
        return { kind: "message", level: "info", text: APPROVALS_FORBIDDEN };
      deps.log.warn(`approvals.get failed: ${errMsg(e)}`);
      return { kind: "message", level: "error", text: "Nimbus could not read that proposal." };
    }
  }

  async function offerCommand(id: string): Promise<void> {
    const cmd = approveCommand(id);
    if (cmd === undefined) return;
    const choice = await deps.info(
      "Approve or decline it at a terminal.",
      COPY_APPROVE,
      ...(deps.isTrusted() ? [OPEN_IN_TERMINAL] : []),
    );
    if (choice === COPY_APPROVE) await deps.writeClipboard(cmd);
    else if (choice === OPEN_IN_TERMINAL && deps.isTrusted()) deps.openTerminalWithCommand(cmd);
  }

  async function one(id: string, mayReopen: boolean): Promise<void> {
    const r = await fetchOne(id);
    if (r.kind === "message") {
      say(r.level, r.text);
      return;
    }
    if (r.kind === "gone") {
      say("info", GONE);
      // A fresh read, without the one just found gone in case the index lags.
      if (mayReopen) await list(false, id);
      return;
    }
    await deps.open(detailTitle(r.detail), renderDetail(r.detail, deps.now()), "source");
    await offerCommand(r.detail.id);
  }

  async function list(mayReopen: boolean, goneId?: string): Promise<void> {
    const r = await deps.readNow(goneId === undefined ? undefined : { fresh: true });
    switch (r.kind) {
      case "disconnected":
        say("warn", NOT_CONNECTED);
        return;
      case "unsupported":
        say("info", r.message);
        return;
      case "failed":
        say("error", "Nimbus could not read the approvals queue.");
        return;
      case "ok":
        break;
    }
    const live = waiting(r.proposals, deps.now()).filter((p) => p.id !== goneId);
    const [first] = live;
    if (first === undefined) {
      say("info", EMPTY);
      return;
    }
    if (live.length === 1) {
      await one(first.id, mayReopen);
      return;
    }
    const picked = await deps.pick(pickItems(live, deps.now()), {
      placeHolder: "Proposals waiting for your approval — oldest first",
    });
    if (picked !== undefined) await one(picked.id, mayReopen);
  }

  return {
    showApprovals: () => list(true),
    showOne: (id) => one(id, true),
    onNotice: async (n) => {
      if (n.kind === "one") {
        const choice = await deps.info(noticeText(n), SHOW, ...(n.total > 1 ? [SHOW_ALL] : []));
        if (choice === SHOW) await one(n.proposal.id, true);
        else if (choice === SHOW_ALL) await list(true);
        return;
      }
      const choice = await deps.info(noticeText(n), SHOW);
      if (choice === SHOW) await list(true);
    },
  };
}
