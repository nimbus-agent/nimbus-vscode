import type { RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CiConclusion } from "../../src/branch/ci.js";
import { createBuildNotifier } from "../../src/branch/notify.js";
import type { BranchState } from "../../src/branch/state.js";

const NOW = 1_700_000_000_000;

function st(
  conclusion: CiConclusion | undefined,
  o: { id?: string; branch?: string; repoRoot?: string; url?: string | null; title?: string } = {},
): BranchState {
  const candidate: RefCandidate = {
    id: o.id ?? "run-1",
    service: "github",
    type: "ci_run",
    title: o.title ?? "CI",
    url: o.url === undefined ? "https://x/run" : o.url,
    modified_at: NOW - 180_000,
  };
  return {
    kind: "ready",
    repoRoot: o.repoRoot ?? "/r",
    branch: o.branch ?? "main",
    forge: { service: "github", repo: "a/b", host: "github.com" } as never,
    pr: undefined,
    prDraft: undefined,
    run: conclusion ? { candidate, conclusion } : undefined,
    reviews: undefined,
    error: undefined,
    checkedAt: NOW,
  };
}

/** The same state as a read that failed: the watcher kept `s`'s run and set `error`. */
function failed(s: BranchState): BranchState {
  if (s.kind !== "ready") throw new Error("expected a ready state");
  return { ...s, error: "socket closed" };
}

describe("createBuildNotifier", () => {
  it("no notification for the first state seen", () => {
    const n = createBuildNotifier(() => NOW);
    expect(n.observe(st("failure"))).toBeUndefined();
    expect(n.observe(st("failure"))).toBeUndefined();
  });

  it("running → success notifies once", () => {
    const n = createBuildNotifier(() => NOW);
    expect(n.observe(st("running"))).toBeUndefined();
    const notice = n.observe(st("success"));
    expect(notice).toEqual({
      ok: true,
      message: "Build passed on main: CI · updated 3m ago",
      runUrl: "https://x/run",
    });
    expect(n.observe(st("success"))).toBeUndefined();
  });

  it("failure and cancelled copy; null url becomes undefined", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running", { url: null }));
    expect(n.observe(st("failure", { url: null }))).toEqual({
      ok: false,
      message: "Build failed on main: CI · updated 3m ago",
      runUrl: undefined,
    });
    n.observe(st("running", { id: "run-2" }));
    expect(n.observe(st("cancelled", { id: "run-2" }))?.message).toBe(
      "Build cancelled on main: CI · updated 3m ago",
    );
  });

  it("a new run id seen already final notifies", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("success"));
    expect(n.observe(st("failure", { id: "run-2" }))?.ok).toBe(false);
  });

  it("unknown never notifies", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running"));
    expect(n.observe(st("unknown"))).toBeUndefined();
  });

  it("baseline resets on branch change", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running"));
    expect(n.observe(st("failure", { branch: "other", id: "run-9" }))).toBeUndefined();
  });

  it("baseline resets on repository change", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running"));
    expect(n.observe(st("failure", { repoRoot: "/other", id: "run-9" }))).toBeUndefined();
  });

  it("idle and run-less states do not notify or reset the baseline", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running"));
    expect(
      n.observe({ kind: "idle", reason: { kind: "disconnected" }, checkedAt: NOW }),
    ).toBeUndefined();
    expect(n.observe(st(undefined))).toBeUndefined();
    expect(n.observe(st("success"))?.ok).toBe(true);
  });

  it("notifies the first run on a branch that started with no run", () => {
    const n = createBuildNotifier(() => NOW);
    expect(n.observe(st(undefined))).toBeUndefined();
    expect(n.observe(st("success"))?.ok).toBe(true);
    expect(n.observe(st("success"))).toBeUndefined();
  });

  it("a failed first read is not a baseline: the next good read is", () => {
    const n = createBuildNotifier(() => NOW);
    expect(n.observe(failed(st(undefined)))).toBeUndefined();
    // The run was long finished before the editor ever read it: not news.
    expect(n.observe(st("failure"))).toBeUndefined();
    expect(n.observe(st("failure", { id: "run-2" }))?.ok).toBe(false);
  });

  it("a failed read neither notifies nor moves the baseline", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running"));
    expect(n.observe(failed(st("success")))).toBeUndefined();
    expect(n.observe(st("success"))?.ok).toBe(true);
  });
});

describe("the Gateway's run title", () => {
  it("is shown without its state suffix, since the verb already says it", () => {
    const n = createBuildNotifier(() => NOW);
    n.observe(st("running", { title: "CI (in_progress)" }));
    expect(n.observe(st("success", { title: "CI — success" }))?.message).toBe(
      "Build passed on main: CI · updated 3m ago",
    );
  });
});
