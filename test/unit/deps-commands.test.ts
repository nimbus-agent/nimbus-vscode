import type { DepsAuditHistoryResult } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { NOT_CONNECTED, RETRY } from "../../src/command-read.js";
import {
  DEPS_FORBIDDEN,
  DEPS_HISTORY_METHOD,
  DEPS_UNSUPPORTED,
  type DepsClientLike,
} from "../../src/deps/client.js";
import { createDepsCommands, type DepsCommandDeps } from "../../src/deps/commands.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { recordDialogs } from "./helpers/fake-dialogs.js";

const EMPTY: DepsAuditHistoryResult = {
  kind: "deps_audit_history",
  pkg: "lodash",
  service: null,
  readAtMs: 0,
  repos: [],
  reposTotal: 0,
  mergedScanTruncated: false,
  localTruncated: false,
  gaps: [],
  markdown: "",
};
const FOUND: DepsAuditHistoryResult = { ...EMPTY, localTruncated: true };

const rpcError = (code: number, message: string): Error =>
  Object.assign(new Error(message), { code });

function setup(
  o: {
    typed?: string | undefined;
    answers?: Array<DepsAuditHistoryResult | Error>;
    buttons?: string[];
    connected?: boolean;
    onRead?: (swap: () => void) => void;
    onInput?: (swap: () => void) => void;
  } = {},
) {
  const answers = [...(o.answers ?? [EMPTY])];
  const messages: Array<[string, string, string[]]> = [];
  const opened: Array<[string, string]> = [];
  const logs: string[] = [];
  const sent: unknown[] = [];
  const inputs: string[] = [];
  const msg = recordDialogs(messages, [...(o.buttons ?? [])]);
  const latch = createUnsupportedLatch();
  const makeClient = (): DepsClientLike => ({
    depsAuditHistory: async (params) => {
      sent.push(params);
      o.onRead?.(swap);
      const a = answers.shift() ?? EMPTY;
      if (a instanceof Error) throw a;
      return a;
    },
  });
  let client: DepsClientLike | undefined = o.connected === false ? undefined : makeClient();
  const swap = (): void => {
    client = makeClient();
  };
  const log = (m: string): void => void logs.push(m);
  const deps: DepsCommandDeps = {
    pick: async () => undefined,
    input: async (opts) => {
      inputs.push(opts.value);
      o.onInput?.(swap);
      return "typed" in o ? o.typed : " lodash ";
    },
    withProgress: (_title, body) => body(),
    open: async (t, c) => void opened.push([t, c]),
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: () => undefined,
    log: { error: log, warn: log, info: log, debug: log },
    client: () => client,
    latch,
    editor: () => ({
      fileName: "a.ts",
      selectionText: "react",
      line: 0,
      lineAt: () => "",
    }),
  };
  return { cmds: createDepsCommands(deps), messages, opened, logs, sent, inputs, latch };
}

describe("Show Package History…", () => {
  it("pre-fills from the editor, sends only the trimmed name and opens the tab", async () => {
    const s = setup({ answers: [FOUND] });
    await s.cmds.showHistory();
    expect(s.inputs).toEqual(["react"]);
    expect(s.sent).toEqual([{ pkg: "lodash" }]);
    expect(s.opened.map(([t]) => t)).toEqual(["Package history — lodash.md"]);
    expect(s.messages).toEqual([]);
  });

  it("nothing found is a message, not a tab", async () => {
    const s = setup();
    await s.cmds.showHistory();
    expect(s.opened).toEqual([]);
    expect(s.messages[0]?.[0]).toBe("info");
    expect(s.messages[0]?.[1]).toContain("no version history for lodash");
  });

  it("a dismissed box or an invalid name reads nothing", async () => {
    for (const typed of [undefined, "two words"]) {
      const s = setup({ typed });
      await s.cmds.showHistory();
      expect(s.sent).toEqual([]);
      expect(s.messages).toEqual([]);
    }
  });

  it("disconnected says so without asking for a name", async () => {
    const s = setup({ connected: false });
    await s.cmds.showHistory();
    expect(s.inputs).toEqual([]);
    expect(s.messages).toEqual([["info", NOT_CONNECTED, []]]);
  });

  it.each([
    [rpcError(-32601, "Method not found"), DEPS_UNSUPPORTED],
    [rpcError(-32000, "ERR_DEPS_FORBIDDEN_CLIENT: no"), DEPS_FORBIDDEN],
  ])("a lasting refusal is latched, and then said without asking", async (e, sentence) => {
    const s = setup({ answers: [e] });
    await s.cmds.showHistory();
    await s.cmds.showHistory();
    expect(s.messages).toEqual([
      ["warn", sentence, []],
      ["warn", sentence, []],
    ]);
    expect(s.inputs).toHaveLength(1);
    expect(s.latch.get(DEPS_HISTORY_METHOD)).toBe(sentence);
  });

  it("another failure offers Retry, and never shows or logs the Gateway's message", async () => {
    const s = setup({ answers: [rpcError(-32603, "SENTINEL"), FOUND], buttons: [RETRY] });
    await s.cmds.showHistory();
    expect(s.sent).toHaveLength(2);
    expect(s.opened).toHaveLength(1);
    expect(JSON.stringify([s.messages, s.logs])).not.toContain("SENTINEL");
  });

  it("an answer from a replaced connection opens nothing", async () => {
    const s = setup({ answers: [FOUND], onRead: (swap) => swap() });
    await s.cmds.showHistory();
    expect(s.opened).toEqual([]);
    expect(s.messages[0]?.[1]).toContain("connection changed");
  });

  it("a reconnect while the box is open reads through the new connection", async () => {
    const s = setup({ answers: [FOUND], onInput: (swap) => swap() });
    await s.cmds.showHistory();
    expect(s.opened).toHaveLength(1);
  });
});
