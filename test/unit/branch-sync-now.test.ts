import type { RefCandidate } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { BranchState } from "../../src/branch/state.js";
import { SYNC_POLL_MS, SYNC_WAIT_MS, servicesToSync, syncNow } from "../../src/branch/sync-now.js";
import type { ConnectorOutcome } from "../../src/connectors/outcome.js";

const cand = (service: string): RefCandidate => ({ service }) as unknown as RefCandidate;

function ready(service: string, run?: string): BranchState {
  return {
    kind: "ready",
    repoRoot: "/r",
    branch: "b",
    forge: { service, repo: "o/r", host: "h" },
    pr: undefined,
    run: run ? { candidate: cand(run), conclusion: "running" } : undefined,
    reviews: undefined,
    error: undefined,
    checkedAt: 0,
  } as unknown as BranchState;
}

describe("servicesToSync", () => {
  it("syncs the PR's and the run's services, deduplicated", () => {
    expect(servicesToSync(ready("github", "github_actions"), [])).toEqual([
      "github",
      "github_actions",
    ]);
    expect(servicesToSync(ready("github", "github"), [])).toEqual(["github"]);
  });
  it("adds the forge's CI companion when no run is known and it is configured", () => {
    expect(servicesToSync(ready("github"), ["github", "github_actions"])).toEqual([
      "github",
      "github_actions",
    ]);
    expect(servicesToSync(ready("github"), ["github"])).toEqual(["github"]);
    expect(servicesToSync(ready("gitlab"), ["gitlab", "github_actions"])).toEqual(["gitlab"]);
  });
  it("returns nothing for an idle state", () => {
    expect(
      servicesToSync({ kind: "idle", reason: { kind: "no-repo" }, checkedAt: 0 }, ["github"]),
    ).toEqual([]);
  });
});

const applied: ConnectorOutcome = { kind: "applied" };
const status = (s: string, lastSyncAt: number | null) => ({ status: s, lastSyncAt }) as never;

describe("syncNow", () => {
  it("waits until no longer syncing or lastSyncAt advances", async () => {
    const detail = vi
      .fn()
      .mockResolvedValueOnce(status("ok", 1)) // baseline
      .mockResolvedValueOnce(status("syncing", 1))
      .mockResolvedValueOnce(status("syncing", 1))
      .mockResolvedValueOnce(status("ok", 1));
    const sleep = vi.fn(async () => {});
    const r = await syncNow({
      ops: { sync: async () => applied, detail },
      services: ["github"],
      now: () => 0,
      sleep,
    });
    expect(detail).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledWith(SYNC_POLL_MS);
    expect(r.stillRunning).toEqual([]);
    expect(r.outcomes).toEqual([{ service: "github", outcome: applied }]);
  });

  it("ends when lastSyncAt advances even while still syncing", async () => {
    const detail = vi
      .fn()
      .mockResolvedValueOnce(status("ok", 1))
      .mockResolvedValueOnce(status("syncing", 2));
    const r = await syncNow({
      ops: { sync: async () => applied, detail },
      services: ["github"],
      now: () => 0,
      sleep: async () => {},
    });
    expect(r.stillRunning).toEqual([]);
  });

  it("with no baseline, an old lastSyncAt does not end the wait: completion rests on status", async () => {
    const detail = vi
      .fn()
      .mockRejectedValueOnce(new Error("baseline failed"))
      .mockResolvedValueOnce(status("syncing", 5))
      .mockResolvedValueOnce(status("syncing", 5))
      .mockResolvedValueOnce(status("ok", 6));
    const r = await syncNow({
      ops: { sync: async () => applied, detail },
      services: ["github"],
      now: () => 0,
      sleep: async () => {},
    });
    expect(detail).toHaveBeenCalledTimes(4);
    expect(r.stillRunning).toEqual([]);
  });

  it("a connector that had never synced counts its first lastSyncAt as an advance", async () => {
    const detail = vi
      .fn()
      .mockResolvedValueOnce(status("ok", null))
      .mockResolvedValueOnce(status("syncing", 3));
    const r = await syncNow({
      ops: { sync: async () => applied, detail },
      services: ["github"],
      now: () => 0,
      sleep: async () => {},
    });
    expect(detail).toHaveBeenCalledTimes(2);
    expect(r.stillRunning).toEqual([]);
  });

  it("gives up after 60 s and reports the service as still running", async () => {
    let t = 0;
    const r = await syncNow({
      ops: { sync: async () => applied, detail: async () => status("syncing", 1) },
      services: ["github"],
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    });
    expect(t).toBeGreaterThanOrEqual(SYNC_WAIT_MS);
    expect(r.stillRunning).toEqual(["github"]);
  });

  it("a non-applied outcome is reported and not waited on", async () => {
    const outs: ConnectorOutcome[] = [
      { kind: "denied", reason: "no" },
      { kind: "failed", message: "x" },
      { kind: "unreachable" },
    ];
    const detail = vi.fn().mockResolvedValue(status("ok", 1));
    const sleep = vi.fn(async () => {});
    const r = await syncNow({
      ops: { sync: async (s) => outs[Number(s)] as ConnectorOutcome, detail },
      services: ["0", "1", "2"],
      now: () => 0,
      sleep,
    });
    expect(r.outcomes.map((o) => o.outcome.kind)).toEqual(["denied", "failed", "unreachable"]);
    expect(r.stillRunning).toEqual([]);
    expect(sleep).not.toHaveBeenCalled();
    expect(detail).toHaveBeenCalledTimes(3); // baselines only
  });

  it("a detail that throws while polling ends the wait", async () => {
    const detail = vi
      .fn()
      .mockResolvedValueOnce(status("ok", 1))
      .mockRejectedValueOnce(new Error("gone"));
    const r = await syncNow({
      ops: { sync: async () => applied, detail },
      services: ["github"],
      now: () => 0,
      sleep: async () => {},
    });
    expect(r.stillRunning).toEqual([]);
  });
});
