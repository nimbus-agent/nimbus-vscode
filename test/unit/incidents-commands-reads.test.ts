// The timeline, findings, cascade and proposal reads.

import type { IncidentRecordDetail } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import {
  CASCADE_PROGRESS,
  createIncidentCommands,
  FINDINGS_PROGRESS,
  type IncidentCommandClient,
  ONE_VERSION,
  PICK_PLACEHOLDER,
  TIMELINE_PROGRESS,
  VERSION_GONE,
  VERSION_PICK,
} from "../../src/incidents/commands.js";
import { TIMELINE_NOT_FOUND } from "../../src/incidents/errors.js";
import { CONNECTION_CHANGED } from "../../src/incidents/incidents-view.js";
import { PROPOSALS_METHOD } from "../../src/incidents/proposals-client.js";
import { CASCADE_NONE, CASCADE_TITLE } from "../../src/incidents/render-cascade.js";
import { findingsTitle, renderFindings } from "../../src/incidents/render-findings.js";
import { PROPOSALS_FAILED, PROPOSALS_STORED } from "../../src/incidents/render-proposals.js";
import { renderRecord } from "../../src/incidents/render-record.js";
import { renderTimeline, timelineTitle } from "../../src/incidents/render-timeline.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { formatTabTime } from "../../src/sidebar/relative-time.js";
import { NOW } from "./helpers/incident-summary.js";
import {
  DETAIL,
  FINDINGS,
  ID,
  OPEN,
  OTHER_OPEN,
  ROWS,
  row,
  rpc,
  setup,
  TIMELINE,
} from "./helpers/incidents-commands-harness.js";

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
    const groups = [
      {
        root: ID,
        members: [
          { recordId: ID, role: "root", reason: { kind: "time_only", minutesAfterRoot: 0 } },
        ],
        reachCapped: false,
        relation: "none",
        relationLabel: "l",
      },
    ];
    const t = setup({ lists: [{ status: "ok", records: [OPEN], sources: [], groups }] });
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
    expect(t.proposalCalls).toHaveLength(1);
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
    expect(t.opened).toHaveLength(2);
    expect(t.versionReads()).toBe(1);
  });
});
