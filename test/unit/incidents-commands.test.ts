import { describe, expect, it } from "vitest";
import {
  createIncidentCommands,
  PICK_PLACEHOLDER,
  RECORD_PROGRESS,
  TIMELINE_PROGRESS,
} from "../../src/incidents/commands.js";
import { INCIDENTS_UNSUPPORTED } from "../../src/incidents/errors.js";
import {
  type IncidentLoad,
  incidentDescription,
  NO_DATA_ROW,
  NONE_ROW,
} from "../../src/incidents/list.js";
import { recordTitle, renderRecord } from "../../src/incidents/render-record.js";
import { renderTimeline, timelineTitle } from "../../src/incidents/render-timeline.js";
import { NOW, sum } from "./helpers/incident-summary.js";
import {
  CLOSED,
  DETAIL,
  ID,
  NOT_CONNECTED,
  OPEN,
  OTHER_OPEN,
  ROWS,
  row,
  setup,
  TIMELINE,
} from "./helpers/incidents-commands-harness.js";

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
describe("the incident list, when it cannot be read or nothing is picked", () => {
  it("a list that failed because the connection went away says so, with no Retry", async () => {
    let connected = true;
    const t = setup({ loads: [{ kind: "failed", message: "socket closed" }] });
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (connected ? t.deps.client() : undefined),
      view: {
        ...t.deps.view,
        ensureLoaded: async (o) => {
          connected = false;
          return t.deps.view.ensureLoaded(o);
        },
      },
    });
    await cmds.showRecord();
    expect(t.messages).toEqual([["info", NOT_CONNECTED, []]]);
    expect(t.calls).toEqual([]);
  });

  it.each(["showTimeline", "showTimelineVersion", "showFindings", "showFindingsAll"] as const)(
    "%s: leaving the pick reads nothing",
    async (name) => {
      const t = setup({ last: ROWS, picks: [undefined] });
      await t.cmds[name]({ id: "no such row" });
      expect(t.pickCalls).toHaveLength(1);
      expect(t.calls).toEqual([]);
      expect(t.opened).toEqual([]);
    },
  );
});
