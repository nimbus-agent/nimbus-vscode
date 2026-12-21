import type { WorkflowScheduleEntry } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { createScheduleCommands } from "../../src/workflows/schedule-commands.js";
import {
  NO_SCHEDULES,
  SCHEDULES_METHOD,
  SCHEDULES_TITLE,
  SCHEDULES_UNSUPPORTED,
  type SchedulesClientLike,
} from "../../src/workflows/schedules.js";
import { fakeUi } from "./memory-tribal-fake-ui.js";

const entry: WorkflowScheduleEntry = {
  name: "weekly",
  schedule: "0 8 * * 1",
  timezone: "UTC",
  nextFireAt: null,
  lastFireAt: null,
  lastRunStatus: null,
  blockedRunId: null,
  blockedStepLabel: null,
};

function setup(answers: Array<WorkflowScheduleEntry[] | Error>, buttons: string[] = []) {
  const f = fakeUi({ buttons });
  const latch = createUnsupportedLatch();
  let calls = 0;
  let client: SchedulesClientLike | undefined = {
    workflowScheduleList: async () => {
      calls++;
      const a = answers.shift() ?? [];
      if (a instanceof Error) throw a;
      return { schedules: a };
    },
  };
  const cmds = createScheduleCommands({ ...f.ui, client: () => client, latch });
  return {
    ...f,
    cmds,
    latch,
    calls: () => calls,
    disconnect: () => {
      client = undefined;
    },
  };
}

const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });

describe("Show Workflow Schedules", () => {
  it("opens the schedules tab", async () => {
    const s = setup([[entry]]);
    await s.cmds.show();
    expect(s.opened[0]?.[0]).toBe(SCHEDULES_TITLE);
    expect(s.opened[0]?.[1]).toContain("## weekly");
  });

  it("none says so and opens nothing", async () => {
    const s = setup([[]]);
    await s.cmds.show();
    expect(s.opened).toEqual([]);
    expect(s.messages).toEqual([["info", NO_SCHEDULES, []]]);
  });

  it("-32601 latches: told once, not asked again", async () => {
    const s = setup([methodNotFound()]);
    await s.cmds.show();
    await s.cmds.show();
    expect(s.calls()).toBe(1);
    expect(s.latch.get(SCHEDULES_METHOD)).toBe(SCHEDULES_UNSUPPORTED);
    expect(s.messages.map((m) => m[1])).toEqual([SCHEDULES_UNSUPPORTED, SCHEDULES_UNSUPPORTED]);
  });

  it("a failure offers Retry, never shows or logs the Gateway's message", async () => {
    const s = setup([new Error("secret path C:/x"), [entry]], ["Retry"]);
    await s.cmds.show();
    expect(s.calls()).toBe(2);
    expect(s.opened).toHaveLength(1);
    expect(JSON.stringify(s.messages)).not.toContain("secret");
    expect(s.logs.join("\n")).not.toContain("secret");
  });

  it("not connected says so", async () => {
    const s = setup([]);
    s.disconnect();
    await s.cmds.show();
    expect(s.calls()).toBe(0);
    expect(s.messages[0]?.[0]).toBe("info");
  });
});
