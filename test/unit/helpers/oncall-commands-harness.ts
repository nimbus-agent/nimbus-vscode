// The on-call commands over a faked client and UI.

import type { OncallHandoffParams, ServiceView } from "@nimbus-dev/client";
import type { CommandUi } from "../../../src/command-ui.js";
import { createOncallCommands, type OncallCommandDeps } from "../../../src/oncall/commands.js";
import type { OncallRead } from "../../../src/oncall/now-cache.js";
import { createUnsupportedLatch } from "../../../src/rpc-errors.js";

type InputOpts = Parameters<CommandUi["input"]>[0];

export function setup(
  o: {
    picks?: string[]; // labels, "ESC" for escape
    inputs?: Array<string | undefined>;
    sends?: Array<unknown>; // result or Error per call
    read?: OncallRead;
    connected?: boolean;
    service?: string;
    buttons?: string[]; // answers to dialogs with buttons
    forReads?: OncallRead[]; // answers to readNowFor, in order
    catalog?: { repo: readonly ServiceView[]; all: readonly ServiceView[] };
  } = {},
) {
  const picks = [...(o.picks ?? [])];
  const inputs = [...(o.inputs ?? [])];
  const sends = [...(o.sends ?? [])];
  const buttons = [...(o.buttons ?? [])];
  const calls: OncallHandoffParams[] = [];
  const opened: Array<[string, string]> = [];
  const inputOpts: InputOpts[] = [];
  const pickItems: string[][] = [];
  const messages: Array<[string, string, string[]]> = [];
  const progress: string[] = [];
  const logs: string[] = [];
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      return items.length > 0 ? buttons.shift() : undefined;
    };
  const reads: OncallRead[] = [];
  const forReads = [...(o.forReads ?? [])];
  const forCalls: Array<[string, unknown]> = [];
  const client = {
    oncallHandoff: async (p: OncallHandoffParams) => {
      calls.push(p);
      const next = sends.shift();
      if (next instanceof Error) throw next;
      return (next ?? HANDOFF_OK) as never;
    },
  };
  const deps: OncallCommandDeps = {
    pick: (async (items: readonly { label: string }[]) => {
      pickItems.push(items.map((i) => i.label));
      const label = picks.shift();
      return items.find((i) => i.label === label);
    }) as CommandUi["pick"],
    input: async (opts) => {
      inputOpts.push(opts);
      return inputs.shift();
    },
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
    now: () => Date.parse("2026-12-15T12:00:00Z"),
    safeUrl: () => undefined,
    log: {
      error: (m) => logs.push(m),
      warn: (m) => logs.push(m),
      info: (m) => logs.push(m),
      debug: (m) => logs.push(m),
    },
    readNow: async () => {
      const r = o.read ?? { kind: "disconnected" };
      reads.push(r);
      return r;
    },
    // One client per connection, as the connection manager hands out.
    client: () => (o.connected === false ? undefined : client),
    latch: createUnsupportedLatch(),
    firstDeclaredService: () => o.service,
    readNowFor: async (service, opts) => {
      forCalls.push([service, opts]);
      return forReads.shift() ?? { kind: "disconnected" };
    },
    services: async () => o.catalog,
  };
  return {
    cmds: createOncallCommands(deps),
    deps,
    calls,
    opened,
    inputOpts,
    pickItems,
    messages,
    progress,
    logs,
    reads,
    forCalls,
  };
}

const counted = { items: [], total: 0 };
export const HANDOFF_OK = {
  status: "ok",
  asOfMs: 1,
  window: { fromMs: 1, toMs: 2, basis: "default", reason: "Last 12 hours." },
  service: null,
  known: [],
  shift: { status: "ok", mine: [], onCallNow: [], next: [], sources: [] },
  events: counted,
  deployments: counted,
  stillOpen: counted,
  watch: { flagged: counted, deploysWithIncidents: counted, due: counted },
  freshness: [],
  historyStartsMs: null,
  gaps: [],
} as never;
