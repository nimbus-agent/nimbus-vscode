import type { StandingRuleView, WorkflowRow, WorkflowSaveParams } from "@nimbus-dev/client";
import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { STANDING_METHOD, STANDING_UNSUPPORTED } from "../../src/standing/client.js";
import { NEW_WORKFLOW_TEXT, workflowDocText } from "../../src/workflows/authoring.js";
import {
  createWorkflowAuthoringCommands,
  type WorkflowAuthoringClientLike,
} from "../../src/workflows/authoring-commands.js";

const SECRET = "secret-gateway-text";
const row = (o: Partial<WorkflowRow> = {}): WorkflowRow => ({
  id: "w1",
  name: "wf",
  description: "d",
  steps_json: '[{"run":"go"}]',
  created_at: 1,
  updated_at: 1,
  ...o,
});
const rule = (o: Partial<StandingRuleView> = {}): StandingRuleView =>
  ({ id: "sr_1", state: "live", workflowName: "wf", ...o }) as StandingRuleView;
const DOC = JSON.stringify({ name: "wf", steps: [{ run: "new" }] });

type Lists = Array<WorkflowRow[] | Error>;

function setup(
  o: {
    lists?: Lists;
    rules?: StandingRuleView[] | Error;
    doc?: { text: string; scheme: string } | undefined;
    trusted?: boolean;
    confirm?: boolean | (() => boolean);
    save?: Error;
    del?: { ok: boolean } | Error;
    picks?: string[];
  } = {},
) {
  const lists = [...(o.lists ?? [[row()], [row()]])];
  const picks = [...(o.picks ?? [])];
  const calls: string[] = [];
  const saved: WorkflowSaveParams[] = [];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string, string[]]> = [];
  const confirms: Array<[string, string, string]> = [];
  const pickLabels: string[][] = [];
  const logs: string[] = [];
  let refreshed = 0;
  let docNow = "doc" in o ? o.doc : { text: DOC, scheme: "untitled" };
  const make = (): WorkflowAuthoringClientLike => ({
    workflowList: async () => {
      calls.push("list");
      const next = lists.shift() ?? [row()];
      if (next instanceof Error) throw next;
      return { workflows: next };
    },
    workflowSave: async (p) => {
      calls.push("save");
      if (o.save) throw o.save;
      saved.push(p);
      return { id: "w1" };
    },
    workflowDelete: async () => {
      calls.push("delete");
      const d = o.del ?? { ok: true };
      if (d instanceof Error) throw d;
      return d;
    },
    standingList: async () => {
      calls.push("standing");
      const r = o.rules ?? [];
      if (r instanceof Error) throw r;
      return { rules: r };
    },
  });
  let client: WorkflowAuthoringClientLike | undefined = make();
  const msg =
    (kind: string) =>
    async (m: string, ...items: string[]) => {
      messages.push([kind, m, items]);
      return undefined;
    };
  const ui: CommandUi = {
    pick: (async (items: readonly { label: string }[]) => {
      pickLabels.push(items.map((i) => i.label));
      const l = picks.shift();
      return items.find((i) => i.label === l);
    }) as CommandUi["pick"],
    input: async () => undefined,
    withProgress: async (_t, body) => body(),
    open: async () => {},
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: (u) => u,
    log: {
      error: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
  };
  const latch = createUnsupportedLatch();
  const t = {
    calls,
    saved,
    opened,
    messages,
    confirms,
    pickLabels,
    logs,
    latch,
    refreshed: () => refreshed,
    setDoc: (d: { text: string; scheme: string }) => {
      docNow = d;
    },
    replace: () => {
      client = make();
    },
    disconnect: () => {
      client = undefined;
    },
    cmds: createWorkflowAuthoringCommands({
      ...ui,
      client: () => client,
      latch,
      activeDocument: () => docNow,
      isTrusted: () => o.trusted ?? true,
      openUntitled: async (f, c) => {
        opened.push([f, c]);
      },
      confirm: async (m, d, b) => {
        confirms.push([m, d, b]);
        return typeof o.confirm === "function" ? o.confirm() : (o.confirm ?? true);
      },
      refreshView: () => {
        refreshed++;
      },
    }),
  };
  return t;
}

describe("open", () => {
  it("New workflow… first, even on an empty list", async () => {
    const t = setup({ lists: [[]], picks: ["New workflow…"] });
    await t.cmds.open();
    expect(t.pickLabels[0]).toEqual(["New workflow…"]);
    expect(t.opened).toEqual([["Workflow — new-workflow.json", NEW_WORKFLOW_TEXT]]);
  });

  it("a saved one, by pick or row; labels escaped", async () => {
    const t = setup({ lists: [[row(), row({ name: "$(x)" })]], picks: ["wf"] });
    await t.cmds.open();
    expect(t.pickLabels[0]).toEqual(["New workflow…", "wf", String.raw`\$(x)`]);
    expect(t.opened).toEqual([["Workflow — wf.json", workflowDocText(row())]]);
    const r = setup();
    await r.cmds.open({ workflowName: "wf" });
    expect(r.pickLabels).toEqual([]);
    expect(r.opened).toHaveLength(1);
  });

  it("unreadable steps; not connected", async () => {
    const t = setup({ lists: [[row({ steps_json: "{" })]] });
    await t.cmds.open({ workflowName: "wf" });
    expect(t.opened).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("warn");
    const d = setup();
    d.disconnect();
    await d.cmds.open();
    expect(d.messages[0]?.[0]).toBe("info");
  });
});

