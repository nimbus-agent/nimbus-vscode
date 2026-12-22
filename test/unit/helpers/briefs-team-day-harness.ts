// The team-day brief commands with the client, picker and results faked.

import type {
  ExcellenceBrief,
  NegotiateBrief,
  ServiceView,
  StandupBrief,
} from "@nimbus-dev/client";
import type { ScopeList } from "../../../src/briefs/excellence-input.js";
import { createTeamDayCommands, type TeamDayDeps } from "../../../src/briefs/team-day-commands.js";
import type { CommandUi } from "../../../src/command-ui.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../../src/rpc-errors.js";

export const NOW = Date.parse("2026-12-15T12:00:00Z");
export const RETRY = "Retry";
const FLAG_GAP = { category: "x", detail: "Pass --person to choose", remediation: "or --team" };

export const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

export const STANDUP = {
  kind: "standup",
  gaps: [FLAG_GAP],
  query: { sinceMs: NOW - 86_400_000, nowMs: NOW },
  identity: { personId: "p_me", displayName: "Dana", source: "git", personRowExists: true },
} as unknown as StandupBrief;

export const NEGOTIATE = {
  kind: "negotiate",
  gaps: [FLAG_GAP],
  query: { sinceMs: 90 * 86_400_000, nowMs: NOW },
  subject: { personId: "p_me", displayName: "Dana", source: "git", isOther: false },
} as unknown as NegotiateBrief;

export const EXCELLENCE = {
  kind: "excellence",
  gaps: [FLAG_GAP],
  query: { service: "pay", team: null, windowDays: 30 },
  services: [],
  change: { ok: true, value: { rows: [], top: [] } },
  dora: { ok: true, value: [] },
  flags: { ok: true, value: { kind: "unbound" } },
  incidents: { ok: true, value: [] },
} as unknown as ExcellenceBrief;

const svc = (id: string): ServiceView =>
  ({ id, declared: true, owners: [{ value: "Platform", source: "catalog" }] }) as ServiceView;
const CATALOG: ScopeList = { ok: true, repo: [svc("pay")], all: [svc("pay"), svc("ledger")] };

type Answer = unknown;

export function setup(
  o: {
    answers?: Answer[];
    connected?: boolean;
    latch?: UnsupportedLatch;
    picks?: Array<string | undefined>;
    buttons?: Array<string | undefined>;
    openFails?: Error;
    catalog?: ScopeList;
    withSelf?: boolean;
  } = {},
) {
  const answers = [...(o.answers ?? [])];
  const picks = [...(o.picks ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const gatedCalls: Array<{ kind: string; params: unknown; meta: unknown; title: string }> = [];
  const pickCalls: Array<{ labels: string[]; ph: string }> = [];
  const messages: Array<[string, string, string[]]> = [];
  const logs: Array<[string, string]> = [];
  const opened: Array<[string, string]> = [];
  const selves: Array<{ personId: string | null; displayName: string | null }> = [];
  const events: string[] = [];
  let servicesCalls = 0;

  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      events.push(kind);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const log = (level: string) => (m: string) => {
    logs.push([level, m]);
  };
  const gated =
    (kind: string, fallback: unknown) =>
    async (params: unknown, meta: unknown, title: string): Promise<never> => {
      gatedCalls.push({ kind, params, meta, title });
      events.push("gated");
      const next = answers.length > 0 ? answers.shift() : fallback;
      if (next instanceof Error) throw next;
      return next as never;
    };

  const deps: TeamDayDeps = {
    gated: {
      standup: gated("standup", STANDUP),
      negotiate: gated("negotiate", NEGOTIATE),
      excellence: gated("excellence", EXCELLENCE),
    },
    connected: () => o.connected !== false,
    latch: o.latch ?? createUnsupportedLatch(),
    services: async () => {
      servicesCalls++;
      events.push("services");
      return o.catalog ?? CATALOG;
    },
    pick: (async (items: readonly { label: string }[], opts: { placeHolder: string }) => {
      pickCalls.push({ labels: items.map((i) => i.label), ph: opts.placeHolder });
      events.push("pick");
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async () => undefined,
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
    log: { error: log("error"), warn: log("warn"), info: log("info"), debug: log("debug") },
  };
  if (o.withSelf !== false) {
    deps.onSelf = (self) => {
      selves.push(self);
      events.push("self");
    };
  }
  return {
    deps,
    commands: createTeamDayCommands(deps),
    gatedCalls,
    pickCalls,
    messages,
    logs,
    opened,
    selves,
    events,
    servicesCalls: () => servicesCalls,
  };
}

export const LONG = "x".repeat(300);
