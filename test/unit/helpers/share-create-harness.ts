// Share a Session with its client, UI and approval faked.

import type {
  ShareApprovalRequest,
  ShareApprovalRespondParams,
  ShareApprovalRespondResult,
  ShareCallOptions,
  ShareCreateParams,
  ShareCreateResult,
} from "@nimbus-dev/client";
import { expect, vi } from "vitest";
import { createVersionGate } from "../../../src/gateway-version.js";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";
import type { ShareCreateClientLike } from "../../../src/share/create-client.js";
import {
  createShareCreateCommands,
  type ShareCreateDeps,
} from "../../../src/share/create-commands.js";
import type { SessionSummary } from "../../../src/sidebar/sessions.js";

const SESSION: SessionSummary = {
  sessionId: "s1",
  lastWriteAt: 1,
  chunkCount: 2,
  title: "Fix build",
  pinned: false,
  pinnedAt: null,
};
export const PATH = "C:\\out.share.json";
export const SENTINEL = "GATEWAY-SECRET-TEXT";
export const HASH = "0123456789abcdef0123";

export function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export const rpc = (code: number, message: string, data?: unknown) =>
  Object.assign(new Error(message), { code, ...(data === undefined ? {} : { data }) });

export function request(over: Partial<ShareApprovalRequest> = {}): ShareApprovalRequest {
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

export interface Opts {
  version?: string;
  sessions?: SessionSummary[] | Error;
  picks?: Array<string | undefined>;
  save?: { scheme: string; fsPath: string } | undefined;
  fileExists?: boolean;
  respond?: () => Promise<ShareApprovalRespondResult>;
  buttons?: Record<string, string | undefined>;
}

export function setup(o: Opts = {}) {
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
export const row = { payload: SESSION };

/** Start a share and wait until `shareCreate` is in flight; the run is boxed so awaiting this does not await it. */
export async function start(t: T, arg: unknown = row): Promise<{ run: Promise<void> }> {
  const run = t.cmds.shareSession(arg);
  await vi.waitFor(() => expect(t.creates.length).toBe(1));
  return { run };
}

export async function confirmOpen(t: T, n = 1): Promise<void> {
  await vi.waitFor(() => expect(t.confirms.length).toBe(n));
}