describe("save", () => {
  it("saves what was parsed before the modal, then refreshes", async () => {
    const t = setup({
      confirm: () => {
        t.setDoc({
          text: JSON.stringify({ name: "other", steps: [{ run: "x" }] }),
          scheme: "untitled",
        });
        return true;
      },
    });
    await t.cmds.save();
    expect(t.saved).toEqual([{ name: "wf", description: "d", stepsJson: '[{"run":"new"}]' }]);
    expect(t.refreshed()).toBe(1);
    expect(t.messages.at(-1)?.[1]).toContain("Saved");
    expect(t.confirms[0]?.[2]).toBe("Replace");
  });

  it("refusals before any call", async () => {
    const none = setup({ doc: undefined });
    await none.cmds.save();
    expect(none.messages[0]?.[0]).toBe("info");
    const big = setup({ doc: { text: " ".repeat(256 * 1024 + 1), scheme: "untitled" } });
    await big.cmds.save();
    const disk = setup({ trusted: false, doc: { text: DOC, scheme: "file" } });
    await disk.cmds.save();
    expect(disk.messages[0]?.[1]).toContain("Restricted Mode");
    const bad = setup({
      doc: { text: JSON.stringify({ name: "wf", steps: [{ prompt: "x" }] }), scheme: "untitled" },
    });
    await bad.cmds.save();
    expect(bad.messages[0]?.[1]).toMatch(/step 1/i);
    for (const t of [none, big, disk, bad]) expect(t.calls).toEqual([]);
  });

  it("untrusted but untitled proceeds", async () => {
    const t = setup({ trusted: false });
    await t.cmds.save();
    expect(t.saved).toHaveLength(1);
  });

  it("unchanged sends nothing; declined sends nothing", async () => {
    const same = setup({
      doc: { text: JSON.stringify({ name: "wf", steps: [{ run: "go" }] }), scheme: "untitled" },
    });
    await same.cmds.save();
    expect(same.messages[0]?.[1]).toContain("No changes to save");
    expect(same.calls).not.toContain("save");
    const no = setup({ confirm: false });
    await no.cmds.save();
    expect(no.calls).not.toContain("save");
  });

  it("counts live and paused rules of this workflow only", async () => {
    const t = setup({
      rules: [
        rule(),
        rule({ state: "paused" }),
        rule({ state: "revoked" }),
        rule({ workflowName: "other" }),
        rule({ workflowName: null }),
      ],
    });
    await t.cmds.save();
    expect(t.confirms[0]?.[1]).toContain("2 standing approvals");
  });

  it("standing: -32601 latches silently; latched skips the read; other failure says unknown", async () => {
    const m = setup({ rules: new JsonRpcError("nope", -32601, undefined) });
    await m.cmds.save();
    expect(m.latch.get(STANDING_METHOD)).toBe(STANDING_UNSUPPORTED);
    expect(m.confirms[0]?.[1]).not.toContain("standing");
    m.calls.length = 0;
    await m.cmds.save();
    expect(m.calls).not.toContain("standing");
    const u = setup({ rules: new Error(SECRET) });
    await u.cmds.save();
    expect(u.confirms[0]?.[1]).toContain("could not be checked");
  });

  it("stops when the workflow changed meanwhile: moved, appeared, vanished", async () => {
    const cases: Lists[] = [
      [[row()], [row({ updated_at: 2 })]],
      [[], [row()]],
      [[row()], []],
    ];
    for (const lists of cases) {
      const t = setup({ lists });
      await t.cmds.save();
      expect(t.calls).not.toContain("save");
      expect(t.messages.at(-1)?.[1]).toContain("changed");
    }
  });

  it("a document opened from an older version stops before the modal", async () => {
    const stale = JSON.stringify({ name: "wf", basedOnUpdatedAt: 1, steps: [{ run: "new" }] });
    for (const lists of [[[row({ updated_at: 2 })]], [[]]] as Lists[]) {
      const t = setup({ lists, doc: { text: stale, scheme: "untitled" } });
      await t.cmds.save();
      expect(t.confirms).toEqual([]);
      expect(t.calls).not.toContain("save");
      expect(t.messages.at(-1)?.[1]).toContain("since this document was opened");
    }
    const same = setup({ doc: { text: stale, scheme: "untitled" } });
    await same.cmds.save();
    expect(same.saved).toHaveLength(1);
  });

  it("a second save from the same tab is not stale: this editor's own save moved the version", async () => {
    const doc = (run: string) =>
      JSON.stringify({ name: "wf", basedOnUpdatedAt: 1, steps: [{ run }] });
    const t = setup({
      lists: [
        [row()],
        [row()],
        [row({ updated_at: 5 })],
        [row({ updated_at: 5, steps_json: '[{"run":"a"}]' })],
        [row({ updated_at: 5, steps_json: '[{"run":"a"}]' })],
      ],
      doc: { text: doc("a"), scheme: "untitled" },
    });
    await t.cmds.save();
    t.setDoc({ text: doc("b"), scheme: "untitled" });
    await t.cmds.save();
    expect(t.saved.map((s) => s.stepsJson)).toEqual(['[{"run":"a"}]', '[{"run":"b"}]']);
  });

  it("someone else's change after this editor's save still stops the tab", async () => {
    const doc = (run: string) =>
      JSON.stringify({ name: "wf", basedOnUpdatedAt: 1, steps: [{ run }] });
    const t = setup({
      lists: [[row()], [row()], [row({ updated_at: 5 })], [row({ updated_at: 9 })]],
      doc: { text: doc("a"), scheme: "untitled" },
    });
    await t.cmds.save();
    t.setDoc({ text: doc("b"), scheme: "untitled" });
    await t.cmds.save();
    expect(t.saved).toHaveLength(1);
    expect(t.messages.at(-1)?.[1]).toContain("since this document was opened");
  });

  it("a replaced connection stops before the save", async () => {
    const t = setup({
      confirm: () => {
        t.replace();
        return true;
      },
    });
    await t.cmds.save();
    expect(t.saved).toEqual([]);
    expect(t.messages.at(-1)?.[0]).toBe("warn");
  });

  it("-32602 shows the Gateway's text escaped, no button; other failures no button; logs carry no text", async () => {
    const v = setup({ save: new JsonRpcError(`bad key $(y) ${SECRET}`, -32602, undefined) });
    await v.cmds.save();
    expect(v.messages.at(-1)?.[0]).toBe("error");
    expect(v.messages.at(-1)?.[1]).toContain(String.raw`\$(y)`);
    expect(v.messages.at(-1)?.[2]).toEqual([]);
    const o = setup({ save: new Error(SECRET) });
    await o.cmds.save();
    expect(o.messages.at(-1)?.[1]).not.toContain(SECRET);
    expect(o.messages.at(-1)?.[2]).toEqual([]);
    expect([...v.logs, ...o.logs].join("\n")).not.toContain(SECRET);
  });
});

