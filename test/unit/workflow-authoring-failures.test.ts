import { describe, expect, test } from "vitest";

import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  createWorkflowAuthoringCommands,
  type WorkflowAuthoringClientLike,
  type WorkflowAuthoringDeps,
} from "../../src/workflows/authoring-commands.js";

const ROW = {
  id: "w1",
  name: "wf",
  description: null,
  steps_json: '[{"run":"go"}]',
  created_at: 1,
  updated_at: 1,
};
const DOC = JSON.stringify({ name: "wf", steps: [{ run: "new" }] });

/** Commands over a Gateway whose successive `workflowList` answers are `lists`. */
function setup(lists: Array<unknown[] | Error>, pick: "none" | "first" = "first") {
  const said: string[] = [];
  const saved: unknown[] = [];
  const logs: string[] = [];
  const client = {
    workflowList: async () => {
      const next = lists.shift() ?? [ROW];
      if (next instanceof Error) throw next;
      return { workflows: next };
    },
    workflowSave: async (p: unknown) => {
      saved.push(p);
      return { id: "w1" };
    },
    workflowDelete: async () => ({ ok: true }),
    standingList: async () => ({ rules: [] }),
  } as unknown as WorkflowAuthoringClientLike;
  const say = async (m: string) => {
    said.push(m);
    return undefined;
  };
  const cmds = createWorkflowAuthoringCommands({
    client: () => client,
    latch: createUnsupportedLatch(),
    activeDocument: () => ({ text: DOC, scheme: "untitled" }),
    isTrusted: () => true,
    openUntitled: async () => {},
    confirm: async () => true,
    refreshView: () => {},
    pick: (async (items: unknown[]) => (pick === "first" ? items[1] : undefined)) as never,
    info: say,
    warn: say,
    error: say,
    log: { error() {}, warn: (m: string) => logs.push(m), info() {}, debug() {} },
  } as unknown as WorkflowAuthoringDeps);
  return { cmds, said, saved, logs };
}

describe("a saved-workflow list that cannot be read", () => {
  test.each(["open", "remove", "save"] as const)("%s says so and stops", async (command) => {
    const t = setup([new Error("down")]);
    await t.cmds[command]();
    expect(t.said).toEqual(["Nimbus could not read the saved workflows."]);
    expect(t.logs[0]).toContain("workflow list failed (no code)");
  });

  test("on the second read, before the write, nothing is saved", async () => {
    const t = setup([[ROW], new Error("down")]);
    await t.cmds.save();
    expect(t.saved).toEqual([]);
    expect(t.said).toEqual(["Nimbus could not read the saved workflows."]);
  });

  test("after the save, the save still stands", async () => {
    const t = setup([[ROW], [ROW], new Error("down")]);
    await t.cmds.save();
    expect(t.saved).toHaveLength(1);
    expect(t.said).toEqual(['Saved "wf".']);
  });
});

describe("picking a saved workflow", () => {
  test("a dismissed pick does nothing", async () => {
    const t = setup([[ROW]], "none");
    await t.cmds.remove();
    expect(t.said).toEqual([]);
  });

  test("a row naming a workflow that is gone says so", async () => {
    const t = setup([[ROW]]);
    await t.cmds.remove({ workflowName: "other" });
    expect(t.said).toEqual(['Nimbus: no saved workflow named "other".']);
  });

  test("nothing saved, nothing to delete", async () => {
    const t = setup([[]]);
    await t.cmds.remove();
    expect(t.said).toEqual(["Nimbus: no saved workflows."]);
  });
});
