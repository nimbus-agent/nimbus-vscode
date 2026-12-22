// The Deploy check group and its command arguments.

import type { DeployPreflightResult, ServiceView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { createBranchView } from "../../src/branch/branch-view.js";
import { branchRows, deployCheckArgs } from "../../src/branch/rows.js";
import type { BranchState } from "../../src/branch/state.js";
import type { DeployCheck } from "../../src/services/deploy-check.js";
import { cand, entry, NOW, ready, reviews } from "./helpers/branch-row-fixtures.js";

function svc(id: string): ServiceView {
  return {
    id,
    declared: true,
    sources: [],
    repos: [],
    owners: [],
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "none",
    notes: [],
  };
}

const okResult = {
  verdict: "ok",
  checks: {
    active_p1_incidents: { count: 0, findings: [], gap: null },
    failing_ci_runs: { count: 0, findings: [], gap: null },
    merge_conflicts: { count: 0, findings: [], gap: null },
  },
} as unknown as DeployPreflightResult;

const connected = {
  current: () => ({ kind: "connected" }) as never,
  onState: () => ({ dispose() {} }),
};

describe("Deploy check group", () => {
  it("sits right after the build row, before Reviews", () => {
    const rows = branchRows(
      ready({
        run: { candidate: cand(), conclusion: "success" },
        reviews: reviews([entry({ id: "r", state: "approved" })]),
      }),
      NOW,
      undefined,
      [svc("pay")],
    );
    expect(rows.map((r) => r.id ?? r.label)).toEqual([
      "#7 Fix it",
      "CI: Fix it",
      "nimbus.branch.deployCheck",
      "nimbus.branch.reviews",
    ]);
    expect(rows[2]).toMatchObject({
      label: "Deploy check",
      children: [],
      collapsible: true,
      expanded: true,
    });
  });

  it("is absent by default and for an idle state", () => {
    expect(branchRows(ready(), NOW).some((r) => r.id === "nimbus.branch.deployCheck")).toBe(false);
    expect(
      branchRows({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: NOW }, NOW, undefined, [
        svc("pay"),
      ]),
    ).toEqual([{ label: "Open a folder with a git repository", iconId: "info" }]);
  });

  function view(
    declared: (() => readonly ServiceView[] | undefined) | undefined,
    check: (s: ServiceView, b: string) => Promise<DeployCheck>,
    state: BranchState = ready(),
  ) {
    return createBranchView({
      connection: connected,
      watcher: { current: () => state },
      now: () => NOW,
      ...(declared === undefined ? {} : { deployCheck: { declaredServices: declared, check } }),
    });
  }

  it("root getChildren never calls check, and the group follows the build row", async () => {
    let calls = 0;
    const v = view(
      () => [svc("pay")],
      async () => {
        calls++;
        return { kind: "result", result: okResult };
      },
    );
    const rows = await v.getChildren(undefined);
    expect(rows.some((r) => r.id === "nimbus.branch.deployCheck")).toBe(true);
    expect(calls).toBe(0);
    v.dispose();
  });

  it("expanding calls check once per declared service, at most 3", async () => {
    const seen: string[] = [];
    const v = view(
      () => [svc("a"), svc("b"), svc("c"), svc("d")],
      async (s, b) => {
        seen.push(`${s.id}@${b}`);
        return { kind: "result", result: okResult };
      },
    );
    const group = (await v.getChildren(undefined)).find(
      (r) => r.id === "nimbus.branch.deployCheck",
    );
    if (group === undefined) throw new Error("no group");
    const kids = await v.getChildren(group);
    expect(seen).toEqual(["a@feat/x", "b@feat/x", "c@feat/x"]);
    expect(kids.map((k) => k.label)).toEqual(["a", "b", "c"]);
    expect(kids[0]?.description).toBe("ok");
    expect(kids[0]?.command).toMatchObject({
      command: "nimbus.branch.openDeployCheck",
      arguments: ["a", "feat/x"],
    });
    v.dispose();
  });

  it("a rejecting check yields one row, not a rejected getChildren", async () => {
    const v = view(
      () => [svc("a")],
      async () => {
        throw new Error("boom");
      },
    );
    const group = (await v.getChildren(undefined)).find(
      (r) => r.id === "nimbus.branch.deployCheck",
    );
    if (group === undefined) throw new Error("no group");
    const kids = await v.getChildren(group);
    expect(kids.map((k) => k.label)).toEqual(["Couldn't run the deploy check"]);
    v.dispose();
  });

  it("expanding Reviews or Comments still returns their eager children", async () => {
    const v = view(
      () => [svc("a")],
      async () => ({ kind: "result", result: okResult }),
      ready({
        reviews: reviews(
          [entry({ id: "r", state: "approved" })],
          [entry({ id: "c1", path: "src/a.ts", line: 3 })],
        ),
      }),
    );
    const root = await v.getChildren(undefined);
    const reviewsRow = root.find((r) => r.id === "nimbus.branch.reviews");
    const comments = root.find((r) => r.id === "nimbus.branch.comments");
    expect(await v.getChildren(reviewsRow as never)).toHaveLength(1);
    expect(await v.getChildren(comments as never)).toHaveLength(1);
    v.dispose();
  });

  it.each([
    ["cold", () => undefined],
    ["none", () => []],
  ])("no group when declaredServices is %s", async (_n, declared) => {
    const v = view(declared, async () => ({ kind: "not-declared" }));
    const rows = await v.getChildren(undefined);
    expect(rows.some((r) => r.id === "nimbus.branch.deployCheck")).toBe(false);
    v.dispose();
  });

  it("no group for an idle state", async () => {
    const v = view(
      () => [svc("a")],
      async () => ({ kind: "not-declared" }),
      { kind: "idle", reason: { kind: "no-repo" }, checkedAt: NOW },
    );
    const rows = await v.getChildren(undefined);
    expect(rows.some((r) => r.id === "nimbus.branch.deployCheck")).toBe(false);
    v.dispose();
  });
});

describe("deployCheckArgs", () => {
  it("accepts exactly two strings", () => {
    expect(deployCheckArgs(["pay", "main"])).toEqual(["pay", "main"]);
  });
  it.each([
    [undefined],
    [[]],
    [["pay"]],
    [["pay", 1]],
    [["pay", "main", "x"]],
    ["pay"],
    [{ 0: "a", 1: "b" }],
  ])("refuses %j", (raw) => {
    expect(deployCheckArgs(raw)).toBeUndefined();
  });
});
