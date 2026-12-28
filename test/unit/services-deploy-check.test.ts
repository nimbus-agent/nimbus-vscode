import { type DeployPreflightResult, JsonRpcError, type ServiceView } from "@nimbus-dev/client";
import { describe, expect, it, vi } from "vitest";
import type { ServicesClientLike } from "../../src/services/client.js";
import {
  createDeployCheckCache,
  type DeployCheck,
  deployCheckMarkdown,
  deployRiskMarkdown,
  deployVerdictLine,
  isInvalidParams,
} from "../../src/services/deploy-check.js";
import { spyLogger } from "./helpers/fake-loggers.js";

const log = spyLogger();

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
      risk: { level: "high", verdict_escalated: true },
    } as Partial<DeployPreflightResult>);
    expect(deployVerdictLine(r(x))).toBe("Deploy check: warn — deploy risk high (escalated)");
    expect(deployVerdictLine(r(result({}, { verdict: "warn" })))).toBe("Deploy check: warn");
  });
  it("escalated with a gap", () => {
    const x = result({}, {
      verdict: "warn",
      risk: { level: "high", verdict_escalated: true },
    } as Partial<DeployPreflightResult>);
    x.checks.failing_ci_runs.gap = "ci_not_evaluable";
    expect(deployVerdictLine(r(x))).toBe(
      "Deploy check: warn — could not check CI · deploy risk high (escalated)",
    );
  });
  it("advisory risk suffix", () => {
    const risk = (level: string) =>
      ({ risk: { level, verdict_escalated: false } }) as unknown as Partial<DeployPreflightResult>;
    expect(deployVerdictLine(r(result({}, risk("high"))))).toBe(
      "Deploy check: ok · advisory risk high",
    );
    expect(deployVerdictLine(r(result({ ci: 1 }, risk("elevated"))))).toBe(
      "Deploy check: warn — 1 failing CI run · advisory risk elevated",
    );
    for (const l of ["low", "unknown", "weird"]) {
      expect(deployVerdictLine(r(result({}, risk(l))))).toBe("Deploy check: ok");
    }
    expect(deployVerdictLine(r(result()))).toBe("Deploy check: ok");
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
  it("escapes the verdict line in the document, not in the shared line", () => {
    const x = result({ ci: 1 }, {
      verdict: "<b>*x*</b>",
    } as unknown as Partial<DeployPreflightResult>);
    expect(deployVerdictLine(r(x))).toContain("<b>*x*</b>");
    const md = deployCheckMarkdown("pay", "main", r(x), safe);
    expect(md).not.toContain("<b>");
    expect(md).toContain("Deploy check: \\<\u2060b\\>\\*x\\*\\<\u2060/b\\> — 1 failing CI run");
  });
});