describe("delete", () => {
  it("pick, confirm, delete, refresh", async () => {
    const t = setup({ picks: ["wf"], rules: [rule()] });
    await t.cmds.remove();
    expect(t.confirms[0]?.[1]).toContain("1 standing approval ");
    expect(t.calls).toEqual(["list", "standing", "delete"]);
    expect(t.refreshed()).toBe(1);
  });

  it("the list row's schedule reaches both modals", async () => {
    const sched = row({ schedule: "@daily", schedule_tz: "UTC" });
    const d = setup({ lists: [[sched]], picks: ["wf"] });
    await d.cmds.remove();
    expect(d.confirms[0]?.[1]).toContain("Its schedule, @daily (UTC), goes too.");
    const s = setup({ lists: [[sched], [sched]] });
    await s.cmds.save();
    expect(s.confirms[0]?.[1]).toContain("runs on the schedule @daily (UTC)");
    const none = setup({ lists: [[row({ schedule: null })], [row({ schedule: null })]] });
    await none.cmds.save();
    expect(none.confirms[0]?.[1]).not.toContain("schedule");
  });

  it("a row skips the pick; declined deletes nothing", async () => {
    const t = setup({ confirm: false });
    await t.cmds.remove({ workflowName: "wf" });
    expect(t.pickLabels).toEqual([]);
    expect(t.calls).not.toContain("delete");
  });

  it("not found refreshes; a replaced connection stops; a failure has no button", async () => {
    const n = setup({ del: { ok: false } });
    await n.cmds.remove({ workflowName: "wf" });
    expect(n.messages.at(-1)?.[1]).toContain("not found");
    expect(n.refreshed()).toBe(1);
    const r = setup({
      confirm: () => {
        r.replace();
        return true;
      },
    });
    await r.cmds.remove({ workflowName: "wf" });
    expect(r.calls).not.toContain("delete");
    const f = setup({ del: new Error(SECRET) });
    await f.cmds.remove({ workflowName: "wf" });
    expect(f.messages.at(-1)?.[2]).toEqual([]);
    expect(f.logs.join("\n")).not.toContain(SECRET);
  });

  it("standing for delete: latched, -32601, unknown", async () => {
    const m = setup({ rules: new JsonRpcError("nope", -32601, undefined) });
    await m.cmds.remove({ workflowName: "wf" });
    expect(m.latch.get(STANDING_METHOD)).toBe(STANDING_UNSUPPORTED);
    expect(m.confirms[0]?.[1]).not.toContain("standing");
    const u = setup({ rules: new Error("x") });
    await u.cmds.remove({ workflowName: "wf" });
    expect(u.confirms[0]?.[1]).toContain("could not be checked");
  });
});
