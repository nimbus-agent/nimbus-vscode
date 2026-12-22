import { join } from "node:path";
import type {
  ShareApprovalRequest,
  ShareApprovalRespondParams,
  ShareApprovalRespondResult,
  ShareCallOptions,
  ShareCreateParams,
  ShareCreateResult,
} from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import { createVersionGate } from "../../src/gateway-version.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { SHARE_DEMO, SHARE_METHOD, SHARE_UNSUPPORTED } from "../../src/share/client.js";
import type { ShareCreateClientLike } from "../../src/share/create-client.js";
import {
  createShareCreateCommands,
  NO_SESSIONS,
  SESSIONS_FAILED,
  type ShareCreateDeps,
} from "../../src/share/create-commands.js";
import { SHARE_TEXT } from "../../src/share/create-text.js";
import type { SessionSummary } from "../../src/sidebar/sessions.js";

const SESSION: SessionSummary = {
  sessionId: "s1",
  lastWriteAt: 1,
  chunkCount: 2,
  title: "Fix build",
  pinned: false,
  pinnedAt: null,
};
const PATH = "C:\\out.share.json";
const SENTINEL = "GATEWAY-SECRET-TEXT";
const HASH = "0123456789abcdef0123";

function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const rpc = (code: number, message: string, data?: unknown) =>
  Object.assign(new Error(message), { code, ...(data === undefined ? {} : { data }) });

function request(over: Partial<ShareApprovalRequest> = {}): ShareApprovalRequest {
  return {
    requestId: "req1",
    sessionId: "s1",
    kind: "transcript",
    preview: { turns: [{ text: "hello" }] },
    redactionSet: ["email"],
    sink: "file",
    destination: PATH,
    ...over,
  };
}

interface Opts {
  version?: string;
  sessions?: SessionSummary[] | Error;
  picks?: Array<string | undefined>;
  save?: { scheme: string; fsPath: string } | undefined;
  fileExists?: boolean;
  respond?: () => Promise<ShareApprovalRespondResult>;
  buttons?: Record<string, string | undefined>;
}

function setup(o: Opts = {}) {
  const handlers = new Set<(r: ShareApprovalRequest) => void>();
  const creates: Array<[ShareCreateParams, ShareCallOptions | undefined]> = [];
  let create = deferred<ShareCreateResult>();
  const answers: ShareApprovalRespondParams[] = [];
  const events: string[] = [];
  const client: ShareCreateClientLike = {
    diagGetVersion: async () => ({ version: o.version ?? "12.13.0" }),
    sessionList: async () => {
      events.push("sessionList");
      if (o.sessions instanceof Error) throw o.sessions;
      return { sessions: o.sessions ?? [SESSION] };
    },
    shareCreate: (p, opts) => {
      creates.push([p, opts]);
      events.push("create");
      return create.promise;
    },
    shareApprovalRespond: async (p) => {
      answers.push(p);
      return (o.respond ?? (async () => ({ matched: true })))();
    },
    subscribeShareApprovalRequest: (h) => {
      handlers.add(h);
      return { dispose: () => handlers.delete(h) };
    },
  };
  let current: ShareCreateClientLike | undefined = client;
  const DEFAULT_PICKS = ["Transcript", "Save to a file…", "Never"];
  const picks = [...(o.picks ?? DEFAULT_PICKS)];
  let defaultAt = 0;
  const confirms: Array<{
    title: string;
    detail: string;
    d: ReturnType<typeof deferred<string | undefined>>;
  }> = [];
  const prompts: Array<{ message: string; d: ReturnType<typeof deferred<string | undefined>> }> =
    [];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const logs: string[] = [];
  const reports: string[] = [];
  const saveCalls: Array<{ defaultPath: string; yaml: boolean }> = [];
  let shown = 0;
  const revealed: string[] = [];
  const pickPlaceholders: string[] = [];
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      return o.buttons?.[m];
    };
  const log = {
    error: (m: string) => logs.push(m),
    warn: (m: string) => logs.push(m),
    info: (m: string) => logs.push(m),
    debug: (m: string) => logs.push(m),
  };
  const latch = createUnsupportedLatch();
  const deps: ShareCreateDeps = {
    pick: (async (items: readonly { label: string }[], opts: { placeHolder: string }) => {
      pickPlaceholders.push(opts.placeHolder);
      // Once the script is used up, each later share picks the defaults again.
      const label = picks.length > 0 ? picks.shift() : DEFAULT_PICKS[defaultAt++ % 3];
      return items.find((i) => i.label === label);
    }) as ShareCreateDeps["pick"],
    input: async () => undefined,
    withProgress: async (_t, body) => body(),
    progress: async (title, body) => {
      reports.push(title);
      return body((m) => reports.push(m));
    },
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: () => undefined,
    log,
    client: () => current,
    latch,
    versionGate: createVersionGate({ timeoutMs: 3_000, log }),
    platform: "win32",
    defaultFolder: () => "C:\\work",
    saveDialog: async (opts) => {
      saveCalls.push(opts);
      return "save" in o ? o.save : { scheme: "file", fsPath: PATH };
    },
    confirm: (title, detail) => {
      const d = deferred<string | undefined>();
      confirms.push({ title, detail, d });
      return d.promise;
    },
    prompt: (message) => {
      const d = deferred<string | undefined>();
      prompts.push({ message, d });
      return d.promise;
    },
    fileExists: async () => o.fileExists ?? false,
    reveal: (p) => {
      revealed.push(p);
    },
    showShares: () => {
      shown++;
    },
    pickSession: async (sessions) => sessions[0],
  };
  const cmds = createShareCreateCommands(deps);
  return {
    cmds,
    deps,
    client,
    latch,
    creates,
    answers,
    events,
    confirms,
    prompts,
    opened,
    messages,
    logs,
    reports,
    saveCalls,
    revealed,
    pickPlaceholders,
    handlerCount: () => handlers.size,
    shown: () => shown,
    emit: (r: ShareApprovalRequest) => {
      for (const h of [...handlers]) h(r);
    },
    settle: (r: ShareCreateResult) => create.resolve(r),
    fail: (e: unknown) => create.reject(e),
    resetCreate: () => {
      create = deferred<ShareCreateResult>();
    },
    replaceClient: (c: ShareCreateClientLike | undefined) => {
      current = c;
    },
  };
}