describe("deployRiskMarkdown", () => {
  const mk = (over: Record<string, unknown> = {}) =>
    ({
      level: "high",
      why: "two things",
      advisory: true,
      fail_at: null,
      verdict_escalated: false,
      factors: [],
      ...over,
    }) as unknown as NonNullable<DeployPreflightResult["risk"]>;
  it("advisory heading, level, never-changes", () => {
    const md = deployRiskMarkdown(mk());
    expect(md).toContain("## Deploy risk — advisory");
    expect(md).toContain("Level: high. two things");
    expect(md).toContain("Risk never changes the verdict here.");
  });
  it("escalated heading and fail_at", () => {
    const md = deployRiskMarkdown(mk({ verdict_escalated: true, fail_at: "high" }));
    expect(md).toContain("## Deploy risk — raised the verdict to warn");
    expect(md).toContain("The verdict changes at: high ([preflight.risk] fail_at).");
  });
  it("factors, labels, couldn't tell, escaping", () => {
    const md = deployRiskMarkdown(
      mk({
        factors: [
          { id: "system_state", level: "elevated", evidence: "ev1", known: true },
          { id: "change_velocity", level: "low", evidence: "ev2", known: true },
          { id: "oncall_coverage", level: "high", evidence: "ev3", known: false },
          { id: "time_of_week", level: "low", evidence: "[x](command:nimbus.evil)", known: true },
          { id: "new_*thing", level: "low", evidence: "e", known: true },
        ],
      }),
    );
    expect(md).toContain("- System state: elevated — ev1");
    expect(md).toContain("- Change velocity: low — ev2");
    expect(md).toContain("- On-call coverage: couldn't tell — ev3");
    expect(md).toContain("- Time of week: low — \\[x\\](command:nimbus.evil)");
    expect(md).toContain("- new\\_\\*thing: low — e");
    expect(md.indexOf("System state")).toBeLessThan(md.indexOf("Change velocity"));
  });
  it("falls back to the raw id for a prototype key like constructor", () => {
    const md = deployRiskMarkdown(
      mk({ factors: [{ id: "constructor", level: "low", evidence: "e", known: true }] }),
    );
    expect(md).toContain("- constructor: low — e");
    expect(md).not.toContain("native code");
  });
  it("absent", () => {
    expect(deployRiskMarkdown(undefined)).toContain("This Gateway does not report deploy risk.");
  });
  it("is appended to the check document", () => {
    const x = result({}, { risk: mk() } as Partial<DeployPreflightResult>);
    expect(deployCheckMarkdown("pay", "main", r(x), () => undefined)).toContain(
      "## Deploy risk — advisory",
    );
  });
});
describe("createDeployCheckCache: a check that runs while the cache is emptied", () => {
  /** A cache whose gateway answers only when told to. */
  function gated(answer: () => Promise<DeployPreflightResult> = () => Promise.resolve(result())) {
    const waiting: (() => void)[] = [];
    const s = setup(async () => {
      await new Promise<void>((r) => waiting.push(r));
      return await answer();
    });
    const answerAll = () => {
      for (const go of waiting.splice(0)) go();
    };
    return { ...s, answerAll };
  }

  it.each([
    ["clear()", "an answer", () => Promise.resolve(result())],
    ["clear()", "not configured", () => Promise.reject(new JsonRpcError("unknown", -32602, {}))],
    ["invalidate()", "an answer", () => Promise.resolve(result())],
    ["invalidate(branch)", "an answer", () => Promise.resolve(result())],
  ])("%s: %s that arrives after it is not kept", async (how, _name, answer) => {
    const s = gated(answer);
    const first = s.cache.get(svc("pay"), "main");
    if (how === "clear()") s.cache.clear();
    else s.cache.invalidate(how === "invalidate()" ? undefined : "main");
    s.answerAll();
    await first;
    const second = s.cache.get(svc("pay"), "main");
    s.answerAll();
    await second;
    expect(s.deployPreflight).toHaveBeenCalledTimes(2);
  });

  it("a question asked after it does not get the older check's answer", async () => {
    const s = gated();
    const before = s.cache.get(svc("pay"), "main");
    s.cache.invalidate("main");
    const after = s.cache.get(svc("pay"), "main");
    expect(s.deployPreflight).toHaveBeenCalledTimes(2);
    s.answerAll();
    await Promise.all([before, after]);
    // The older check ended too, and did not throw away what the newer one stored.
    await s.cache.get(svc("pay"), "main");
    expect(s.deployPreflight).toHaveBeenCalledTimes(2);
  });

  it("another branch's running check goes on and is kept", async () => {
    const s = gated();
    const dev = s.cache.get(svc("pay"), "dev");
    s.cache.invalidate("main");
    s.answerAll();
    await dev;
    await s.cache.get(svc("pay"), "dev");
    expect(s.deployPreflight).toHaveBeenCalledTimes(1);
  });
});

describe("deployVerdictLine: checks that could not run", () => {
  it("names each one", () => {
    const x = result();
    x.checks.active_p1_incidents.gap = "x" as never;
    x.checks.merge_conflicts.gap = "x" as never;
    expect(deployVerdictLine(r(x))).toBe(
      "Deploy check: ok — could not check incidents · could not check merge conflicts",
    );
  });
});

describe("deployCheckMarkdown: the lists", () => {
  it("puts each finding under its own check, as plain text when it has no link", () => {
    const x = result({ ci: 1, pr: 1 });
    x.checks.failing_ci_runs.findings = [{ id: "1", title: "build", url: null }] as never;
    x.checks.merge_conflicts.findings = [
      { id: "2", title: "conflict", url: "https://x.test/7_(a)" },
    ] as never;
    const md = deployCheckMarkdown("pay", "main", r(x), (u) => u);
    expect(md).toContain("## Failing CI runs\n\n- build\n");
    expect(md).toContain("## Merge conflicts\n\n- [conflict](https://x.test/7_%28a%29)\n");
    expect(md).not.toContain("## Open P1 incidents");
  });

  it("says a service the check does not cover is not applicable", () => {
    expect(deployCheckMarkdown("pay", "main", { kind: "not-declared" }, (u) => u)).toBe(
      "# Deploy check: pay → main\n\nNot applicable.\n",
    );
  });
});
