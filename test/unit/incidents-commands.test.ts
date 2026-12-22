import type {
  IncidentFindingsResult,
  IncidentGetResult,
  IncidentListResult,
  IncidentProposalsResult,
  IncidentRecordDetail,
  IncidentSummary,
  IncidentTimelineResult,
} from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createVersionGate } from "../../src/gateway-version.js";
import {
  CASCADE_PROGRESS,
  createIncidentCommands,
  FINDINGS_PROGRESS,
  type IncidentCommandClient,
  type IncidentCommandDeps,
  ONE_VERSION,
  PICK_PLACEHOLDER,
  RECORD_PROGRESS,
  TIMELINE_PROGRESS,
  VERSION_GONE,
  VERSION_PICK,
} from "../../src/incidents/commands.js";
import {
  INCIDENT_METHODS,
  INCIDENTS_FORBIDDEN,
  INCIDENTS_UNSUPPORTED,
  TIMELINE_NOT_FOUND,
} from "../../src/incidents/errors.js";
import { CONNECTION_CHANGED } from "../../src/incidents/incidents-view.js";
import {
  type IncidentLoad,
  incidentDescription,
  NO_DATA_ROW,
  NONE_ROW,
  rowId,
} from "../../src/incidents/list.js";
import { PROPOSALS_METHOD } from "../../src/incidents/proposals-client.js";
import { CASCADE_NONE, CASCADE_TITLE } from "../../src/incidents/render-cascade.js";
import { findingsTitle, renderFindings } from "../../src/incidents/render-findings.js";
import { PROPOSALS_FAILED, PROPOSALS_STORED } from "../../src/incidents/render-proposals.js";
import { recordTitle, renderRecord } from "../../src/incidents/render-record.js";
import { renderTimeline, timelineTitle } from "../../src/incidents/render-timeline.js";
import { createUnsupportedLatch, type UnsupportedLatch } from "../../src/rpc-errors.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const rpc = (code: number, message: string) => Object.assign(new Error(message), { code });

