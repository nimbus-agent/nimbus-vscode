// Standing approvals in the Workflows view.

import type { WorkflowRow } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import type { ConnectionState } from "../../src/connection/connection-manager.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import { createWorkflowsView } from "../../src/sidebar/workflows-view.js";
import {
  STANDING_METHOD,
  STANDING_UNSUPPORTED,
  type StandingClientLike,
} from "../../src/standing/client.js";
import { liveConnection, NOW, standingClient, workflow } from "./helpers/workflows-view-fakes.js";
import { rule as standingRule, suggestion as standingSuggestion } from "./standing-fixtures.js";

const methodNotFound = () => Object.assign(new Error("Method not found"), { code: -32601 });

describe("createWorkflowsView: standing approvals", () => {
  function setup(
    o: {
      standing?: StandingClientLike;
      workflows?: () => Promise<{ workflows: WorkflowRow[] }>;
      connection?: ReturnType<typeof liveConnection>;
    } = {},
  ) {
    const connection = o.connection ?? liveConnection();
    const latch = createUnsupportedLatch();
    const standing = o.standing ?? standingClient();
    const view = createWorkflowsView({
      connection,
      getClient: () => ({
        workflowList: o.workflows ?? (async () => ({ workflows: [workflow()] })),
        workflowListRuns: async () => ({ runs: [] }),
      }),
      standing: () => standing,
      latch,
      now: () => NOW,
    });
    const groups = async () => {
      const rows = await view.getChildren();
      const rules = rows.find((r) => r.id === "nimbus.standing.rules");
      const sugg = rows.find((r) => r.id === "nimbus.standing.suggestions");
      if (rules === undefined || sugg === undefined) throw new Error("groups missing");
      return { rows, rules, sugg };
    };
    return { view, latch, connection, standing, groups };
  }

  test("two lazy groups follow the workflows, never runnable", async () => {
    const t = setup();
    const { rows, rules, sugg } = await t.groups();
    expect(rows.map((r) => r.label)).toEqual(["nightly-sync", "Standing approvals", "Suggestions"]);
    for (const g of [rules, sugg]) {
      expect(g.collapsible).toBe(true);
      expect(g.children).toEqual([]);
      expect(g.contextValue).not.toBe("nimbus.workflow");
    }
    expect((t.standing as ReturnType<typeof standingClient>).calls).toEqual([]);
  });

  test("the groups survive an empty and a failed workflow list", async () => {
    const empty = setup({ workflows: async () => ({ workflows: [] }) });
    expect((await empty.groups()).rows.map((r) => r.label)).toEqual([
      "No saved workflows",
      "Standing approvals",
      "Suggestions",
    ]);
    const failed = setup({
      workflows: async () => {
        throw new Error("no");
      },
    });
    const rows = (await failed.groups()).rows;
    expect(rows).toHaveLength(3);
    expect(rows[1]?.label).toBe("Standing approvals");
  });

  test("disconnected shows nothing; connected without a client shows the reconnect row only", async () => {
    const t = setup({ connection: liveConnection({ kind: "disconnected" } as ConnectionState) });
    expect(await t.view.getChildren()).toEqual([]);
    const noClient = createWorkflowsView({
      connection: liveConnection(),
      getClient: () => undefined,
      standing: () => undefined,
      latch: createUnsupportedLatch(),
      now: () => NOW,
    });
    const rows = await noClient.getChildren();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).not.toBe("nimbus.standing.rules");
  });

  test("expanding the rules lists them in order, each opening by its key", async () => {
    const t = setup({
      standing: standingClient({
        rules: [
          standingRule({ id: "sr_000000000000000a", state: "paused" }),
          standingRule({ id: "sr_000000000000000b" }),
        ],
      }),
    });
    const { rules } = await t.groups();
    const children = await t.view.getChildren(rules);
    expect(children.map((c) => c.id)).toEqual([
      "standing:sr_000000000000000b",
      "standing:sr_000000000000000a",
    ]);
    expect(children[0]?.command).toEqual({
      command: "nimbus.showStandingApproval",
      title: "Show Standing Approval",
      arguments: ["standing:sr_000000000000000b"],
    });
    expect(children[0]?.iconId).toBe("pass");
    expect(t.view.resolveStandingRule("standing:sr_000000000000000a")?.state).toBe("paused");
    expect(t.view.resolveStandingRule("standing:nope")).toBeUndefined();
  });

  test("no rules, an older Gateway, and a failure", async () => {
    const none = setup({ standing: standingClient({ rules: [] }) });
    expect((await none.view.getChildren((await none.groups()).rules)).map((r) => r.label)).toEqual([
      "No standing approvals",
    ]);
    const old = setup({
      standing: standingClient({
        list: async () => {
          throw methodNotFound();
        },
      }),
    });
    const g = await old.groups();
    expect((await old.view.getChildren(g.rules))[0]?.label).toBe(STANDING_UNSUPPORTED);
    expect(old.latch.get(STANDING_METHOD)).toBe(STANDING_UNSUPPORTED);
    const before = (old.standing as ReturnType<typeof standingClient>).calls.length;
    expect((await old.view.getChildren(g.sugg))[0]?.label).toBe(STANDING_UNSUPPORTED);
    expect((old.standing as ReturnType<typeof standingClient>).calls).toHaveLength(before);
    const broken = setup({
      standing: standingClient({
        list: async () => {
          throw new Error("disk on fire");
        },
      }),
    });
    const rows = await broken.view.getChildren((await broken.groups()).rules);
    expect(rows[0]?.iconId).toBe("error");
  });

  test("a connection change forgets the rules, and a stale answer fills and latches nothing", async () => {
    let release: () => void = () => undefined;
    const slow = standingClient({
      list: () =>
        new Promise((_r, j) => {
          release = () => j(methodNotFound());
        }),
    });
    const t = setup({ standing: slow });
    const { rules } = await t.groups();
    const pending = t.view.getChildren(rules);
    await Promise.resolve();
    t.connection.set({ kind: "connected", socketPath: "/other" });
    release();
    expect(await pending).toEqual([]);
    expect(t.latch.get(STANDING_METHOD)).toBeUndefined();

    const fresh = setup();
    const g = await fresh.groups();
    await fresh.view.getChildren(g.rules);
    expect(fresh.view.resolveStandingRule("standing:sr_0123456789abcdef")).toBeDefined();
    fresh.connection.set({ kind: "connected", socketPath: "/other" });
    expect(fresh.view.resolveStandingRule("standing:sr_0123456789abcdef")).toBeUndefined();
  });

  test("a stale suggestions -32601 latches nothing", async () => {
    let release: () => void = () => undefined;
    const t = setup({
      standing: standingClient({
        sugg: () =>
          new Promise((_r, j) => {
            release = () => j(methodNotFound());
          }),
      }),
    });
    const { sugg } = await t.groups();
    const pending = t.view.getChildren(sugg);
    await Promise.resolve();
    t.connection.set({ kind: "connected", socketPath: "/other" });
    release();
    expect(await pending).toEqual([]);
    expect(t.latch.get(STANDING_METHOD)).toBeUndefined();
  });

  test("suggestions list as plain rows, or say there are none", async () => {
    const t = setup({ standing: standingClient({ suggestions: [standingSuggestion()] }) });
    const rows = await t.view.getChildren((await t.groups()).sugg);
    expect(rows.map((r) => [r.label, r.description])).toEqual([
      ["nightly-report · post summary", "approved 4 times in a row"],
    ]);
    expect(rows[0]?.command).toBeUndefined();
    const none = setup();
    expect((await none.view.getChildren((await none.groups()).sugg))[0]?.label).toBe(
      "No suggestions",
    );
  });

  test("a workflow row still loads its runs", async () => {
    const t = setup();
    const { rows } = await t.groups();
    const wf = rows[0];
    if (wf === undefined) throw new Error("no workflow");
    expect((await t.view.getChildren(wf))[0]?.label).toBe("Never run");
  });
});
