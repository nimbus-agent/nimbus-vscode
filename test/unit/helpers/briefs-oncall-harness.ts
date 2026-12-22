// The On-call brief command with its client and picker faked.

import type { IncidentSummary, OncallBrief } from "@nimbus-dev/client";
import type { OncallBriefDeps } from "../../../src/briefs/oncall-command.js";
import type { CommandUi } from "../../../src/command-ui.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../../src/rpc-errors.js";

export const NOW = Date.parse("2026-12-15T12:00:00Z");
export const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
export const ME_LABEL = "$(account) Incidents assigned to me";
export const SERVICE_LABEL = "$(server) A service…";

function sum(over: Partial<IncidentSummary>): IncidentSummary {
  return {
    id: "inc_0123456789abcdef",
    triggerItemId: "pagerduty:Q1",
    triggerService: "pagerduty",
    service: "pay",
    title: "Checkout is down",
    severity: "high",
    status: "open",
    openedAtMs: NOW - 3_600_000,
    version: 1,
    assembledAtMs: NOW - 120_000,
    checkedAtMs: NOW - 60_000,
    ...over,
  } as IncidentSummary;
}

export const PD = sum({});
const PD2 = sum({ id: "inc_aaaaaaaaaaaaaaaa", triggerItemId: "pagerduty:Q2", title: "Queue lag" });
export const JIRA = sum({
  id: "inc_bbbbbbbbbbbbbbbb",
  triggerService: "jira",
  triggerItemId: "jira:1",
});

export const BRIEF = {
  agentVersion: 1,
  generatedAt: NOW,
  latencyMs: 5,
  gaps: [],
  kind: "oncall",
  query: { sinceMs: NOW - 24 * 3600_000, nowMs: NOW },
  selection: "explicit",
  incident: null,
  otherActiveIncidents: [],
  syncFreshness: { lastSyncMs: NOW - 60_000, ageMs: 60_000, reason: null },
  onCallNow: null,
  binding: { nimbusServiceId: null, pagerdutyServiceId: null },
  deployment: null,
  change: null,
  ciRun: null,
  messages: [],
  priorIncidents: [],
  counts: { messages: 0, priorIncidents: 0 },
  truncatedCount: 0,
} as unknown as OncallBrief;

type Answer = OncallBrief | Error;

export function setup(
  o: {
    answers?: Answer[];
    connected?: boolean;
    latch?: UnsupportedLatch;
    picks?: Array<string | undefined>; // labels; undefined = escape
    inputs?: Array<string | undefined>;
    buttons?: Array<string | undefined>;
    rows?: Map<string, IncidentSummary>;
    records?: IncidentSummary[];
    listFails?: string;
    firstService?: string;
    openFails?: Error;
  } = {},
) {
  const answers = [...(o.answers ?? [BRIEF])];
  const picks = [...(o.picks ?? [])];
  const inputs = [...(o.inputs ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const gatedCalls: Array<{ params: unknown; meta: unknown; title: string }> = [];
  const pickCalls: Array<{ labels: string[]; ph: string }> = [];
  const inputCalls: Array<{
    prompt: string;
    value: string;
    validateInput(v: string): string | undefined;
  }> = [];
  const messages: Array<[string, string, string[]]> = [];
  const logs: string[] = [];
  const opened: Array<[string, string]> = [];
  const events: string[] = [];
  let listCalls = 0;

  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      events.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const log = (m: string) => {
    logs.push(m);
  };

  const deps: OncallBriefDeps = {
    gated: async (params, meta, title) => {
      gatedCalls.push({ params, meta, title });
      events.push("gated");
      const next = answers.length > 0 ? answers.shift() : BRIEF;
      if (next instanceof Error) throw next;
      return next as OncallBrief;
    },
    connected: () => o.connected !== false,
    listOpen: async () => {
      listCalls++;
      events.push("list");
      return o.listFails !== undefined
        ? { ok: false, reason: o.listFails }
        : { ok: true, records: o.records ?? [PD, PD2, JIRA] };
    },
    resolveRow: (arg) => {
      if (typeof arg !== "object" || arg === null) return undefined;
      const id: unknown = (arg as { id?: unknown }).id;
      return typeof id === "string" ? o.rows?.get(id) : undefined;
    },
    firstDeclaredService: () => o.firstService,
    latch: o.latch ?? createUnsupportedLatch(),
    pick: (async (items: readonly { label: string }[], opts: { placeHolder: string }) => {
      pickCalls.push({ labels: items.map((i) => i.label), ph: opts.placeHolder });
      events.push("pick");
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async (opts) => {
      inputCalls.push(opts);
      events.push("input");
      return inputs.shift();
    },
    withProgress: async (_title, body) => body(),
    open: async (t, c) => {
      events.push("open");
      if (o.openFails !== undefined) throw o.openFails;
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => NOW,
    safeUrl: (u) => (u.startsWith("https://") ? u : undefined),
    log: { error: log, warn: log, info: log, debug: log },
  };
  return {
    deps,
    gatedCalls,
    pickCalls,
    inputCalls,
    messages,
    logs,
    opened,
    events,
    listCalls: () => listCalls,
  };
}