function sum(over: Partial<IncidentSummary> & { id: string }): IncidentSummary {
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

const ID = "inc_0123456789abcdef";
const OPEN = sum({ id: ID, title: "Payments down" });
const OTHER_OPEN = sum({ id: "inc_aaaaaaaaaaaaaaaa", title: "Queue lag", service: null });
const CLOSED = sum({ id: "inc_bbbbbbbbbbbbbbbb", title: "Old one", status: "closed" });
const ROWS: IncidentLoad = {
  kind: "rows",
  open: [OPEN, OTHER_OPEN],
  recent: [CLOSED],
  openCapped: false,
};

const DETAIL: IncidentRecordDetail = {
  summary: OPEN,
  record: null,
  markdown: "# record",
  versions: [{ version: 1, assembledAtMs: NOW - 1000, sha256: "abcdef0123456789" }],
  triggerStillIndexed: true,
  cascade: null,
};
const TIMELINE: IncidentTimelineResult = {
  recordId: ID,
  version: 1,
  currentVersion: 1,
  events: [],
  notes: [],
};
const FINDINGS = {
  findings: [
    { kind: "radar", key: "k1", service: "pay", openedAtMs: 1, lastSeenAtMs: 2, detail: {} },
    { kind: "radar", key: "k2", service: "auth", openedAtMs: 1, lastSeenAtMs: 3, detail: {} },
  ],
} as unknown as IncidentFindingsResult;

type Answer = unknown; // a result, or an Error to throw

function setup(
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

const row = (s: IncidentSummary) => ({ id: rowId(s.id), label: "anything" });

describe("resolving the incident", () => {
  it("a row argument resolves through the view, with no pick and no load", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showRecord(row(OPEN));
    expect(t.pickCalls).toHaveLength(0);
    expect(t.ensureCalls).toHaveLength(0);
    expect(t.calls).toEqual([["get", ID]]);
  });

  it("an unknown or forged argument falls back to a pick over the last load, open first", async () => {
    for (const arg of [undefined, { id: "incident:inc_ffffffffffffffff" }, { id: ID }, "x"]) {
      const t = setup({ last: ROWS, picks: ["Queue lag"] });
      await t.cmds.showRecord(arg);
      expect(t.pickCalls).toHaveLength(1);
      expect(t.pickCalls[0]?.ph).toBe(PICK_PLACEHOLDER);
      expect(t.pickCalls[0]?.items).toEqual(
        [OPEN, OTHER_OPEN, CLOSED].map((s) => ({
          label: s.title,
          description: incidentDescription(s, NOW),
        })),
      );
      expect(t.calls).toEqual([["get", OTHER_OPEN.id]]);
      expect(t.ensureCalls).toHaveLength(0);
    }
  });

  it("the pick's label is clamped like the row's", async () => {
    const long = sum({ id: ID, title: `${"x".repeat(100)}\nmore` });
    const t = setup({ last: { kind: "rows", open: [long], recent: [], openCapped: false } });
    await t.cmds.showRecord();
    const label = t.pickCalls[0]?.items[0]?.label ?? "";
    expect(label).toBe(`${"x".repeat(80)}…`);
    expect(label).not.toContain("\n");
  });

  it("the pick escapes a codicon in Gateway text", async () => {
    const odd = sum({ id: ID, title: "$(alert) down", severity: "$(zap)", service: "pay" });
    const t = setup({ last: { kind: "rows", open: [odd], recent: [], openCapped: false } });
    await t.cmds.showRecord();
    const item = t.pickCalls[0]?.items[0];
    expect(item?.label).toBe("\\$(alert) down");
    expect(item?.description).toContain("\\$(zap)");
    expect(item?.description).not.toMatch(/(^|[^\\])\$\(/);
  });

  it("escaping the pick sends nothing", async () => {
    const t = setup({ last: ROWS, picks: [undefined] });
    await t.cmds.showRecord();
    expect(t.calls).toHaveLength(0);
    expect(t.opened).toHaveLength(0);
  });

  it("with no load yet, loads first, then picks", async () => {
    const t = setup({ loads: [ROWS], picks: ["Payments down"] });
    await t.cmds.showTimeline();
    expect(t.ensureCalls).toEqual([undefined]);
    expect(t.calls).toEqual([["timeline", { id: ID }]]);
  });

  it("disconnected: the not-connected message before any load", async () => {
    const t = setup({ loads: [ROWS], connected: false });
    await t.cmds.showRecord();
    await t.cmds.showTimeline(row(OPEN));
    await t.cmds.showFindings();
    expect(t.ensureCalls).toHaveLength(0);
    expect(t.calls).toHaveLength(0);
    expect(t.messages).toEqual([
      ["info", NOT_CONNECTED, []],
      ["info", NOT_CONNECTED, []],
      ["info", NOT_CONNECTED, []],
    ]);
  });

  it("Review Focus 5: none, no_data, unsupported say so, with no pick", async () => {
    const cases: Array<[IncidentLoad, [string, string, string[]]]> = [
      [{ kind: "none" }, ["info", NONE_ROW, []]],
      [{ kind: "no_data" }, ["info", NO_DATA_ROW, []]],
      [
        { kind: "unsupported", message: INCIDENTS_UNSUPPORTED },
        ["warn", INCIDENTS_UNSUPPORTED, []],
      ],
    ];
    for (const [load, expected] of cases) {
      const t = setup({ last: load });
      await t.cmds.showRecord();
      expect(t.pickCalls).toHaveLength(0);
      expect(t.calls).toHaveLength(0);
      expect(t.messages).toEqual([expected]);
    }
    expect(NONE_ROW).toBe(
      "No incident records yet. The Gateway assembles one when an incident from a connected source is indexed.",
    );
  });

  it("Review Focus 5: a failed load says so with Retry; Retry forces a load and picks", async () => {
    const t = setup({
      last: { kind: "failed", message: "boom" },
      loads: [ROWS],
      buttons: ["Retry"],
      picks: ["Payments down"],
    });
    await t.cmds.showRecord();
    expect(t.messages).toEqual([["error", "Could not list incidents: boom", ["Retry"]]]);
    expect(t.ensureCalls).toEqual([{ force: true }]);
    expect(t.pickCalls).toHaveLength(1);
    expect(t.calls).toEqual([["get", ID]]);
  });

  it("a failed load dismissed does nothing more", async () => {
    const t = setup({ last: { kind: "failed", message: "boom" } });
    await t.cmds.showRecord();
    expect(t.ensureCalls).toHaveLength(0);
    expect(t.pickCalls).toHaveLength(0);
    expect(t.calls).toHaveLength(0);
  });

  it("a failed load's message is one clamped line", async () => {
    const t = setup({ last: { kind: "failed", message: `a\nb${"c".repeat(200)}` } });
    await t.cmds.showRecord();
    const m = t.messages[0]?.[1] ?? "";
    expect(m).not.toContain("\n");
    expect(m).toBe(`Could not list incidents: a b${"c".repeat(77)}…`);
  });
});

describe("showRecord", () => {
  it("reads under its progress title and opens the rendered record", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showRecord(row(OPEN));
    expect(t.progress).toEqual([RECORD_PROGRESS]);
    expect(RECORD_PROGRESS).toBe("Reading the incident record…");
    expect(t.opened).toEqual([[recordTitle(ID), renderRecord(DETAIL, NOW)]]);
  });

  it("record: null → the missing message as information, clamped, no tab", async () => {
    const t = setup({
      last: ROWS,
      gets: [{ record: null, reason: "no_item" }],
    });
    await t.cmds.showRecord(row(OPEN));
    expect(t.opened).toHaveLength(0);
    expect(t.messages).toEqual([
      [
        "info",
        "No incident record is stored for this id any more. Refresh the Incidents view.",
        [],
      ],
    ]);
    const u = setup({
      last: ROWS,
      gets: [
        { record: null, reason: "not_assembled", triggerItemId: "pagerduty:incident:PABC123" },
      ],
    });
    await u.cmds.showRecord(row(OPEN));
    expect(u.messages).toEqual([
      [
        "info",
        "The Gateway has not assembled a record for this incident yet. Trigger item: pagerduty:incident:PABC123.",
        [],
      ],
    ]);
  });
});

describe("the advisory sentence in the tabs", () => {
  it("record, timeline and an earlier version each read it themselves, through the same client", async () => {
    const t = setup({ last: ROWS, advisory: [{ advisory: true }, { advisory: true }] });
    await t.cmds.showRecord(row(OPEN));
    await t.cmds.showTimeline(row(OPEN));
    expect(t.advisoryCalls).toHaveLength(2);
    expect(t.opened[0]).toEqual([recordTitle(ID), renderRecord(DETAIL, NOW, true)]);
    expect(t.opened[1]).toEqual([timelineTitle(ID), renderTimeline(TIMELINE, NOW, true)]);
    expect(t.progress).toEqual([RECORD_PROGRESS, TIMELINE_PROGRESS]);
  });

  it("a failed advisory read still opens the tab, claiming nothing", async () => {
    const t = setup({ last: ROWS, advisory: [new Error("down")] });
    await t.cmds.showRecord(row(OPEN));
    expect(t.opened).toEqual([[recordTitle(ID), renderRecord(DETAIL, NOW)]]);
    expect(t.messages).toEqual([]);
  });

  it("an earlier version's tab carries it too", async () => {
    const versions = [
      { version: 1, assembledAtMs: NOW - 2000, sha256: "a" },
      { version: 2, assembledAtMs: NOW - 1000, sha256: "b" },
    ];
    const t = setup({
      last: ROWS,
      gets: [{ record: { ...DETAIL, summary: { ...OPEN, version: 2 }, versions } }],
      timelines: [{ ...TIMELINE, currentVersion: 2 }],
      picks: ["Version 1"],
      advisory: [{ advisory: true }],
    });
    await t.cmds.showTimelineVersion(row(OPEN));
    expect(t.opened[0]?.[1]).toBe(renderTimeline({ ...TIMELINE, currentVersion: 2 }, NOW, true));
  });
});

describe("showTimeline", () => {
  it("sends exactly { id } and opens the rendered timeline", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showTimeline(row(OPEN));
    const p = t.calls[0]?.[1];
    expect(Object.keys(p as object)).toEqual(["id"]);
    expect(p).toEqual({ id: ID });
    expect(t.progress).toEqual([TIMELINE_PROGRESS]);
    expect(t.opened).toEqual([[timelineTitle(ID), renderTimeline(TIMELINE, NOW)]]);
  });

  it("ERR_INCIDENT_NOT_FOUND → the not-found message, no Retry, no tab", async () => {
    const t = setup({
      last: ROWS,
      timelines: [rpc(-32602, "ERR_INCIDENT_NOT_FOUND: gone")],
    });
    await t.cmds.showTimeline(row(OPEN));
    expect(t.messages).toEqual([["warn", TIMELINE_NOT_FOUND, []]]);
    expect(t.opened).toHaveLength(0);
  });
});

