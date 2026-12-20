import {
  JsonRpcError,
  type ShareInboxResult,
  type ShareListResult,
  type ShareVerifyResult,
} from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  SHARE_DEMO,
  SHARE_METHOD,
  SHARE_UNSUPPORTED,
  type ShareClientLike,
} from "../../src/share/client.js";
import { createShareCommands } from "../../src/share/commands.js";
import {
  receivedTitle,
  renderReceived,
  renderShare,
  renderVerify,
  shareTitle,
  verifyTitle,
} from "../../src/share/render.js";
import type { SessionSummary } from "../../src/sidebar/sessions.js";
import { inboxRow, NOW, record } from "./share-fixtures.js";

type Answer<T> = T | Error | (() => Promise<T>);
const answer = <T>(a: Answer<T>): Promise<T> =>
  a instanceof Error
    ? Promise.reject(a)
    : typeof a === "function"
      ? (a as () => Promise<T>)()
      : Promise.resolve(a);

const SECRET = "secret-gateway-text";
const demo = () => new JsonRpcError("ERR_DEMO_FORBIDDEN: no", -32000, { kind: "demo_forbidden" });
const missing = () => new JsonRpcError("Method not found", -32601, undefined);
const VERIFIED: ShareVerifyResult = {
  ok: true,
  signatureValid: true,
  contentHashValid: true,
  expired: false,
  errors: [],
};
const SESSION: SessionSummary = {
  sessionId: "sess_1",
  lastWriteAt: NOW,
  chunkCount: 3,
  title: "Deploy",
  pinned: false,
  pinnedAt: null,
};
const MiB = 1024 * 1024;

