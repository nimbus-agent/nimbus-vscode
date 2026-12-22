// The Schedules rows of the Workflows view.

import type { WorkflowScheduleEntry } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { createWorkflowsView } from "../../src/sidebar/workflows-view.js";
import { SCHEDULES_UNSUPPORTED } from "../../src/workflows/schedules.js";
import { liveConnection, NOW, standingClient, workflow } from "./helpers/workflows-view-fakes.js";

describe("createWorkflowsView: schedules", () => {
  const entry = (over: Partial<WorkflowScheduleEntry> = {}): WorkflowScheduleEntry => ({
    name: "weekly",
    schedule: "0 8 * * 1",
    timezone: "UTC",
    nextFireAt: NOW + 3_600_000,
    lastFireAt: null,
    lastRunStatus: null,
    blockedRunId: null,
    blockedStepLabel: null,
    ...over,
  });

  function setup(answer: () => Promise<{ schedules: WorkflowScheduleEntry[] }>) {
    const latch = createUnsupportedLatch();
    let calls = 0;
    const view = createWorkflowsView({
      connection: liveConnection(),
      getClient: () => ({
        workflowList: async () => ({ workflows: [workflow()] }),
        workflowListRuns: async () => ({ runs: [] }),
      }),
      standing: () => standingClient(),
      schedules: () => ({
        workflowScheduleList: () => {
          calls++;
          return answer();
        },
      }),
      latch,
      now: () => NOW,
    });
    const group = async () => {
      const rows = await view.getChildren();
      const g = rows.find((r) => r.id === "nimbus.workflow.schedules");
      if (g === undefined) throw new Error("no schedules group");
      return { rows, g };
    };
    return { view, latch, group, calls: () => calls };
  }

  test("a lazy group after Suggestions; opening the view reads no schedule", async () => {
    const t = setup(async () => ({ schedules: [entry()] }));
    const { rows, g } = await t.group();
    expect(rows.map((r) => r.label)).toEqual([
      "nightly-sync",
      "Standing approvals",
      "Suggestions",
      "Schedules",
    ]);
    expect(g.collapsible).toBe(true);
    expect(t.calls()).toBe(0);
  });

  test("expanding lists each schedule, a blocked one with a warning; each opens the tab", async () => {
    const t = setup(async () => ({
      schedules: [
        entry(),
        entry({ name: "daily", blockedRunId: "run_1", blockedStepLabel: "post" }),
      ],
    }));
    const rows = await t.view.getChildren((await t.group()).g);
    expect(rows.map((r) => r.label)).toEqual(["weekly", "daily"]);
    expect(rows[1]?.description).toBe("waiting for you at post");
    expect(rows[1]?.iconId).toBe("warning");
    expect(rows[0]?.command).toEqual({
      command: "nimbus.showWorkflowSchedules",
      title: "Show Workflow Schedules",
      arguments: [],
    });
  });

  test("none, unsupported (latched) and failed", async () => {
    const none = setup(async () => ({ schedules: [] }));
    expect((await none.view.getChildren((await none.group()).g))[0]?.label).toBe(
      "No workflow runs on a schedule",
    );
    const old = setup(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    const g = (await old.group()).g;
    expect((await old.view.getChildren(g))[0]?.label).toBe(SCHEDULES_UNSUPPORTED);
    await old.view.getChildren(g);
    expect(old.calls()).toBe(1);
    const broken = setup(async () => {
      throw new Error("C:/secret");
    });
    const rows = await broken.view.getChildren((await broken.group()).g);
    expect(rows[0]?.label).toMatch(/failed/i);
  });
});