describe("showFindings", () => {
  it("from a row with a service: that service's scope; the call is exactly { limit: 500 }", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showFindings(row(OPEN));
    expect(t.calls).toEqual([["findings", { limit: 500 }]]);
    expect(t.progress).toEqual([FINDINGS_PROGRESS]);
    const scope = { kind: "service", service: "pay" } as const;
    expect(t.opened).toEqual([[findingsTitle(scope), renderFindings(FINDINGS, scope, NOW)]]);
  });

  it("from a row with no service: unmapped", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showFindings(row(OTHER_OPEN));
    const scope = { kind: "unmapped" } as const;
    expect(t.opened).toEqual([[findingsTitle(scope), renderFindings(FINDINGS, scope, NOW)]]);
  });

  it("with no argument: all, with no pick and no load", async () => {
    const t = setup({});
    await t.cmds.showFindings();
    expect(t.pickCalls).toHaveLength(0);
    expect(t.ensureCalls).toHaveLength(0);
    const scope = { kind: "all" } as const;
    expect(t.calls).toEqual([["findings", { limit: 500 }]]);
    expect(t.opened).toEqual([[findingsTitle(scope), renderFindings(FINDINGS, scope, NOW)]]);
  });

  it("with a forged argument: a pick, then that incident's scope", async () => {
    const t = setup({ last: ROWS, picks: ["Payments down"] });
    await t.cmds.showFindings({ id: "incident:forged" });
    expect(t.pickCalls).toHaveLength(1);
    expect(t.opened[0]?.[0]).toBe(findingsTitle({ kind: "service", service: "pay" }));
  });
});