type T = ReturnType<typeof setup>;
const row = { payload: SESSION };

/** Start a share and wait until `shareCreate` is in flight; the run is boxed so awaiting this does not await it. */
async function start(t: T, arg: unknown = row): Promise<{ run: Promise<void> }> {
  const run = t.cmds.shareSession(arg);
  await vi.waitFor(() => expect(t.creates.length).toBe(1));
  return { run };
}

async function confirmOpen(t: T, n = 1): Promise<void> {
  await vi.waitFor(() => expect(t.confirms.length).toBe(n));
}

describe("Share a Session… — the happy path", () => {
  it("sends the file share, answers Share once, and reports the hash", async () => {
    const t = setup();
    const { run } = await start(t);
    expect(t.creates[0]).toEqual([
      { sessionId: "s1", kind: "transcript", sink: { type: "file", path: PATH } },
      { timeoutMs: 150_000 },
    ]);
    expect("expiresMs" in (t.creates[0]?.[0] ?? {})).toBe(false);
    expect(t.saveCalls).toEqual([
      { defaultPath: join("C:\\work", "Fix build.share.json"), yaml: false },
    ]);
    t.emit(request());
    await confirmOpen(t);
    expect(t.confirms[0]?.title).toBe('Share this transcript of "Fix build"?');
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers).toEqual([{ requestId: "req1", approved: true }]));
    t.settle({ status: "ok", contentHash: HASH });
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.shared(HASH)]);
    expect(SHARE_TEXT.shared(HASH)).toBe("Shared. Content hash `0123456789ab`.");
    expect(t.reports).toEqual([
      "Waiting for the Gateway's consent request…",
      "Waiting for your answer…",
      "Signing and saving…",
    ]);
    expect(t.handlerCount()).toBe(0);
  });

  it("keep only, 7 days: a file sink with no path and the expiry", async () => {
    const t = setup({ picks: ["Transcript", "Keep it in Nimbus only", "7 days"] });
    const { run } = await start(t);
    expect(t.creates[0]?.[0]).toEqual({
      sessionId: "s1",
      kind: "transcript",
      sink: { type: "file" },
      expiresMs: 604_800_000,
    });
    expect(t.saveCalls).toEqual([]);
    t.settle({ status: "rejected" });
    await run;
  });

  it("a recipe saves as yaml", async () => {
    const t = setup({ picks: ["Tool-call recipe", "Save to a file…", "Never"] });
    const { run } = await start(t);
    expect(t.saveCalls[0]).toEqual({
      defaultPath: join("C:\\work", "Fix build.share.yaml"),
      yaml: true,
    });
    t.settle({ status: "rejected" });
    await run;
  });

  it("cancel answers false", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve(undefined);
    await vi.waitFor(() => expect(t.answers).toEqual([{ requestId: "req1", approved: false }]));
    t.settle({ status: "rejected" });
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.rejected]);
  });

  it("Show full preview opens the tab, then a prompt: Share answers true", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request({ preview: { who: "a@b.co" } }));
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await vi.waitFor(() => expect(t.prompts.length).toBe(1));
    expect(t.opened[0]?.[0]).toBe("Share preview — Fix build.md");
    expect(t.opened[0]?.[1]).not.toContain("a@b.co");
    t.prompts[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers).toEqual([{ requestId: "req1", approved: true }]));
    t.settle({ status: "ok", contentHash: HASH });
    await run;
  });

  it("Show full preview, then Don't share or dismissing answers false", async () => {
    for (const choice of ["Don't share", undefined]) {
      const t = setup();
      const { run } = await start(t);
      t.emit(request());
      await confirmOpen(t);
      t.confirms[0]?.d.resolve("Show full preview");
      await vi.waitFor(() => expect(t.prompts.length).toBe(1));
      t.prompts[0]?.d.resolve(choice);
      await vi.waitFor(() => expect(t.answers).toEqual([{ requestId: "req1", approved: false }]));
      t.settle({ status: "rejected" });
      await run;
    }
  });
});