function setup(
  o: {
    picks?: string[];
    inputs?: string[];
    buttons?: string[];
    list?: Array<Answer<ShareListResult>>;
    inbox?: Array<Answer<ShareInboxResult>>;
    verify?: Array<Answer<ShareVerifyResult>>;
    sessions?: Answer<SessionSummary[]>;
    trusted?: boolean;
    folder?: boolean;
    file?: { path: string; name: string; dirty: boolean } | undefined;
    bytes?: Uint8Array | "not-file" | undefined;
  } = {},
) {
  const picks = [...(o.picks ?? [])];
  const inputs = [...(o.inputs ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const lists = [...(o.list ?? [{ shares: [record()] }])];
  const inboxes = [...(o.inbox ?? [{ inbox: [inboxRow()], invalid: [] }])];
  const verifies = [...(o.verify ?? [VERIFIED])];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const pickCalls: Array<{ labels: string[]; placeHolder: string }> = [];
  const calls: Array<[string, unknown, unknown]> = [];
  const typed: string[] = [];
  const copied: string[] = [];
  const logs: string[] = [];
  const reads: Array<[string, number]> = [];
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const ui: CommandUi = {
    pick: (async (items: readonly { label: string }[], opts: { placeHolder: string }) => {
      pickCalls.push({ labels: items.map((i) => i.label), placeHolder: opts.placeHolder });
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => inputs.shift(),
    withProgress: async (_t, body) => body(),
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: (u) => u,
    log: {
      error: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
  };
  const make = (): ShareClientLike => ({
    shareList: (p) => {
      calls.push(["list", p, undefined]);
      return answer(lists.shift() ?? { shares: [record()] });
    },
    shareInbox: (p) => {
      calls.push(["inbox", p, undefined]);
      return answer(inboxes.shift() ?? { inbox: [], invalid: [] });
    },
    shareVerify: (p, opts) => {
      calls.push(["verify", p, opts]);
      return answer(verifies.shift() ?? VERIFIED);
    },
  });
  let client: ShareClientLike | undefined = make();
  const latch = createUnsupportedLatch();
  const cmds = createShareCommands({
    ...ui,
    client: () => client,
    latch,
    sessionFromNode: (n) => (n === "row" ? { sessionId: "sess_row", title: null } : undefined),
    listSessions: () => answer(o.sessions ?? [SESSION]),
    typeInTerminal: (c) => typed.push(c),
    copy: async (t) => {
      copied.push(t);
    },
    isTrusted: () => o.trusted ?? true,
    hasFolder: () => o.folder ?? true,
    fileFromArg: () =>
      "file" in o ? o.file : { path: "C:/w/share.json", name: "share.json", dirty: false },
    readFile: async (p, max) => {
      reads.push([p, max]);
      return "bytes" in o ? o.bytes : new Uint8Array([1, 2, 3]);
    },
  });
  return {
    ui,
    opened,
    messages,
    pickCalls,
    calls,
    typed,
    copied,
    logs,
    reads,
    latch,
    cmds,
    replace: () => {
      client = make();
    },
    disconnect: () => {
      client = undefined;
    },
  };
}

describe("share a session", () => {
  it("a row: three picks, then Open in Terminal types the line", async () => {
    const t = setup({
      picks: ["Transcript", "A file in this folder", "In a week"],
      buttons: ["Open in Terminal"],
    });
    await t.cmds.share("row");
    expect(t.typed).toEqual([
      "nimbus share create sess_row --out ./nimbus-share-sess_row.json --expires 7d",
    ]);
    expect(t.calls).toEqual([]);
    expect(t.messages[0]?.[1]).toContain("redacted share");
    expect(t.messages[0]?.[2]).toEqual(["Open in Terminal", "Copy"]);
  });

  it("from the palette: a session pick, then Copy", async () => {
    const t = setup({
      picks: ["Deploy", "Recipe", "The configured HTTP sink", "Never"],
      buttons: ["Copy"],
    });
    await t.cmds.share();
    expect(t.copied).toEqual(["nimbus share create sess_1 --as-recipe --http"]);
    expect(t.typed).toEqual([]);
  });

  it("a peer is asked for", async () => {
    const t = setup({
      picks: ["Transcript", "A federation peer…", "In a day"],
      inputs: ["peer_x"],
      buttons: ["Copy"],
    });
    await t.cmds.share("row");
    expect(t.copied).toEqual(["nimbus share create sess_row --to-peer peer_x --expires 1d"]);
  });

  it("cancelling any pick stops", async () => {
    for (const picks of [[], ["Transcript"], ["Transcript", "The configured HTTP sink"]]) {
      const t = setup({ picks });
      await t.cmds.share("row");
      expect(t.messages).toEqual([]);
    }
  });

  it("no folder: no file option; untrusted: Copy only", async () => {
    const t = setup({
      folder: false,
      trusted: false,
      picks: ["Transcript", "The configured HTTP sink", "Never"],
    });
    await t.cmds.share("row");
    expect(t.pickCalls[1]?.labels).not.toContain("A file in this folder");
    expect(t.messages[0]?.[2]).toEqual(["Copy"]);
  });

  it("an id it cannot quote says so before any pick", async () => {
    const t = setup({ sessions: [{ ...SESSION, sessionId: "-bad id" }], picks: ["Deploy"] });
    await t.cmds.share();
    expect(t.pickCalls).toHaveLength(1);
    expect(t.messages[0]?.[1]).toContain("cannot be quoted safely");
  });

  it("palette: not connected, no sessions, a failed list", async () => {
    const a = setup();
    a.disconnect();
    await a.cmds.share();
    expect(a.messages[0]?.[0]).toBe("info");
    const b = setup({ sessions: [] });
    await b.cmds.share();
    expect(b.messages[0]?.[1]).toContain("no sessions");
    const c = setup({ sessions: new Error(SECRET) });
    await c.cmds.share();
    expect(c.messages[0]?.[0]).toBe("error");
    expect(c.messages[0]?.[1]).not.toContain(SECRET);
  });
});

describe("show my shares", () => {
  it("list, pick, tab", async () => {
    const t = setup({ picks: ["transcript"] });
    await t.cmds.showShares();
    expect(t.calls[0]?.[1]).toEqual({});
    expect(t.opened).toEqual([[shareTitle(record()), renderShare(record(), NOW)]]);
  });

  it("Include expired re-reads once, and is not offered again", async () => {
    const t = setup({ picks: ["Include expired…", "transcript"] });
    await t.cmds.showShares();
    expect(t.calls.map((c) => c[1])).toEqual([{}, { includeExpired: true }]);
    expect(t.pickCalls[1]?.labels).not.toContain("Include expired…");
  });

  it("none says so", async () => {
    const t = setup({ list: [{ shares: [] }], picks: [] });
    await t.cmds.showShares();
    expect(t.messages[0]?.[0]).toBe("info");
  });

  it("demo latched as information; method not found as a warning; replaced latches nothing", async () => {
    const d = setup({ list: [demo()] });
    await d.cmds.showShares();
    await d.cmds.showInbox();
    expect(d.messages).toEqual([
      ["info", SHARE_DEMO, []],
      ["info", SHARE_DEMO, []],
    ]);
    const m = setup({ inbox: [missing()] });
    await m.cmds.showInbox();
    expect(m.latch.get(SHARE_METHOD)).toBe(SHARE_UNSUPPORTED);
    expect(m.messages[0]).toEqual(["warn", SHARE_UNSUPPORTED, []]);
    const r = setup({
      list: [
        async () => {
          r.replace();
          throw demo();
        },
      ],
    });
    await r.cmds.showShares();
    expect(r.latch.get(SHARE_METHOD)).toBeUndefined();
  });

  it("another failure offers Retry and logs no Gateway text", async () => {
    const t = setup({
      list: [new Error(SECRET), { shares: [record()] }],
      buttons: ["Retry"],
      picks: ["transcript"],
    });
    await t.cmds.showShares();
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
    expect(t.opened).toHaveLength(1);
    expect(t.logs.join("\n")).not.toContain(SECRET);
  });
});

describe("show shares received", () => {
  it("pick, tab", async () => {
    const t = setup({ picks: ["alice-gw"] });
    await t.cmds.showInbox();
    expect(t.opened).toEqual([[receivedTitle(inboxRow()), renderReceived(inboxRow(), NOW)]]);
  });

  it("invalid rows: counted in the placeholder, or said when alone", async () => {
    const bad = { id: null, error: "x", raw: {} };
    const mixed = setup({ inbox: [{ inbox: [inboxRow()], invalid: [bad, bad] }], picks: [] });
    await mixed.cmds.showInbox();
    expect(mixed.pickCalls[0]?.placeHolder).toContain("2 could not be read");
    const alone = setup({ inbox: [{ inbox: [], invalid: [bad] }] });
    await alone.cmds.showInbox();
    expect(alone.messages[0]?.[1]).toContain("1 received share could not be read");
  });

  it("none says so", async () => {
    const t = setup({ inbox: [{ inbox: [], invalid: [] }] });
    await t.cmds.showInbox();
    expect(t.messages[0]?.[0]).toBe("info");
  });
});

describe("verify a share file", () => {
  it("sends the bytes, opens the tab", async () => {
    const t = setup({ file: { path: "C:/w/s.json", name: "s.json", dirty: true } });
    await t.cmds.verify();
    expect(t.reads).toEqual([["C:/w/s.json", 2 * MiB + 1]]);
    expect(t.calls[0]?.[1]).toEqual({ bytesB64: Buffer.from([1, 2, 3]).toString("base64") });
    expect(t.calls[0]?.[2]).toEqual({ timeoutMs: 30_000 });
    expect(t.opened).toEqual([[verifyTitle("s.json"), renderVerify(VERIFIED, "s.json", true)]]);
  });

  it("exactly 2 MiB is sent; more is refused before any call", async () => {
    const ok = setup({ bytes: new Uint8Array(2 * MiB) });
    await ok.cmds.verify();
    expect(ok.calls).toHaveLength(1);
    const big = setup({ bytes: new Uint8Array(2 * MiB + 1) });
    await big.cmds.verify();
    expect(big.calls).toEqual([]);
    expect(big.messages[0]?.[1]).toContain("2 MB");
  });

  it("no file, not a file, unreadable", async () => {
    const none = setup({ file: undefined });
    await none.cmds.verify();
    expect(none.messages[0]?.[0]).toBe("info");
    const dir = setup({ bytes: "not-file" });
    await dir.cmds.verify();
    const gone = setup({ bytes: undefined });
    await gone.cmds.verify();
    expect([...dir.calls, ...gone.calls]).toEqual([]);
    expect(dir.messages[0]?.[0]).toBe("warn");
    expect(gone.messages[0]?.[0]).toBe("warn");
  });

  it("latched and not connected", async () => {
    const t = setup({ verify: [demo()] });
    await t.cmds.verify();
    await t.cmds.verify();
    expect(t.calls).toHaveLength(1);
    const d = setup();
    d.disconnect();
    await d.cmds.verify();
    expect(d.messages[0]?.[0]).toBe("info");
    expect(d.reads).toEqual([]);
  });
});