describe("errors", () => {
  const each: Array<
    [string, keyof ReturnType<typeof createIncidentCommands>, string, (t: Answer[]) => object]
  > = [
    ["incident.get", "showRecord", "record", (q) => ({ gets: q })],
    ["incident.timeline", "showTimeline", "timeline", (q) => ({ timelines: q })],
    ["incident.findings", "showFindings", "findings", (q) => ({ findings: q })],
  ];

  for (const [method, name, , script] of each) {
    it(`${method}: a latched method is shown before any call`, async () => {
      const latch = createUnsupportedLatch();
      latch.set(method, INCIDENTS_UNSUPPORTED);
      const t = setup({ last: ROWS, latch });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.calls).toHaveLength(0);
      expect(t.pickCalls).toHaveLength(0);
      expect(t.messages).toEqual([["warn", INCIDENTS_UNSUPPORTED, []]]);
    });

    it(`${method}: -32601 shows the message and latches that method`, async () => {
      const latch = createUnsupportedLatch();
      const t = setup({ last: ROWS, latch, ...script([rpc(-32601, "Method not found")]) });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toEqual([["warn", INCIDENTS_UNSUPPORTED, []]]);
      expect(latch.get(method)).toBe(INCIDENTS_UNSUPPORTED);
      expect(t.opened).toHaveLength(0);
    });

    it(`${method}: forbidden shows its message and latches all four`, async () => {
      const latch = createUnsupportedLatch();
      const t = setup({
        last: ROWS,
        latch,
        ...script([rpc(-32000, "ERR_INCIDENT_FORBIDDEN_CLIENT: no")]),
      });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toEqual([["warn", INCIDENTS_FORBIDDEN, []]]);
      for (const m of INCIDENT_METHODS) expect(latch.get(m)).toBe(INCIDENTS_FORBIDDEN);
    });

    it(`${method}: invalid shows the message, no Retry`, async () => {
      const t = setup({ last: ROWS, ...script([rpc(-32602, "bad id")]) });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toEqual([["error", "bad id", []]]);
      expect(t.opened).toHaveLength(0);
    });

    it(`${method}: failed offers Retry, which repeats the call for the same record`, async () => {
      const t = setup({
        last: ROWS,
        buttons: ["Retry"],
        ...script([new Error("socket closed")]),
      });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toHaveLength(1);
      expect(t.messages[0]?.[0]).toBe("error");
      expect(t.messages[0]?.[1]).toContain("socket closed");
      expect(t.messages[0]?.[2]).toEqual(["Retry"]);
      expect(t.calls).toHaveLength(2);
      expect(t.calls[0]).toEqual(t.calls[1]);
      expect(t.opened).toHaveLength(1);
    });
  }

  it("a render failure is not reported as a Gateway failure with Retry", async () => {
    const t = setup({ last: ROWS, gets: [{ record: { ...DETAIL, versions: null } }] });
    await expect(t.cmds.showRecord(row(OPEN))).rejects.toThrow();
    expect(t.messages).toHaveLength(0);
    expect(t.calls).toHaveLength(1);
  });

  it("a Retry after the client was replaced stops with the connection-changed message", async () => {
    const t = setup({ last: ROWS, buttons: ["Retry"], gets: [new Error("socket closed")] });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : t.deps.client()),
      error: async (m: string, ...items: string[]) => {
        replaced = true;
        return t.deps.error(m, ...items);
      },
    });
    await cmds.showRecord(row(OPEN));
    expect(t.messages.at(-1)).toEqual(["warn", CONNECTION_CHANGED, []]);
    expect(t.calls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });

  it("a client replaced during the pick stops before sending the old load's id", async () => {
    const t = setup({ last: ROWS, picks: ["Payments down"] });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : t.deps.client()),
      pick: (async (items, opts) => {
        replaced = true;
        return t.deps.pick(items, opts);
      }) as CommandUi["pick"],
    });
    await cmds.showRecord();
    expect(t.calls).toHaveLength(0);
    expect(t.messages).toEqual([["warn", CONNECTION_CHANGED, []]]);
  });

  it("an error from a client replaced mid-call is not latched, and stops", async () => {
    const latch = createUnsupportedLatch();
    const t = setup({ last: ROWS, latch });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const first = t.deps.client() as IncidentCommandClient;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : first),
      withProgress: async () => {
        replaced = true;
        throw rpc(-32601, "Method not found");
      },
    });
    await cmds.showRecord(row(OPEN));
    expect(latch.get("incident.get")).toBeUndefined();
    expect(t.messages).toEqual([["warn", CONNECTION_CHANGED, []]]);
  });

  it("a Retry after the connection dropped says not connected", async () => {
    let connected = true;
    const t = setup({ last: ROWS, buttons: ["Retry"], gets: [new Error("socket closed")] });
    const deps = { ...t.deps, client: () => (connected ? t.deps.client() : undefined) };
    const cmds = createIncidentCommands({
      ...deps,
      error: async (m: string, ...items: string[]) => {
        connected = false;
        return t.deps.error(m, ...items);
      },
    });
    await cmds.showRecord(row(OPEN));
    expect(t.messages.at(-1)).toEqual(["info", NOT_CONNECTED, []]);
    expect(t.calls).toHaveLength(1);
  });
});