describe("only its own request, once", () => {
  it("ignores a foreign request and a second match", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request({ sessionId: "other", requestId: "x" }));
    t.emit(request());
    t.emit(request({ requestId: "req2" }));
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers.length).toBe(1));
    t.settle({ status: "ok", contentHash: HASH });
    await run;
    expect(t.confirms.length).toBe(1);
    expect(t.answers).toEqual([{ requestId: "req1", approved: true }]);
  });
});

describe("no late approval", () => {
  it("the create settles while the modal is open: Share sends nothing", async () => {
    const t = setup();
    const run = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates.length).toBe(1));
    t.emit(request());
    await confirmOpen(t);
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    t.confirms[0]?.d.resolve("Share");
    await run;
    expect(t.answers).toEqual([]);
  });

  it("the client changes while the modal is open: Share sends nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.replaceClient({ ...t.client });
    t.confirms[0]?.d.resolve("Share");
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await run;
    expect(t.answers).toEqual([]);
  });

  it("settled while the preview tab opens: no prompt, no answer", async () => {
    const t = setup();
    const gate = deferred<void>();
    t.deps.open = async () => gate.promise;
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    gate.resolve();
    await run;
    expect(t.prompts).toEqual([]);
    expect(t.answers).toEqual([]);
  });

  it("a client change while the preview tab opens: no prompt, no answer", async () => {
    const t = setup();
    const gate = deferred<void>();
    t.deps.open = async () => gate.promise;
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await new Promise((r) => setTimeout(r, 5));
    t.replaceClient({ ...t.client });
    gate.resolve();
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await run;
    expect(t.prompts).toEqual([]);
    expect(t.answers).toEqual([]);
  });

  it("settled while the prompt is open: Share sends nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await vi.waitFor(() => expect(t.prompts.length).toBe(1));
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    t.prompts[0]?.d.resolve("Share");
    await run;
    expect(t.answers).toEqual([]);
  });

  it("the client changes while the prompt is open: Share sends nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await vi.waitFor(() => expect(t.prompts.length).toBe(1));
    t.replaceClient({ ...t.client });
    t.prompts[0]?.d.resolve("Share");
    await new Promise((r) => setTimeout(r, 5));
    t.settle({ status: "rejected" });
    await run;
    expect(t.answers).toEqual([]);
  });
});

