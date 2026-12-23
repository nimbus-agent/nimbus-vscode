// The briefing commands over a faked client and UI.

import type { BriefingRun, BriefingRunSummary, BriefingStatusResult } from "@nimbus-dev/client";
import type { BriefingClientLike } from "../../../src/briefing/client.js";
import {
  type BriefingCommandDeps,
  createBriefingCommands,
} from "../../../src/briefing/commands.js";
import type { CommandUi } from "../../../src/command-ui.js";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";

export const NOW = new Date(2026, 11, 15, 10, 0, 0).getTime();
export const AT = new Date(2026, 11, 15, 7, 30, 0).getTime();

export const rpc = (code: number, message: string): Error =>
  Object.assign(new Error(message), { code });

export function summary(over: Record<string, unknown> = {}): BriefingRunSummary {
  return {
    id: "br_1",
    firedAt: AT,
    firedBy: "schedule",
    status: "ok",
    headline: "A busy day",
    counts: null,
    toastOutcome: null,
    slotAt: null,
    errorMsg: null,
    ...over,
  } as BriefingRunSummary;
}
export const run = (over: Record<string, unknown> = {}): BriefingRun =>
  ({ ...summary(), markdown: "# Today", ...over }) as BriefingRun;
export const status = (over: Record<string, unknown> = {}): BriefingStatusResult =>
  ({
    enabled: true,
    schedule: "07:30",
    tz: "UTC",
    sections: [],
    retentionDays: 14,
    nextFireMs: null,
    lastRun: null,
    deadlines: {
      enabled: false,
      leadHours: 0,
      quietHours: 0,
      lastScanMs: null,
      lastCandidateCount: null,
      lastNoticeCount: null,
    },
    sources: [],
    toastDelivers: true,
    demo: false,
    ...over,
  }) as BriefingStatusResult;

type Step = unknown; // a result, or an Error to throw

export function setup(
  o: {
    latest?: Step[];
    list?: Step[];
    get?: Step[];
    status?: Step[];
    picks?: string[]; // run ids, "ESC" for escape
    buttons?: string[];
    connected?: boolean;
    openFails?: boolean;
    holdInfo?: boolean;
    notify?: () => boolean;
  } = {},
) {
  const q = {
    latest: [...(o.latest ?? [])],
    list: [...(o.list ?? [])],
    get: [...(o.get ?? [])],
    status: [...(o.status ?? [status()])],
  };
  const calls: string[] = [];
  const listParams: unknown[] = [];
  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const progress: string[] = [];
  const pickLabels: Array<Array<{ label: string; description?: string; detail?: string }>> = [];
  const logs: string[] = [];
  const next = (list: Step[], keep = false): unknown => {
    const v = keep ? list[0] : list.shift();
    if (v instanceof Error) throw v;
    return v;
  };
  const client: BriefingClientLike = {
    briefingLatest: async () => {
      calls.push("latest");
      return next(q.latest) as never;
    },
    briefingList: async (p) => {
      calls.push("list");
      listParams.push(p);
      return next(q.list) as never;
    },
    briefingGet: async (id) => {
      calls.push(`get:${id}`);
      return next(q.get) as never;
    },
    briefingStatus: async () => {
      calls.push("status");
      return next(q.status, q.status.length === 1) as never;
    },
  };
  let holdInfo: (() => void) | undefined;
  const msg =
    (kind: string) =>
    (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      if (o.holdInfo === true && kind === "info" && /^(That|Your morning) briefing/.test(m)) {
        return new Promise<string | undefined>((r) => {
          holdInfo = () => r(undefined);
        });
      }
      return Promise.resolve(items.length > 0 ? buttons.shift() : undefined);
    };
  const sink = (m: string) => {
    logs.push(m);
  };
  const deps: BriefingCommandDeps = {
    pick: (async (items: readonly { label: string; runId?: string }[]) => {
      pickLabels.push(items.map((i) => ({ ...i })));
      const id = picks.shift();
      return items.find((i) => i.runId === id);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (title, body) => {
      progress.push(title);
      return body();
    },
    open: async (t, c) => {
      if (o.openFails === true) throw new Error("open broke");
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: () => undefined,
    log: { error: sink, warn: sink, info: sink, debug: sink },
    client: () => (o.connected === false ? undefined : client),
    latch: createUnsupportedLatch(),
    notify: o.notify ?? (() => true),
  };
  return {
    cmds: createBriefingCommands(deps),
    deps,
    calls,
    listParams,
    opened,
    messages,
    progress,
    pickLabels,
    logs,
    releaseInfo: () => holdInfo?.(),
  };
}