describe("refresh", () => {
  it("refreshes the view", () => {
    const t = setup({});
    t.cmds.refresh();
    expect(t.refreshes()).toBe(1);
  });
});

const VERSIONED: IncidentRecordDetail = {
  ...DETAIL,
  summary: { ...OPEN, version: 3 },
  versions: [
    { version: 1, assembledAtMs: NOW - 30_000, sha256: "a" },
    { version: 2, assembledAtMs: NOW - 20_000, sha256: "b" },
    { version: 3, assembledAtMs: NOW - 10_000, sha256: "c" },
    { version: 1, assembledAtMs: NOW - 30_000, sha256: "a" },
    { version: 0, assembledAtMs: NOW, sha256: "z" },
    { version: 2.5, assembledAtMs: NOW, sha256: "z" },
  ],
};

describe("showTimelineVersion", () => {
  it("from a row: the earlier versions, newest first, then that version's timeline", async () => {
    const t = setup({
      last: ROWS,
      gets: [{ record: VERSIONED }],
      timelines: [{ ...TIMELINE, version: 1, currentVersion: 3 }],
      picks: ["Version 1"],
    });
    await t.cmds.showTimelineVersion(row(OPEN));
    expect(t.pickCalls[0]?.ph).toBe(VERSION_PICK);
    expect(t.pickCalls[0]?.items).toEqual([
      { label: "Version 2", description: `assembled ${formatTabTime(NOW, NOW - 20_000)}` },
      { label: "Version 1", description: `assembled ${formatTabTime(NOW, NOW - 30_000)}` },
    ]);
    expect(t.calls).toEqual([
      ["get", ID],
      ["timeline", { id: ID, version: 1 }],
    ]);
    expect(t.opened[0]?.[0]).toBe(timelineTitle(ID, 1));
  });

  it("the title follows the version the Gateway answered", async () => {
    const t = setup({
      last: ROWS,
      gets: [{ record: VERSIONED }],
      timelines: [{ ...TIMELINE, version: 2, currentVersion: 3 }],
      picks: ["Version 1"],
    });
    await t.cmds.showTimelineVersion(row(OPEN));
    expect(t.opened[0]?.[0]).toBe(timelineTitle(ID, 2));
  });

  it("from the palette: the incident pick, then the version pick", async () => {
    const t = setup({
      last: ROWS,
      gets: [{ record: VERSIONED }],
      picks: ["Payments down", "Version 2"],
    });
    await t.cmds.showTimelineVersion();
    expect(t.pickCalls.map((p) => p.ph)).toEqual([PICK_PLACEHOLDER, VERSION_PICK]);
    expect(t.calls[1]).toEqual(["timeline", { id: ID, version: 2 }]);
  });

  it("escape at the version pick reads no timeline", async () => {
    const t = setup({ last: ROWS, gets: [{ record: VERSIONED }], picks: [undefined] });
    await t.cmds.showTimelineVersion(row(OPEN));
    expect(t.calls).toEqual([["get", ID]]);
    expect(t.opened).toEqual([]);
  });

  it("one version only: a message, no timeline read", async () => {
    const t = setup({ last: ROWS, gets: [{ record: DETAIL }] });
    await t.cmds.showTimelineVersion(row(OPEN));
    expect(t.messages).toEqual([["info", ONE_VERSION, []]]);
    expect(t.calls).toEqual([["get", ID]]);
  });

  it("no record stored: the record's own message", async () => {
    const t = setup({ last: ROWS, gets: [{ record: null, reason: "no_item" }] });
    await t.cmds.showTimelineVersion(row(OPEN));
    expect(t.messages[0]?.[1]).toContain("No incident record is stored");
    expect(t.pickCalls).toEqual([]);
  });

  it("either method latched: told before any pick or read", async () => {
    for (const m of ["incident.get", "incident.timeline"]) {
      const latch = createUnsupportedLatch();
      latch.set(m, "latched");
      const t = setup({ last: ROWS, latch });
      await t.cmds.showTimelineVersion();
      expect(t.pickCalls).toEqual([]);
      expect(t.calls).toEqual([]);
      expect(t.messages).toEqual([["warn", "latched", []]]);
    }
  });

  it("a version gone between the reads: its own message, never the Gateway's text", async () => {
    for (const err of [
      rpc(-32602, "ERR_INCIDENT_NOT_FOUND: version 1 of inc_x"),
      rpc(-32602, "version out of range: secret detail"),
    ]) {
      const t = setup({
        last: ROWS,
        gets: [{ record: VERSIONED }],
        timelines: [err],
        picks: ["Version 1"],
      });
      await t.cmds.showTimelineVersion(row(OPEN));
      expect(t.messages).toEqual([["warn", VERSION_GONE, []]]);
      expect(t.opened).toEqual([]);
    }
  });

  it("a client replaced while the versions were read stops before the version pick", async () => {
    const t = setup({ last: ROWS, gets: [{ record: VERSIONED }], picks: ["Version 1"] });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : t.deps.client()),
      withProgress: async (title, body) => {
        const r = await t.deps.withProgress(title, body);
        replaced = true;
        return r;
      },
    });
    await cmds.showTimelineVersion(row(OPEN));
    expect(t.pickCalls).toEqual([]);
    expect(t.messages).toEqual([["warn", CONNECTION_CHANGED, []]]);
  });
});

