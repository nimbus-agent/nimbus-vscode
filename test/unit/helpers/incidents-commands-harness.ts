// One incident record, timeline and findings, behind a faked client and UI.

import type {
  IncidentFindingsResult,
  IncidentGetResult,
  IncidentListResult,
  IncidentProposalsResult,
  IncidentRecordDetail,
  IncidentSummary,
  IncidentTimelineResult,
} from "@nimbus-dev/client";
import type { CommandUi } from "../../../src/command-ui.js";
import { createVersionGate } from "../../../src/gateway-version.js";
import {
  createIncidentCommands,
  type IncidentCommandClient,
  type IncidentCommandDeps,
} from "../../../src/incidents/commands.js";
import { type IncidentLoad, rowId } from "../../../src/incidents/list.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../../src/rpc-errors.js";

export const NOW = Date.parse("2026-12-15T12:00:00Z");
export const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
export const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

export function sum(over: Partial<IncidentSummary> & { id: string }): IncidentSummary {
  return {
    triggerItemId: `t-${over.id}`,
    triggerService: "pagerduty",
    service: "pay",
    title: `Title ${over.id}`,
    severity: "high",
    status: "open",
    openedAtMs: NOW - 3_600_000,
    version: 1,
    assembledAtMs: NOW - 120_000,
    checkedAtMs: NOW - 60_000,
    ...over,
  };
}

export const ID = "inc_0123456789abcdef";
export const OPEN = sum({ id: ID, title: "Payments down" });
export const OTHER_OPEN = sum({ id: "inc_aaaaaaaaaaaaaaaa", title: "Queue lag", service: null });
export const CLOSED = sum({ id: "inc_bbbbbbbbbbbbbbbb", title: "Old one", status: "closed" });
export const ROWS: IncidentLoad = {
  kind: "rows",
  open: [OPEN, OTHER_OPEN],
  recent: [CLOSED],
  openCapped: false,
};

export const DETAIL: IncidentRecordDetail = {
  summary: OPEN,
  record: null,
  markdown: "# record",
  versions: [{ version: 1, assembledAtMs: NOW - 1000, sha256: "abcdef0123456789" }],
  triggerStillIndexed: true,
  cascade: null,
};
export const TIMELINE: IncidentTimelineResult = {
  recordId: ID,
  version: 1,
  currentVersion: 1,
  events: [],
  notes: [],
};
export const FINDINGS = {
  findings: [
    { kind: "radar", key: "k1", service: "pay", openedAtMs: 1, lastSeenAtMs: 2, detail: {} },
    { kind: "radar", key: "k2", service: "auth", openedAtMs: 1, lastSeenAtMs: 3, detail: {} },
  ],
} as unknown as IncidentFindingsResult;

export type Answer = unknown; // a result, or an Error to throw

