import { type DeployPreflightResult, JsonRpcError, type ServiceView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { ServicesClientLike } from "../../src/services/client.js";
import {
  createDeployCheckCache,
  type DeployCheck,
  deployCheckMarkdown,
  deployVerdictLine,
  isInvalidParams,
} from "../../src/services/deploy-check.js";

const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

function svc(id: string, declared = true): ServiceView {
  return {
    id,
    declared,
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

type Counts = { inc?: number; ci?: number; pr?: number };
function result(c: Counts = {}, over: Partial<DeployPreflightResult> = {}): DeployPreflightResult {
  const inc = c.inc ?? 0;
  const ci = c.ci ?? 0;
  const pr = c.pr ?? 0;
  return {
    service: "pay",
    target_ref: "main",
    computed_at: "2026-12-14T00:00:00Z",
    verdict: inc + ci + pr > 0 ? "warn" : "ok",
    checks: {
      active_p1_incidents: { count: inc, findings: [], gap: null },
      failing_ci_runs: { count: ci, findings: [], gap: null },
      merge_conflicts: { count: pr, findings: [], gap: null },
    },
    ...over,
  } as DeployPreflightResult;
}

function setup(
  impl: (p: { service: string; targetRef: string }) => Promise<DeployPreflightResult>,
) {
  const deployPreflight = vi.fn(impl);
  const client = { deployPreflight } as unknown as ServicesClientLike;
  const clock = { t: 0 };
  const cache = createDeployCheckCache({ client: () => client, now: () => clock.t, log });
  return { cache, deployPreflight, clock };
}

describe("isInvalidParams", () => {
  it("matches -32602 only", () => {
    expect(isInvalidParams(new JsonRpcError("bad", -32602, undefined))).toBe(true);
    expect(isInvalidParams(new JsonRpcError("bad", -32000, undefined))).toBe(false);
    expect(isInvalidParams(new Error("-32602"))).toBe(false);
  });
});

describe("createDeployCheckCache", () => {
  it("does not call for an undeclared service", async () => {
    const s = setup(() => Promise.resolve(result()));
    expect(await s.cache.get(svc("pay", false), "main")).toEqual({ kind: "not-declared" });
    expect(s.deployPreflight).not.toHaveBeenCalled();
  });

  it("sends the branch as targetRef, coalesces, and expires after 2 minutes", async () => {
    const s = setup(() => Promise.resolve(result()));
    const [a, b] = await Promise.all([
      s.cache.get(svc("pay"), "main"),
      s.cache.get(svc("pay"), "main"),
    ]);
    expect(a).toEqual(b);
    expect(s.deployPreflight).toHaveBeenCalledTimes(1);
    expect(s.deployPreflight).toHaveBeenCalledWith({ service: "pay", targetRef: "main" });
    s.clock.t += 2 * 60_000 - 1;
    await s.cache.get(svc("pay"), "main");
    expect(s.deployPreflight).toHaveBeenCalledTimes(1);
    s.clock.t += 1;
    await s.cache.get(svc("pay"), "main");
    expect(s.deployPreflight).toHaveBeenCalledTimes(2);
  });

  it("turns -32602 into a cached not-configured", async () => {
    const s = setup(() => Promise.reject(new JsonRpcError("unknown", -32602, undefined)));
    expect(await s.cache.get(svc("pay"), "main")).toEqual({ kind: "not-configured" });
    await s.cache.get(svc("pay"), "main");
    expect(s.deployPreflight).toHaveBeenCalledTimes(1);
  });

  it("does not keep a disconnected result in flight after reconnecting", async () => {
    const deployPreflight = vi.fn(() => Promise.resolve(result()));
    let current: ServicesClientLike | undefined;
    const cache = createDeployCheckCache({ client: () => current, now: () => 0, log });
    expect((await cache.get(svc("pay"), "main")).kind).toBe("failed");
    current = { deployPreflight } as unknown as ServicesClientLike;
    expect((await cache.get(svc("pay"), "main")).kind).toBe("result");
    expect(deployPreflight).toHaveBeenCalledTimes(1);
  });

  it("does not cache other failures", async () => {
    const s = setup(() => Promise.reject(new Error("down")));
    expect(await s.cache.get(svc("pay"), "main")).toEqual({ kind: "failed", message: "down" });
    await s.cache.get(svc("pay"), "main");
    expect(s.deployPreflight).toHaveBeenCalledTimes(2);
  });

  it("invalidate(branch) drops only that branch; clear drops all", async () => {
    const s = setup(() => Promise.resolve(result()));
    await s.cache.get(svc("pay"), "main");
    await s.cache.get(svc("pay"), "dev");
    s.cache.invalidate("main");
    await s.cache.get(svc("pay"), "main");
    await s.cache.get(svc("pay"), "dev");
    expect(s.deployPreflight).toHaveBeenCalledTimes(3);
    s.cache.invalidate();
    await s.cache.get(svc("pay"), "dev");
    expect(s.deployPreflight).toHaveBeenCalledTimes(4);
    s.cache.clear();
    await s.cache.get(svc("pay"), "dev");
    expect(s.deployPreflight).toHaveBeenCalledTimes(5);
  });
});

const r = (x: DeployPreflightResult): DeployCheck => ({ kind: "result", result: x });

describe("deployVerdictLine", () => {
  it("ok", () => {
    expect(deployVerdictLine(r(result()))).toBe("Deploy check: ok");
  });
  it("counts with plurals", () => {
    expect(deployVerdictLine(r(result({ inc: 1, ci: 2, pr: 1 })))).toBe(
      "Deploy check: warn — 1 open P1 incident · 2 failing CI runs · 1 merge conflict",
    );
    expect(deployVerdictLine(r(result({ inc: 2, ci: 1, pr: 2 })))).toBe(
      "Deploy check: warn — 2 open P1 incidents · 1 failing CI run · 2 merge conflicts",
    );
  });
  it("gaps add could-not-check", () => {
    const x = result();
    x.checks.failing_ci_runs.gap = "ci_not_evaluable";
    const line = deployVerdictLine(r(x));
    expect(line).toContain("could not check CI");
  });
  it("risk-only warn and bare warn", () => {
    const x = result({}, {
      verdict: "warn",
      risk: { level: "high" },
    } as Partial<DeployPreflightResult>);
    expect(deployVerdictLine(r(x))).toBe("Deploy check: warn — deploy risk high");
    expect(deployVerdictLine(r(result({}, { verdict: "warn" })))).toBe("Deploy check: warn");
  });
  it("other kinds", () => {
    expect(deployVerdictLine({ kind: "not-configured" })).toBe(
      "Deploy check: not configured for this service",
    );
    expect(deployVerdictLine({ kind: "not-declared" })).toBeUndefined();
    expect(deployVerdictLine({ kind: "failed", message: "x" })).toBe("Deploy check: couldn't run");
  });
});

describe("deployCheckMarkdown", () => {
  const safe = (u: string): string | undefined => (/^https?:\/\//.test(u) ? u : undefined);
  it("links only safe urls", () => {
    const x = result({ inc: 2 });
    x.checks.active_p1_incidents.findings = [
      { id: "1", title: "Good", url: "https://x.test/1" },
      { id: "2", title: "Evil", url: "javascript:alert(1)" },
    ] as never;
    const md = deployCheckMarkdown("pay", "main", r(x), safe);
    expect(md).toContain("[Good](https://x.test/1)");
    expect(md).toContain("Evil");
    expect(md).not.toContain("javascript:");
    expect(md).not.toContain("[Evil]");
  });
});