describe("showTimelineVersion and a replaced client", () => {
  it("a client replaced at the version pick sends no versioned read anywhere", async () => {
    const t = setup({ last: ROWS, gets: [{ record: VERSIONED }], picks: ["Version 1"] });
    const otherCalls: unknown[] = [];
    const other = {
      ...t.deps.client(),
      incidentTimeline: async (p: unknown) => {
        otherCalls.push(p);
        return TIMELINE;
      },
    } as IncidentCommandClient;
    let replaced = false;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : t.deps.client()),
      pick: (async (items, opts) => {
        replaced = true;
        return t.deps.pick(items, opts);
      }) as CommandUi["pick"],
    });
    await cmds.showTimelineVersion(row(OPEN));
    expect(t.calls.filter(([k]) => k === "timeline")).toEqual([]);
    expect(otherCalls).toEqual([]);
    expect(t.messages.at(-1)).toEqual(["warn", CONNECTION_CHANGED, []]);
  });
});

describe("showFindingsAll", () => {
  it("reads every finding, cleared ones too", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showFindingsAll();
    expect(t.calls).toEqual([["findings", { all: true, limit: 500 }]]);
    expect(t.opened[0]?.[0]).toBe(findingsTitle({ kind: "all" }, true));
  });

  it("from a row: scoped to its service", async () => {
    const t = setup({ last: ROWS });
    await t.cmds.showFindingsAll(row(OPEN));
    expect(t.opened[0]?.[0]).toBe(findingsTitle({ kind: "service", service: "pay" }, true));
    expect(t.opened[0]?.[1]).toBe(
      renderFindings(FINDINGS, { kind: "service", service: "pay" }, NOW, true),
    );
  });
});