describe("one share at a time", () => {
  it("a second share while one waits says busy and calls nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    await t.cmds.shareSession(row);
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.busy]);
    expect(t.creates.length).toBe(1);
    t.settle({ status: "rejected" });
    await run;
  });

  it("is released only after the create settles and the modal closes", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.settle({ status: "rejected" });
    await new Promise((r) => setTimeout(r, 5));
    t.messages.length = 0;
    await t.cmds.shareSession(row);
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.busy]);
    t.confirms[0]?.d.resolve(undefined);
    await run;
    t.resetCreate();
    const second = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates.length).toBe(2));
    t.settle({ status: "rejected" });
    await second;
  });

  it("is released after a throw", async () => {
    const t = setup();
    const { run } = await start(t);
    t.fail(rpc(-32000, SENTINEL));
    await run;
    t.resetCreate();
    const second = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates.length).toBe(2));
    t.settle({ status: "rejected" });
    await second;
  });

  it("is released on a cancel before send (escape at the kind pick)", async () => {
    const t = setup({ picks: [undefined, "Transcript", "Save to a file…", "Never"] });
    await t.cmds.shareSession(row);
    expect(t.creates.length).toBe(0);
    const { run } = await start(t);
    t.settle({ status: "rejected" });
    await run;
  });
});

describe("the answer", () => {
  it("matched: false says so once; the later rejected adds nothing", async () => {
    const t = setup({ respond: async () => ({ matched: false }) });
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers.length).toBe(1));
    t.settle({ status: "rejected" });
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.noLongerPending]);
  });

  it("a respond that throws says the Gateway will decline", async () => {
    const t = setup({
      respond: async () => {
        throw rpc(-32000, SENTINEL);
      },
    });
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers.length).toBe(1));
    t.settle({ status: "rejected" });
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.answerFailed]);
    expect(t.logs.join("\n")).not.toContain(SENTINEL);
  });

  it("rejected with no request seen says it never reached the editor", async () => {
    const t = setup();
    const { run } = await start(t);
    t.settle({ status: "rejected" });
    await run;
    const text = t.messages.map((m) => m[1]).join(" ");
    expect(text).toContain(SHARE_TEXT.rejected);
    expect(text).toContain(SHARE_TEXT.neverReached);
  });
});

describe("errors", () => {
  async function failWith(e: unknown, o: Opts = {}) {
    const t = setup(o);
    const { run } = await start(t);
    t.fail(e);
    await run;
    return t;
  }

  it("-32602: the settings were refused", async () => {
    const t = await failWith(rpc(-32602, SENTINEL));
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.badParams]);
  });

  it("forbidden, by data.code or by the message prefix", async () => {
    for (const e of [
      rpc(-32000, SENTINEL, { code: "ERR_SHARE_FORBIDDEN_CLIENT" }),
      rpc(-32000, `ERR_SHARE_FORBIDDEN_CLIENT: ${SENTINEL}`),
    ]) {
      const t = await failWith(e);
      expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.forbidden]);
    }
  });

  it("demo and -32601 latch the share namespace", async () => {
    const demo = await failWith(rpc(-32000, SENTINEL, { code: "ERR_DEMO_FORBIDDEN" }));
    expect(demo.latch.get(SHARE_METHOD)).toBe(SHARE_DEMO);
    const old = await failWith(rpc(-32601, SENTINEL));
    expect(old.latch.get(SHARE_METHOD)).toBe(SHARE_UNSUPPORTED);
    await old.cmds.shareSession(row);
    expect(old.creates.length).toBe(1);
  });

  it("anything else: failed, with Show My Shares", async () => {
    const t = await failWith(rpc(-32000, SENTINEL), {
      buttons: { [SHARE_TEXT.failed]: "Show My Shares" },
    });
    expect(t.messages[0]?.[1]).toBe(SHARE_TEXT.failed);
    await vi.waitFor(() => expect(t.shown()).toBe(1));
  });

  it("a rejection after the connection was replaced says so and latches nothing", async () => {
    const t = setup();
    const { run } = await start(t);
    t.replaceClient({ ...t.client });
    t.fail(rpc(-32601, SENTINEL));
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.connectionChanged]);
    expect(t.latch.get(SHARE_METHOD)).toBeUndefined();
  });

  it("never shows or logs the Gateway's message", async () => {
    for (const e of [rpc(-32602, SENTINEL), rpc(-32000, SENTINEL), rpc(-32601, SENTINEL)]) {
      const t = await failWith(e);
      const all = [...t.messages.flatMap((m) => [m[1], ...m[2]]), ...t.logs].join("\n");
      expect(all).not.toContain(SENTINEL);
    }
  });
});