export function setup(
  o: {
    loads?: IncidentLoad[]; // what successive ensureLoaded calls return
    last?: IncidentLoad; // lastLoad() before any ensureLoaded
    gets?: Answer[];
    timelines?: Answer[];
    findings?: Answer[];
    lists?: Answer[];
    advisory?: Answer[];
    connected?: boolean;
    picks?: Array<string | undefined>; // labels; undefined = escape
    buttons?: Array<string | undefined>;
    latch?: UnsupportedLatch;
    version?: string;
    proposals?: Answer[]; // a result, an Error, or "hang" to never settle
  } = {},
) {
  const loads = [...(o.loads ?? [])];
  let last = o.last;
  const byRow = new Map<string, IncidentSummary>();
  const index = (l: IncidentLoad | undefined): void => {
    byRow.clear();
    if (l?.kind === "rows") for (const s of [...l.open, ...l.recent]) byRow.set(rowId(s.id), s);
  };
  index(last);
  const ensureCalls: Array<{ force?: true } | undefined> = [];
  let refreshes = 0;
  const events: string[] = [];
  const view: IncidentCommandDeps["view"] = {
    ensureLoaded: async (opts) => {
      ensureCalls.push(opts);
      events.push("ensureLoaded");
      const next = loads.shift() ?? last ?? { kind: "failed", message: "no load scripted" };
      last = next;
      index(next);
      return next;
    },
    lastLoad: () => last,
    resolve: (arg) => {
      if (typeof arg !== "object" || arg === null) return undefined;
      const id: unknown = (arg as { id?: unknown }).id;
      return typeof id === "string" ? byRow.get(id) : undefined;
    },
    refresh: () => {
      refreshes++;
    },
  };

  const answer = (queue: Answer[], fallback: unknown) => {
    const next = queue.length > 0 ? queue.shift() : fallback;
    if (next instanceof Error) throw next;
    return next;
  };
  const gets = [...(o.gets ?? [])];
  const timelines = [...(o.timelines ?? [])];
  const findings = [...(o.findings ?? [])];
  const lists = [...(o.lists ?? [])];
  const advisory = [...(o.advisory ?? [])];
  const advisoryCalls: string[] = [];
  const proposals = [...(o.proposals ?? [])];
  const proposalCalls: unknown[] = [];
  let versionReads = 0;
  const calls: Array<[string, unknown]> = [];
  const client: IncidentCommandClient = {
    incidentList: async (p) => {
      calls.push(["list", p]);
      events.push("call");
      return answer(lists, {
        status: "ok",
        records: [],
        sources: [],
        groups: [],
      }) as IncidentListResult;
    },
    incidentGet: async (id) => {
      calls.push(["get", id]);
      events.push("call");
      return answer(gets, { record: DETAIL }) as IncidentGetResult;
    },
    incidentTimeline: async (p) => {
      calls.push(["timeline", p]);
      events.push("call");
      return answer(timelines, TIMELINE) as IncidentTimelineResult;
    },
    incidentFindings: async (p) => {
      calls.push(["findings", p]);
      events.push("call");
      return answer(findings, FINDINGS) as IncidentFindingsResult;
    },
    // Kept out of `calls`: the advisory read rides alongside each tab read.
    incidentAdvisory: async () => {
      advisoryCalls.push("advisory");
      return answer(advisory, { advisory: false }) as { advisory: boolean };
    },
    incidentProposals: async (p) => {
      proposalCalls.push(p);
      events.push("proposals");
      if (proposals[0] === "hang") return new Promise<never>(() => {});
      return answer(proposals, {
        recordId: ID,
        version: 1,
        advisory: false,
        proposals: [],
        unavailable: [],
        derived: [],
      }) as IncidentProposalsResult;
    },
    diagGetVersion: async () => {
      versionReads++;
      return { version: o.version ?? "12.12.0" };
    },
  };

  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const pickCalls: Array<{ items: Array<{ label: string; description?: string }>; ph: string }> =
    [];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const progress: string[] = [];
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      events.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const deps: IncidentCommandDeps = {
    pick: (async (items: readonly { label: string; description?: string }[], opts) => {
      pickCalls.push({
        items: items.map((i) => ({
          label: i.label,
          ...(i.description !== undefined ? { description: i.description } : {}),
        })),
        ph: opts.placeHolder,
      });
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (title, body) => {
      progress.push(title);
      return body();
    },
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: () => undefined,
    log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
    view,
    client: () => (o.connected === false ? undefined : client),
    latch: o.latch ?? createUnsupportedLatch(),
    versionGate: createVersionGate({
      timeoutMs: 3_000,
      log: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
    }),
  };
  return {
    cmds: createIncidentCommands(deps),
    deps,
    calls,
    advisoryCalls,
    proposalCalls,
    versionReads: () => versionReads,
    opened,
    messages,
    progress,
    pickCalls,
    ensureCalls,
    events,
    refreshes: () => refreshes,
  };
}

export const row = (s: IncidentSummary) => ({ id: rowId(s.id), label: "anything" });