describe("showCascade", () => {
  it("reads the open records with their groups; none is a message", async () => {
    const t = setup();
    await t.cmds.showCascade();
    expect(t.calls).toEqual([["list", { open: true, cascade: true, limit: 200 }]]);
    expect(t.progress).toEqual([CASCADE_PROGRESS]);
    expect(t.messages).toEqual([["info", CASCADE_NONE, []]]);
    expect(t.opened).toEqual([]);
  });

  it("groups open a tab", async () => {
    const t = setup({
      lists: [{ status: "ok", records: [OPEN], sources: [], groups: [{ records: [ID] }] }],
    });
    await t.cmds.showCascade();
    expect(t.opened[0]?.[0]).toBe(CASCADE_TITLE);
    expect(t.opened[0]?.[1]).toContain("Payments down");
  });

  it("latched: told, no read", async () => {
    const latch = createUnsupportedLatch();
    latch.set("incident.list", "no list");
    const t = setup({ latch });
    await t.cmds.showCascade();
    expect(t.calls).toEqual([]);
    expect(t.messages).toEqual([["warn", "no list", []]]);
  });

  it("a failure offers Retry", async () => {
    const t = setup({ lists: [new Error("socket closed")], buttons: ["Retry"] });
    await t.cmds.showCascade();
    expect(t.calls).toHaveLength(2);
    expect(t.messages[0]?.[2]).toEqual(["Retry"]);
  });
});

