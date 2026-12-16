import { type ApprovalProposal, type ApprovalsGetResult, JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { APPROVALS_FORBIDDEN } from "../../src/approvals/client.js";
import {
  COPY_APPROVE,
  createApprovalsCommands,
  OPEN_IN_TERMINAL,
  SHOW,
  SHOW_ALL,
} from "../../src/approvals/commands.js";
import type { ApprovalsRead } from "../../src/approvals/queue-cache.js";
import type { QuickPickItemLike } from "../../src/vscode-shim.js";

const T0 = 1_800_000_000_000;
const idOf = (n: number) => `cap_${n.toString(16).padStart(32, "0")}`;
const p = (n: number): ApprovalProposal => ({
  id: idOf(n),
  actionType: "github.comment",
  wave: 2,
  typedConfirm: false,
  label: `label ${n}`,
  labelSource: "declared",
  summary: "s",
  createdAt: T0 - 1,
  expiresAt: T0 + 3_600_000,
});
const detail = (n: number, extra: Partial<ApprovalsGetResult> = {}): ApprovalsGetResult => ({
  ...p(n),
  state: "proposed",
  inputLines: ["{}"],
  note: "note",
  ...extra,
});
const ok = (...ns: number[]): ApprovalsRead => ({ kind: "ok", proposals: ns.map(p), at: T0 });
const capture = (token: string) => new JsonRpcError("m", -32001, { code: token });

function setup(
  o: {
    reads?: ApprovalsRead[];
    gets?: Array<ApprovalsGetResult | Error>;
    picks?: Array<number | "ESC">;
    buttons?: Array<string | undefined>;
    trusted?: boolean;
    connected?: boolean;
  } = {},
) {
  const reads = [...(o.reads ?? [])];
  const gets = [...(o.gets ?? [])];
  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const s = {
    opened: [] as Array<[string, string]>,
    messages: [] as Array<[string, string, string[]]>,
    pickRows: [] as QuickPickItemLike[][],
    clipboard: [] as string[],
    typed: [] as string[],
    getIds: [] as string[],
    readCount: 0,
    fresh: [] as boolean[],
  };
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      s.messages.push([kind, m, items]);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const cmds = createApprovalsCommands({
    pick: async (items) => {
      s.pickRows.push([...items]);
      const want = picks.shift();
      if (want === undefined || want === "ESC") return undefined;
      return items.find((i) => (i as { id?: string }).id === idOf(want));
    },
    input: async () => undefined,
    withProgress: (_t, body) => body(),
    open: async (title, content) => {
      s.opened.push([title, content]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => T0,
    safeUrl: () => undefined,
    log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
    readNow: async (opts) => {
      s.readCount++;
      s.fresh.push(opts?.fresh === true);
      return reads.shift() ?? ok();
    },
    client: () =>
      o.connected === false
        ? undefined
        : {
            approvalsList: async () => ({ proposals: [] }),
            approvalsGet: async (id: string) => {
              s.getIds.push(id);
              const g = gets.shift();
              if (g === undefined) throw new Error("no get scripted");
              if (g instanceof Error) throw g;
              return g;
            },
          },
    writeClipboard: async (t) => {
      s.clipboard.push(t);
    },
    openTerminalWithCommand: (c) => {
      s.typed.push(c);
    },
    isTrusted: () => o.trusted ?? true,
  });
  return { s, cmds };
}

describe("approvals commands", () => {
  it("one waiting goes straight to its tab", async () => {
    const { s, cmds } = setup({ reads: [ok(1)], gets: [detail(1)] });
    await cmds.showApprovals();
    expect(s.pickRows).toEqual([]);
    expect(s.opened[0]?.[0]).toBe("Approval — label 1.md");
  });

  it("several open a pick oldest first", async () => {
    const { s, cmds } = setup({ reads: [ok(1, 2)], picks: [2], gets: [detail(2)] });
    await cmds.showApprovals();
    expect(s.pickRows[0]?.map((r) => r.label)).toEqual(["label 1", "label 2"]);
    expect(s.getIds).toEqual([idOf(2)]);
    expect(s.opened).toHaveLength(1);
  });

  it("escape at the pick opens nothing", async () => {
    const { s, cmds } = setup({ reads: [ok(1, 2)], picks: ["ESC"] });
    await cmds.showApprovals();
    expect(s.opened).toEqual([]);
  });

  it("empty queue says so", async () => {
    const { s, cmds } = setup({ reads: [ok()] });
    await cmds.showApprovals();
    expect(s.messages).toEqual([["info", "No agent proposals are waiting for your approval.", []]]);
  });

  it("an expired proposal is not listed", async () => {
    const stale: ApprovalsRead = {
      kind: "ok",
      proposals: [{ ...p(1), expiresAt: T0 - 1 }],
      at: T0,
    };
    const { s, cmds } = setup({ reads: [stale] });
    await cmds.showApprovals();
    expect(s.messages[0]?.[1]).toBe("No agent proposals are waiting for your approval.");
  });

  it("disconnected, unsupported and failed each say which", async () => {
    const a = setup({ reads: [{ kind: "disconnected" }] });
    await a.cmds.showApprovals();
    expect(a.s.messages[0]).toEqual(["warn", "Nimbus is not connected to the Gateway.", []]);
    const b = setup({ reads: [{ kind: "unsupported", message: APPROVALS_FORBIDDEN }] });
    await b.cmds.showApprovals();
    expect(b.s.messages[0]).toEqual(["info", APPROVALS_FORBIDDEN, []]);
    const c = setup({ reads: [{ kind: "failed", message: "down" }] });
    await c.cmds.showApprovals();
    expect(c.s.messages[0]).toEqual(["error", "Nimbus could not read the approvals queue.", []]);
  });

  it("a proposal answered since the list reopens the pick", async () => {
    for (const gone of [
      detail(1, { state: "expired" }),
      detail(1, { state: "executed" }),
      detail(1, { expiresAt: T0 }),
      capture("ERR_CAPTURE_NOT_FOUND"),
    ]) {
      const { s, cmds } = setup({ reads: [ok(1, 2), ok(2)], picks: [1], gets: [gone, detail(2)] });
      await cmds.showApprovals();
      expect(s.messages[0]?.[1]).toBe(
        "That proposal is no longer waiting — it was answered or expired.",
      );
      // No tab for the gone one; the fresh read had one left, which opened directly.
      expect(s.opened.map((x) => x[0])).toEqual(["Approval — label 2.md"]);
      expect(s.readCount).toBe(2);
    }
  });

  it("a gone proposal reopens at most once", async () => {
    const { s, cmds } = setup({
      reads: [ok(1), ok(1)],
      gets: [detail(1, { state: "expired" }), detail(1, { state: "expired" })],
    });
    await cmds.showApprovals();
    expect(s.readCount).toBe(2);
    expect(s.opened).toEqual([]);
  });

  it("a transport failure is not reported as answered", async () => {
    const { s, cmds } = setup({ reads: [ok(1)], gets: [new Error("socket closed")] });
    await cmds.showApprovals();
    expect(s.messages).toEqual([["error", "Nimbus could not read that proposal.", []]]);
    expect(s.readCount).toBe(1);
  });

  it("a forbidden get says so", async () => {
    const { s, cmds } = setup({
      reads: [ok(1)],
      gets: [capture("ERR_CAPTURE_FORBIDDEN_CLIENT")],
    });
    await cmds.showApprovals();
    expect(s.messages).toEqual([["info", APPROVALS_FORBIDDEN, []]]);
  });

  it("copy puts the approve command on the clipboard", async () => {
    const { s, cmds } = setup({ gets: [detail(1)], buttons: [COPY_APPROVE] });
    await cmds.showOne(idOf(1));
    expect(s.messages[0]?.[2]).toEqual([COPY_APPROVE, OPEN_IN_TERMINAL]);
    expect(s.clipboard).toEqual([`nimbus approvals ${idOf(1)}`]);
    expect(s.typed).toEqual([]);
  });

  it("open in terminal is offered only in a trusted workspace and types the command", async () => {
    const a = setup({ gets: [detail(1)], buttons: [OPEN_IN_TERMINAL] });
    await a.cmds.showOne(idOf(1));
    expect(a.s.typed).toEqual([`nimbus approvals ${idOf(1)}`]);
    const b = setup({ gets: [detail(1)], trusted: false });
    await b.cmds.showOne(idOf(1));
    expect(b.s.messages[0]?.[2]).toEqual([COPY_APPROVE]);
  });

  it("a malformed id offers no command buttons", async () => {
    const { s, cmds } = setup({ gets: [detail(1, { id: "cap_bad" })] });
    await cmds.showOne("cap_bad");
    expect(s.opened).toHaveLength(1);
    expect(s.messages).toEqual([]);
  });

  it("Show on a notice after disconnect says not connected", async () => {
    const { s, cmds } = setup({ connected: false, buttons: [SHOW] });
    await cmds.onNotice({ kind: "one", proposal: p(1), total: 1 });
    expect(s.messages.at(-1)).toEqual(["warn", "Nimbus is not connected to the Gateway.", []]);
  });

  it("a notice's Show opens that proposal", async () => {
    const { s, cmds } = setup({ gets: [detail(1)], buttons: [SHOW] });
    await cmds.onNotice({ kind: "one", proposal: p(1), total: 1 });
    expect(s.messages[0]).toEqual([
      "info",
      "An agent is waiting for your approval: label 1.",
      [SHOW],
    ]);
    expect(s.getIds).toEqual([idOf(1)]);
  });

  it("a one notice offers Show All when more are waiting", async () => {
    const { s, cmds } = setup({ reads: [ok(1, 2)], buttons: [SHOW_ALL], picks: ["ESC"] });
    await cmds.onNotice({ kind: "one", proposal: p(2), total: 2 });
    expect(s.messages[0]?.[2]).toEqual([SHOW, SHOW_ALL]);
    expect(s.pickRows).toHaveLength(1);
  });

  it("a summary notice's Show lists them", async () => {
    const { s, cmds } = setup({ reads: [ok(1, 2)], buttons: [SHOW], picks: ["ESC"] });
    await cmds.onNotice({ kind: "summary", count: 2 });
    expect(s.messages[0]).toEqual([
      "info",
      "2 agent proposals are waiting for your approval.",
      [SHOW],
    ]);
    expect(s.pickRows).toHaveLength(1);
  });

  it("a dismissed notice does nothing", async () => {
    const { s, cmds } = setup({ buttons: [undefined] });
    await cmds.onNotice({ kind: "one", proposal: p(1), total: 1 });
    expect(s.getIds).toEqual([]);
    expect(s.readCount).toBe(0);
  });

  it("the reopen after a gone proposal reads past the cache and drops that proposal", async () => {
    // A stale read still lists the answered one; it must not come back.
    const { s, cmds } = setup({
      reads: [ok(1, 2), ok(1, 2)],
      picks: [1],
      gets: [detail(1, { state: "accepted" }), detail(2)],
    });
    await cmds.showApprovals();
    expect(s.fresh).toEqual([false, true]);
    expect(s.messages.filter((m) => m[1].startsWith("That proposal"))).toHaveLength(1);
    expect(s.opened.map((x) => x[0])).toEqual(["Approval — label 2.md"]);
  });
});