describe("before the create", () => {
  it("an older Gateway is told so, with no pick", async () => {
    const t = setup({ version: "12.12.0" });
    await t.cmds.shareSession(row);
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.oldGateway]);
    expect(t.pickPlaceholders).toEqual([]);
    expect(t.creates).toEqual([]);
  });

  it("a non-file save location stops with no call", async () => {
    const t = setup({ save: { scheme: "vscode-remote", fsPath: "/x" } });
    await t.cmds.shareSession(row);
    expect(t.creates).toEqual([]);
  });

  it("a replaced connection during the picks stops at send", async () => {
    const t = setup();
    t.deps.saveDialog = async () => {
      t.replaceClient({ ...t.client });
      return { scheme: "file", fsPath: PATH };
    };
    await t.cmds.shareSession(row);
    expect(t.creates).toEqual([]);
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.connectionChanged]);
  });

  it("a row argument skips the session pick; none lists them", async () => {
    const t = setup();
    const { run } = await start(t);
    expect(t.events).not.toContain("sessionList");
    t.settle({ status: "rejected" });
    await run;
    const u = setup();
    const { run: run2 } = await start(u, null);
    expect(u.events[0]).toBe("sessionList");
    u.settle({ status: "rejected" });
    await run2;
  });

  it("no sessions, or a failed list, says so", async () => {
    const empty = setup({ sessions: [] });
    await empty.cmds.shareSession();
    expect(empty.messages.map((m) => m[1])).toEqual([NO_SESSIONS]);
    expect(NO_SESSIONS).toBe("No sessions to share.");
    const failed = setup({ sessions: new Error(SENTINEL) });
    await failed.cmds.shareSession();
    expect(failed.messages.map((m) => m[1])).toEqual([SESSIONS_FAILED]);
    expect(SESSIONS_FAILED).toBe("Nimbus could not read the sessions.");
  });
});

describe("after a share", () => {
  it("offers Reveal only when the file exists", async () => {
    for (const exists of [true, false]) {
      const t = setup({ fileExists: exists });
      const { run } = await start(t);
      t.settle({ status: "ok", contentHash: HASH });
      await run;
      const items = t.messages[0]?.[2] ?? [];
      expect(items.includes("Reveal in File Explorer")).toBe(exists);
      expect(items).toContain("Show My Shares");
    }
  });
});

describe("review fixes", () => {
  it("a prompt left unanswered after the create settles does not hold the lock", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Show full preview");
    await vi.waitFor(() => expect(t.prompts.length).toBe(1));
    t.settle({ status: "rejected" });
    await run; // the prompt is never answered
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.rejected]);
    t.resetCreate();
    const second = t.cmds.shareSession(row);
    await vi.waitFor(() => expect(t.creates.length).toBe(2));
    t.settle({ status: "rejected" });
    await second;
    t.prompts[0]?.d.resolve("Share");
    await new Promise((r) => setTimeout(r, 5));
    expect(t.answers).toEqual([]);
  });

  it("an approved share whose result is lost points at Show My Shares, even after a reconnect", async () => {
    const t = setup();
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers.length).toBe(1));
    t.replaceClient({ ...t.client });
    t.fail(rpc(-32000, SENTINEL));
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.failed]);
    expect(t.messages[0]?.[2]).toContain("Show My Shares");
  });

  it("a failed answer then a failed create says one thing", async () => {
    const t = setup({
      respond: async () => {
        throw rpc(-32000, SENTINEL);
      },
    });
    const { run } = await start(t);
    t.emit(request());
    await confirmOpen(t);
    t.confirms[0]?.d.resolve("Share");
    await vi.waitFor(() => expect(t.answers.length).toBe(1));
    t.replaceClient(undefined);
    t.fail(rpc(-32000, SENTINEL));
    await run;
    expect(t.messages.map((m) => m[1])).toEqual([SHARE_TEXT.answerFailed]);
  });
});
