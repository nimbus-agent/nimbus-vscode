import type { RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CiConclusion } from "../../src/branch/ci.js";
import type { BranchState } from "../../src/branch/state.js";
import { createBuildStatusBarController, formatBuildStatus } from "../../src/branch/status-bar.js";
import type { StatusBarItemHandle } from "../../src/vscode-shim.js";

const NOW = 1_000_000_000;
const run: RefCandidate = {
  id: "r",
  service: "github",
  type: "ci_run",
  title: "build",
  url: null,
  modified_at: NOW - 180_000,
};

function ready(conclusion: CiConclusion | "none"): BranchState {
  return {
    kind: "ready",
    repoRoot: "/r",
    branch: "b",
    forge: { service: "github", repo: "o/r", host: "github.com" },
    pr: undefined,
    prDraft: undefined,
    run: conclusion === "none" ? undefined : { candidate: run, conclusion },
    reviews: undefined,
    error: undefined,
    checkedAt: NOW,
  };
}

describe("formatBuildStatus", () => {
  it.each([
    ["running", "$(sync~spin) CI"],
    ["success", "$(check) CI"],
    ["failure", "$(error) CI"],
    ["cancelled", "$(circle-slash) CI"],
    ["unknown", "$(question) CI"],
  ] as const)("%s", (c, text) => {
    expect(formatBuildStatus(ready(c), true, NOW)).toEqual({
      text,
      tooltip: `build · ${c} · updated 3m ago\nClick to open Your branch`,
      command: "nimbus.branchView.focus",
    });
  });

  it("is hidden when off, idle or without a run", () => {
    expect(formatBuildStatus(ready("success"), false, NOW)).toBeUndefined();
    expect(
      formatBuildStatus({ kind: "idle", reason: { kind: "detached" }, checkedAt: NOW }, true, NOW),
    ).toBeUndefined();
    expect(formatBuildStatus(ready("none"), true, NOW)).toBeUndefined();
  });
});

describe("createBuildStatusBarController", () => {
  it("shows, then hides, and disposes the item", () => {
    const calls: string[] = [];
    const item: StatusBarItemHandle = {
      text: "",
      tooltip: undefined,
      command: undefined,
      backgroundColor: undefined,
      show: () => calls.push("show"),
      hide: () => calls.push("hide"),
      dispose: () => calls.push("dispose"),
    };
    const c = createBuildStatusBarController(item, () => NOW);
    c.update(ready("success"), true);
    expect(item.text).toBe("$(check) CI");
    expect(item.command).toBe("nimbus.branchView.focus");
    c.update(ready("success"), false);
    c.dispose();
    expect(calls).toEqual(["show", "hide", "dispose"]);
  });
});

describe("formatBuildStatus: the Gateway's title", () => {
  it("says the conclusion once when the title already ends with it", () => {
    const s = ready("success");
    if (s.kind !== "ready" || s.run === undefined) throw new Error("fixture");
    const titled: BranchState = {
      ...s,
      run: { ...s.run, candidate: { ...run, title: "build — success" } },
    };
    expect(formatBuildStatus(titled, true, NOW)?.tooltip).toBe(
      "build · success · updated 3m ago\nClick to open Your branch",
    );
  });
});
