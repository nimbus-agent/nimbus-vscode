// Show Earlier Briefings.

import { describe, expect, it } from "vitest";
import type { BriefingClientLike } from "../../src/briefing/client.js";
import { createBriefingCommands } from "../../src/briefing/commands.js";
import { briefingTitle, renderBriefing } from "../../src/briefing/render.js";
import type { CommandUi } from "../../src/command-ui.js";
import { AT, NOW, rpc, run, setup, status, summary } from "./helpers/briefing-commands-harness.js";

describe("showEarlier", () => {
  it("lists 30 and says so when there are no runs", async () => {
    const t = setup({ list: [{ runs: [] }] });
    await t.cmds.showEarlier();
    expect(t.progress).toEqual(["Reading the briefings…"]);
    expect(t.listParams).toEqual([{ limit: 30 }]);
    expect(t.messages).toEqual([["info", "No briefing has run yet.", []]]);
    expect(t.pickLabels).toEqual([]);
  });
  it("says so, with no pick, when every id is blank", async () => {
    const t = setup({ list: [{ runs: [summary({ id: "" })] }] });
    await t.cmds.showEarlier();
    expect(t.pickLabels).toEqual([]);
    expect(t.messages[0]?.[1]).toBe("No briefing has run yet.");
  });
  it("opens the picked run with no later-run line", async () => {
    const r = run({ id: "br_9", status: "ok" });
    const s = status({
      lastRun: summary({ id: "br_10", firedAt: AT + 1000, status: "failed", errorMsg: "x" }),
    });
    const t = setup({
      list: [{ runs: [summary({ id: "br_9" })] }],
      get: [{ run: r }],
      status: [s],
      picks: ["br_9"],
    });
    await t.cmds.showEarlier();
    expect(t.progress).toEqual(["Reading the briefings…", "Reading the briefing…"]);
    expect(t.calls).toEqual(["list", "get:br_9", "status"]);
    expect(t.opened).toEqual([
      [briefingTitle(AT), renderBriefing(r, s, { now: NOW, laterRunLine: false })],
    ]);
  });
  it("does nothing on Escape", async () => {
    const t = setup({ list: [{ runs: [summary()] }], picks: ["ESC"] });
    await t.cmds.showEarlier();
    expect(t.calls).toEqual(["list"]);
    expect(t.opened).toEqual([]);
    expect(t.messages).toEqual([]);
  });
  it("renders without status when the parallel status read fails", async () => {
    const r = run();
    const t = setup({
      list: [{ runs: [summary()] }],
      get: [{ run: r }],
      status: [rpc(-32000, "nope")],
      picks: ["br_1"],
    });
    await t.cmds.showEarlier();
    expect(t.opened[0]?.[1]).toBe(renderBriefing(r, undefined, { now: NOW, laterRunLine: false }));
  });
  it("reopens the pick, unawaited, when the run is no longer stored", async () => {
    const t = setup({
      list: [{ runs: [summary()] }, { runs: [summary()] }],
      get: [rpc(-32602, 'ERR_BRIEFING_NOT_FOUND: no briefing run "br_1"')],
      picks: ["br_1", "ESC"],
      holdInfo: true,
    });
    await t.cmds.showEarlier();
    expect(t.messages[0]).toEqual([
      "info",
      "That briefing is no longer stored; the Gateway keeps briefings for 14 days.",
      [],
    ]);
    expect(t.calls.filter((c) => c === "list")).toHaveLength(2);
    expect(t.pickLabels).toHaveLength(2);
    t.releaseInfo();
  });
  it("drops the retention clause when the status read failed", async () => {
    const t = setup({
      list: [{ runs: [summary()] }, { runs: [] }],
      get: [rpc(-32602, "ERR_BRIEFING_NOT_FOUND: gone")],
      status: [rpc(-32000, "nope")],
      picks: ["br_1"],
    });
    await t.cmds.showEarlier();
    expect(t.messages[0]).toEqual(["info", "That briefing is no longer stored.", []]);
  });
  it("labels manual, skipped and failed runs", async () => {
    const t = setup({
      list: [
        {
          runs: [
            summary({ id: "m", firedBy: "manual" }),
            summary({ id: "s", status: "skipped", errorMsg: "quiet" }),
            summary({ id: "f", status: "failed", errorMsg: "boom" }),
          ],
        },
      ],
      picks: ["ESC"],
    });
    await t.cmds.showEarlier();
    const [m, s, f] = t.pickLabels[0] ?? [];
    expect(m?.description).toBe("run by hand");
    expect(s?.description).toBe("skipped");
    expect(s?.detail).toBe("quiet");
    expect(f?.description).toBe("failed");
  });
  it("offers Retry on a failed list and repeats it", async () => {
    const t = setup({
      list: [rpc(-32000, "locked"), { runs: [] }],
      buttons: ["Retry"],
    });
    await t.cmds.showEarlier();
    expect(t.calls.filter((c) => c === "list")).toHaveLength(2);
    expect(t.messages[0]?.[1]).toBe("Nimbus could not read the briefing: locked");
  });
  it("does not send a picked id to a replaced connection", async () => {
    let swapped = false;
    const t = setup({ list: [{ runs: [summary()] }], picks: ["br_1"] });
    const original = t.deps.client;
    const other: BriefingClientLike = {
      briefingLatest: async () => ({ run: null }),
      briefingList: async () => ({ runs: [] }),
      briefingGet: async () => {
        throw new Error("must not be called");
      },
      briefingStatus: async () => status(),
    };
    const pick = t.deps.pick;
    t.deps.pick = ((...a: Parameters<typeof pick>) => {
      swapped = true;
      return pick(...a);
    }) as CommandUi["pick"];
    t.deps.client = () => (swapped ? other : original());
    const cmds = createBriefingCommands(t.deps);
    await cmds.showEarlier();
    expect(t.opened).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("warn");
  });
  it("does not open a tab for an unreadable list of runs", async () => {
    const t = setup({ list: [{ runs: "nope" as never }] });
    await t.cmds.showEarlier();
    expect(t.messages[0]?.[1]).toBe("No briefing has run yet.");
  });
});