describe("showRecord lists the proposals on a 12.13.0 Gateway", () => {
  it("reads them once, exactly { id, store: false }, after the record", async () => {
    const t = setup({ last: ROWS, version: "12.13.0" });
    await t.cmds.showRecord(row(OPEN));
    expect(t.proposalCalls).toEqual([{ id: ID, store: false }]);
    expect(t.events.indexOf("proposals")).toBeGreaterThan(t.events.indexOf("call"));
    expect(t.opened[0]?.[1]).toContain("## Remediation proposals");
  });

  it("an older Gateway is not asked and gets today's tab", async () => {
    const t = setup({ last: ROWS, version: "12.12.0" });
    await t.cmds.showRecord(row(OPEN));
    expect(t.proposalCalls).toEqual([]);
    expect(t.opened[0]?.[1]).toBe(renderRecord(DETAIL, NOW, false));
  });

  it("no record, no proposals read", async () => {
    const t = setup({
      last: ROWS,
      version: "12.13.0",
      gets: [{ record: null, reason: "no_item" }],
    });
    await t.cmds.showRecord(row(OPEN));
    expect(t.proposalCalls).toEqual([]);
  });

  it("a result without derived says the Gateway stored them", async () => {
    const t = setup({
      last: ROWS,
      version: "12.13.0",
      proposals: [{ recordId: ID, version: 1, advisory: false, proposals: [], unavailable: [] }],
    });
    await t.cmds.showRecord(row(OPEN));
    expect(t.opened[0]?.[1]).toContain(PROPOSALS_STORED);
  });

  it("a failed read still opens the tab, with one sentence", async () => {
    const t = setup({ last: ROWS, version: "12.13.0", proposals: [new Error("boom a@b.co")] });
    await t.cmds.showRecord(row(OPEN));
    expect(t.opened[0]?.[1]).toContain(PROPOSALS_FAILED);
    expect(t.opened[0]?.[1]).not.toContain("boom");
    expect(t.messages).toEqual([]);
  });

  it("-32601 latches the method: the next open does not ask, and shows today's tab", async () => {
    const latch = createUnsupportedLatch();
    const t = setup({
      last: ROWS,
      version: "12.13.0",
      latch,
      proposals: [rpc(-32601, "Method not found")],
    });
    await t.cmds.showRecord(row(OPEN));
    expect(latch.get(PROPOSALS_METHOD)).toBeDefined();
    await t.cmds.showRecord(row(OPEN));
    expect(t.proposalCalls.length).toBe(1);
    expect(t.opened[1]?.[1]).toBe(renderRecord(DETAIL, NOW, false));
  });

  it("a read that never settles opens the tab after 30 s with the failed sentence", async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ last: ROWS, version: "12.13.0", proposals: ["hang"] });
      const done = t.cmds.showRecord(row(OPEN));
      await vi.advanceTimersByTimeAsync(30_000);
      await done;
      expect(t.opened[0]?.[1]).toContain(PROPOSALS_FAILED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("two opens in a row read the version once", async () => {
    const t = setup({ last: ROWS, version: "12.13.0" });
    await Promise.all([t.cmds.showRecord(row(OPEN)), t.cmds.showRecord(row(OPEN))]);
    expect(t.opened.length).toBe(2);
    expect(t.versionReads()).toBe(1);
  });
});
